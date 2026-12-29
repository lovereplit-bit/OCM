package app.opencodemob

private var failures = 0
private fun check(name: String, cond: Boolean, detail: String = "") {
    if (cond) println("ok   $name") else { failures++; println("FAIL $name $detail") }
}

fun main() {
    check(
        "secMsGec known vector",
        EdgeTts.secMsGec(1766150000L, 0L) == "FB7FFEDF4473883C31B14C962775F4BAF4012C800B57F5293D48C9DE627A1E0E",
        EdgeTts.secMsGec(1766150000L, 0L),
    )
    check(
        "secMsGec with clock skew",
        EdgeTts.secMsGec(1766150000L, 3600L) == "61D1DEB4B17F9634ABAF3F98B3FF096BBFC37E6ABB5153AF51F667D806DF8E53",
        EdgeTts.secMsGec(1766150000L, 3600L),
    )
    check("secMsGec is 64 uppercase hex", Regex("^[0-9A-F]{64}$").matches(EdgeTts.secMsGec(1700000000L, 0L)))
    val base = 1766150000L
    val windowStart = base - ((base + 11644473600L) % 300L)
    check("secMsGec stable inside window", EdgeTts.secMsGec(windowStart, 0L) == EdgeTts.secMsGec(windowStart + 299, 0L))
    check("secMsGec changes next window", EdgeTts.secMsGec(windowStart, 0L) != EdgeTts.secMsGec(windowStart + 300, 0L))

    check(
        "xmlEscape",
        EdgeTts.xmlEscape("""a<b> & "c" 'd' </prosody><script>""") ==
            "a&lt;b&gt; &amp; &quot;c&quot; &apos;d&apos; &lt;/prosody&gt;&lt;script&gt;",
        EdgeTts.xmlEscape("""a<b> & "c" 'd'"""),
    )
    check("xmlEscape drops control chars", EdgeTts.xmlEscape("a\u0001b\u0000c") == "abc")
    val ssml = EdgeTts.ssml("Привет <мир> & все", 1.0f)
    check("ssml escapes text", ssml.contains("Привет &lt;мир&gt; &amp; все"), ssml)
    check(
        "ssml long voice name",
        ssml.contains("Microsoft Server Speech Text to Speech Voice (ru-RU, SvetlanaNeural)"),
        ssml,
    )
    check("ssml rate +0%", ssml.contains("rate='+0%'"), ssml)

    check("rate 0.9 -> -10", EdgeTts.ratePercent(0.9f) == -10)
    check("rate 1.0 -> 0", EdgeTts.ratePercent(1.0f) == 0)
    check("rate 1.15 -> 15", EdgeTts.ratePercent(1.15f) == 15)
    check("rate 1.3 -> 30", EdgeTts.ratePercent(1.3f) == 30)
    check("rate 0.6 -> -40", EdgeTts.ratePercent(0.6f) == -40)
    check("rate 1.8 -> 80", EdgeTts.ratePercent(1.8f) == 80)
    check("rate clamps low", EdgeTts.ratePercent(0.1f) == -50)
    check("rate clamps high", EdgeTts.ratePercent(3.0f) == 100)
    check("ssml rate -10%", EdgeTts.ssml("x", 0.9f).contains("rate='-10%'"))

    if (failures > 0) { println("$failures failure(s)"); kotlin.system.exitProcess(1) }
    println("all edge-tts unit tests passed")
}
