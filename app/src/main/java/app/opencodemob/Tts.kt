package app.opencodemob

import android.Manifest
import android.content.Context
import android.content.pm.PackageManager
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioFormat
import android.media.AudioManager
import android.media.AudioRecord
import android.media.AudioTrack
import android.media.MediaCodec
import android.media.MediaDataSource
import android.media.MediaExtractor
import android.media.MediaFormat
import android.media.MediaRecorder
import android.media.audiofx.AcousticEchoCanceler
import android.media.audiofx.NoiseSuppressor
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import android.speech.tts.Voice
import android.util.Log
import com.k2fsa.sherpa.onnx.OfflineTts
import com.k2fsa.sherpa.onnx.OfflineTtsConfig
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsVitsModelConfig
import okhttp3.Request
import org.apache.commons.compress.archivers.tar.TarArchiveInputStream
import org.apache.commons.compress.compressors.bzip2.BZip2CompressorInputStream
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.ByteArrayOutputStream
import java.io.File
import java.nio.ByteBuffer
import java.nio.ByteOrder
import java.util.Locale
import java.util.concurrent.LinkedBlockingQueue
import java.util.concurrent.atomic.AtomicInteger
import kotlin.math.abs
import kotlin.math.sin
import kotlin.math.sqrt

object Tts {
    private const val TAG = "OCM-TTS"

    private val VOICES = listOf("vits-piper-ru_RU-irina-medium")
    private fun url(m: String) = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/$m.tar.bz2"

    private class Job(val gen: Int, val id: Int, val text: String, val speed: Float, val counter: AtomicInteger)
    private class Pcm(val gen: Int, val id: Int, val text: String, val speed: Float, val samples: ShortArray, val rate: Int, val counter: AtomicInteger, val fromEdge: Boolean = false)

    @Volatile private var tts: OfflineTts? = null
    @Volatile private var piperUnavailable = false
    @Volatile private var busy = false
    @Volatile private var gen = 0
    @Volatile private var counter = AtomicInteger(0)
    private var emitFn: ((String, JSONObject) -> Unit)? = null
    @Volatile private var appCtx: Context? = null
    private val genQ = LinkedBlockingQueue<Job>()
    private val playQ = LinkedBlockingQueue<Pcm>()
    private val ids = AtomicInteger(0)
    private var started = false
    private var track: AudioTrack? = null
    private var trackRate = 0
    private var trackWrittenFrames = 0L
    @Volatile private var speaking = false
    @Volatile private var playBusy = false
    @Volatile private var outLevel = 0.0

    private fun emit(name: String, o: JSONObject) { try { emitFn?.invoke(name, o) } catch (_: Throwable) {} }
    private fun status(state: String, pct: Int = -1, msg: String? = null, engine: String? = null) {
        val o = JSONObject().put("state", state)
        if (pct >= 0) o.put("pct", pct)
        if (msg != null) o.put("message", msg)
        if (engine != null) o.put("engine", engine)
        emit("tts_status", o)
    }
    @Volatile private var edgeDownUntil = 0L
    @Volatile private var selected = "irina"
    @Volatile private var systemFemale = false
    fun selectVoice(id: String) {
        if (id !in listOf("irina", "edge", "system") || id == selected) return
        stop()
        selected = id
        piperUnavailable = false
        edgeDownUntil = 0L
    }
    private fun edgeAvailable() = selected == "edge" && System.currentTimeMillis() >= edgeDownUntil
    @Volatile private var announcedEngine: String? = null
    private fun statusReadyEdge() {
        announcedEngine = "edge"; systemAnnounced = false
        val o = JSONObject().put("state", "ready").put("engine", "edge").put("voice", EdgeTts.VOICE_LABEL)
        emit("tts_status", o)
    }
    private fun statusReadyPiper(msg: String? = null) {
        announcedEngine = "piper"; systemAnnounced = false
        val o = JSONObject().put("state", "ready").put("engine", "piper").put("voice", "офлайн-голос")
        if (msg != null) o.put("message", msg)
        emit("tts_status", o)
    }
    private fun statusReadySystem(msg: String) {
        announcedEngine = "system"; systemAnnounced = true
        status("ready", -1, msg, "system")
    }

    private fun root(c: Context) = File(c.filesDir, "tts")
    private fun voiceFile(c: Context) = File(root(c), "voice.txt")
    private fun voiceDir(c: Context): File? {
        val v = try { voiceFile(c).takeIf { it.exists() }?.readText()?.trim() ?: "" } catch (_: Throwable) { "" }
        return if (v.isEmpty()) null else File(root(c), v)
    }

    private fun voiceProblems(d: File): List<String> {
        val problems = mutableListOf<String>()
        if (!d.isDirectory) return listOf("нет папки ${d.name}")
        if (!File(d, ".ok").exists()) problems.add("нет .ok")
        val tokens = File(d, "tokens.txt")
        if (!tokens.exists() || tokens.length() == 0L) problems.add("нет/пуст tokens.txt")
        val espeak = File(d, "espeak-ng-data")
        if (!espeak.isDirectory || (espeak.list()?.isEmpty() != false)) problems.add("нет/пуста espeak-ng-data")
        val onnx = d.listFiles { f -> f.name.endsWith(".onnx") }?.maxByOrNull { it.length() }
        if (onnx == null) problems.add("нет .onnx") else if (onnx.length() < 1_000_000) problems.add(".onnx подозрительно мал (${onnx.length()} байт)")
        return problems
    }

    fun isDownloaded(c: Context): Boolean {
        val d = voiceDir(c) ?: return false
        return voiceProblems(d).isEmpty()
    }

