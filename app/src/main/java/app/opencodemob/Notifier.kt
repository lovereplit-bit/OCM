package app.opencodemob

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.media.AudioAttributes
import android.media.AudioFormat
import android.media.AudioTrack
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import kotlin.math.PI
import kotlin.math.exp
import kotlin.math.sin

object Notifier {
    const val DONE = "done"
    const val ACTION = "action"
    const val QUOTA = "quota"

    @Volatile var voiceChatActive = false
        private set

    fun setVoiceChatActive(c: Context, active: Boolean) {
        voiceChatActive = active
        Log.i("OCM-NOTIFY", "voiceChatActive=$active")
        if (active) {
            try {
                val nm = NotificationManagerCompat.from(c)
                listOf(DONE, ACTION, QUOTA).forEach { nm.cancel(eventId(it)) }
            } catch (_: Exception) {}
        }
    }

    private fun eventId(kind: String) = 10 + kind.hashCode() % 1000

    fun ensureChannels(c: Context) {
        val nm = c.getSystemService(NotificationManager::class.java)
        nm.createNotificationChannel(NotificationChannel("runtime", "Фоновая служба", NotificationManager.IMPORTANCE_LOW))
        listOf(DONE to "Задача завершена", ACTION to "Требуется действие", QUOTA to "Квота исчерпана").forEach { (id, name) ->
            nm.createNotificationChannel(NotificationChannel(id, name, NotificationManager.IMPORTANCE_HIGH).apply { setSound(null, null) })
        }
    }

    private fun open(c: Context) = PendingIntent.getActivity(
        c, 0, Intent(c, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
    )

    fun runtime(c: Context, text: String): Notification =
        NotificationCompat.Builder(c, "runtime")
            .setSmallIcon(R.drawable.ic_stat_liry)
            .setContentTitle("Liry Code")
            .setContentText(text)
            .setOngoing(true)
            .setContentIntent(open(c))
            .build()

    fun updateRuntime(c: Context, text: String) {
        try { NotificationManagerCompat.from(c).notify(1, runtime(c, text)) } catch (_: SecurityException) {}
    }

    fun event(c: Context, kind: String, title: String, text: String) {
        if (voiceChatActive) { Log.i("OCM-NOTIFY", "dropped $kind event: voice chat active"); return }
        if (!Prefs.flag(c, "snd_$kind")) return
        beep(kind)
        val n = NotificationCompat.Builder(c, kind)
            .setSmallIcon(R.drawable.ic_stat_liry)
            .setContentTitle(title)
            .setContentText(text)
            .setAutoCancel(true)
            .setContentIntent(open(c))
            .build()
        try { NotificationManagerCompat.from(c).notify(eventId(kind), n) } catch (_: SecurityException) {}
    }

    fun beep(kind: String) {
        if (voiceChatActive) { Log.i("OCM-NOTIFY", "dropped $kind beep: voice chat active"); return }
        Thread {
            try {
                playChime(kind)
            } catch (_: Exception) {}
        }.start()
    }

    private fun playChime(kind: String) {
        val sampleRate = 44100

        data class Tone(val freq: Double, val durationMs: Int, val gapMs: Int = 0)

        val tones = when (kind) {
            DONE -> listOf(
                Tone(659.25, 260, 0),
                Tone(880.00, 520, 0)
            )
            ACTION -> listOf(
                Tone(784.00, 110, 30),
                Tone(1046.50, 280, 0)
            )
            QUOTA -> listOf(
                Tone(587.33, 150, 30),
                Tone(493.88, 320, 0)
            )
            else -> listOf(
                Tone(523.25, 180, 0)
            )
        }

        val totalMs = tones.sumOf { it.durationMs + it.gapMs }
        val totalSamples = (sampleRate * totalMs) / 1000
        val pcm = ShortArray(totalSamples)

        var offset = 0
        for (tone in tones) {
            val noteSamples = (sampleRate * tone.durationMs) / 1000
            val attackSamples = (sampleRate * 0.028).toInt()
            val decayRate = 4.2 / noteSamples

            for (i in 0 until noteSamples) {
                val t = i.toDouble() / sampleRate
                val wave = sin(2.0 * PI * tone.freq * t) +
                        0.16 * sin(4.0 * PI * tone.freq * t)

                val env = if (i < attackSamples) {
                    i.toDouble() / attackSamples
                } else {
                    exp(-(i - attackSamples) * decayRate)
                }

                val sample = (wave * env * 3800.0).coerceIn(-32767.0, 32767.0).toInt().toShort()
                if (offset + i < pcm.size) {
                    pcm[offset + i] = sample
                }
            }
            offset += noteSamples + (sampleRate * tone.gapMs) / 1000
        }

        val track = AudioTrack.Builder()
            .setAudioAttributes(
                AudioAttributes.Builder()
                    .setUsage(AudioAttributes.USAGE_NOTIFICATION)
                    .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
                    .build()
            )
            .setAudioFormat(
                AudioFormat.Builder()
                    .setEncoding(AudioFormat.ENCODING_PCM_16BIT)
                    .setSampleRate(sampleRate)
                    .setChannelMask(AudioFormat.CHANNEL_OUT_MONO)
                    .build()
            )
            .setBufferSizeInBytes(pcm.size * 2)
            .setTransferMode(AudioTrack.MODE_STATIC)
            .build()

        track.write(pcm, 0, pcm.size)
        track.play()
        Thread.sleep(totalMs.toLong() + 50L)
        track.stop()
        track.release()
    }
}
