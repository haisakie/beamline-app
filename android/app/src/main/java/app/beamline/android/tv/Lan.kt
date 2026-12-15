package app.beamline.android.tv

import android.content.Context
import android.net.wifi.WifiManager
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.SocketTimeoutException
import java.util.concurrent.TimeUnit

/** Home-network helpers: SSDP discovery, plain HTTP to TVs, this phone's address. */
object Lan {
    val http: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(4, TimeUnit.SECONDS)
        .readTimeout(6, TimeUnit.SECONDS)
        .build()

    class HttpError(val code: Int, val body: String) : Exception("HTTP $code")

    fun get(url: String): String = http.newCall(Request.Builder().url(url).build()).execute().use {
        val b = it.body?.string() ?: ""
        if (!it.isSuccessful) throw HttpError(it.code, b)
        b
    }

    fun post(url: String, body: String = "", contentType: String = "text/plain", headers: Map<String, String> = emptyMap()): String {
        val rb = Request.Builder().url(url).post(body.toRequestBody(contentType.toMediaType()))
        headers.forEach { (k, v) -> rb.header(k, v) }
        return http.newCall(rb.build()).execute().use {
            val b = it.body?.string() ?: ""
            if (!it.isSuccessful) throw HttpError(it.code, b)
            b
        }
    }

    /** SSDP M-SEARCH; returns each answer's headers (lower-case keys). */
    fun search(ctx: Context, targets: List<String>, timeoutMs: Int = 2500): List<Map<String, String>> {
        val wifi = ctx.applicationContext.getSystemService(Context.WIFI_SERVICE) as WifiManager
        val lock = wifi.createMulticastLock("beamline-ssdp").apply { setReferenceCounted(false); acquire() }
        val results = mutableListOf<Map<String, String>>()
        try {
            DatagramSocket().use { sock ->
                sock.soTimeout = 300
                val group = InetAddress.getByName("239.255.255.250")
                repeat(2) {
                    for (st in targets) {
                        val msg = "M-SEARCH * HTTP/1.1\r\nHOST: 239.255.255.250:1900\r\nMAN: \"ssdp:discover\"\r\nMX: 2\r\nST: $st\r\n\r\n".toByteArray()
                        sock.send(DatagramPacket(msg, msg.size, group, 1900))
                    }
                }
                val end = System.currentTimeMillis() + timeoutMs
                val buf = ByteArray(4096)
                while (System.currentTimeMillis() < end) {
                    val p = DatagramPacket(buf, buf.size)
                    try { sock.receive(p) } catch (_: SocketTimeoutException) { continue }
                    val h = mutableMapOf<String, String>()
                    String(p.data, 0, p.length).split("\r\n", "\n").forEach { line ->
                        val i = line.indexOf(':')
                        if (i > 0) h[line.substring(0, i).trim().lowercase()] = line.substring(i + 1).trim()
                    }
                    if (h["location"] != null) results += h
                }
            }
        } finally {
            runCatching { lock.release() }
        }
        return results.distinctBy { it["location"] }
    }

    /** This phone's address on the same network as the TV. */
    fun localAddressFor(tvIp: String): String {
        val prefix = tvIp.substringBeforeLast('.')
        var fallback: String? = null
        for (nif in NetworkInterface.getNetworkInterfaces()) {
            if (!nif.isUp || nif.isLoopback) continue
            for (a in nif.inetAddresses) {
                if (a !is Inet4Address || a.isLoopbackAddress) continue
                val ip = a.hostAddress ?: continue
                if (!a.isSiteLocalAddress) continue
                if (ip.substringBeforeLast('.') == prefix) return ip
                if (nif.name.startsWith("wlan")) fallback = ip
                fallback = fallback ?: ip
            }
        }
        return fallback ?: "127.0.0.1"
    }

    fun xmlTag(xml: String, tag: String): String =
        Regex("<$tag>([\\s\\S]*?)</$tag>", RegexOption.IGNORE_CASE).find(xml)?.groupValues?.get(1)?.trim()
            ?.replace("&amp;", "&")?.replace("&lt;", "<")?.replace("&gt;", ">") ?: ""
}
