package app.opencodemob

import android.util.Log
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import java.io.ByteArrayOutputStream
import java.net.URLEncoder
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.abs
import kotlin.math.roundToInt

object EdgeTts {
    private const val TAG = "OCM-EdgeTTS"
    const val VOICE = "ru-RU-SvetlanaNeural"
    const val VOICE_LABEL = "Светлана"

    private const val TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4"
    private const val CHROMIUM = "143.0.3650.75"

    private data class Endpoint(val host: String, val path: String, val keyParam: String)
    private val ENDPOINTS = listOf(
        Endpoint("api.msedgeservices.com", "/tts/cognitiveservices/websocket/v1", "Ocp-Apim-Subscription-Key"),
        Endpoint("speech.platform.bing.com", "/consumer/speech/synthesize/readaloud/edge/v1", "TrustedClientToken"),
    )

    @Volatile private var clockSkewSec = 0L

    private val client = OkHttpClient.Builder()
        .connectTimeout(6, TimeUnit.SECONDS)
        .readTimeout(0, TimeUnit.SECONDS)
        .pingInterval(20, TimeUnit.SECONDS)
        .build()

    @Volatile private var activeSocket: WebSocket? = null
    @Volatile private var cancelGen = 0

    class EdgeException(message: String, val httpStatus: Int = 0, val serverDateMs: Long = 0L, val noAudio: Boolean = false) :
        Exception(message)

    fun secMsGec(nowSec: Long, skewSec: Long = clockSkewSec): String {
        var ticks = nowSec + skewSec + 11644473600L
        ticks -= ticks % 300L
        ticks *= 10_000_000L
        val digest = MessageDigest.getInstance("SHA-256")
            .digest((ticks.toString() + TOKEN).toByteArray(Charsets.US_ASCII))
        return digest.joinToString("") { "%02X".format(it) }
    }

    fun xmlEscape(s: String): String = s
        .replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
        .replace("\"", "&quot;").replace("'", "&apos;")
        .filter { it >= ' ' || it == '\n' || it == '\t' }

    fun ratePercent(speed: Float): Int = ((speed - 1f) * 100f).roundToInt().coerceIn(-50, 100)

    fun ssml(text: String, speed: Float, voice: String = VOICE): String {
        val rate = ratePercent(speed)
        val rateStr = (if (rate >= 0) "+" else "") + rate + "%"
        val m = Regex("^([a-z]{2}-[A-Z]{2})-(.+)$").find(voice)
        val longName = if (m != null)
            "Microsoft Server Speech Text to Speech Voice (${m.groupValues[1]}, ${m.groupValues[2]})" else voice
        return "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='ru-RU'>" +
            "<voice name='$longName'>" +
            "<prosody pitch='+0Hz' rate='$rateStr' volume='+0%'>${xmlEscape(text)}</prosody>" +
            "</voice></speak>"
    }

    fun cancel() {
        cancelGen++
        try { activeSocket?.cancel() } catch (_: Throwable) {}
        activeSocket = null
    }

    fun synthesize(text: String, speed: Float, timeoutMs: Long = 5_000): ByteArray {
        val myCancelGen = cancelGen
        val body = ssml(text, speed)
        var lastError: EdgeException? = null
        val deadline = System.currentTimeMillis() + timeoutMs + 1_500
        for (endpoint in ENDPOINTS) {
            for (attempt in 0..1) {
                if (cancelGen != myCancelGen) throw EdgeException("синтез отменён")
                val left = deadline - System.currentTimeMillis()
                if (left < 800) throw lastError ?: EdgeException("Microsoft не ответил вовремя")
                try {
                    return requestOnce(endpoint, body, minOf(timeoutMs, left))
                } catch (e: EdgeException) {
                    if (cancelGen != myCancelGen) throw EdgeException("синтез отменён")
                    if (e.noAudio) throw e
                    lastError = e
                    if (e.httpStatus == 403 && e.serverDateMs > 0 && attempt == 0) {
                        val skew = e.serverDateMs / 1000 - System.currentTimeMillis() / 1000
                        if (abs(skew) > 30) {
                            clockSkewSec = skew
                            Log.w(TAG, "403: device clock skew ${skew}s, retrying with server time")
                            continue
                        }
                    }
                    break
                }
            }
        }
        throw lastError ?: EdgeException("не удалось озвучить через Microsoft Edge TTS")
    }

