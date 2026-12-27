package app.opencodemob

import android.content.Context
import android.system.Os
import android.util.Base64
import org.apache.commons.compress.archivers.tar.TarArchiveEntry
import org.apache.commons.compress.archivers.tar.TarArchiveInputStream
import org.apache.commons.compress.compressors.xz.XZCompressorInputStream
import java.io.BufferedInputStream
import java.io.File
import java.io.FileOutputStream
import java.io.FilterInputStream
import java.io.IOException
import java.io.InputStream
import java.net.HttpURLConnection
import java.net.ServerSocket
import java.net.URL
import java.nio.file.FileVisitResult
import java.nio.file.Files
import java.nio.file.Path
import java.nio.file.SimpleFileVisitor
import java.nio.file.attribute.BasicFileAttributes
import java.security.SecureRandom

object Prefs {
    private fun sp(c: Context) = c.getSharedPreferences("oc", Context.MODE_PRIVATE)
    fun get(c: Context, k: String, d: String = ""): String = sp(c).getString(k, d) ?: d
    fun put(c: Context, k: String, v: String) = sp(c).edit().putString(k, v).apply()
    fun flag(c: Context, k: String, d: Boolean = true): Boolean = sp(c).getBoolean(k, d)
    fun putFlag(c: Context, k: String, v: Boolean) = sp(c).edit().putBoolean(k, v).apply()
}

/** Shared between the service (writer) and the activity (reader). */
object ServerState {
    @Volatile var port = 0
    @Volatile var password = ""
    @Volatile var ready = false
    @Volatile var error: String? = null
}

object Runtime {
    fun rootfs(c: Context) = File(c.filesDir, "rootfs")

    /** Every Google account gets its own HOME: sessions, auth.json, config. Nothing is shared. */
    fun home(c: Context, uid: String): File = File(c.filesDir, "users/$uid/home").apply { mkdirs() }

    /** Maps a path as the agent sees it (inside proot) to the real file on the phone. */
    fun hostPath(c: Context, uid: String, guest: String): File {
        val g = File("/", guest).normalize().path
        return when {
            g == "/root" || g.startsWith("/root/") -> File(home(c, uid), g.removePrefix("/root").removePrefix("/"))
            g == "/sdcard" || g.startsWith("/sdcard/") -> File("/storage/emulated/0", g.removePrefix("/sdcard").removePrefix("/"))
            g == "/storage/emulated/0" || g.startsWith("/storage/emulated/0/") -> File(g)
            else -> File(rootfs(c), g.removePrefix("/"))
        }
    }

    fun ls(c: Context, uid: String, guest: String): org.json.JSONObject {
        val l = hostPath(c, uid, guest).listFiles()
            ?: return org.json.JSONObject().put("ok", false).put("err", "Cannot read $guest")
        val arr = org.json.JSONArray()
        l.sortedWith(compareBy({ !it.isDirectory }, { it.name.lowercase() })).forEach {
            arr.put(org.json.JSONObject().put("name", it.name).put("dir", it.isDirectory).put("size", it.length()))
        }
        return org.json.JSONObject().put("ok", true).put("path", guest).put("items", arr)
    }

    fun fs(c: Context, uid: String, op: String, guest: String, arg: String): org.json.JSONObject {
        val r = org.json.JSONObject()
        return try {
            val f = hostPath(c, uid, guest)
            when (op) {
                "mkdir" -> check(f.mkdirs() || f.isDirectory) { "Cannot create folder" }
                "create" -> { f.parentFile?.mkdirs(); check(f.createNewFile() || f.exists()) { "Cannot create file" } }
                "rename" -> {
                    val dst = if (arg.startsWith("/")) hostPath(c, uid, arg) else File(f.parentFile, arg)
                    // rename() молча затирает существующий файл — не даём
                    check(!dst.exists() || dst.canonicalPath.equals(f.canonicalPath, ignoreCase = true)) { "Такое имя уже занято" }
                    check(f.renameTo(dst)) { "Cannot rename" }
                }
                "delete" -> rmrf(f)
                else -> error("Unknown operation")
            }
            r.put("ok", true)
        } catch (e: Exception) { r.put("ok", false).put("err", e.message ?: e.toString()) }
    }

    fun isInstalled(c: Context): Boolean {
        val stamp = File(rootfs(c), ".stamp")
        return stamp.exists() && stamp.readText().trim() == assetId(c)
    }

    private fun assetId(c: Context): String =
        c.assets.open("rootfs.id").bufferedReader().use { it.readText().trim() }

    /** Human-readable error for install failures (disk full, permissions, tar entry). */
    private fun friendly(e: Exception, prefix: String): String {
        val m = e.message ?: e.toString()
        return when {
            m.contains("ENOSPC") || m.contains("No space left", true) ->
                "На телефоне закончилось свободное место. Освободите минимум 2 ГБ и нажмите «Повторить»."
            m.contains("EACCES") || m.contains("Permission denied", true) ->
                "$prefix: нет доступа к файлам. Нажмите «Сбросить и установить заново»."
            else -> "$prefix: $m"
        }
    }

    /** Deletes rootfs.broken-* dirs left aside by previous installs (best effort, background). */
    fun cleanupBroken(c: Context) {
        c.filesDir.listFiles()?.filter { f -> f.name.startsWith("rootfs.broken") }?.forEach {
            kotlin.concurrent.thread(isDaemon = true) { try { rmrf(it) } catch (_: Exception) {} }
        }
    }

