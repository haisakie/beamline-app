package app.beamline.android.relay

import android.util.Base64
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.OkHttpClient
import okhttp3.Request
import org.json.JSONObject
import java.io.BufferedInputStream
import java.io.InputStream
import java.io.OutputStream
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.security.SecureRandom
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/**
 * The phone's relay, same job as the PC app's: the TV asks this phone for the
 * video, and the phone fetches it from the site with the page's own sign-in
 * (cookies, referrer) and through WARP when it's on. Bytes are passed through
 * untouched. HLS playlists are rewritten so every piece comes through here,
 * and master playlists are locked to the best quality the TV can show.
 *
 *   GET  /r/<sid>?u=<base64 url>   relayed stream
 *   POST /status/<sid>             playback reports from the Roku channel
 *
 * Only devices on the home network get an answer, and each video gets its
 * own unguessable session id.
 */
object Relay {
    class Session(
        val sid: String,
        val url: String,
        val headers: Map<String, String>,
        @Volatile var maxHeight: Int,
        val onStatus: (JSONObject) -> Unit,
    )

    private val sessions = ConcurrentHashMap<String, Session>()
    private val pool = Executors.newCachedThreadPool()
    private val random = SecureRandom()
    private var server: ServerSocket? = null
    var port = 0
        private set

    private val http = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .build()

    @Synchronized fun start() {
        if (server != null) return
        val s = ServerSocket()
        s.reuseAddress = true
        try { s.bind(InetSocketAddress(47900)) } catch (_: Exception) { s.bind(InetSocketAddress(0)) }
        server = s
        port = s.localPort
        Thread({
            while (!s.isClosed) {
                val c = runCatching { s.accept() }.getOrNull() ?: continue
                pool.execute { runCatching { handle(c) }; runCatching { c.close() } }
            }
        }, "beamline-relay").apply { isDaemon = true }.start()
    }

