// Проверка потокового выноса вложений (SlimJson): чистый JVM, Android не нужен.
//   kotlinc app/src/main/java/app/opencodemob/SlimJson.kt tests/slimjson-unit.kt -include-runtime -d /tmp/slim.jar
//   java -Xmx48m -cp /tmp/slim.jar T   # в текущей папке появятся временные blobs/ и big.json
import app.opencodemob.SlimJson
import java.io.*
import java.util.Base64
import kotlin.random.Random

var n = 0
fun check(name: String, ok: Boolean) { if (!ok) { println("FAIL $name"); kotlin.system.exitProcess(1) }; n++ }
fun slim(s: String, dir: File, limit: Int = 64): String {
    val o = ByteArrayOutputStream(); SlimJson.copy(s.byteInputStream(), o, dir, "B/", limit); return o.toString("UTF-8")
}
object T { @JvmStatic fun main(a: Array<String>) {
    val dir = File("blobs").apply { deleteRecursively() }
    val bytes = Random(1).nextBytes(5000)
    val b64 = Base64.getEncoder().encodeToString(bytes)
    val src = """[{"url":"data:image/png;base64,$b64","t":"привет \"мир\" \\ data:x","n":1}]"""
    val out = slim(src, dir)
    val name = Regex("B/([0-9a-f]{40}\\.png)").find(out)?.groupValues?.get(1)
    check("url replaced", name != null && out == src.replace("data:image/png;base64,$b64", "B/$name"))
    check("blob bytes", File(dir, name!!).readBytes().contentEquals(bytes))
    check("same content twice gives one file", slim(src, dir) == out && dir.listFiles()!!.size == 1)
    val esc = """{"u":"data:image\/jpeg;base64,${b64.replace("/", "\\/")}"}"""
    val e = slim(esc, dir)
    val en = Regex("B/([0-9a-f]{40}\\.jpg)").find(e)?.groupValues?.get(1)
    check("escaped slashes", en != null && File(dir, en).readBytes().contentEquals(bytes))
    for (keep in listOf(
        """{"u":"data:image/png;base64,QUJD"}""",
        """{"u":"data:text/plain,hello world ${"x".repeat(500)}"}""",
        """{"u":"data:image/png;base64,${"A".repeat(500)} not base64"}""",
        """{"u":"data:image/png;base64,${"A".repeat(500)}\nrest","k":"v"}""",
        """{"u":"data:image/png;base64,${"A".repeat(30)}\"q"}""",
        """{"u":"data:","v":"dat","w":"d\"ata:","x":"data:\"","y":"data:abc\\"}""",
        """{"u":"data:image/png;base64,""",
        """{"code":"const s='data:image/png;base64,'"}""",
        """{"u":"data:image/png;base64,${"A=".repeat(300)}"}""",
        "plain text, not json \" unterminated",
        "",
    )) check("unchanged: ${keep.take(60)}", slim(keep, dir) == keep)
    check("no temp files left", dir.listFiles()!!.none { it.name.endsWith(".tmp") })
    // 300 МБ вложений при куче 48 МБ
    val big = File("big.json")
    val chunk = Base64.getEncoder().encodeToString(Random(2).nextBytes(3 * 1024 * 1024))
    big.bufferedWriter().use { w -> w.write("["); for (i in 0 until 75) { if (i > 0) w.write(","); w.write("{\"url\":\"data:image/png;base64,$chunk\",\"i\":$i}") }; w.write("]") }
    val small = File("small.json"); val t = System.currentTimeMillis()
    big.inputStream().use { i -> small.outputStream().buffered().use { o -> SlimJson.copy(i, o, dir, "B/") } }
    println("in ${big.length() / 1048576} MB -> out ${small.length() / 1024} KB in ${System.currentTimeMillis() - t} ms, max heap ${Runtime.getRuntime().maxMemory() / 1048576} MB")
    check("huge history fits", small.length() < 20000 && small.readText().endsWith("\"i\":74}]"))
    big.delete(); small.delete()
    println("$n checks passed")
} }
