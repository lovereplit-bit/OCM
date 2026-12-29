package app.opencodemob

import android.content.Context
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import okhttp3.Response
import okhttp3.WebSocket
import okhttp3.WebSocketListener
import okio.ByteString
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * All traffic between the bundled UI and the local opencode server goes through here.
 * The UI never sees the port or the password, and needs no CORS or mixed-content tricks.
 */
object Net {
    private val http = OkHttpClient.Builder()
        .proxy(java.net.Proxy.NO_PROXY) // локальный сервер: прокси VPN не должен перехватывать 127.0.0.1
        .connectTimeout(5, TimeUnit.SECONDS).readTimeout(15, TimeUnit.MINUTES).writeTimeout(60, TimeUnit.SECONDS).build()
    private val extHttp = OkHttpClient.Builder()
        .connectTimeout(12, TimeUnit.SECONDS).readTimeout(90, TimeUnit.SECONDS).writeTimeout(30, TimeUnit.SECONDS)
        .followRedirects(true).followSslRedirects(true).build()
    fun externalClient(): OkHttpClient = extHttp
    private const val INLINE = 200_000L                 // меньшее отдаём странице прямо в событии
    private const val PAGE_MAX = 48L * 1024 * 1024      // больше страница всё равно не разберёт
    private const val BLOB_URL = "https://appassets.androidplatform.net/_blob/"
    fun blobDir(c: Context) = File(c.cacheDir, "blobs")

    /** Брошенные ответы и давно не нужные вложения не должны занимать телефон. */
    fun cleanup(c: Context) {
        val old = System.currentTimeMillis() - TimeUnit.DAYS.toMillis(14)
        pool.execute {
            File(c.cacheDir, "resp").listFiles()?.forEach { it.delete() }
            blobDir(c).listFiles()?.forEach { if (it.lastModified() < old || it.name.endsWith(".tmp")) it.delete() }
        }
    }

    /**
     * Ответ любого размера идёт потоком в файл и в память целиком не попадает.
     * У JSON локального сервера крупные вложения выносятся в файлы (см. SlimJson).
     */
    private fun deliver(c: Context, id: String, o: JSONObject, body: InputStream?, slim: Boolean) {
        if (body == null) { o.put("body", ""); return }
        val dir = File(c.cacheDir, "resp").apply { mkdirs() }
        val file = File(dir, id)
        var keep = false
        try {
            file.outputStream().buffered().use { out ->
                if (slim) SlimJson.copy(body, out, blobDir(c), BLOB_URL) else body.copyTo(out, 1 shl 16)
            }
            when {
                file.length() < INLINE -> o.put("body", file.readText())
                file.length() > PAGE_MAX -> o.put("status", 413).put("ok", false).put("ct", "text/plain")
                    .put("body", "Ответ слишком большой (${file.length() / 1048576} МБ)")
                else -> { o.put("file", true); keep = true }
            }
        } finally {
            if (!keep) file.delete()
        }
    }

    /** Одна строка потока событий, без загрузки её в память целиком. */
    private class Line(private val src: okio.BufferedSource) : InputStream() {
        var ended = false
            private set
        var eof = false
            private set
        override fun read(): Int {
            if (ended) return -1
            if (src.exhausted()) { ended = true; eof = true; return -1 }
            val b = src.readByte().toInt() and 0xff
            if (b == '\n'.code) { ended = true; return -1 }
            return b
        }
        override fun read(b: ByteArray, off: Int, len: Int): Int {
            if (ended) return -1
            if (src.exhausted()) { ended = true; eof = true; return -1 }
            val avail = minOf(len.toLong(), src.buffer.size).toInt()
            var nl = -1
            for (i in 0 until avail) if (src.buffer[i.toLong()] == '\n'.code.toByte()) { nl = i; break }
            if (nl == 0) { src.skip(1); ended = true; return -1 }
            return src.read(b, off, if (nl > 0) nl else avail)
        }
    }
    private val stream = http.newBuilder().readTimeout(0, TimeUnit.SECONDS).pingInterval(20, TimeUnit.SECONDS).build()
    private val pool = Executors.newCachedThreadPool()
    private val sockets = ConcurrentHashMap<String, WebSocket>()
    @Volatile private var sseGen = 0
    @Volatile private var sseCall: okhttp3.Call? = null

    private fun base() = "127.0.0.1:${ServerState.port}"
    private fun auth() = Runtime.basic(ServerState.password)