    fun status(c: Context): JSONObject = JSONObject()
        .put("engine", when {
            edgeAvailable() -> "edge"
            tts != null -> "piper"
            selected == "system" -> "system"
            else -> "piper"
        })
        .put("voice", if (edgeAvailable()) EdgeTts.VOICE_LABEL else voiceDir(c)?.name ?: VOICES.first())
        .put("downloaded", isDownloaded(c))
        .put("ready", if (selected == "system") systemReady else edgeAvailable() || tts != null)
        .put("busy", busy)
        .put("systemReady", systemReady)
        .put("piperReady", tts != null)
        .put("piperFailed", piperUnavailable)
        .put("edgeDown", !edgeAvailable())

    fun prepare(c: Context, emitter: (String, JSONObject) -> Unit) {
        emitFn = emitter
        appCtx = c.applicationContext
        startThreads()
        if (selected == "system") {
            ensureSystemTts { ok, err ->
                if (ok) statusReadySystem("Системный голос") else status("error", -1, err, "system")
            }
            return
        }
        if (edgeAvailable()) Thread({
            try { EdgeTts.synthesize("Да", 1.0f, 6_000); Log.i(TAG, "warmup: Edge ping ok") }
            catch (e: Throwable) {
                Log.w(TAG, "warmup: Edge ping failed (${e.message ?: e})")
                edgeDownUntil = maxOf(edgeDownUntil, System.currentTimeMillis() + 8_000)
            }
        }, "tts-warmup").start()
        when {
            edgeAvailable() -> statusReadyEdge()
            tts != null -> statusReadyPiper()
            else -> status("loading", engine = "piper")
        }
        if (tts != null) return
        piperUnavailable = false
        if (busy) { Log.i(TAG, "prepare: Piper preparation already in progress"); return }
        busy = true
        Thread({
            try {
                val vname = try { voiceFile(c).takeIf { it.exists() }?.readText()?.trim() ?: "" } catch (_: Throwable) { "" }
                if (vname.contains("dmitri") || vname.contains("ruslan")) {
                    Log.i(TAG, "prepare: male voice '$vname' found, replacing with the female one")
                    root(c).deleteRecursively()
                }
                if (!isDownloaded(c)) download(c, quiet = edgeAvailable())
                val d = voiceDir(c) ?: error("Голос не скачан")
                val problems = voiceProblems(d)
                if (problems.isNotEmpty()) error("Файлы голоса неполные: ${problems.joinToString(", ")}")
                load(c)
                piperUnavailable = false
                busy = false
                Log.i(TAG, "prepare: offline Piper fallback ready (${d.name})")
                if (!edgeAvailable() && selected != "system") statusReadyPiper("Ирина · офлайн")
            } catch (e: Throwable) {
                Log.e(TAG, "prepare: Piper fallback failed (Edge/system still cover speech)", e)
                piperUnavailable = true
                busy = false
                if (!edgeAvailable() && selected != "system") {
                    status("error", -1, "Ирина: ${e.message}. Проверьте сеть или выберите другой голос.", "piper")
                }
            }
        }, "tts-prepare").start()
    }