    // ---------- install (xz -> rootfs), progress 0..100 ----------

    private class Counting(inp: InputStream) : FilterInputStream(inp) {
        var n = 0L
        override fun read(): Int = super.read().also { if (it >= 0) n++ }
        override fun read(b: ByteArray, o: Int, l: Int): Int = super.read(b, o, l).also { if (it > 0) n += it }
    }

    fun install(c: Context, progress: (Int) -> Unit) {
        val id = assetId(c)
        val tmp = File(c.filesDir, "rootfs.new")
        cleanupBroken(c)
        rmrf(tmp); tmp.mkdirs()
        val total = c.assets.openFd("rootfs.tar.xz").use { it.length }.coerceAtLeast(1)
        val cnt = Counting(c.assets.open("rootfs.tar.xz"))
        var last = -1
        TarArchiveInputStream(XZCompressorInputStream(BufferedInputStream(cnt, 1 shl 16))).use { tar ->
            var e = tar.nextEntry
            while (e != null) {
                try { extract(tmp, tar, e as TarArchiveEntry) }
                catch (ex: Exception) { throw IOException(friendly(ex, "Не удалось распаковать элемент «${e.name}»")) }
                val pct = (cnt.n * 100 / total).toInt().coerceIn(0, 99)
                if (pct != last) { last = pct; progress(pct) }
                e = tar.nextEntry
            }
        }
        try {
            File(tmp, "etc/resolv.conf").apply { quietDelete(this); writeText("nameserver 1.1.1.1\nnameserver 8.8.8.8\n") }
            File(tmp, "etc/hosts").apply { quietDelete(this); writeText("127.0.0.1 localhost\n::1 localhost\n") }
            File(tmp, "tmp").apply { mkdirs(); Os.chmod(path, 0x3FF) } // 1777
            File(tmp, "root").mkdirs()
            File(tmp, ".stamp").writeText(id)
        } catch (ex: Exception) { throw IOException(friendly(ex, "Не удалось подготовить окружение")) }
        // Replace the old rootfs. Its leftover files (from any previous version) can be
        // undeletable (read-only/locked), so: best-effort delete -> rename aside -> swap in.
        val old = rootfs(c)
        try { rmrf(old) } catch (_: Exception) {}
        if (old.exists()) {
            val aside = File(c.filesDir, "rootfs.broken-" + System.currentTimeMillis())
            if (!old.renameTo(aside))
                throw IOException("Не удалось заменить старое Linux-окружение. Нажмите «Сбросить и установить заново», а если не поможет — очистите данные OpenCode в настройках Android.")
            kotlin.concurrent.thread(isDaemon = true) { try { rmrf(aside) } catch (_: Exception) {} }
        }
        if (!tmp.renameTo(rootfs(c))) throw IOException("Не удалось переместить Linux-окружение")
        progress(100)
    }

    private fun extract(root: File, tar: TarArchiveInputStream, e: TarArchiveEntry) {
        val name = e.name.removePrefix("./").trimEnd('/')
        if (name.isEmpty() || name.split('/').any { it == ".." }) return
        val f = File(root, name)
        when {
            e.isDirectory -> { f.mkdirs(); Os.chmod(f.path, (e.mode and 0x1FF) or 0x1C0) }
            e.isSymbolicLink -> { f.parentFile?.mkdirs(); quietDelete(f); Os.symlink(e.linkName, f.path) }
            e.isLink -> {
                f.parentFile?.mkdirs(); quietDelete(f)
                val target = File(root, e.linkName.removePrefix("./"))
                try { Os.link(target.path, f.path) } catch (_: Exception) { target.copyTo(f, true) }
            }
            e.isFile -> {
                f.parentFile?.mkdirs(); quietDelete(f)
                FileOutputStream(f).use { tar.copyTo(it) }
                Os.chmod(f.path, (e.mode and 0x1FF) or 0x180)
            }
            else -> Unit // devices/fifos are provided by proot binds
        }
    }

    private fun quietDelete(f: File) { try { Files.deleteIfExists(f.toPath()) } catch (_: Exception) {} }

    fun rmrf(f: File) {
        val p = f.toPath()
        if (!Files.exists(p, java.nio.file.LinkOption.NOFOLLOW_LINKS)) return
        Files.walkFileTree(p, object : SimpleFileVisitor<Path>() {
            private fun writable(x: Path) {
                if (Files.isSymbolicLink(x)) return // deleting a symlink needs no perms on the target
                try {
                    Files.setPosixFilePermissions(x, java.nio.file.attribute.PosixFilePermissions.fromString("rwxrwxrwx"))
                } catch (_: Exception) {}
            }
            override fun preVisitDirectory(dir: Path, attrs: BasicFileAttributes): FileVisitResult {
                writable(dir); return FileVisitResult.CONTINUE
            }
            override fun visitFile(file: Path, attrs: BasicFileAttributes): FileVisitResult {
                try {
                    try { Files.delete(file) }
                    catch (_: Exception) { writable(file); Files.delete(file) }
                } catch (_: Exception) { /* keep going; install() renames the dir aside */ }
                return FileVisitResult.CONTINUE
            }
            override fun visitFileFailed(file: Path, e: IOException): FileVisitResult {
                try { file.toFile().delete() } catch (_: Exception) {}
                return FileVisitResult.CONTINUE
            }
            override fun postVisitDirectory(dir: Path, e: IOException?): FileVisitResult {
                try { Files.delete(dir) } catch (_: Exception) {}
                return FileVisitResult.CONTINUE
            }
        })
    }