    fun extRequest(c: Context, id: String, method: String, url: String, headersJson: String, body: String, emit: (String, JSONObject) -> Unit) {
        pool.execute {
            val o = JSONObject().put("id", id)
            try {
                val cleanMethod = method.uppercase().ifEmpty { "GET" }
                val needsBody = cleanMethod == "POST" || cleanMethod == "PUT" || cleanMethod == "PATCH"
                val rb = if (needsBody) body.toRequestBody("application/json; charset=utf-8".toMediaType()) else null
                val b = Request.Builder().url(url).method(cleanMethod, rb)
                if (headersJson.isNotBlank()) {
                    try {
                        val hObj = JSONObject(headersJson)
                        val keys = hObj.keys()
                        while (keys.hasNext()) {
                            val k = keys.next()
                            val v = hObj.optString(k, "")
                            if (k.isNotBlank() && v.isNotBlank()) b.header(k, v)
                        }
                    } catch (_: Exception) {}
                }
                externalClient().newCall(b.build()).execute().use { r: Response ->
                    o.put("status", r.code)
                        .put("ok", r.isSuccessful)
                        .put("ct", r.header("Content-Type") ?: "")
                    try { deliver(c, id, o, r.body?.byteStream(), slim = false) } catch (_: IOException) { o.put("body", "") }
                }
            } catch (e: Throwable) {   // нехватка памяти не должна ронять приложение
                o.put("ok", false).put("status", 0).put("err", e.message ?: e.toString())
            }
            emit("exthttp", o)
        }
    }

    fun request(c: Context, id: String, method: String, path: String, body: String, emit: (String, JSONObject) -> Unit) {
        pool.execute {
            val o = JSONObject().put("id", id)
            try {
                val needsBody = method == "POST" || method == "PUT" || method == "PATCH"
                val rb = if (needsBody) (if (body.isEmpty()) "{}" else body).toRequestBody("application/json".toMediaType()) else null
                val req = Request.Builder().url("http://${base()}$path").header("Authorization", auth()).method(method, rb).build()
                http.newCall(req).execute().use { r: Response ->
                    o.put("status", r.code).put("ct", r.header("Content-Type") ?: "")
                    deliver(c, id, o, r.body?.byteStream(), slim = (r.header("Content-Type") ?: "").contains("json"))
                }
            } catch (e: Throwable) { o.put("err", e.message ?: e.toString()) }
            emit("http", o)
        }
    }

    fun drop(c: Context, id: String) { try { File(File(c.cacheDir, "resp"), id.replace("/", "")).delete() } catch (_: Exception) {} }

    // ---- server-sent events: /global/event, reconnects by itself ----
    fun sseStart(c: Context, emit: (String, JSONObject) -> Unit) {
        sseStop()
        val g = ++sseGen
        pool.execute {
            while (g == sseGen) {
                try {
                    val req = Request.Builder().url("http://${base()}/global/event")
                        .header("Authorization", auth()).header("Accept", "text/event-stream").build()
                    val call = stream.newCall(req); sseCall = call
                    call.execute().use { r ->
                        if (!r.isSuccessful) throw IOException("sse ${r.code}")
                        emit("sse", JSONObject().put("t", "open"))
                        val src = r.body!!.source()
                        while (g == sseGen) {
                            // событие с вложенным фото занимает мегабайты: вынимаем его так же, как из ответов
                            val line = Line(src)
                            val buf = ByteArrayOutputStream()
                            SlimJson.copy(line, buf, blobDir(c), BLOB_URL)
                            while (!line.ended) line.read()
                            val text = buf.toString("UTF-8")
                            if (text.startsWith("data:")) emit("sse", JSONObject().put("t", "data").put("d", text.substring(5).trim()))
                            if (line.eof) break
                        }
                    }
                } catch (_: Throwable) {}
                if (g == sseGen) { emit("sse", JSONObject().put("t", "close")); try { Thread.sleep(1500) } catch (_: InterruptedException) {} }
            }
        }
    }

    fun sseStop() { sseGen++; sseCall?.cancel(); sseCall = null }

    // ---- WebSocket (PTY terminal) ----
    fun wsOpen(id: String, path: String, emit: (String, JSONObject) -> Unit) {
        wsClose(id)
        val req = Request.Builder().url("ws://${base()}$path").header("Authorization", auth()).build()
        fun ev(t: String, d: String? = null) = emit("ws", JSONObject().put("id", id).put("t", t).apply { if (d != null) put("d", d) })
        sockets[id] = stream.newWebSocket(req, object : WebSocketListener() {
            override fun onOpen(ws: WebSocket, response: Response) = ev("open")
            override fun onMessage(ws: WebSocket, text: String) = ev("msg", text)
            override fun onMessage(ws: WebSocket, bytes: ByteString) {
                if (bytes.size > 0 && bytes[0].toInt() == 0) return // control frame, not terminal output
                ev("bin", bytes.base64())
            }
            override fun onClosed(ws: WebSocket, code: Int, reason: String) { sockets.remove(id); ev("close") }
            override fun onFailure(ws: WebSocket, t: Throwable, response: Response?) { sockets.remove(id); ev("err", t.message) }
        })
    }

    fun wsSend(id: String, text: String) { sockets[id]?.send(text) }
    fun wsClose(id: String) { sockets.remove(id)?.close(1000, null) }
}