    private fun download(c: Context, quiet: Boolean = false) {
        fun prog(pct: Int) { if (!quiet && selected == "irina") status("downloading", pct, engine = "piper") }
        val root = root(c).apply { mkdirs() }
        var lastErr = "Не удалось скачать голос"
        for (name in VOICES) {
            val part = File(root, "$name.tar.bz2.part")
            try {
                Log.i(TAG, "download: $name from ${url(name)}")
                File(root, name).deleteRecursively()
                val bundled = try { c.assets.open("voice/$name.tar.bz2") } catch (_: Exception) { null }
                if (bundled != null) bundled.use { input -> part.outputStream().use { input.copyTo(it) } }
                else Net.externalClient().newCall(Request.Builder().url(url(name)).build()).execute().use { r ->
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
                                    if (pct != last) { last = pct; prog(pct) }
                                }
                            }
                        }
                    }
                    Log.i(TAG, "download: $name got $got bytes (content-length $total)")
                }
                prog(86)
                val rootCanon = root.canonicalPath + File.separator
                TarArchiveInputStream(BZip2CompressorInputStream(BufferedInputStream(part.inputStream(), 256 * 1024))).use { tar ->
                    while (true) {
                        val e = tar.nextTarEntry ?: break
                        val dest = File(root, e.name)
                        if (!dest.canonicalPath.startsWith(rootCanon)) continue
                        if (e.isDirectory) { dest.mkdirs(); continue }
                        dest.parentFile?.mkdirs()
                        dest.outputStream().use { tar.copyTo(it) }
                    }
                }
                part.delete()
                val dir = normalizeVoiceDir(root, name)
                    ?: error("в архиве нет папки $name с файлами голоса")
                File(dir, ".ok").writeText("ok")
                val problems = voiceProblems(dir)
                if (problems.isNotEmpty()) error("после распаковки не хватает: ${problems.joinToString(", ")}")
                voiceFile(c).writeText(name)
                Log.i(TAG, "download: $name extracted and verified")
                prog(100)
                return
            } catch (e: Throwable) {
                Log.e(TAG, "download: voice $name failed", e)
                lastErr = "Голос $name: ${e.message ?: e}"
                part.delete()
                File(root, name).deleteRecursively()
            }
        }
        error(lastErr)
    }

    private fun normalizeVoiceDir(root: File, name: String): File? {
        val dir = File(root, name)
        if (dir.isDirectory) return dir
        val candidate = root.listFiles { f -> f.isDirectory && f.name !in VOICES && File(f, "tokens.txt").exists() }
            ?.firstOrNull()
        if (candidate != null) {
            Log.w(TAG, "extract: archive folder is ${candidate.name}, renaming to $name")
            return if (candidate.renameTo(dir)) dir else candidate
        }
        if (File(root, "tokens.txt").exists()) {
            Log.w(TAG, "extract: voice files are in the archive root, moving into $name")
            dir.mkdirs()
            root.listFiles()?.forEach { f ->
                if (f.name == name || f.name == "voice.txt" || f.name.endsWith(".part")) return@forEach
                if (f.isDirectory && f.name in VOICES) return@forEach
                try { f.renameTo(File(dir, f.name)) } catch (_: Throwable) {}
            }
            return dir
        }
        return null
    }

    private fun load(c: Context) {
        val d = voiceDir(c) ?: error("Голос не скачан")
        val onnx = d.listFiles { f -> f.name.endsWith(".onnx") }?.maxByOrNull { it.length() }
            ?: error("Файл модели голоса не найден")
        Log.i(TAG, "load: ${d.name}, model=${onnx.name} (${onnx.length()} bytes)")
        val vits = OfflineTtsVitsModelConfig(
            model = onnx.absolutePath,
            tokens = File(d, "tokens.txt").absolutePath,
            dataDir = File(d, "espeak-ng-data").absolutePath,
        )
        val threads = (java.lang.Runtime.getRuntime().availableProcessors() / 2).coerceIn(2, 4)
        val model = OfflineTtsModelConfig(vits = vits, numThreads = threads, debug = false, provider = "cpu")
        val cfg = OfflineTtsConfig(model = model, maxNumSentences = 1)
        val engine = OfflineTts(config = cfg)
        try {
            val t0 = System.currentTimeMillis()
            val a = engine.generate(text = "Привет, я готов говорить.", sid = 0, speed = 1.0f)
            var sum = 0.0
            for (v in a.samples) sum += v.toDouble() * v.toDouble()
            val rms = if (a.samples.isEmpty()) 0.0 else sqrt(sum / a.samples.size)
            Log.i(TAG, "probe: samples=${a.samples.size} rate=${a.sampleRate} rms=$rms in ${System.currentTimeMillis() - t0} ms")
            if (a.samples.isEmpty() || a.sampleRate <= 0 || rms < 0.0001) {
                error("Piper загрузился, но синтезирует тишину (samples=${a.samples.size}, rms=$rms)")
            }
        } catch (e: Throwable) {
            try { engine.release() } catch (_: Throwable) {}
            throw e
        }
        tts = engine
        startThreads()
    }

    private fun startThreads() {
        if (started) return
        started = true
        Thread({
            while (true) {
                val j = genQ.take()
                if (j.gen != gen) { finish(j.counter); continue }
                if (selected == "system" || synchronized(sysLock) { sysJobs.isNotEmpty() }) { fallbackSpeak(j); continue }

                if (edgeAvailable()) {
                    try {
                        val t0 = System.currentTimeMillis()
                        val mp3 = EdgeTts.synthesize(j.text, j.speed)
                        if (j.gen != gen) { finish(j.counter); continue }
                        val pcm = decodeMp3(mp3)
                        Log.i(TAG, "edge: id=${j.id} chars=${j.text.length} mp3=${mp3.size}B " +
                            "samples=${pcm.samples.size} rate=${pcm.rate} in ${System.currentTimeMillis() - t0} ms")
                        if (announcedEngine != "edge") statusReadyEdge()
                        if (j.gen == gen) playQ.put(Pcm(j.gen, j.id, j.text, j.speed, pcm.samples, pcm.rate, j.counter, fromEdge = true))
                        else finish(j.counter)
                        continue
                    } catch (e: Throwable) {
                        if (j.gen != gen) { finish(j.counter); continue }
                        edgeFailed(e)
                    }
                }

                if (piperUnavailable) { waitPlayDrained(j.gen); fallbackSpeak(j); continue }
                var engine = tts
                if (engine == null && busy) {
                    var waited = 0
                    while (tts == null && busy && waited < 25_000 && j.gen == gen) { Thread.sleep(150); waited += 150 }
                    if (j.gen != gen) { finish(j.counter); continue }
                    engine = tts
                    if (engine == null && piperUnavailable) { waitPlayDrained(j.gen); fallbackSpeak(j); continue }
                }
                if (engine == null) {
                    Log.w(TAG, "generate: Piper not ready yet, sentence -> system voice")
                    waitPlayDrained(j.gen)
                    fallbackSpeak(j)
                    continue
                }
                try {
                    val t0 = System.currentTimeMillis()
                    val a = engine.generate(text = j.text, sid = 0, speed = j.speed)
                    var sum = 0.0
                    for (v in a.samples) sum += v.toDouble() * v.toDouble()
                    val rms = if (a.samples.isEmpty()) 0.0 else sqrt(sum / a.samples.size)
                    Log.i(TAG, "generate: id=${j.id} chars=${j.text.length} samples=${a.samples.size} rate=${a.sampleRate} rms=$rms in ${System.currentTimeMillis() - t0} ms")
                    if (a.samples.isEmpty() || a.sampleRate <= 0 || rms < 0.0001) {
                        failPiper("Piper вернул тишину (samples=${a.samples.size}, rms=$rms)", j)
                        continue
                    }
                    val samples = ShortArray(a.samples.size) { i -> (a.samples[i].coerceIn(-1f, 1f) * 32767f).toInt().toShort() }
                    if (j.gen == gen) playQ.put(Pcm(j.gen, j.id, j.text, j.speed, samples, a.sampleRate, j.counter)) else finish(j.counter)
                } catch (e: Throwable) {
                    Log.e(TAG, "generate: id=${j.id} failed", e)
                    if (j.gen == gen) failPiper(e.message ?: e.toString(), j) else finish(j.counter)
                }
            }
        }, "tts-gen").apply { isDaemon = true }.start()

        Thread({
            while (true) {
                val p = playQ.take()
                if (p.gen != gen) { finish(p.counter); continue }
                if (piperUnavailable && !p.fromEdge) { fallbackSpeak(Job(p.gen, p.id, p.text, p.speed, p.counter)); continue }
                while (p.gen == gen && sysActive > 0) Thread.sleep(30)
                if (p.gen != gen) { finish(p.counter); continue }
                playBusy = true
                val played = try { play(p) } catch (e: Throwable) {
                    Log.e(TAG, "play: id=${p.id} failed", e); false
                }
                playBusy = false
                when {
                    played -> finish(p.counter)
                    p.gen != gen -> finish(p.counter)
                    else -> {
                        if (p.fromEdge) edgeFailed(Exception("не удалось воспроизвести звук Светланы"))
                        failPiper("не удалось воспроизвести звук", Job(p.gen, p.id, p.text, p.speed, p.counter))
                    }
                }
            }
        }, "tts-play").apply { isDaemon = true }.start()
    }

    private fun edgeFailed(e: Throwable) {
        edgeDownUntil = System.currentTimeMillis() + 10_000
        Log.e(TAG, "Edge (Светлана) failed (${e.message ?: e}); cooldown 10s, falling back", e)
        if (tts != null) statusReadyPiper("Светлана недоступна (нет сети?), работает офлайн-голос")
    }

    private fun waitPlayDrained(forGen: Int, ignoreQueued: Boolean = false) {
        val deadline = System.currentTimeMillis() + 30_000
        while (forGen == gen && System.currentTimeMillis() < deadline &&
            (playBusy || (!ignoreQueued && playQ.isNotEmpty()))) {
            Thread.sleep(30)
        }
    }

    private fun failPiper(reason: String, job: Job) {
        Log.e(TAG, "Piper failed ($reason); switching to system voice")
        piperUnavailable = true
        val queued = mutableListOf<Pcm>()
        while (true) { queued.add(playQ.poll() ?: break) }
        val edgeQueued = queued.filter { it.fromEdge && it.gen == gen }
        if (edgeQueued.isNotEmpty()) waitPlayDrained(job.gen, ignoreQueued = true)
        fallbackSpeak(job)
        for (p in queued) {
            when {
                p.gen != gen -> finish(p.counter)
                p.fromEdge -> playQ.put(p)
                else -> fallbackSpeak(Job(p.gen, p.id, p.text, p.speed, p.counter))
            }
        }
    }

    private fun finish(c: AtomicInteger) {
        val left = c.decrementAndGet()
        if (left <= 0 && c === counter) {
            speaking = false
            stopBarge()
            abandonFocus()
            emit("tts_state", JSONObject().put("state", "idle"))
        }
    }

    private var focusReq: AudioFocusRequest? = null
    @Volatile private var focusHeld = false

    @Synchronized private fun requestFocus() {
        if (focusHeld) return
        val c = appCtx ?: return
        try {
            val am = c.getSystemService(Context.AUDIO_SERVICE) as? AudioManager ?: return
            focusReq?.let { try { am.abandonAudioFocusRequest(it) } catch (_: Throwable) {} }
            focusReq = null
            val req = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                .setAudioAttributes(
                    AudioAttributes.Builder()
                        .setUsage(AudioAttributes.USAGE_MEDIA)
                        .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
                )
                .setOnAudioFocusChangeListener { change ->
                    Log.i(TAG, "audio focus change: $change")
                    when (change) {
                        AudioManager.AUDIOFOCUS_LOSS, AudioManager.AUDIOFOCUS_LOSS_TRANSIENT -> focusHeld = false
                        AudioManager.AUDIOFOCUS_LOSS_TRANSIENT_CAN_DUCK ->
                            try { track?.setVolume(0.3f) } catch (_: Throwable) {}
                        AudioManager.AUDIOFOCUS_GAIN -> {
                            focusHeld = true
                            try { track?.setVolume(1.0f) } catch (_: Throwable) {}
                        }
                    }
                }
                .build()
            val res = am.requestAudioFocus(req)
            focusReq = req
            focusHeld = res == AudioManager.AUDIOFOCUS_REQUEST_GRANTED
            Log.i(TAG, "audio focus request: ${if (focusHeld) "granted" else "denied ($res), speaking anyway"}")
        } catch (e: Throwable) {
            Log.w(TAG, "audio focus request failed, speaking anyway", e)
        }
    }

    @Synchronized private fun abandonFocus() {
        val req = focusReq ?: return
        focusReq = null
        focusHeld = false
        try {
            val am = appCtx?.getSystemService(Context.AUDIO_SERVICE) as? AudioManager
            am?.abandonAudioFocusRequest(req)
            Log.i(TAG, "audio focus abandoned")
        } catch (_: Throwable) {}
    }

    private fun ensureTrack(rate: Int): AudioTrack {
        val cur = track
        if (cur != null && trackRate == rate && cur.state == AudioTrack.STATE_INITIALIZED) return cur
        if (cur != null) Log.w(TAG, "track: recreating (rate $trackRate->$rate, state=${cur.state})")
        try { cur?.release() } catch (_: Throwable) {}
        track = null
        trackRate = 0
        trackWrittenFrames = 0
        val min = AudioTrack.getMinBufferSize(rate, AudioFormat.CHANNEL_OUT_MONO, AudioFormat.ENCODING_PCM_16BIT)
        if (min <= 0) error("AudioTrack.getMinBufferSize вернул $min для rate=$rate")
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
            .setBufferSizeInBytes(maxOf(min, rate / 2))
            .setTransferMode(AudioTrack.MODE_STREAM)
            .build()
        if (t.state != AudioTrack.STATE_INITIALIZED) {
            val state = t.state
            try { t.release() } catch (_: Throwable) {}
            error("AudioTrack не инициализировался (state=$state, rate=$rate)")
        }
        track = t
        trackRate = rate
        Log.i(TAG, "track: created rate=$rate buffer=${maxOf(min, rate / 2)} bytes")
        return t
    }

    private fun play(p: Pcm): Boolean {
        if (p.gen != gen) return true
        val t = ensureTrack(p.rate)
        requestFocus()
        t.play()
        if (t.playState != AudioTrack.PLAYSTATE_PLAYING) Log.w(TAG, "play: playState=${t.playState} after play()")
        if (!speaking) { speaking = true; emit("tts_state", JSONObject().put("state", "speaking")); startBarge() }
        val step = p.rate / 14
        var i = 0
        var chunkSent = false
        while (i < p.samples.size) {
            if (p.gen != gen) return true
            val n = minOf(step, p.samples.size - i)
            var sum = 0.0
            for (k in i until i + n) { val v = p.samples[k].toDouble(); sum += v * v }
            val rms = sqrt(sum / n) / 32768.0
            outLevel = rms
            emit("tts_level", JSONObject().put("level", (rms * 4.0).coerceIn(0.0, 1.0)))
            val w = t.write(p.samples, i, n)
            if (w <= 0) {
                Log.e(TAG, "play: write returned $w at $i/${p.samples.size} (state=${t.state}, playState=${t.playState})")
                outLevel = 0.0
                emit("tts_level", JSONObject().put("level", 0.0))
                return i > 0
            }
            i += w
            trackWrittenFrames += w
            if (!chunkSent) { chunkSent = true; emit("tts_chunk", JSONObject().put("id", p.id)) }
        }
        val target = trackWrittenFrames
        var guardMs = 0
        val capMs = (p.samples.size * 1000L / p.rate).toInt() + 1500
        while (p.gen == gen && playQ.isEmpty() && t.playbackHeadPosition.toLong() < target && guardMs < capMs) {
            Thread.sleep(20); guardMs += 20
        }
        outLevel = 0.0
        emit("tts_level", JSONObject().put("level", 0.0))
        return true
    }

    private class Decoded(val samples: ShortArray, val rate: Int)

    private class ByteArrayDataSource(private val data: ByteArray) : MediaDataSource() {
        override fun readAt(position: Long, buffer: ByteArray, offset: Int, size: Int): Int {
            if (position >= data.size) return -1
            val n = minOf(size, data.size - position.toInt())
            System.arraycopy(data, position.toInt(), buffer, offset, n)
            return n
        }
        override fun getSize(): Long = data.size.toLong()
        override fun close() {}
    }

    private fun decodeMp3(mp3: ByteArray): Decoded {
        val extractor = MediaExtractor()
        var codec: MediaCodec? = null
        try {
            extractor.setDataSource(ByteArrayDataSource(mp3))
            var trackIndex = -1
            var format: MediaFormat? = null
            for (i in 0 until extractor.trackCount) {
                val f = extractor.getTrackFormat(i)
                if ((f.getString(MediaFormat.KEY_MIME) ?: "").startsWith("audio/")) {
                    trackIndex = i; format = f; break
                }
            }
            val fmt = format ?: error("в ответе Светланы нет аудиодорожки")
            extractor.selectTrack(trackIndex)
            val mime = fmt.getString(MediaFormat.KEY_MIME) ?: error("нет MIME аудиодорожки")
            codec = MediaCodec.createDecoderByType(mime)
            codec.configure(fmt, null, null, 0)
            codec.start()
            val out = ByteArrayOutputStream()
            val info = MediaCodec.BufferInfo()
            var inputDone = false
            var outputDone = false
            var rate = if (fmt.containsKey(MediaFormat.KEY_SAMPLE_RATE)) fmt.getInteger(MediaFormat.KEY_SAMPLE_RATE) else 24000
            var channels = if (fmt.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) fmt.getInteger(MediaFormat.KEY_CHANNEL_COUNT) else 1
            val deadline = System.currentTimeMillis() + 10_000
            while (!outputDone) {
                if (System.currentTimeMillis() > deadline) error("декодирование MP3 Светланы зависло")
                if (!inputDone) {
                    val inIdx = codec.dequeueInputBuffer(10_000)
                    if (inIdx >= 0) {
                        val buf = codec.getInputBuffer(inIdx) ?: error("нет входного буфера декодера")
                        val n = extractor.readSampleData(buf, 0)
                        if (n < 0) {
                            codec.queueInputBuffer(inIdx, 0, 0, 0, MediaCodec.BUFFER_FLAG_END_OF_STREAM)
                            inputDone = true
                        } else {
                            codec.queueInputBuffer(inIdx, 0, n, extractor.sampleTime, 0)
                            extractor.advance()
                        }
                    }
                }
                val outIdx = codec.dequeueOutputBuffer(info, 10_000)
                when {
                    outIdx == MediaCodec.INFO_OUTPUT_FORMAT_CHANGED -> {
                        val f = codec.outputFormat
                        if (f.containsKey(MediaFormat.KEY_SAMPLE_RATE)) rate = f.getInteger(MediaFormat.KEY_SAMPLE_RATE)
                        if (f.containsKey(MediaFormat.KEY_CHANNEL_COUNT)) channels = f.getInteger(MediaFormat.KEY_CHANNEL_COUNT)
                    }
                    outIdx >= 0 -> {
                        val buf = codec.getOutputBuffer(outIdx)
                        if (buf != null && info.size > 0) {
                            val chunk = ByteArray(info.size)
                            buf.position(info.offset)
                            buf.get(chunk)
                            out.write(chunk)
                        }
                        codec.releaseOutputBuffer(outIdx, false)
                        if (info.flags and MediaCodec.BUFFER_FLAG_END_OF_STREAM != 0) outputDone = true
                    }
                }
            }
            val raw = out.toByteArray()
            if (raw.size < 2) error("декодер вернул пустой звук")
            val shorts = ShortArray(raw.size / 2)
            ByteBuffer.wrap(raw).order(ByteOrder.LITTLE_ENDIAN).asShortBuffer().get(shorts)
            val mono = if (channels <= 1) shorts else ShortArray(shorts.size / channels) { i ->
                var sum = 0
                for (ch in 0 until channels) sum += shorts[i * channels + ch]
                (sum / channels).toShort()
            }
            if (mono.isEmpty() || rate <= 0) error("декодер вернул тишину (samples=${mono.size}, rate=$rate)")
            return Decoded(mono, rate)
        } finally {
            try { codec?.stop() } catch (_: Throwable) {}
            try { codec?.release() } catch (_: Throwable) {}
            try { extractor.release() } catch (_: Throwable) {}
        }
    }

    private val sysLock = Any()
    private var sysTts: TextToSpeech? = null
    @Volatile private var systemReady = false
    @Volatile private var systemAnnounced = false
    private var sysInitializing = false
    private var sysInitGen = 0
    private val sysInitCallbacks = mutableListOf<(Boolean, String?) -> Unit>()
    private val sysJobs = mutableMapOf<String, Job>()
    private val sysStarted = mutableSetOf<String>()
    @Volatile private var sysActive = 0
    private var sysLevelThread: Thread? = null

    private fun ensureSystemTts(cb: (Boolean, String?) -> Unit) {
        val c = appCtx
        if (c == null) { cb(false, "нет контекста приложения"); return }
        var myGen = 0
        synchronized(sysLock) {
            if (systemReady) { cb(true, null); return }
            sysInitCallbacks.add(cb)
            if (sysInitializing) return
            sysInitializing = true
            myGen = ++sysInitGen
        }
        Log.i(TAG, "system voice: initializing")
        Handler(Looper.getMainLooper()).post {
            var engine: TextToSpeech? = null
            engine = TextToSpeech(c) { initStatus ->
                val e = engine
                if (e == null || initStatus != TextToSpeech.SUCCESS) {
                    Log.e(TAG, "system voice: init failed (status=$initStatus)")
                    finishSystemInit(myGen, null, "системный TTS не инициализировался (status=$initStatus)")
                    try { e?.shutdown() } catch (_: Throwable) {}
                    return@TextToSpeech
                }
                val err = configureSystemVoice(e)
                if (err != null) {
                    Log.e(TAG, "system voice: $err")
                    finishSystemInit(myGen, null, err)
                    try { e.shutdown() } catch (_: Throwable) {}
                } else {
                    finishSystemInit(myGen, e, null)
                }
            }
            synchronized(sysLock) { if (sysInitGen == myGen && sysInitializing) sysTts = engine }
        }
        Handler(Looper.getMainLooper()).postDelayed({
            val claim = synchronized(sysLock) {
                if (!sysInitializing || sysInitGen != myGen) null
                else {
                    sysInitializing = false
                    systemReady = false
                    val stale = sysTts; sysTts = null
                    val callbacks = sysInitCallbacks.toList(); sysInitCallbacks.clear()
                    stale to callbacks
                }
            } ?: return@postDelayed
            Log.e(TAG, "system voice: init timed out")
            try { claim.first?.shutdown() } catch (_: Throwable) {}
            claim.second.forEach { try { it(false, "системный TTS не ответил за 8 секунд") } catch (_: Throwable) {} }
        }, 8000)
    }

    private fun finishSystemInit(myGen: Int, engine: TextToSpeech?, err: String?) {
        val callbacks: List<(Boolean, String?) -> Unit>
        synchronized(sysLock) {
            if (sysInitGen != myGen || !sysInitializing) return
            sysInitializing = false
            if (engine != null) { sysTts = engine; systemReady = true } else { sysTts = null; systemReady = false }
            callbacks = sysInitCallbacks.toList()
            sysInitCallbacks.clear()
        }
        Log.i(TAG, "system voice: init ${if (engine != null) "ready" else "failed: $err"}, ${callbacks.size} waiter(s)")
        callbacks.forEach { try { it(engine != null, err) } catch (_: Throwable) {} }
    }

    private fun configureSystemVoice(e: TextToSpeech): String? {
        e.setAudioAttributes(
            AudioAttributes.Builder()
                .setUsage(AudioAttributes.USAGE_MEDIA)
                .setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
        )
        var langRes = e.setLanguage(Locale("ru", "RU"))
        if (langRes == TextToSpeech.LANG_MISSING_DATA || langRes == TextToSpeech.LANG_NOT_SUPPORTED) {
            langRes = e.setLanguage(Locale("ru"))
        }
        if (langRes == TextToSpeech.LANG_MISSING_DATA || langRes == TextToSpeech.LANG_NOT_SUPPORTED) {
            return "в системном TTS нет русского голоса (нужно установить голосовые данные)"
        }
        val maleMarkers = listOf("male", "dmitri", "dmitry", "pavel", "yuri", "boris", "ivan", "mikhail", "nikolai", "vladimir", "sergey", "andrey", "alexander", "oleg", "igor", "anton", "maxim", "x-rub", "x-rud", "x-ruf")
        val femaleMarkers = listOf("female", "elena", "irina", "anna", "maria", "ekaterina", "olga", "tatiana", "natalia", "svetlana", "milena", "katya", "oksana", "yulia", "daria", "x-rua", "x-ruc", "x-rue")
        fun score(v: Voice): Int {
            val n = v.name.lowercase()
            var s = 0
            if (femaleMarkers.any { it in n }) s += 10
            else if (maleMarkers.any { it in n }) s -= 10
            if (!v.isNetworkConnectionRequired) s += 3
            s += v.quality / 100
            return s
        }
        try {
            val ruVoices = e.voices?.filter { it.locale?.language == "ru" } ?: emptyList()
            val best = ruVoices.maxByOrNull { score(it) }
            systemFemale = best != null && femaleMarkers.any { it in best.name.lowercase() }
            if (best != null && systemFemale) {
                val res = e.setVoice(best)
                Log.i(TAG, "system voice: picked '${best.name}' (score=${score(best)}, of ${ruVoices.size} ru voices, setVoice=$res)")
            } else {
                e.setPitch(1.22f)
                Log.w(TAG, "system voice: no confidently female ru voice, default voice with raised pitch")
            }
        } catch (ex: Throwable) {
            Log.w(TAG, "system voice: voice selection failed, using default", ex)
        }
        e.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(utteranceId: String?) {
                val job = synchronized(sysLock) {
                    val j = sysJobs[utteranceId]
                    if (j != null && utteranceId != null) sysStarted.add(utteranceId)
                    j
                } ?: return
                if (job.gen != gen) return
                sysActive++
                requestFocus()
                if (!speaking) { speaking = true; emit("tts_state", JSONObject().put("state", "speaking")); startBarge() }
                emit("tts_chunk", JSONObject().put("id", job.id))
                startSystemLevelTicker()
                Log.i(TAG, "system voice: speaking id=${job.id}")
            }
            override fun onDone(utteranceId: String?) = systemUtteranceFinished(utteranceId, null)
            @Deprecated("Deprecated in Java")
            override fun onError(utteranceId: String?) = systemUtteranceFinished(utteranceId, "ошибка системного TTS")
            override fun onError(utteranceId: String?, errorCode: Int) =
                systemUtteranceFinished(utteranceId, "ошибка системного TTS (код $errorCode)")
        })
        return null
    }

    private fun systemUtteranceFinished(utteranceId: String?, err: String?) {
        val claimed = synchronized(sysLock) {
            val j = sysJobs.remove(utteranceId)
            val wasStarted = utteranceId != null && sysStarted.remove(utteranceId)
            if (j == null) null else j to wasStarted
        } ?: return
        val (job, wasStarted) = claimed
        if (wasStarted && sysActive > 0) sysActive--
        if (err != null) Log.e(TAG, "system voice: id=${job.id} $err")
        if (sysActive == 0) {
            outLevel = 0.0
            emit("tts_level", JSONObject().put("level", 0.0))
        }
        finish(job.counter)
    }

    private fun startSystemLevelTicker() {
        synchronized(sysLock) {
            if (sysLevelThread?.isAlive == true) return
            sysLevelThread = Thread({
                val t0 = System.currentTimeMillis()
                while (sysActive > 0) {
                    outLevel = 0.12
                    val lvl = 0.3 + 0.35 * abs(sin((System.currentTimeMillis() - t0) / 140.0))
                    emit("tts_level", JSONObject().put("level", lvl))
                    try { Thread.sleep(70) } catch (_: InterruptedException) { break }
                }
                outLevel = 0.0
            }, "tts-sys-level").apply { isDaemon = true }
            sysLevelThread?.start()
        }
    }

    private fun fallbackSpeak(job: Job) {
        if (job.gen != gen) { finish(job.counter); return }
        if (selected != "system" && synchronized(sysLock) { sysJobs.isEmpty() }) {
            try {
                val pcm = decodeMp3(EdgeTts.synthesize(job.text, job.speed))
                if (job.gen != gen) { finish(job.counter); return }
                status("ready", -1, "Ирина ещё не готова, временно говорит Светлана", "edge")
                announcedEngine = "edge"
                playQ.put(Pcm(job.gen, job.id, job.text, job.speed, pcm.samples, pcm.rate, job.counter, fromEdge = true))
                return
            } catch (e: Throwable) {
                Log.w(TAG, "fallback: Edge unavailable too: ${e.message ?: e}")
            }
        }
        ensureSystemTts { ok, err ->
            if (!ok) {
                Log.e(TAG, "fallback: system voice unavailable for id=${job.id}: $err")
                status("error", -1, "Не удалось озвучить: $err", "system")
                finish(job.counter)
                return@ensureSystemTts
            }
            if (job.gen != gen) { finish(job.counter); return@ensureSystemTts }
            if (selected != "system" && !systemFemale) {
                status("error", -1, "Женский голос ещё не готов. Ответ виден на экране.", "piper")
                finish(job.counter)
                return@ensureSystemTts
            }
            if (!systemAnnounced) statusReadySystem("Работает системный голос")
            enqueueSystem(job)
        }
    }

    private fun enqueueSystem(job: Job) {
        val uid = "ocm-${job.gen}-${job.id}"
        synchronized(sysLock) {
            val e = sysTts
            if (e == null || !systemReady) {
                Log.e(TAG, "fallback: engine vanished before enqueue id=${job.id}")
                finish(job.counter)
                return
            }
            sysJobs[uid] = job
            try {
                e.setSpeechRate(job.speed)
                val params = Bundle().apply { putFloat(TextToSpeech.Engine.KEY_PARAM_VOLUME, 1.0f) }
                val res = e.speak(job.text, TextToSpeech.QUEUE_ADD, params, uid)
                Log.i(TAG, "fallback: queued id=${job.id} chars=${job.text.length} speed=${job.speed} result=$res")
                if (res == TextToSpeech.ERROR) {
                    sysJobs.remove(uid)
                    status("error", -1, "Системный голос отклонил текст", "system")
                    finish(job.counter)
                }
            } catch (ex: Throwable) {
                Log.e(TAG, "fallback: speak id=${job.id} threw", ex)
                sysJobs.remove(uid)
                finish(job.counter)
            }
        }
    }

    @Volatile private var bargeOn = false
    @Volatile private var bargeGen = 0

    @Synchronized private fun startBarge() {
        val c = appCtx ?: return
        if (bargeOn) return
        if (c.checkSelfPermission(Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) return
        bargeOn = true
        val myGen = ++bargeGen
        Thread({
            var rec: AudioRecord? = null
            var aec: AcousticEchoCanceler? = null
            var ns: NoiseSuppressor? = null
            try {
                val rate = 16000
                val min = AudioRecord.getMinBufferSize(rate, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
                rec = AudioRecord(
                    MediaRecorder.AudioSource.VOICE_COMMUNICATION, rate,
                    AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT, maxOf(min, rate)
                )
                if (rec.state != AudioRecord.STATE_INITIALIZED) {
                    Log.w(TAG, "barge: AudioRecord not initialized (state=${rec.state}), barge-in off")
                    return@Thread
                }
                if (AcousticEchoCanceler.isAvailable()) aec = AcousticEchoCanceler.create(rec.audioSessionId)?.also { it.enabled = true }
                if (NoiseSuppressor.isAvailable()) ns = NoiseSuppressor.create(rec.audioSessionId)?.also { it.enabled = true }
                rec.startRecording()
                val buf = ShortArray(rate / 20)
                val t0 = System.currentTimeMillis()
                var base = 0.0
                var hot = 0
                while (bargeOn && bargeGen == myGen) {
                    val n = rec.read(buf, 0, buf.size)
                    if (n <= 0) break
                    var sum = 0.0
                    for (k in 0 until n) { val v = buf[k].toDouble(); sum += v * v }
                    val lvl = sqrt(sum / n) / 32768.0
                    if (System.currentTimeMillis() - t0 < 900) { base = maxOf(base, lvl); continue }
                    base += (lvl - base) * 0.02
                    val thr = maxOf(0.09, base * 3.0 + 0.04, outLevel * 0.9)
                    if (lvl > thr) hot++ else hot = maxOf(0, hot - 1)
                    if (hot >= 10) {
                        Log.i(TAG, "barge: user interrupted (lvl=$lvl thr=$thr base=$base out=$outLevel)")
                        bargeOn = false
                        stop()
                        emit("tts_barge", JSONObject())
                        break
                    }
                }
            } catch (e: Throwable) {
                Log.w(TAG, "barge: detector failed", e)
            } finally {
                try { aec?.release() } catch (_: Throwable) {}
                try { ns?.release() } catch (_: Throwable) {}
                try { rec?.stop() } catch (_: Throwable) {}
                try { rec?.release() } catch (_: Throwable) {}
                if (bargeGen == myGen) bargeOn = false
            }
        }, "tts-barge").apply { isDaemon = true }.start()
    }

    @Synchronized private fun stopBarge() { bargeOn = false; bargeGen++ }

    fun speak(c: Context, text: String, speed: Double): Int {
        appCtx = c.applicationContext
        val t = text.trim()
        if (t.isEmpty()) return -1
        val id = ids.incrementAndGet()
        val cnt = counter
        cnt.incrementAndGet()
        val job = Job(gen, id, t, speed.toFloat().coerceIn(0.6f, 1.8f), cnt)
        startThreads()
        genQ.put(job)
        return id
    }

    fun stop() {
        gen++
        EdgeTts.cancel()
        counter = AtomicInteger(0)
        genQ.clear()
        playQ.clear()
        stopBarge()
        val sysPending: List<Job>
        synchronized(sysLock) {
            sysPending = sysJobs.values.toList()
            sysJobs.clear()
            sysStarted.clear()
        }
        sysActive = 0
        try { sysTts?.stop() } catch (_: Throwable) {}
        sysPending.forEach { it.counter.decrementAndGet() }
        try { track?.pause(); track?.flush(); track?.release() } catch (_: Throwable) {}
        track = null
        trackRate = 0
        trackWrittenFrames = 0
        abandonFocus()
        speaking = false
        outLevel = 0.0
        emit("tts_level", JSONObject().put("level", 0.0))
        emit("tts_state", JSONObject().put("state", "idle"))
    }

    fun delete(c: Context) {
        stop()
        val engine = tts
        tts = null
        piperUnavailable = false
        systemAnnounced = false
        announcedEngine = null
        try { engine?.release() } catch (_: Throwable) {}
        root(c).deleteRecursively()
        Log.i(TAG, "delete: Piper voice removed (Светлана/system remain as fallback)")
    }
}