    fun addSession(url: String, headers: Map<String, String>, maxHeight: Int, onStatus: (JSONObject) -> Unit): Session {
        val bytes = ByteArray(12).also { random.nextBytes(it) }
        val sid = Base64.encodeToString(bytes, Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
        val s = Session(sid, url, headers, maxHeight, onStatus)
        sessions[sid] = s
        while (sessions.size > 12) sessions.keys.firstOrNull()?.let { sessions.remove(it) }
        return s
    }

    fun removeSession(sid: String) { sessions.remove(sid) }
    fun hasSessions() = sessions.isNotEmpty()

    fun relayUrl(sid: String, url: String, host: String): String =
        "http://$host:$port/r/$sid?u=" + Base64.encodeToString(url.toByteArray(), Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)

    fun statusUrl(sid: String, host: String) = "http://$host:$port/status/$sid"

    // ------------------------------------------------------------------ HTTP

    private class Req(val method: String, val path: String, val query: Map<String, String>, val headers: Map<String, String>, val input: InputStream)

    private fun readLine(input: InputStream): String? {
        val sb = StringBuilder()
        while (true) {
            val b = input.read()
            if (b < 0) return if (sb.isEmpty()) null else sb.toString()
            if (b == '\n'.code) return sb.toString().trimEnd('\r')
            sb.append(b.toChar())
            if (sb.length > 16384) return null
        }
    }

    private fun parse(socket: Socket): Req? {
        val input = BufferedInputStream(socket.getInputStream())
        val first = readLine(input) ?: return null
        val parts = first.split(' ')
        if (parts.size < 2) return null
        val headers = mutableMapOf<String, String>()
        while (true) {
            val line = readLine(input) ?: break
            if (line.isEmpty()) break
            val i = line.indexOf(':')
            if (i > 0) headers[line.substring(0, i).trim().lowercase()] = line.substring(i + 1).trim()
        }
        val target = parts[1]
        val path = target.substringBefore('?')
        val query = mutableMapOf<String, String>()
        target.substringAfter('?', "").split('&').filter { it.contains('=') }.forEach {
            query[it.substringBefore('=')] = java.net.URLDecoder.decode(it.substringAfter('='), "UTF-8")
        }
        return Req(parts[0].uppercase(), path, query, headers, input)
    }

    private fun isLocal(socket: Socket): Boolean {
        val a = socket.inetAddress
        return a.isSiteLocalAddress || a.isLinkLocalAddress || a.isLoopbackAddress
    }

    private fun respond(out: OutputStream, code: Int, headers: Map<String, String>, body: ByteArray? = null) {
        val reason = when (code) { 200 -> "OK"; 206 -> "Partial Content"; 204 -> "No Content"; 403 -> "Forbidden"; 404 -> "Not Found"; else -> "Status" }
        val sb = StringBuilder("HTTP/1.1 $code $reason\r\n")
        headers.forEach { (k, v) -> sb.append(k).append(": ").append(v).append("\r\n") }
        sb.append("Access-Control-Allow-Origin: *\r\n")   // Chromecast's player needs CORS
        sb.append("Connection: close\r\n\r\n")
        out.write(sb.toString().toByteArray())
        if (body != null) out.write(body)
        out.flush()
    }

    private fun handle(socket: Socket) {
        socket.soTimeout = 30_000
        val out = socket.getOutputStream()
        if (!isLocal(socket)) return respond(out, 403, emptyMap())
        val req = parse(socket) ?: return
        val seg = req.path.trim('/').split('/')
        if (req.method == "OPTIONS") return respond(out, 204, mapOf("Access-Control-Allow-Headers" to "*", "Access-Control-Allow-Methods" to "GET, HEAD, POST"))
        val session = sessions[seg.getOrNull(1) ?: ""] ?: return respond(out, 404, emptyMap())
        when (seg[0]) {
            "status" -> {
                val len = req.headers["content-length"]?.toIntOrNull() ?: 0
                val body = ByteArray(len.coerceIn(0, 65536))
                var read = 0
                while (read < body.size) { val n = req.input.read(body, read, body.size - read); if (n < 0) break; read += n }
                runCatching {
                    val json = JSONObject(String(body, 0, read))
                    json.optJSONObject("caps")?.optInt("maxHeight")?.takeIf { it > 0 }?.let { session.maxHeight = it }
                    session.onStatus(json)
                }
                respond(out, 204, emptyMap())
            }
            "r" -> relay(req, out, session)
            else -> respond(out, 404, emptyMap())
        }
    }

    private fun relay(req: Req, out: OutputStream, s: Session) {
        val target = runCatching {
            String(Base64.decode(req.query["u"] ?: "", Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING))
        }.getOrNull()
        if (target == null || !(target.startsWith("http://") || target.startsWith("https://"))) return respond(out, 404, emptyMap())

        val rb = Request.Builder().url(target)
        s.headers.forEach { (k, v) -> if (k != "range") runCatching { rb.header(k, v) } }
        req.headers["range"]?.let { rb.header("Range", it) }
        if (req.method == "HEAD") rb.head()

        http.newCall(rb.build()).execute().use { up ->
            val ctype = up.header("Content-Type") ?: ""
            val isPlaylist = ctype.contains("mpegurl", true) || Regex("\\.m3u8(\\?|$)", RegexOption.IGNORE_CASE).containsMatchIn(target)
            if (isPlaylist && req.method == "GET") {
                val text = up.body?.string() ?: ""
                val base = up.request.url.toString()
                val body = rewrite(text, base, s, req.headers["host"]?.substringBefore(':') ?: "127.0.0.1").toByteArray()
                return respond(out, up.code, mapOf(
                    "Content-Type" to "application/vnd.apple.mpegurl",
                    "Content-Length" to body.size.toString(),
                    "Cache-Control" to "no-cache",
                ), body)
            }
            val headers = linkedMapOf<String, String>()
            for (h in listOf("Content-Type", "Content-Range", "Last-Modified", "ETag")) up.header(h)?.let { headers[h] = it }
            val len = up.body?.contentLength() ?: -1
            if (len >= 0) headers["Content-Length"] = len.toString()
            headers["Accept-Ranges"] = "bytes"
            respond(out, up.code, headers)
            if (req.method == "HEAD") return
            up.body?.byteStream()?.use { input ->
                val buf = ByteArray(64 * 1024)
                while (true) {
                    val n = input.read(buf)
                    if (n < 0) break
                    out.write(buf, 0, n)
                }
                out.flush()
            }
        }
    }

    /** Points every playlist entry at the relay; keeps only the best variant the TV can show. */
    fun rewrite(text: String, baseUrl: String, s: Session, host: String): String {
        val base = baseUrl.toHttpUrlOrNull()
        fun abs(u: String) = base?.resolve(u)?.toString() ?: u
        fun via(u: String) = relayUrl(s.sid, abs(u), host)

        val lines = text.lines()
        val variants = lines.indices.filter { lines[it].startsWith("#EXT-X-STREAM-INF") }
        var keep: Int? = null
        if (variants.size > 1) {
            data class V(val i: Int, val bw: Long, val h: Int)
            val vs = variants.map { i ->
                val l = lines[i]
                V(i, Regex("[:,]BANDWIDTH=(\\d+)").find(l)?.groupValues?.get(1)?.toLongOrNull() ?: 0,
                    Regex("RESOLUTION=\\d+x(\\d+)").find(l)?.groupValues?.get(1)?.toIntOrNull() ?: 0)
            }
            val fits = vs.filter { it.h == 0 || it.h <= s.maxHeight }
            keep = (fits.maxByOrNull { it.bw } ?: vs.minByOrNull { it.h })?.i
        }

        val out = StringBuilder()
        var skipNextUri = false
        for ((i, line) in lines.withIndex()) {
            val t = line.trim()
            when {
                t.isEmpty() -> out.append(line)
                t.startsWith("#EXT-X-STREAM-INF") -> {
                    if (keep != null && i != keep) { skipNextUri = true; continue }
                    out.append(line)
                }
                t.startsWith("#") -> out.append(Regex("URI=\"([^\"]+)\"").replace(line) { "URI=\"${via(it.groupValues[1])}\"" })
                else -> {
                    if (skipNextUri) { skipNextUri = false; continue }
                    out.append(via(t))
                }
            }
            out.append('\n')
        }
        return out.toString()
    }
}
