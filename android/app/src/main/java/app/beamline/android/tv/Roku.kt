package app.beamline.android.tv

import android.net.Uri

/** Rokus, through the Beamline channel and Roku's External Control Protocol (port 8060). */
object Roku {
    // Beamline in the Roku Streaming Store; "dev" is the developer-mode install.
    private const val STORE_CHANNEL_ID = "897326"
    const val INSTALL_LINK = "https://my.roku.com/account/add/C2GH9QV"

    private fun ecp(ip: String, path: String) = "http://$ip:8060$path"

    fun describe(ip: String): Tv {
        val xml = Lan.get(ecp(ip, "/query/device-info"))
        val name = Lan.xmlTag(xml, "user-device-name").ifBlank { Lan.xmlTag(xml, "friendly-device-name") }.ifBlank { "Roku" }
        val model = Lan.xmlTag(xml, "friendly-model-name").ifBlank { Lan.xmlTag(xml, "model-name") }
        val is4k = Regex("4k|2160|uhd", RegexOption.IGNORE_CASE).containsMatchIn("$model ${Lan.xmlTag(xml, "ui-resolution")} ${Lan.xmlTag(xml, "video-mode")}")
        return Tv(id = "roku:$ip", type = Tv.Type.ROKU, name = name, model = model.ifBlank { "Roku" }, address = ip, maxHeight = if (is4k) 2160 else 1080)
    }

    private fun query(params: Map<String, Any?>) = params.entries
        .filter { it.value != null && it.value.toString().isNotEmpty() }
        .joinToString("&") { "${Uri.encode(it.key)}=${Uri.encode(it.value.toString())}" }

    private fun call(ip: String, path: String) {
        try { Lan.post(ecp(ip, path)) } catch (e: Lan.HttpError) {
            if (e.code == 403) throw Exception("This Roku is blocking control from apps. On the Roku: Settings › System › Advanced system settings › Control by mobile apps › Network access › Permissive.")
            throw Exception("The Roku said ${e.code}.")
        }
    }

    private fun channel(ip: String): String {
        val apps = runCatching { Lan.get(ecp(ip, "/query/apps")) }.getOrNull() ?: return STORE_CHANNEL_ID
        val ids = Regex("<app[^>]*id=\"([^\"]+)\"").findAll(apps).map { it.groupValues[1] }.toList()
        if (STORE_CHANNEL_ID in ids) return STORE_CHANNEL_ID
        if ("dev" in ids) return "dev"
        throw Exception("Beamline isn't on this Roku yet. Add it from $INSTALL_LINK, then try again.")
    }

    /** Hands the video to the channel if it's open, otherwise launches it with the video. */
    fun play(ip: String, params: Map<String, Any?>) {
        val id = channel(ip)
        val active = runCatching { Regex("<app[^>]*id=\"([^\"]+)\"").find(Lan.get(ecp(ip, "/query/active-app")))?.groupValues?.get(1) }.getOrNull()
        if (active == id) call(ip, "/input?" + query(mapOf("cmd" to "load") + params))
        else call(ip, "/launch/$id?" + query(params))
    }

    fun command(ip: String, cmd: String, extra: Map<String, Any?> = emptyMap()) = call(ip, "/input?" + query(mapOf("cmd" to cmd) + extra))
}
