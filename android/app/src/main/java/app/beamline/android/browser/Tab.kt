package app.beamline.android.browser

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import org.json.JSONObject
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.WebExtension

class Tab(val id: Long, val session: GeckoSession) {
    var url by mutableStateOf("")
    var title by mutableStateOf("")
    var canBack by mutableStateOf(false)
    var canForward by mutableStateOf(false)
    var progress by mutableIntStateOf(100)
    var secure by mutableStateOf(false)
    var blocked by mutableStateOf("")
    var fullscreen by mutableStateOf(false)
    var videoLabel by mutableStateOf("")

    val finder = VideoFinder()
    var port: WebExtension.Port? = null
    var hookedFinder = false
    var hookedShield = false

    val isStart get() = url.isBlank() || url == "about:blank"
    val host: String get() = runCatching { android.net.Uri.parse(url).host?.removePrefix("www.") ?: "" }.getOrDefault("")

    fun refreshVideo() { videoLabel = finder.label() }

    /** Tell the page (every frame) something, e.g. pause its video. */
    fun toPage(cmd: String, extra: Map<String, Any> = emptyMap()) {
        val msg = JSONObject().put("cmd", cmd)
        extra.forEach { (k, v) -> msg.put(k, v) }
        runCatching { port?.postMessage(msg) }
    }
}
