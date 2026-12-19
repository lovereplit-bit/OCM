package app.opencodemob

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import com.k2fsa.sherpa.onnx.OfflineTts
import com.k2fsa.sherpa.onnx.OfflineTtsConfig
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsVitsModelConfig
import okhttp3.Request
import org.apache.commons.compress.archivers.tar.TarArchiveInputStream
import org.apache.commons.compress.compressors.bzip2.BZip2CompressorInputStream
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.File
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.sqrt

/**
 * Offline speech synthesis for the voice chat: a male Russian Piper voice on sherpa-onnx.
 *
 * Latency is the whole point, so text arrives sentence by sentence while the model is still
 * writing the answer. Two threads form a pipeline: one synthesizes sentence N+1 while the other
 * plays sentence N. The voice (about 60 MB) is downloaded once, on first use of the voice chat.
 *
 * While the voice speaks, a light voice-activity detector listens through the echo-cancelled
 * microphone path, so the user can simply start talking to interrupt (barge-in).
 *
 * Events sent to the UI:
 *   tts_status {state: downloading|loading|ready|error, pct?, message?}
 *   tts_state  {state: speaking|idle}      idle = nothing queued and nothing playing
 *   tts_chunk  {id}                        a queued sentence has just started playing
 *   tts_level  {level: 0..1}               loudness of what is playing, drives the orb
 *   tts_barge  {}                          the user started talking over the voice; playback is already stopped
 */
object Tts {
    // Male Russian voices in order of preference; the first one that can be downloaded wins.
    private val VOICES = listOf("vits-piper-ru_RU-dmitri-medium", "vits-piper-ru_RU-denis-medium", "vits-piper-ru_RU-ruslan-medium")
    private fun url(m: String) = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/$m.tar.bz2"

    private class Job(val gen: Int, val id: Int, val text: String, val speed: Float, val counter: AtomicInteger)
    private class Pcm(val gen: Int, val id: Int, val samples: ShortArray, val rate: Int, val counter: AtomicInteger)

    @Volatile private var tts: OfflineTts? = null
    @Volatile private var busy = false
    @Volatile private var gen = 0
    @Volatile private var counter = AtomicInteger(0)
    private var emitFn: ((String, JSONObject) -> Unit)? = null
    private var appCtx: Context? = null
    private val genQ = LinkedBlockingQueue<Job>()
    private val playQ = LinkedBlockingQueue<Pcm>()
    private val ids = AtomicInteger(0)
    private var started = false
    private var track: AudioTrack? = null
    private var trackRate = 0
    @Volatile private var speaking = false
    @Volatile private var outLevel = 0.0

    private fun emit(name: String, o: JSONObject) { try { emitFn?.invoke(name, o) } catch (_: Throwable) {} }
    private fun status(state: String, pct: Int = -1, msg: String? = null) {
        val o = JSONObject().put("state", state)
        if (pct >= 0) o.put("pct", pct)
        if (msg != null) o.put("message", msg)
        emit("tts_status", o)
    }

    private fun root(c: Context) = File(c.filesDir, "tts")
    private fun voiceFile(c: Context) = File(root(c), "voice.txt")
    private fun voiceDir(c: Context): File? {
        val f = voiceFile(c)
        val v = if (f.exists()) f.readText().trim() else ""
        return if (v.isEmpty()) null else File(root(c), v)
    }
    fun isDownloaded(c: Context): Boolean {
        val d = voiceDir(c) ?: return false
        return File(d, ".ok").exists() && File(d, "tokens.txt").exists() && File(d, "espeak-ng-data").isDirectory &&
            (d.listFiles { f -> f.name.endsWith(".onnx") }?.isNotEmpty() == true)
    }

    fun status(c: Context): JSONObject = JSONObject()
        .put("engine", "piper")
        .put("voice", voiceDir(c)?.name ?: VOICES.first())
        .put("downloaded", isDownloaded(c))
        .put("ready", tts != null)
        .put("busy", busy)

    /** Downloads the voice if needed, loads it, reports progress through tts_status events. */
    fun prepare(c: Context, emitter: (String, JSONObject) -> Unit) {
        emitFn = emitter
        appCtx = c.applicationContext
        if (tts != null) { status("ready"); return }
        if (busy) return
        busy = true
        Thread({
            try {
                if (!isDownloaded(c)) { status("downloading", 0); download(c) }
                status("loading")
                load(c)
                status("ready")
            } catch (e: Throwable) {
                status("error", -1, e.message ?: e.toString())
            } finally {
                busy = false
            }
        }, "tts-prepare").start()
    }

