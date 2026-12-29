package app.opencodemob

import java.io.ByteArrayOutputStream
import java.io.File
import java.io.IOException
import java.io.InputStream
import java.io.OutputStream
import java.security.MessageDigest
import java.util.Base64

/**
 * Переписывает JSON потоком и выносит крупные вложения (строки data:...;base64) в файлы, подставляя
 * вместо них короткую ссылку. История чата с фото весит десятки и сотни мегабайт: целиком в памяти
 * она не помещается, поэтому здесь расход памяти не зависит от размера ответа.
 */
object SlimJson {
    private const val INLINE_LIMIT = 192 * 1024      // символов base64, меньшее остаётся на месте
    private val PREFIX = "data:".toByteArray()

    /** Читает байты из своего буфера и умеет вернуть один назад. */
    private class Reader(private val src: InputStream) {
        private val buf = ByteArray(1 shl 16)
        private var pos = 0
        private var len = 0
        private var back = -1
        fun read(): Int {
            if (back >= 0) { val b = back; back = -1; return b }
            while (pos >= len) {
                len = src.read(buf)
                pos = 0
                if (len < 0) { len = 0; return -1 }
            }
            return buf[pos++].toInt() and 0xff
        }
        fun unread(b: Int) { back = b }
        /** Отдаёт из буфера сразу весь кусок base64, чтобы не гонять мегабайты по байту. */
        fun run(out: OutputStream): Int {
            if (back >= 0) return 0
            var i = pos
            while (i < len && isBase64(buf[i].toInt())) i++
            val n = i - pos
            out.write(buf, pos, n)
            pos = i
            return n
        }
    }

    fun copy(input: InputStream, out: OutputStream, blobs: File, base: String, limit: Int = INLINE_LIMIT) {
        val r = Reader(input)
        while (true) {
            val b = r.read()
            if (b < 0) break
            out.write(b)
            if (b == '"'.code) string(r, out, blobs, base, limit)
        }
    }

    /** Остаток обычной строки вместе с закрывающей кавычкой. */
    private fun rest(r: Reader, out: OutputStream) {
        while (true) {
            val b = r.read()
            if (b < 0) return
            out.write(b)
            if (b == '"'.code) return
            if (b == '\\'.code) { val n = r.read(); if (n < 0) return; out.write(n) }
        }
    }

    private fun string(r: Reader, out: OutputStream, blobs: File, base: String, limit: Int) {
        // начало строки придерживаем: если это вложение, вся строка заменится ссылкой
        val head = ByteArrayOutputStream()
        for (expected in PREFIX) {
            val b = r.read()
            if (b != expected.toInt()) { if (b >= 0) r.unread(b); out.write(head.toByteArray()); rest(r, out); return }
            head.write(b)
        }
        // дальше "image/png;base64," — не длиннее сотни с небольшим символов
        while (true) {
            val b = r.read()
            if (b < 0 || b == '"'.code || head.size() > 120) { if (b >= 0) r.unread(b); out.write(head.toByteArray()); rest(r, out); return }
            if (b == '\\'.code) {
                val n = r.read()
                if (n == '/'.code) { head.write(b); head.write(n); continue }
                head.write(b); if (n >= 0) head.write(n)
                out.write(head.toByteArray()); rest(r, out); return
            }
            head.write(b)
            if (b == ','.code) break
        }
        val header = head.toString("UTF-8").substring(PREFIX.size).replace("\\/", "/")
        if (!header.endsWith(";base64,")) { out.write(head.toByteArray()); rest(r, out); return }
        payload(r, out, blobs, base, limit, head.toByteArray(), header.substringBefore(';'))
    }

    private fun isBase64(b: Int) =
        (b >= 'A'.code && b <= 'Z'.code) || (b >= 'a'.code && b <= 'z'.code) ||
            (b >= '0'.code && b <= '9'.code) || b == '+'.code || b == '/'.code || b == '='.code