    private fun requestOnce(endpoint: Endpoint, ssml: String, timeoutMs: Long): ByteArray {
        val connectionId = UUID.randomUUID().toString().replace("-", "")
        val query = "${endpoint.keyParam}=$TOKEN&ConnectionId=$connectionId" +
            "&Sec-MS-GEC=${secMsGec(System.currentTimeMillis() / 1000)}" +
            "&Sec-MS-GEC-Version=${URLEncoder.encode("1-$CHROMIUM", "UTF-8")}"
        val muid = (1..16).joinToString("") { "%02X".format((0..255).random()) }
        val request = Request.Builder()
            .url("wss://${endpoint.host}${endpoint.path}?$query")
            .header("User-Agent", "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 " +
                "(KHTML, like Gecko) Chrome/${CHROMIUM.substringBefore('.')}.0.0.0 Safari/537.36 " +
                "Edg/${CHROMIUM.substringBefore('.')}.0.0.0")
            .header("Origin", "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold")
            .header("Pragma", "no-cache")
            .header("Cache-Control", "no-cache")
            .header("Accept-Encoding", "gzip, deflate, br, zstd")
            .header("Accept-Language", "en-US,en;q=0.9")
            .header("Cookie", "muid=$muid;")
            .build()

        val audio = ByteArrayOutputStream()
        val latch = CountDownLatch(1)
        val failure = AtomicReference<EdgeException?>(null)
        val t0 = System.currentTimeMillis()

        val listener = object : WebSocketListener() {
            override fun onOpen(webSocket: WebSocket, response: Response) {
                val ts = SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss 'GMT'", Locale.US)
                    .apply { timeZone = TimeZone.getTimeZone("GMT") }.format(Date())
                webSocket.send(
                    "X-Timestamp:$ts\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n" +
                        "{\"context\":{\"synthesis\":{\"audio\":{\"metadataoptions\":" +
                        "{\"sentenceBoundaryEnabled\":\"false\",\"wordBoundaryEnabled\":\"false\"}," +
                        "\"outputFormat\":\"audio-24khz-48kbitrate-mono-mp3\"}}}}"
                )
                webSocket.send(
                    "X-RequestId:${UUID.randomUUID().toString().replace("-", "")}\r\n" +
                        "Content-Type:application/ssml+xml\r\nX-Timestamp:${ts}Z\r\nPath:ssml\r\n\r\n$ssml"
                )
            }

            override fun onMessage(webSocket: WebSocket, text: String) {
                if (text.contains("Path:turn.end")) {
                    if (audio.size() == 0) {
                        failure.set(EdgeException("Microsoft вернул пустое аудио (голос недоступен в Edge read-aloud)", noAudio = true))
                    }
                    latch.countDown()
                }
            }

            override fun onMessage(webSocket: WebSocket, bytes: ByteString) {
                val raw = bytes.toByteArray()
                if (raw.size < 2) return
                val headerLen = ((raw[0].toInt() and 0xFF) shl 8) or (raw[1].toInt() and 0xFF)
                if (raw.size < 2 + headerLen) return
                val header = String(raw, 2, headerLen, Charsets.US_ASCII)
                if (header.contains("Path:audio")) {
                    synchronized(audio) { audio.write(raw, 2 + headerLen, raw.size - 2 - headerLen) }
                }
            }

            override fun onClosing(webSocket: WebSocket, code: Int, reason: String) {
                try { webSocket.close(1000, null) } catch (_: Throwable) {}
                if (audio.size() == 0 && failure.get() == null) {
                    failure.set(EdgeException("Microsoft закрыл соединение без аудио (голос недоступен в Edge read-aloud)", noAudio = true))
                }
                latch.countDown()
            }

            override fun onFailure(webSocket: WebSocket, t: Throwable, response: Response?) {
                val code = response?.code ?: 0
                val serverDate = response?.header("Date")?.let { parseHttpDate(it) } ?: 0L
                if (audio.size() > 0 && code == 0) {
                    Log.w(TAG, "socket failed after ${audio.size()} audio bytes, using them: ${t.message}")
                } else {
                    failure.set(
                        EdgeException(
                            if (code != 0) "Microsoft отклонил запрос (HTTP $code)" else "сеть: ${t.message ?: t}",
                            httpStatus = code, serverDateMs = serverDate,
                        )
                    )
                }
                latch.countDown()
            }
        }

        val socket = client.newWebSocket(request, listener)
        activeSocket = socket
        try {
            if (!latch.await(timeoutMs, TimeUnit.MILLISECONDS)) {
                try { socket.cancel() } catch (_: Throwable) {}
                throw EdgeException("Microsoft не ответил за ${timeoutMs / 1000} с")
            }
        } finally {
            if (activeSocket === socket) activeSocket = null
            try { socket.close(1000, null) } catch (_: Throwable) {}
        }
        failure.get()?.let { throw it }
        val bytes = synchronized(audio) { audio.toByteArray() }
        if (bytes.isEmpty()) throw EdgeException("Microsoft вернул пустое аудио", noAudio = true)
        Log.i(TAG, "synthesized ${bytes.size} MP3 bytes via ${endpoint.host} in ${System.currentTimeMillis() - t0} ms")
        return bytes
    }

    private fun parseHttpDate(s: String): Long = try {
        SimpleDateFormat("EEE, dd MMM yyyy HH:mm:ss zzz", Locale.US).parse(s)?.time ?: 0L
    } catch (_: Throwable) { 0L }
}