    private fun download(c: Context) {
        val root = root(c).apply { mkdirs() }
        var lastErr = "Не удалось скачать голос"
        for (name in VOICES) {
            val part = File(root, "$name.tar.bz2.part")
            try {
                File(root, name).deleteRecursively()
                val req = Request.Builder().url(url(name)).build()
                Net.externalClient().newCall(req).execute().use { r ->
                    if (!r.isSuccessful) error("HTTP ${r.code}")
                    val body = r.body ?: error("пустой ответ")
                    val total = body.contentLength()
                    var got = 0L
                    var last = -1
                    part.outputStream().use { out ->
                        body.byteStream().use { input ->
                            val buf = ByteArray(64 * 1024)
                            while (true) {
                                val n = input.read(buf)
                                if (n < 0) break
                                out.write(buf, 0, n)
                                got += n
                                if (total > 0) {
                                    val pct = (got * 85 / total).toInt()
                                    if (pct != last) { last = pct; status("downloading", pct) }
                                }
                            }
                        }
                    }
                }
                status("downloading", 86)
                val rootCanon = root.canonicalPath + File.separator
                TarArchiveInputStream(BZip2CompressorInputStream(BufferedInputStream(part.inputStream(), 256 * 1024))).use { tar ->
                    while (true) {
                        val e = tar.nextTarEntry ?: break
                        val dest = File(root, e.name)
                        if (!dest.canonicalPath.startsWith(rootCanon)) continue // path traversal guard
                        if (e.isDirectory) { dest.mkdirs(); continue }
                        dest.parentFile?.mkdirs()
                        dest.outputStream().use { tar.copyTo(it) }
                    }
                }
                part.delete()
                val dir = File(root, name)
                if (!dir.isDirectory) error("в архиве нет папки $name")
                File(dir, ".ok").writeText("ok")
                voiceFile(c).writeText(name)
                status("downloading", 100)
                return
            } catch (e: Throwable) {
                lastErr = "Голос $name: ${e.message ?: e}"
                part.delete()
                File(root, name).deleteRecursively()
            }
        }
        error(lastErr)
    }

    private fun load(c: Context) {
        val d = voiceDir(c) ?: error("Голос не скачан")
        val onnx = d.listFiles { f -> f.name.endsWith(".onnx") }?.firstOrNull() ?: error("Файл модели голоса не найден")
        val vits = OfflineTtsVitsModelConfig(
            model = onnx.absolutePath,
            tokens = File(d, "tokens.txt").absolutePath,
            dataDir = File(d, "espeak-ng-data").absolutePath,
        )
        val threads = (java.lang.Runtime.getRuntime().availableProcessors() / 2).coerceIn(2, 4)
        val model = OfflineTtsModelConfig(vits = vits, numThreads = threads, debug = false, provider = "cpu")
        val cfg = OfflineTtsConfig(model = model, maxNumSentences = 1)
        tts = OfflineTts(config = cfg)
        startThreads()
    }

    private fun startThreads() {
        if (started) return
        started = true
        Thread({
            while (true) {
                val j = genQ.take()
                if (j.gen != gen) { finish(j.counter); continue }
                try {
                    val a = tts!!.generate(text = j.text, sid = 0, speed = j.speed)
                    val s = ShortArray(a.samples.size) { i -> (a.samples[i].coerceIn(-1f, 1f) * 32767f).toInt().toShort() }
                    if (j.gen == gen) playQ.put(Pcm(j.gen, j.id, s, a.sampleRate, j.counter)) else finish(j.counter)
                } catch (e: Throwable) {
                    finish(j.counter)
                    status("error", -1, e.message ?: e.toString())
                }
            }
        }, "tts-gen").apply { isDaemon = true }.start()

        Thread({
            while (true) {
                val p = playQ.take()
                if (p.gen != gen) { finish(p.counter); continue }
                try { play(p) } catch (_: Throwable) {}
                finish(p.counter)
            }
        }, "tts-play").apply { isDaemon = true }.start()
    }

    /** One job fewer in flight; when the current batch is fully played the UI learns we are idle. */
    private fun finish(c: AtomicInteger) {
        val left = c.decrementAndGet()
        if (left <= 0 && c === counter) {
            speaking = false
            stopBarge()
            emit("tts_state", JSONObject().put("state", "idle"))
        }
    }

