package app.beamline.android.tv

import java.net.URL

/** Samsung, LG, Sony, Vizio, Hisense and other DLNA smart TVs (UPnP AVTransport). */
object Dlna {
    private const val NS = "urn:schemas-upnp-org:service:AVTransport:1"

    fun describe(location: String): Tv? {
        val xml = Lan.get(location)
        val av = xml.split(Regex("<service>", RegexOption.IGNORE_CASE)).drop(1)
            .firstOrNull { Lan.xmlTag(it, "serviceType").contains("AVTransport") } ?: return null
        val base = Lan.xmlTag(xml, "URLBase").ifBlank { location }
        val control = URL(URL(base), Lan.xmlTag(av, "controlURL")).toString()
        val host = URL(location).host
        val model = listOf(Lan.xmlTag(xml, "manufacturer"), Lan.xmlTag(xml, "modelName")).filter { it.isNotBlank() }.joinToString(" ")
        return Tv(
            id = "dlna:" + Lan.xmlTag(xml, "UDN").ifBlank { host },
            type = Tv.Type.DLNA,
            name = Lan.xmlTag(xml, "friendlyName").ifBlank { "Smart TV" },
            model = model.ifBlank { "Smart TV" },
            address = host,
            controlUrl = control,
        )
    }

    private fun esc(s: String) = s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace("\"", "&quot;")

    private fun soap(tv: Tv, action: String, args: String = ""): String {
        val body = """<?xml version="1.0" encoding="utf-8"?>
<s:Envelope xmlns:s="http://schemas.xmlsoap.org/soap/envelope/" s:encodingStyle="http://schemas.xmlsoap.org/soap/encoding/"><s:Body><u:$action xmlns:u="$NS"><InstanceID>0</InstanceID>$args</u:$action></s:Body></s:Envelope>"""
        return try {
            Lan.post(tv.controlUrl!!, body, "text/xml; charset=\"utf-8\"", mapOf("SOAPACTION" to "\"$NS#$action\""))
        } catch (e: Lan.HttpError) {
            val code = Regex("<errorCode>(\\d+)").find(e.body)?.groupValues?.get(1)
            throw Exception(if (code != null) "The TV refused this video (error $code). It may not play this format." else "Couldn't reach the TV.")
        }
    }

    private val MIME = mapOf("hls" to "application/vnd.apple.mpegurl", "dash" to "application/dash+xml", "mp4" to "video/mp4", "webm" to "video/webm", "mkv" to "video/x-matroska")

    fun play(tv: Tv, url: String, title: String, kind: String, position: Double) {
        val mime = MIME[kind] ?: "video/mp4"
        val didl = "<DIDL-Lite xmlns=\"urn:schemas-upnp-org:metadata-1-0/DIDL-Lite/\" xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:upnp=\"urn:schemas-upnp-org:metadata-1-0/upnp/\">" +
            "<item id=\"0\" parentID=\"-1\" restricted=\"1\"><dc:title>${esc(title)}</dc:title><upnp:class>object.item.videoItem</upnp:class>" +
            "<res protocolInfo=\"http-get:*:$mime:DLNA.ORG_OP=01;DLNA.ORG_FLAGS=01700000000000000000000000000000\">${esc(url)}</res></item></DIDL-Lite>"
        runCatching { soap(tv, "Stop") }
        soap(tv, "SetAVTransportURI", "<CurrentURI>${esc(url)}</CurrentURI><CurrentURIMetaData>${esc(didl)}</CurrentURIMetaData>")
        soap(tv, "Play", "<Speed>1</Speed>")
        if (position > 5) Thread { Thread.sleep(2500); runCatching { seek(tv, position) } }.start()
    }

    private fun hms(sec: Double): String {
        val s = sec.toLong().coerceAtLeast(0)
        return "%02d:%02d:%02d".format(s / 3600, (s / 60) % 60, s % 60)
    }

    private fun seconds(t: String) = t.split(':').takeIf { it.size == 3 }?.let { p ->
        (p[0].toDoubleOrNull() ?: 0.0) * 3600 + (p[1].toDoubleOrNull() ?: 0.0) * 60 + (p[2].toDoubleOrNull() ?: 0.0)
    } ?: 0.0

    fun pause(tv: Tv) { soap(tv, "Pause") }
    fun resume(tv: Tv) { soap(tv, "Play", "<Speed>1</Speed>") }
    fun stop(tv: Tv) { soap(tv, "Stop") }
    fun seek(tv: Tv, sec: Double) { soap(tv, "Seek", "<Unit>REL_TIME</Unit><Target>${hms(sec)}</Target>") }

    fun status(tv: Tv): Triple<String, Double, Double> {
        val info = soap(tv, "GetTransportInfo")
        val pos = soap(tv, "GetPositionInfo")
        val state = when (Regex("<CurrentTransportState>(\\w+)").find(info)?.groupValues?.get(1)) {
            "PLAYING" -> "playing"; "PAUSED_PLAYBACK" -> "paused"; "TRANSITIONING" -> "buffering"; else -> "stopped"
        }
        return Triple(state, seconds(Lan.xmlTag(pos, "RelTime")), seconds(Lan.xmlTag(pos, "TrackDuration")))
    }
}