    private fun payload(r: Reader, out: OutputStream, blobs: File, base: String, limit: Int, head: ByteArray, mime: String) {
        val mem = ByteArrayOutputStream()
        var raw: File? = null
        var spill: OutputStream? = null
        var count = 0
        fun put(b: Int) {
            val s = spill
            if (s != null) s.write(b) else mem.write(b)
            count++
            if (spill == null && count > limit) {
                blobs.mkdirs()
                val f = File.createTempFile("raw", ".tmp", blobs)
                raw = f
                val o = f.outputStream().buffered()
                mem.writeTo(o)
                mem.reset()
                spill = o
            }
        }
        // Всё накопленное вернуть в ответ как было: это оказалась не картинка, а обычный текст.
        fun giveBack() {
            out.write(head)
            val f = raw
            if (f == null) mem.writeTo(out) else { spill?.close(); f.inputStream().use { it.copyTo(out) }; f.delete() }
        }
        try {
            while (true) {
                val b = r.read()
                if (b == '"'.code) break
                if (b == '\\'.code) {
                    val n = r.read()
                    if (n == '/'.code) { put(b); put(n); continue }
                    giveBack(); out.write(b); if (n >= 0) out.write(n); rest(r, out); return
                }
                if (b < 0 || !isBase64(b)) { if (b >= 0) r.unread(b); giveBack(); rest(r, out); return }
                put(b)
                spill?.let { count += r.run(it) }
            }
            val f = raw
            if (f == null) { out.write(head); mem.writeTo(out); out.write('"'.code); return }
            spill?.close()
            val name = store(f, blobs, mime)
            if (name != null) out.write((base + name).toByteArray()) else giveBack()
            out.write('"'.code)
        } finally {
            try { spill?.close() } catch (_: IOException) {}
            raw?.delete()
        }
    }

    private fun extension(mime: String) = when (mime.lowercase()) {
        "image/png" -> "png"
        "image/jpeg", "image/jpg" -> "jpg"
        "image/webp" -> "webp"
        "image/gif" -> "gif"
        "image/svg+xml" -> "svg"
        "application/pdf" -> "pdf"
        "video/mp4" -> "mp4"
        "audio/mpeg" -> "mp3"
        "audio/wav" -> "wav"
        "text/plain" -> "txt"
        else -> "bin"
    }

    /** Декодирует в файл с именем по содержимому: повторный опрос той же истории ничего не плодит. */
    private fun store(raw: File, blobs: File, mime: String): String? {
        val sha = MessageDigest.getInstance("SHA-1")
        val tmp = File.createTempFile("blob", ".tmp", blobs)
        try {
            val dec = Base64.getDecoder()
            val chunk = ByteArray(1 shl 16)
            val quads = ByteArray((1 shl 16) + 4)
            var have = 0
            raw.inputStream().use { src ->
                tmp.outputStream().use { o ->
                    fun decode(n: Int) {
                        val bytes = dec.decode(quads.copyOfRange(0, n))
                        sha.update(bytes)
                        o.write(bytes)
                    }
                    while (true) {
                        val n = src.read(chunk)
                        if (n < 0) break
                        // косые черты из "\/" декодеру не нужны
                        for (i in 0 until n) if (chunk[i] != '\\'.code.toByte()) quads[have++] = chunk[i]
                        val whole = have / 4 * 4
                        if (whole > 0) { decode(whole); System.arraycopy(quads, whole, quads, 0, have - whole); have -= whole }
                    }
                    if (have > 0) decode(have)
                }
            }
            val name = sha.digest().joinToString("") { "%02x".format(it) } + "." + extension(mime)
            val dest = File(blobs, name)
            if (!dest.exists() && !tmp.renameTo(dest)) throw IOException("blob rename failed")
            dest.setLastModified(System.currentTimeMillis())
            return name
        } catch (_: IllegalArgumentException) {
            return null      // похоже на base64, но им не является: строку оставляем как есть
        } finally {
            tmp.delete()
        }
    }
}