    private fun ensureTrack(rate: Int): AudioTrack {
        val cur = track
        if (cur != null && trackRate == rate) return cur
        try { cur?.release() } catch (_: Throwable) {}
        val min = AudioTrack.getMinBufferSize(rate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
        val t = AudioTrack.Builder()
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_MEDIA)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
            )
            .setAudioFormat(
                AudioFormat.Builder().setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(rate).setChannelMask(AudioFormat.CHANNEL_OUT_MONO).build()
            )
            .setBufferSizeInBytes(maxOf(min, rate / 2)) // about 0.25 s: keeps "stop" instant
            .setTransferMode(AudioTrack.MODE_STREAM)
            .build()
        track = t
        trackRate = rate
        return t
    }

    private fun play(p: Pcm) {
        val t = ensureTrack(p.rate)
        t.play()
        if (!speaking) { speaking = true; emit("tts_state", JSONObject().put("state", "speaking")); startBarge() }
        emit("tts_chunk", JSONObject().put("id", p.id))
        val step = p.rate / 14 // ~70 ms per slice, also the cadence of level events
        var i = 0
        var written = 0L
        while (i < p.samples.size) {
            if (p.gen != gen) return
            val n = minOf(step, p.samples.size - i)
            var sum = 0.0
            for (k in i until i + n) { val v = p.samples[k].toDouble(); sum += v * v }
            val rms = sqrt(sum / n) / 32768.0
            outLevel = rms
            emit("tts_level", JSONObject().put("level", (rms * 4.0).coerceIn(0.0, 1.0)))
            val w = t.write(p.samples, i, n)
            if (w <= 0) break
            i += w
            written += w
        }
        // let the tail drain so "idle" really means silence
        var guard = 0
        while (p.gen == gen && playQ.isEmpty() && t.playbackHeadPosition < written && guard < 60) {
            Thread.sleep(20); guard++
        }
        outLevel = 0.0
        emit("tts_level", JSONObject().put("level", 0.0))
    }

    // ---- barge-in: notice the user talking over the voice --------------------------------------

    @Volatile private var bargeOn = false

    private fun startBarge() {
        val c = appCtx ?: return
        if (bargeOn) return
        if (c.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return
        bargeOn = true
        Thread({
            var rec: AudioRecord? = null
            var aec: AcousticEchoCanceler? = null
            var ns: NoiseSuppressor? = null
            try {
                val rate = 16000
                val min = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
                // VOICE_COMMUNICATION routes the microphone through the platform echo canceller,
                // so the voice coming out of the speaker is largely removed from what we hear.
                rec = AudioRecord(
                    MediaRecorder.AudioSource.VOICE_COMMUNICATION, rate,
                    AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min, rate)
                )
                if (rec.state != AudioRecord.STATE_INITIALIZED) return@Thread
                if (AcousticEchoCanceler.isAvailable()) aec = AcousticEchoCanceler.create(rec.audioSessionId)?.also { it.enabled = true }
                if (NoiseSuppressor.isAvailable()) ns = NoiseSuppressor.create(rec.audioSessionId)?.also { it.enabled = true }
                rec.startRecording()
                val buf = ShortArray(rate / 20) // 50 ms
                val t0 = System.currentTimeMillis()
                var base = 0.0   // slow average of what the mic hears while we speak: residual echo plus room
                var hot = 0
                while (bargeOn) {
                    val n = rec.read(buf, 0, buf.size)
                    if (n <= 0) break
                    var sum = 0.0
                    for (k in 0 until n) { val v = buf[k].toDouble(); sum += v * v }
                    val lvl = sqrt(sum / n) / 32768.0
                    if (System.currentTimeMillis() - t0 < 600) { base = maxOf(base, lvl); continue } // let the canceller settle
                    base += (lvl - base) * 0.03
                    // real speech is clearly louder than echo residue and also louder than its own recent average
                    val thr = maxOf(0.05, base * 2.4 + 0.02, outLevel * 0.55)
                    if (lvl > thr) hot++ else hot = maxOf(0, hot - 1)
                    if (hot >= 6) { // about 300 ms of sustained speech
                        bargeOn = false
                        stop()
                        emit("tts_barge", JSONObject())
                        break
                    }
                }
            } catch (_: Throwable) {
            } finally {
                try { aec?.release() } catch (_: Throwable) {}
                try { ns?.release() } catch (_: Throwable) {}
                try { rec?.stop() } catch (_: Throwable) {}
                try { rec?.release() } catch (_: Throwable) {}
                bargeOn = false
            }
        }, "tts-barge").apply { isDaemon = true }.start()
    }

    private fun stopBarge() { bargeOn = false }

    // ---- public API -----------------------------------------------------------------------------

    /** Queues a piece of text. Returns an id that tts_chunk will report when playback starts, or -1. */
    fun speak(text: String, speed: Double): Int {
        val t = text.trim()
        if (t.isEmpty() || tts == null) return -1
        val id = ids.incrementAndGet()
        val c = counter
        c.incrementAndGet()
        genQ.put(Job(gen, id, t, speed.toFloat().coerceIn(0.6f, 1.8f), c))
        return id
    }

    fun stop() {
        gen++
        counter = AtomicInteger(0)
        genQ.clear()
        playQ.clear()
        stopBarge()
        try { track?.pause(); track?.flush() } catch (_: Throwable) {}
        speaking = false
        outLevel = 0.0
        emit("tts_level", JSONObject().put("level", 0.0))
        emit("tts_state", JSONObject().put("state", "idle"))
    }

    fun delete(c: Context) {
        stop()
        try { tts?.release() } catch (_: Throwable) {}
        tts = null
        root(c).deleteRecursively()
    }
}
