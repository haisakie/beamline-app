package app.beamline.android.browser

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.widget.Toast
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.beamline.android.tv.TvHub
import org.json.JSONObject
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoSession.PermissionDelegate
import org.mozilla.geckoview.GeckoSessionSettings
import org.mozilla.geckoview.WebExtension

/**
 * Watch Together on the phone. The room, sync, chat and stream viewer are the
 * same page the PC app uses (bundled in the video-finder extension). This
 * class runs that page and answers its questions about the video: the one
 * in the current tab, or on the TV if it was sent there.
 */
object Watch {
    var session: GeckoSession? = null
        private set
    var visible by mutableStateOf(false)
        private set
    var full by mutableStateOf(false)
        private set
    var joined by mutableStateOf(false)
        private set

    private var port: WebExtension.Port? = null
    private var hooked = false
    private val main = Handler(Looper.getMainLooper())
    private lateinit var app: Context

    fun open(ctx: Context) {
        app = ctx.applicationContext
        val ext = Gecko.finder ?: run { Toast.makeText(ctx, "One moment, Beamline is still starting.", Toast.LENGTH_SHORT).show(); return }
        hook(ext)
        if (session == null) {
            val s = GeckoSession(GeckoSessionSettings.Builder().build())
            s.permissionDelegate = object : PermissionDelegate {
                override fun onContentPermissionRequest(session: GeckoSession, perm: PermissionDelegate.ContentPermission): GeckoResult<Int>? =
                    GeckoResult.fromValue(
                        if (perm.permission == PermissionDelegate.PERMISSION_AUTOPLAY_AUDIBLE || perm.permission == PermissionDelegate.PERMISSION_AUTOPLAY_INAUDIBLE)
                            PermissionDelegate.ContentPermission.VALUE_ALLOW else PermissionDelegate.ContentPermission.VALUE_DENY,
                    )
            }
            s.open(Gecko.runtime(app))
            s.loadUri(ext.metaData.baseUrl + "watch/watch.html")
            session = s
        }
        visible = true
        send(JSONObject().put("event", "open"))
    }

    fun hide() {
        visible = false
        full = false
        send(JSONObject().put("event", "hidden"))
    }

    private fun send(msg: JSONObject) { runCatching { port?.postMessage(msg) } }

    private fun hook(ext: WebExtension) {
        if (hooked) return
        hooked = true
        ext.setMessageDelegate(object : WebExtension.MessageDelegate {
            override fun onConnect(p: WebExtension.Port) {
                port = p
                p.setDelegate(object : WebExtension.PortDelegate {
                    override fun onPortMessage(message: Any, port: WebExtension.Port) {
                        val m = message as? JSONObject ?: return
                        main.post { handle(m) }
                    }
                    override fun onDisconnect(port: WebExtension.Port) { if (this@Watch.port == port) this@Watch.port = null }
                })
            }
        }, "beamline-watch")
    }

    private fun reply(id: Int, value: Any?) {
        send(JSONObject().put("reply", id).put("value", value ?: JSONObject.NULL))
    }

    private fun handle(m: JSONObject) {
        val id = m.optInt("id")
        val data = m.opt("data")
        when (m.optString("type")) {
            "state" -> reply(id, state())
            "cmd" -> {
                val d = data as? JSONObject
                command(d?.optString("op") ?: "", d?.optDouble("t", 0.0) ?: 0.0)
                reply(id, true)
            }
            "layout" -> {
                when (data as? String) {
                    "hidden" -> { visible = false; full = false }
                    "full" -> { visible = true; full = true; joined = true }
                    else -> { visible = true; full = false; joined = true }
                }
                reply(id, true)
            }
            "notify" -> {
                Toast.makeText(app, (data as? String) ?: "", Toast.LENGTH_SHORT).show()
                reply(id, true)
            }
            else -> reply(id, null)   // no stream sharing from the phone yet
        }
    }

    private fun state(): JSONObject {
        val np = TvHub.playing
        if (np != null) {
            return JSONObject().put("ready", true).put("paused", np.state == "paused")
                .put("t", np.position).put("duration", np.duration).put("title", np.title).put("tv", true)
        }
        val tab = Browser.current ?: return JSONObject().put("ready", false)
        val p = tab.finder.playing ?: return JSONObject().put("ready", false).put("title", tab.title)
        val t = p.time + if (p.paused) 0.0 else (System.currentTimeMillis() - p.at) / 1000.0
        return JSONObject().put("ready", true).put("paused", p.paused).put("t", t)
            .put("duration", p.duration).put("title", tab.title).put("url", tab.url)
    }

    private fun command(op: String, t: Double) {
        if (TvHub.playing != null) {
            when (op) {
                "play" -> TvHub.control(app, "play")
                "pause" -> TvHub.control(app, "pause")
                "seek" -> TvHub.control(app, "seek", t)
            }
            return
        }
        val tab = Browser.current ?: return
        when (op) {
            "play", "pause" -> tab.toPage(op)
            "seek" -> tab.toPage("seek", mapOf("pos" to t))
        }
    }
}
