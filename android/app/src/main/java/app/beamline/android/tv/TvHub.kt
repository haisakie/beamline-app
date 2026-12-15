package app.beamline.android.tv

import android.content.Context
import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.beamline.android.BeamlineApp
import app.beamline.android.browser.Tab
import app.beamline.android.relay.CastService
import app.beamline.android.relay.Relay
import app.beamline.android.vpn.Warp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject

data class Tv(
    val id: String,
    val type: Type,
    val name: String,
    val model: String,
    val address: String,
    val controlUrl: String? = null,
    val maxHeight: Int = 1080,
) {
    enum class Type { ROKU, CAST, DLNA }
}

class NowPlaying(val tv: Tv, val title: String, val pageUrl: String, val relayed: Boolean, val sid: String) {
    var state by mutableStateOf("loading")
    var position by mutableStateOf(0.0)
    var duration by mutableStateOf(0.0)
}

data class Watched(val title: String, val url: String, val position: Double, val at: Long)

/** Finds TVs, sends videos to them and keeps track of what's playing. */
object TvHub {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.Main)
    private val main = Handler(Looper.getMainLooper())
    val tvs = mutableStateListOf<Tv>()
    var scanning by mutableStateOf(false)
        private set
    var playing by mutableStateOf<NowPlaying?>(null)
        private set
    var error by mutableStateOf<String?>(null)
    var sending by mutableStateOf<String?>(null)
        private set
    private var poller: Job? = null

    // ------------------------------------------------------------------ discovery

    fun scan(ctx: Context) {
        if (scanning) return
        scanning = true
        Chromecast.startScan(ctx)
        scope.launch {
            val found = withContext(Dispatchers.IO) {
                val answers = runCatching { Lan.search(ctx, listOf("roku:ecp", "urn:schemas-upnp-org:device:MediaRenderer:1"), 3000) }.getOrDefault(emptyList())
                val list = mutableListOf<Tv>()
                for (h in answers) {
                    val loc = h["location"] ?: continue
                    val tv = runCatching {
                        if ((h["st"] ?: "").startsWith("roku", true) || loc.contains(":8060")) Roku.describe(android.net.Uri.parse(loc).host!!)
                        else Dlna.describe(loc)
                    }.getOrNull()
                    if (tv != null) list += tv
                }
                // A Roku TV also answers as DLNA: keep the Roku.
                val rokuIps = list.filter { it.type == Tv.Type.ROKU }.map { it.address }.toSet()
                list.filter { it.type == Tv.Type.ROKU || it.address !in rokuIps }.distinctBy { it.id }
            }
            delay(300)
            val all = (found + Chromecast.devices()).sortedWith(compareBy({ it.type.ordinal }, { it.name }))
            val keep = tvs.filter { t -> playing?.tv?.id == t.id && all.none { it.id == t.id } }
            tvs.clear(); tvs.addAll(all + keep)
            scanning = false
            // Chromecasts keep appearing for a few seconds; refresh once more.
            delay(3000)
            Chromecast.devices().filter { c -> tvs.none { it.id == c.id } }.forEach { tvs += it }
        }
    }

    // ------------------------------------------------------------------ send

    fun send(ctx: Context, tab: Tab, tv: Tv) {
        val cand = tab.finder.best()
        if (cand == null) { error = "No video found on this page yet. Press play on it first."; return }
        error = null
        sending = tv.id
        val title = tab.title.ifBlank { tab.host.ifBlank { "Video" } }
        val position = tab.finder.playing?.time ?: 0.0
        scope.launch {
            try {
                Relay.start()
                val host = if (tv.type == Tv.Type.CAST) castHost() else Lan.localAddressFor(tv.address)
                val needsLogin = cand.headers.containsKey("cookie") || cand.headers.containsKey("authorization")
                val isFile = cand.kind in listOf("mp4", "webm", "mkv")
                // Plain public files go straight to a Roku (the phone can then sleep);
                // everything else goes through the phone so sign-ins, WARP and quality lock apply.
                val direct = tv.type == Tv.Type.ROKU && isFile && !needsLogin && !Warp.isOn
                lateinit var np: NowPlaying
                val session = Relay.addSession(cand.url, cand.headers, tv.maxHeight) { json -> main.post { onRokuStatus(np, json) } }
                np = NowPlaying(tv, title, tab.url, !direct, session.sid)
                playing?.let { stopQuietly(it) }
                playing = np
                val url = if (direct) cand.url else Relay.relayUrl(session.sid, cand.url, host)
                if (!direct) CastService.start(ctx, tv.name)

                when (tv.type) {
                    Tv.Type.ROKU -> withContext(Dispatchers.IO) {
                        Roku.play(tv.address, mapOf(
                            "url" to url, "fmt" to cand.kind, "title" to title, "sid" to session.sid,
                            "cb" to Relay.statusUrl(session.sid, host),
                            "pos" to if (position > 1) position.toInt() else null,
                        ))
                    }
                    Tv.Type.DLNA -> {
                        withContext(Dispatchers.IO) { Dlna.play(tv, url, title, cand.kind, position) }
                        poll(np)
                    }
                    Tv.Type.CAST -> Chromecast.play(ctx, tv, url, cand.kind, title, position) { st, pos, dur ->
                        np.state = st; if (pos > 0) np.position = pos; if (dur > 0) np.duration = dur
                    }
                }
                tab.toPage("pause")
                remember(Watched(title, tab.url, position, System.currentTimeMillis()))
            } catch (e: Exception) {
                error = e.message ?: "Couldn't reach the TV."
                playing = null
                CastService.stop(ctx)
            } finally {
                sending = null
            }
        }
    }

    private fun castHost(): String {
        // Any address on the Wi-Fi works for a Chromecast; pick the phone's.
        return Lan.localAddressFor("192.168.1.1")
    }

    private fun onRokuStatus(np: NowPlaying, json: JSONObject) {
        if (playing !== np) return
        json.optString("state").takeIf { it.isNotBlank() }?.let { np.state = it }
        json.optDouble("position", -1.0).takeIf { it >= 0 }?.let { np.position = it }
        json.optDouble("duration", -1.0).takeIf { it > 0 }?.let { np.duration = it }
        if (np.state == "finished" || np.state == "stopped" || np.state == "error") {
            if (np.state == "error") error = json.optString("error").ifBlank { "The TV couldn't play this video." }
            end(np)
        }
    }

    private fun poll(np: NowPlaying) {
        poller?.cancel()
        poller = scope.launch {
            var idle = 0
            while (playing === np) {
                delay(1000)
                val s = withContext(Dispatchers.IO) { runCatching { Dlna.status(np.tv) }.getOrNull() } ?: continue
                np.state = s.first
                if (s.second > 0) np.position = s.second
                if (s.third > 0) np.duration = s.third
                if (s.first == "stopped") { if (++idle > 6) end(np) } else idle = 0
            }
        }
    }

    private fun end(np: NowPlaying) {
        if (playing !== np) return
        remember(Watched(np.title, np.pageUrl, np.position, System.currentTimeMillis()))
        playing = null
        Relay.removeSession(np.sid)
        if (!Relay.hasSessions()) CastService.stop(BeamlineApp.instance)
    }

    // ------------------------------------------------------------------ controls

    fun control(ctx: Context, action: String, value: Double = 0.0) {
        val np = playing ?: return
        val tv = np.tv
        scope.launch {
            try {
                withContext(if (tv.type == Tv.Type.CAST) Dispatchers.Main else Dispatchers.IO) {
                    when (action) {
                        "toggle" -> if (np.state == "paused") resume(ctx, tv) else pause(ctx, tv)
                        "play" -> resume(ctx, tv)
                        "pause" -> pause(ctx, tv)
                        "skip" -> seek(ctx, tv, (np.position + value).coerceAtLeast(0.0))
                        "seek" -> seek(ctx, tv, value)
                        "stop" -> stopTv(ctx, tv)
                    }
                }
                when (action) {
                    "toggle" -> np.state = if (np.state == "paused") "playing" else "paused"
                    "play" -> np.state = "playing"
                    "pause" -> np.state = "paused"
                    "skip" -> np.position = (np.position + value).coerceAtLeast(0.0)
                    "seek" -> np.position = value
                    "stop" -> end(np)
                }
            } catch (e: Exception) {
                error = e.message
            }
        }
    }

    private fun pause(ctx: Context, tv: Tv) = when (tv.type) {
        Tv.Type.ROKU -> Roku.command(tv.address, "pause"); Tv.Type.DLNA -> Dlna.pause(tv); Tv.Type.CAST -> Chromecast.pause(ctx)
    }
    private fun resume(ctx: Context, tv: Tv) = when (tv.type) {
        Tv.Type.ROKU -> Roku.command(tv.address, "play"); Tv.Type.DLNA -> Dlna.resume(tv); Tv.Type.CAST -> Chromecast.resume(ctx)
    }
    private fun seek(ctx: Context, tv: Tv, sec: Double) = when (tv.type) {
        Tv.Type.ROKU -> Roku.command(tv.address, "seek", mapOf("pos" to sec.toInt())); Tv.Type.DLNA -> Dlna.seek(tv, sec); Tv.Type.CAST -> Chromecast.seek(ctx, sec)
    }
    private fun stopTv(ctx: Context, tv: Tv) = when (tv.type) {
        Tv.Type.ROKU -> Roku.command(tv.address, "stop"); Tv.Type.DLNA -> Dlna.stop(tv); Tv.Type.CAST -> Chromecast.stop(ctx)
    }

    private fun stopQuietly(np: NowPlaying) {
        playing = null
        Relay.removeSession(np.sid)
    }

    // ------------------------------------------------------------------ continue watching

    val history = mutableStateListOf<Watched>().also { list ->
        runCatching {
            val arr = JSONArray(BeamlineApp.prefs.getString("watched", "[]"))
            for (i in 0 until arr.length()) arr.getJSONObject(i).let {
                list += Watched(it.getString("title"), it.getString("url"), it.optDouble("pos", 0.0), it.optLong("at"))
            }
        }
    }

    private fun remember(w: Watched) {
        if (w.url.isBlank()) return
        history.removeAll { it.url == w.url }
        history.add(0, w)
        while (history.size > 12) history.removeAt(history.size - 1)
        val arr = JSONArray()
        history.forEach { arr.put(JSONObject().put("title", it.title).put("url", it.url).put("pos", it.position).put("at", it.at)) }
        BeamlineApp.prefs.edit().putString("watched", arr.toString()).apply()
    }
}