    // ---------- per-install port + password (never shared between users or phones) ----------

    /** Random port chosen once per install and kept, so the WebView origin (localStorage, IndexedDB) stays stable. */
    fun stablePort(c: Context): Int {
        val saved = Prefs.get(c, "port").toIntOrNull()
        if (saved != null) {
            try { ServerSocket(saved, 0, java.net.InetAddress.getByName("127.0.0.1")).close(); return saved } catch (_: Exception) {}
        }
        val p = ServerSocket(0, 0, java.net.InetAddress.getByName("127.0.0.1")).use { it.localPort }
        Prefs.put(c, "port", p.toString())
        return p
    }

    fun stablePassword(c: Context): String {
        var pw = Prefs.get(c, "pw")
        if (pw.isEmpty()) {
            pw = ByteArray(24).also { SecureRandom().nextBytes(it) }.joinToString("") { "%02x".format(it) }
            Prefs.put(c, "pw", pw)
        }
        return pw
    }

    fun basic(pw: String) = "Basic " + Base64.encodeToString("opencode:$pw".toByteArray(), Base64.NO_WRAP)

    // ---------- launch: proot -> opencode serve (1.x) ----------

    /** Common proot invocation (same binds as the server) for a one-shot command like `opencode console login`. */
    private fun prootBase(c: Context, uid: String): MutableList<String> {
        val lib = c.applicationInfo.nativeLibraryDir
        val home = home(c, uid)
        val a = mutableListOf(
            "$lib/libproot.so", "--kill-on-exit", "--link2symlink", "--sysvipc", "-0",
            "-r", rootfs(c).path, "-w", "/root",
            "-b", "/dev", "-b", "/proc", "-b", "/sys",
            "-b", "/dev/urandom:/dev/random",
            "-b", "/proc/self/fd:/dev/fd",
            "-b", "/proc/self/fd/0:/dev/stdin",
            "-b", "/proc/self/fd/1:/dev/stdout",
            "-b", "/proc/self/fd/2:/dev/stderr",
            "-b", "${home.path}:/root",
        )
        if (File("/storage/emulated/0").exists()) {
            a += listOf("-b", "/storage/emulated/0:/storage/emulated/0", "-b", "/storage/emulated/0:/sdcard")
        }
        return a
    }

    /** Checks if the device currently has an active internet-capable network. */
    fun isOnline(c: Context): Boolean {
        return try {
            val cm = c.getSystemService(Context.CONNECTIVITY_SERVICE) as? android.net.ConnectivityManager ?: return false
            val net = cm.activeNetwork ?: return false
            val caps = cm.getNetworkCapabilities(net) ?: return false
            caps.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET)
        } catch (_: Exception) {
            false
        }
    }

    /** Disposes the running OpenCode server instance so updated opencode.json models load immediately. */
    fun disposeRunningInstance() {
        if (!ServerState.ready || ServerState.port <= 0) return
        kotlin.concurrent.thread(isDaemon = true) {
            try {
                val con = URL("http://127.0.0.1:${ServerState.port}/instance/dispose").openConnection(java.net.Proxy.NO_PROXY) as HttpURLConnection
                con.requestMethod = "POST"
                con.connectTimeout = 2500
                con.readTimeout = 4000
                con.setRequestProperty("Authorization", basic(ServerState.password))
                con.setRequestProperty("Content-Type", "application/json")
                con.doOutput = true
                con.outputStream.use { it.write("{}".toByteArray()) }
                con.responseCode
                con.disconnect()

                // Warm up provider registry right away so SessionPrompt.getModel sees new models
                val warm = URL("http://127.0.0.1:${ServerState.port}/config/providers").openConnection(java.net.Proxy.NO_PROXY) as HttpURLConnection
                warm.connectTimeout = 2500
                warm.readTimeout = 5000
                warm.setRequestProperty("Authorization", basic(ServerState.password))
                warm.responseCode
                warm.disconnect()
            } catch (_: Exception) {}
        }
    }

    /** Runs a short-lived command inside the proot env with merged piped output (for `opencode console login/logout`). */
    fun prootCmd(c: Context, uid: String, cmd: List<String>): Process {
        val lib = c.applicationInfo.nativeLibraryDir
        val ptmp = File(c.filesDir, "proot-tmp").apply { mkdirs() }
        val a = prootBase(c, uid) + cmd
        val pb = ProcessBuilder(a).redirectErrorStream(true).directory(c.filesDir)
        pb.environment().apply {
            clear()
            put("LD_LIBRARY_PATH", lib)
            put("PROOT_LOADER", "$lib/libproot-loader.so")
            put("PROOT_TMP_DIR", ptmp.path)
            put("HOME", "/root"); put("USER", "root"); put("SHELL", "/bin/bash")
            put("LANG", "C.UTF-8"); put("TERM", "dumb"); put("TMPDIR", "/tmp")
            put("PATH", "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin")
            put("OPENCODE_DISABLE_AUTOUPDATE", "1")
        }
        return pb.start()
    }

    /** Strip JSONC comments and trailing commas outside string literals so URLs like https:// are preserved. */
    internal fun cleanJson(raw: String): String {
        val noComments = StringBuilder(raw.length)
        var i = 0
        val n = raw.length
        var inString = false
        var escaped = false
        while (i < n) {
            val c = raw[i]
            if (inString) {
                noComments.append(c)
                if (escaped) {
                    escaped = false
                } else if (c == '\\') {
                    escaped = true
                } else if (c == '\u0022') {
                    inString = false
                }
                i++
                continue
            }
            if (c == '\u0022') {
                inString = true
                noComments.append(c)
                i++
                continue
            }
            if (c == '/' && i + 1 < n) {
                val next = raw[i + 1]
                if (next == '/') {
                    i += 2
                    while (i < n && raw[i] != '\n') i++
                    continue
                }
                if (next == '*') {
                    i += 2
                    while (i + 1 < n && !(raw[i] == '*' && raw[i + 1] == '/')) i++
                    i = if (i + 1 < n) i + 2 else n
                    continue
                }
            }
            noComments.append(c)
            i++
        }

        val s = noComments.toString()
        val out = StringBuilder(s.length)
        inString = false
        escaped = false
        var idx = 0
        val len = s.length
        while (idx < len) {
            val c = s[idx]
            if (inString) {
                out.append(c)
                if (escaped) {
                    escaped = false
                } else if (c == '\\') {
                    escaped = true
                } else if (c == '\u0022') {
                    inString = false
                }
                idx++
                continue
            }
            if (c == '\u0022') {
                inString = true
                out.append(c)
                idx++
                continue
            }
            if (c == ',') {
                var j = idx + 1
                while (j < len && s[j].isWhitespace()) j++
                if (j < len && (s[j] == '\u007D' || s[j] == ']')) {
                    idx++
                    continue
                }
            }
            out.append(c)
            idx++
        }
        return out.toString().trim()
    }

    /** Запасной запуск: убирает наши агенты из настроек, если ядро с ними не поднялось. */
    fun removeLiryAgents(c: Context, uid: String) {
        try {
            val file = File(home(c, uid), ".config/opencode/opencode.json")
            val json = org.json.JSONObject(file.readText().ifBlank { "{}" })
            val agents = json.optJSONObject("agent") ?: return
            agents.keys().asSequence().toList().forEach { name ->
                val a = agents.optJSONObject(name) ?: return@forEach
                if (a.optString("prompt").startsWith("<!-- liry-prompt -->")) {
                    a.remove("prompt")
                    if (name.startsWith("liry-") || a.length() == 0) agents.remove(name)
                }
            }
            if (agents.length() == 0) json.remove("agent")
            file.writeText(json.toString(2))
        } catch (_: Exception) {}
    }

    /** Промпт Лири вместо стандартного промпта ядра. Свой промпт пользователя не заменяется. */
    fun applyLiryAgents(c: Context, uid: String) {
        try {
            val file = File(home(c, uid), ".config/opencode/opencode.json")
            val json = org.json.JSONObject(if (file.exists()) file.readText().ifBlank { "{}" } else "{}")
            fun asset(name: String) = c.assets.open(name).bufferedReader().use { it.readText() }
            val main = asset("liry-prompt.txt")
            val agents = json.optJSONObject("agent") ?: org.json.JSONObject()
            fun setPrompt(name: String, text: String): org.json.JSONObject {
                val a = agents.optJSONObject(name) ?: org.json.JSONObject()
                val old = a.optString("prompt")
                if (old.isEmpty() || old.startsWith("<!-- liry-prompt -->")) a.put("prompt", text)
                agents.put(name, a)
                return a
            }
            setPrompt("build", main)
            setPrompt("plan", main)
            // Лёгкий агент для моделей на телефоне: короткий промпт и только основные инструменты.
            val tools = org.json.JSONObject().put("*", false)
            listOf("read", "write", "edit", "bash", "glob", "grep").forEach { tools.put(it, true) }
            setPrompt("liry-local", asset("liry-local-prompt.txt")).put("mode", "primary")
                .put("description", "Для моделей на телефоне").put("tools", tools)
            // Голосовой режим: самый короткий промпт, чтобы ответ начинался быстро.
            setPrompt("liry-voice", asset("liry-voice-prompt.txt")).put("mode", "primary")
                .put("description", "Голосовой режим").put("tools", tools)
            // Студия: ведущий агент и пять исполнителей для игр, карт и 3D.
            setPrompt("liry-studio", asset("studio-prompt.txt")).put("mode", "primary").put("description", "Студия: команда агентов для игр и карт")
            listOf(
                "liry-modeler" to "Makes 3D models with headless Blender Python scripts and exports glTF. Original work only.",
                "liry-level" to "Designs maps and places objects: layout files, coordinates, scale, navigation.",
                "liry-physics" to "Implements collisions, movement and physics, and verifies them with small tests.",
                "liry-code" to "Writes game logic, UI and build scripts.",
                "liry-tester" to "Runs the project, checks results against the plan and reports concrete bugs with fixes."
            ).forEach { (name, role) ->
                setPrompt(name, "<!-- liry-prompt -->\nYou are a member of the Liry Code studio. Your role: $role Do only the task you were given, then report briefly what files you changed and what is still wrong.")
                    .put("mode", "subagent").put("description", role)
            }
            json.put("agent", agents)
            file.parentFile?.mkdirs()
            file.writeText(json.toString(2))
        } catch (_: Exception) {}
    }

    fun sanitizeConfig(c: Context, uid: String, forceReset: Boolean = false) {
        try {
            val home = home(c, uid)
            val cfgDir = File(home, ".config/opencode").apply { mkdirs() }
            val configFile = File(cfgDir, "opencode.json")
            val jsoncFile = File(cfgDir, "opencode.jsonc")

            // If opencode.jsonc exists, migrate its contents to opencode.json and remove jsonc to eliminate split-brain
            if (jsoncFile.exists()) {
                if (!configFile.exists() || configFile.length() == 0L) {
                    try { jsoncFile.copyTo(configFile, overwrite = true) } catch (_: Exception) {}
                }
                try { jsoncFile.delete() } catch (_: Exception) {}
            }

            if (forceReset) {
                if (configFile.exists()) {
                    val bak = File(cfgDir, "opencode.json.bak-" + System.currentTimeMillis())
                    try { configFile.renameTo(bak) } catch (_: Exception) {}
                }
                val fresh = org.json.JSONObject()
                configFile.writeText(fresh.toString(2))
                return
            }

            if (!configFile.exists()) {
                val fresh = org.json.JSONObject()
                configFile.writeText(fresh.toString(2))
                return
            }

            val txt = configFile.readText().trim()
            if (txt.isEmpty()) {
                val fresh = org.json.JSONObject()
                configFile.writeText(fresh.toString(2))
                return
            }

            try {
                val cleaned = cleanJson(txt)
                val obj = org.json.JSONObject(cleaned)
                val fixed = cleanBrokenProviderOverrides(obj)
                if (cleaned != txt || fixed) {
                    configFile.writeText(obj.toString(2))
                }
            } catch (_: Exception) {
                val bak = File(cfgDir, "opencode.json.corrupt-" + System.currentTimeMillis())
                try { configFile.copyTo(bak, overwrite = true) } catch (_: Exception) {}
                val fresh = org.json.JSONObject()
                configFile.writeText(fresh.toString(2))
            }
        } catch (_: Exception) {}
    }

    private fun cleanBrokenProviderOverrides(rootObj: org.json.JSONObject): Boolean {
        var changed = false
        try {
            val prov = rootObj.optJSONObject("provider") ?: return false
            if (prov.has("clawrouter")) {
                prov.remove("clawrouter")
                changed = true
            }

            // If openrouter was overridden with empty models or broken @ai-sdk/openai, purge it so built-in provider works
            val openrouter = prov.optJSONObject("openrouter")
            if (openrouter != null) {
                val mo = openrouter.optJSONObject("models")
                val npm = openrouter.optString("npm")
                if (npm == "@ai-sdk/openai" && (mo == null || mo.length() == 0)) {
                    prov.remove("openrouter")
                    changed = true
                }
            }

            // Upgrade custom third-party relays from @ai-sdk/openai to @ai-sdk/openai-compatible and purge legacy rotator entry
            if (prov.has("opencode-ip-rotator")) {
                prov.remove("opencode-ip-rotator")
                changed = true
            }
            val it = prov.keys()
            while (it.hasNext()) {
                val pid = it.next()
                val p = prov.optJSONObject(pid) ?: continue
                val npm = p.optString("npm", "")
                val opts = p.optJSONObject("options")
                val baseUrl = opts?.optString("baseURL", "") ?: ""
                if (baseUrl.isNotEmpty() && !baseUrl.contains("api.openai.com")) {
                    if (npm == "@ai-sdk/openai" || (pid == "ollama" && npm.isEmpty())) {
                        p.put("npm", "@ai-sdk/openai-compatible")
                        changed = true
                    }
                }
            }
        } catch (_: Exception) {}
        return changed
    }

    fun ensureDefaults(c: Context, uid: String, plain: Boolean = false) {
        try {
            sanitizeConfig(c, uid)
            if (plain) removeLiryAgents(c, uid) else applyLiryAgents(c, uid)
            val root = rootfs(c)
            val home = home(c, uid)
            val cfg = File(home, ".config/opencode").apply { mkdirs() }
            val dotOpencode = File(home, ".opencode").apply { mkdirs() }

            val online = isOnline(c)
            val cacheDir = File(home, ".cache/opencode").apply { mkdirs() }
            val cacheModels = File(cacheDir, "models.json")
            val rootCacheModels = File(root, "root/.cache/opencode/models.json")
            if (cacheModels.exists()) {
                try {
                    val txt = cacheModels.readText()
                    val invalid = txt.contains("\"models\": {}") || (txt.length < 50000 && !txt.contains("\"anthropic\""))
                    if (invalid && (online || rootCacheModels.exists())) {
                        cacheModels.delete()
                    }
                } catch (_: Exception) {
                    cacheModels.delete()
                }
            }
            if (!cacheModels.exists() && rootCacheModels.exists()) {
                try { rootCacheModels.copyTo(cacheModels, overwrite = true) } catch (_: Exception) {}
            }
            if (!cacheModels.exists() && !online) {
                try { cacheModels.writeText("{}") } catch (_: Exception) {}
            }

            // Ensure tmp directories exist with proper access
            File(root, "tmp").apply { mkdirs(); setReadable(true, false); setWritable(true, false); setExecutable(true, false) }
            File(home, "tmp").apply { mkdirs() }
            val homeBin = File(home, "bin").apply { mkdirs() }
            val rootBin = File(root, "usr/local/bin").apply { mkdirs() }
            val rootUsrBin = File(root, "usr/bin").apply { mkdirs() }

            // Helper script: openapp (Android App Launch Skill)
            val S = "$"
            val openappContent = """
                #!/bin/sh
                if [ -z "${S}1" ]; then
                    echo "Usage: openapp <app_name_or_package>"
                    exit 1
                fi
                APP="${S}*"
                echo "${S}APP" > /tmp/.openapp 2>/dev/null || true
                echo "${S}APP" > /root/.openapp 2>/dev/null || true
                echo "${S}APP" > "${S}HOME/.openapp" 2>/dev/null || true
                echo "Opening ${S}APP on Android..."
            """.trimIndent() + "\n"

            // Helper script: openpreview (In-App Web Preview Skill)
            val openpreviewContent = """
                #!/bin/sh
                TARGET="${S}{1:-.}"
                echo "${S}TARGET" > /tmp/.openpreview 2>/dev/null || echo "${S}TARGET" > "${S}HOME/.openpreview" 2>/dev/null || true
                echo "Opening web preview for ${S}TARGET..."
            """.trimIndent() + "\n"

            val appBins = listOf(
                File(rootBin, "openapp"), File(rootBin, "open-app"),
                File(rootUsrBin, "openapp"), File(homeBin, "openapp")
            )
            for (f in appBins) {
                try {
                    f.writeText(openappContent)
                    Os.chmod(f.path, 0x1ED)
                } catch (_: Exception) {}
            }

            val prevBins = listOf(
                File(rootBin, "openpreview"), File(rootBin, "open-preview"),
                File(rootUsrBin, "openpreview"), File(homeBin, "openpreview")
            )
            for (f in prevBins) {
                try {
                    f.writeText(openpreviewContent)
                    Os.chmod(f.path, 0x1ED)
                } catch (_: Exception) {}
            }


            // Skills & Commands definitions
            val skillAppDir = File(cfg, "skills/open-android-app").apply { mkdirs() }
            val skillAppHome = File(home, "skills/open-android-app").apply { mkdirs() }
            val skillAppDot = File(dotOpencode, "skills/open-android-app").apply { mkdirs() }
            val skillAppContent = """
                ---
                name: open-android-app
                description: Open or switch to an installed Android application or settings screen on the user's device (Telegram, YouTube, Chrome, Settings, VK, WhatsApp, Camera, etc.).
                ---

                # Android App Launcher Skill

                Use this skill whenever the user asks to open, launch, or switch to an Android application.

                ## Execution
                Run the shell command via bash:
                ```bash
                openapp <app_name_or_package>
                ```

                Common aliases:
                - `telegram`, `tg`, `телеграм`, `телега`
                - `youtube`, `ютуб`
                - `chrome`, `browser`, `хром`, `браузер`
                - `settings`, `настройки`
                - `vk`, `вк`, `вконтакте`
                - `whatsapp`, `ватсап`
                - `camera`, `камера`
                - `photos`, `gallery`, `галерея`, `фото`
                - `calculator`, `калькулятор`
                - `files`, `файлы`, `проводник`
                - `music`, `музыка`
                - Any package name, e.g. `org.telegram.messenger`

                You can also output an interactive HUD button:
                `<button data-action="open_app" data-target="telegram">Открыть Telegram</button>`
            """.trimIndent() + "\n"

            try {
                File(skillAppDir, "SKILL.md").writeText(skillAppContent)
                File(skillAppHome, "SKILL.md").writeText(skillAppContent)
                File(skillAppDot, "SKILL.md").writeText(skillAppContent)
            } catch (_: Exception) {}

            val skillPrevDir = File(cfg, "skills/web-preview").apply { mkdirs() }
            val skillPrevHome = File(home, "skills/web-preview").apply { mkdirs() }
            val skillPrevContent = """
                ---
                name: web-preview
                description: Preview HTML, CSS, JavaScript, and web projects in Liry Code's built-in web previewer.
                ---

                # Web Preview Skill

                Use this skill to view web projects and HTML files inside Liry Code.

                ## Execution
                Run the shell command:
                ```bash
                openpreview <path_to_html_or_dir>
                ```
                Examples: `openpreview index.html`, `openpreview site/index.html`

                Or output an interactive button:
                `<button data-action="preview" data-path="index.html">Предпросмотр</button>`
            """.trimIndent() + "\n"

            try {
                File(skillPrevDir, "SKILL.md").writeText(skillPrevContent)
                File(skillPrevHome, "SKILL.md").writeText(skillPrevContent)
            } catch (_: Exception) {}

            val skillImgContent = """
                ---
                name: image-output
                description: Produce images only on explicit request, by writing code that renders a real file, then attaching it by absolute path.
                ---

                # Image Output Skill

                Do not generate, draw, or attach an image unless the user explicitly asked for one (a photo, illustration, logo, chart, diagram, or screenshot).

                - For a photo, illustration or art use the generate-image skill: the app may have image models connected. If there are none, say so and offer a drawing made with code.
                - For charts, plots, diagrams, UI mockups and similar, write code (Python + Pillow / matplotlib, HTML + screenshot, etc.), render it to a real `.png` file, then embed it:
                  `![description](/absolute/path/to/file.png)`
                - Keep the image in the workspace (or `/root/.cache/opencode-mob/media/`). Never invent paths.
                - Text answers stay text: do not decorate ordinary replies with generated images.
            """.trimIndent() + "\n"

            val skillTimeoutContent = """
                ---
                name: command-timeout
                description: Run shell commands with explicit timeouts, detect hangs, and never block the session silently.
                ---

                # Command Timeout Skill

                Long-running or interactive commands must never hang the session.

                - Wrap potentially slow commands: `timeout 120 <cmd>` (use 300 max unless the user asked for a build).
                - Always surface the exit code; treat `124` as a timeout and report it instead of waiting forever.
                - Never start interactive programs (`vim`, `nano`, `top`, `less`, REPLs) unless the user asked; use non-interactive flags.
                - For servers use `nohup ... &` / `setsid` and print the PID, then poll the port with a short timeout.
                - If a command produced no output for a long time, kill it and explain what was tried.
            """.trimIndent() + "\n"

            for ((slug, content) in listOf("image-output" to skillImgContent, "command-timeout" to skillTimeoutContent)) {
                for (base in listOf(cfg, home, dotOpencode)) {
                    try {
                        val d = File(base, "skills/$slug").apply { mkdirs() }
                        File(d, "SKILL.md").writeText(content)
                    } catch (_: Exception) {}
                }
            }

            // Slash command definitions
            val cmdDir = File(cfg, "commands").apply { mkdirs() }
            try {
                File(cmdDir, "open.md").writeText("""
                    ---
                    description: Open an installed Android application
                    arguments:
                      - name: app
                        description: App name or package (e.g. telegram, youtube, settings)
                        required: true
                    ---
                    Execute: `openapp ${S}app`
                """.trimIndent() + "\n")

                File(cmdDir, "preview.md").writeText("""
                    ---
                    description: In-app web preview for HTML/CSS/JS project
                    arguments:
                      - name: path
                        description: Path to html file or project folder
                        required: false
                    ---
                    Execute: `openpreview ${S}path`
                """.trimIndent() + "\n")

            } catch (_: Exception) {}

            // Global System Prompt (AGENTS.md)
            val promptText = """
# Liry Code Environment & Instructions (v2.3.1)

You are running inside **Liry Code** directly on native Android (ARM64 / aarch64 architecture).
You have full access to a complete Linux userspace environment, terminal tools, and native Android integrations.

## 1. Environment & Architecture
- Platform: Native Android Linux Userspace (ARM64 / aarch64).
- Package manager: Always use `pkg` (`pkg install <package>`, do NOT pass `-y`) or `pip` / `npm`.
- Compilations: Target ARM64/aarch64 architecture.
- Storage: `/root` is internal storage (${'$'}HOME). `/sdcard` or `/storage/emulated/0` is shared Android storage with `noexec` restriction. Always run scripts with explicit interpreter: `python script.py`, `bash script.sh`.

## 2. Core Skill: Launching Android Applications
You have the built-in skill to open and switch to any installed Android application or system setting on the device!
Whenever the user asks you to open, launch, or switch to an app (using ANY phrasing or language, e.g. "открой телеграм", "открой тг", "можешь открыть телегу?", "запусти ютуб", "покажи на youtube", "открой хром", "запусти браузер", "открой настройки", "зайди в настройки", "открой вк", "открой камеру", "launch telegram", "open settings", etc.):
1. Execute the bash command:
   `openapp <app_name_or_package>`
   (Examples: `openapp telegram`, `openapp youtube`, `openapp chrome`, `openapp settings`, `openapp vk`, `openapp whatsapp`, `openapp camera`, `openapp calculator`, etc.)
2. Inform the user in your response that the application is opening, and include an action button for convenience:
   `<button data-action="open_app" data-target="<app_name>">Открыть <app_name></button>`

## 3. Core Skill: In-App Web Project Preview
You have the built-in skill to preview web projects (HTML, CSS, JavaScript, images) directly inside the Liry Code in-app previewer:
- To launch the in-app preview from shell, execute: `openpreview <path>` (e.g. `openpreview .`, `openpreview index.html` or `openpreview site/index.html`)
- Or include an interactive artifact button in your response:
  `<button data-action="preview" data-path="index.html">Открыть сайт</button>` (or `Открыть игру` for games)

## 4. Interactive Artifact Buttons
You can embed interactive buttons in your markdown responses (the app renders clean artifact SVG icons for them):
- `<button data-action="new_chat">Новый чат</button>`
- `<button data-action="open_app" data-target="telegram">Открыть Telegram</button>`
- `<button data-action="preview" data-path="index.html">Открыть сайт</button>`
- `<button data-action="files">Открыть Файлы</button>`
- `<button data-action="term">Терминал</button>`

## 5. Images & Attachments
- Attached files arrive as absolute paths in the message (for example `@/sdcard/Download/report.pdf`). Read them directly from disk; never ask the user to upload or re-send the file.
- Do NOT generate images unless the user explicitly asks for a photo, illustration, chart, diagram, or screenshot.
- For charts/diagrams, write code that renders a real PNG, then embed it: `![description](/absolute/path/file.png)`.
- For a photo or illustration load the generate-image skill (the app may have image models connected). If there are none, say so in one line and offer to draw with code. Never generate on your own initiative.

## 6. Command Execution & Timeouts
- Never let a command hang the session. Wrap slow commands: `timeout 120 <cmd>` (300 max unless the user asked for a build).
- Check exit codes; `124` means timeout. Use non-interactive flags, and start servers with `nohup ... &`, then poll the port.
- If there is no output for a long time, kill the process and explain what was tried.

## 7. Diff Statistics Reporting (MANDATORY)
At the very end of EVERY response, output a separate line with line additions and deletions:
+N -M
For example:
+120 -67
(If no files were edited, output: +0 -0)
            """.trimIndent()

            File(cfg, "AGENTS.md").writeText(promptText)
            File(home, "AGENTS.md").writeText(promptText)
            File(dotOpencode, "AGENTS.md").writeText(promptText)

            val readme = File(home, "README.md")
            if (!readme.exists() || !readme.readText().contains("v2.3.1")) {
                readme.writeText("""
# Liry Code v2.3.1

Мобильная среда разработки на Android (ARM64).

### Возможности
- **Модели**: Облачные модели через OpenCode Zen и кастомные API-провайдеры.
- **Linux-окружение**: Терминал, компиляторы, Python, Node.js, Git.
- **Встроенный веб-предпросмотр**: Запуск сайтов и HTML/CSS/JS проектов прямо в приложении.
- **Интеграция с Android**: Открытие приложений агентом (`openapp telegram`).
- **Подсчёт диффов**: Автоматический вывод `+N -M` в конце сообщений.
                """.trimIndent())
            }
        } catch (_: Exception) {}
    }

    fun updateDns(c: Context) {
        try {
            val servers = mutableListOf<String>()
            val cm = c.getSystemService(Context.CONNECTIVITY_SERVICE) as? android.net.ConnectivityManager
            val net = cm?.activeNetwork
            if (net != null) {
                val lp = cm.getLinkProperties(net)
                lp?.dnsServers?.forEach { addr ->
                    val ip = addr.hostAddress
                    if (!ip.isNullOrBlank() && !servers.contains(ip)) servers.add(ip)
                }
            }
            if (servers.isEmpty()) {
                servers.addAll(listOf("1.1.1.1", "8.8.8.8", "8.8.4.4", "9.9.9.9"))
            } else {
                servers.addAll(listOf("1.1.1.1", "8.8.8.8"))
            }
            val resolvContent = servers.distinct().joinToString("\n") { "nameserver $it" } + "\noptions timeout:2 attempts:3\n"
            val root = rootfs(c)
            val resolvFile = File(root, "etc/resolv.conf")
            resolvFile.parentFile?.mkdirs()
            resolvFile.writeText(resolvContent)
        } catch (_: Exception) {}
    }

    @Volatile private var activeServerProc: Process? = null

    fun stopActiveServer() {
        val p = activeServerProc ?: return
        try {
            if (p.isAlive) {
                p.destroy()
                val deadline = System.currentTimeMillis() + 1500
                while (p.isAlive && System.currentTimeMillis() < deadline) {
                    Thread.sleep(50)
                }
                if (p.isAlive) {
                    p.destroyForcibly()
                    val fDeadline = System.currentTimeMillis() + 500
                    while (p.isAlive && System.currentTimeMillis() < fDeadline) {
                        Thread.sleep(50)
                    }
                }
            }
        } catch (_: Exception) {}
        if (activeServerProc === p) activeServerProc = null
    }

    fun startServer(c: Context, uid: String, port: Int, password: String, noSeccomp: Boolean, plain: Boolean = false): Process {
        stopActiveServer()
        ensureDefaults(c, uid, plain)
        updateDns(c)
        val lib = c.applicationInfo.nativeLibraryDir
        val ptmp = File(c.filesDir, "proot-tmp").apply { mkdirs() }

        val a = prootBase(c, uid)
        a += listOf("/usr/local/bin/opencode", "serve", "--hostname", "127.0.0.1", "--port", port.toString())

        val pb = ProcessBuilder(a).redirectErrorStream(true).directory(c.filesDir)
        pb.environment().apply {
            clear()
            put("LD_LIBRARY_PATH", lib)
            put("PROOT_LOADER", "$lib/libproot-loader.so")
            put("PROOT_TMP_DIR", ptmp.path)
            if (noSeccomp) put("PROOT_NO_SECCOMP", "1")
            put("HOME", "/root"); put("USER", "root"); put("SHELL", "/bin/bash")
            put("LANG", "C.UTF-8"); put("TERM", "xterm-256color"); put("TMPDIR", "/tmp")
            put("PATH", "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin")
            put("OPENCODE_SERVER_USERNAME", "opencode")
            put("OPENCODE_SERVER_PASSWORD", password)
            put("OPENCODE_DISABLE_AUTOUPDATE", "1") // stay on 1.x: no `upgrade --major` behind our back
            put("OPENCODE_DISABLE_PRUNE", "1")
            put("DISABLE_TELEMETRY", "1")
            put("DO_NOT_TRACK", "1")
        }
        val proc = pb.start()
        activeServerProc = proc
        return proc
    }

    fun waitReady(port: Int, password: String, timeoutMs: Long): Boolean = waitReady(null, port, password, timeoutMs)

    fun waitReady(proc: Process?, port: Int, password: String, timeoutMs: Long): Boolean {
        val end = System.currentTimeMillis() + timeoutMs
        while (System.currentTimeMillis() < end) {
            if (proc != null && !proc.isAlive) return false
            try {
                val con = URL("http://127.0.0.1:$port/global/health").openConnection(java.net.Proxy.NO_PROXY) as HttpURLConnection
                con.connectTimeout = 800; con.readTimeout = 1500
                con.setRequestProperty("Authorization", basic(password))
                val code = con.responseCode
                con.disconnect()
                if (code in 200..499) return true
            } catch (_: Exception) {}
            Thread.sleep(500)
        }
        return false
    }

}
