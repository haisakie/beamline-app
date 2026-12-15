package app.beamline.android.browser

import android.app.Activity
import android.app.AlertDialog
import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Environment
import android.webkit.URLUtil
import android.widget.EditText
import android.widget.Toast
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.beamline.android.BeamlineApp
import org.json.JSONArray
import org.json.JSONObject
import org.mozilla.geckoview.AllowOrDeny
import org.mozilla.geckoview.GeckoResult
import org.mozilla.geckoview.GeckoSession
import org.mozilla.geckoview.GeckoSession.NavigationDelegate
import org.mozilla.geckoview.GeckoSession.PermissionDelegate
import org.mozilla.geckoview.GeckoSession.PromptDelegate
import org.mozilla.geckoview.GeckoSessionSettings
import org.mozilla.geckoview.WebExtension
import org.mozilla.geckoview.WebResponse

/** Tabs, navigation and everything the engine asks the app. */
object Browser {
    val tabs = mutableStateListOf<Tab>()
    var current by mutableStateOf<Tab?>(null)
        private set
    var activity: Activity? = null
    private var nextId = 1L
    private lateinit var app: Context

    fun init(ctx: Context) {
        if (::app.isInitialized) return
        app = ctx.applicationContext
        Gecko.runtime(app)
        Gecko.listeners += { tabs.forEach { hook(it) } }
        restore()
        if (tabs.isEmpty()) newTab(null)
    }

    // ---------------------------------------------------------------- tabs

    fun newTab(url: String?, select: Boolean = true, session: GeckoSession? = null): Tab {
        val s = session ?: GeckoSession(GeckoSessionSettings.Builder().usePrivateMode(false).build())
        val tab = Tab(nextId++, s)
        delegates(tab)
        if (!s.isOpen) s.open(Gecko.runtime(app))
        hook(tab)
        tabs += tab
        if (url != null) s.loadUri(url)
        if (select || current == null) select(tab) else s.setActive(false)
        save()
        return tab
    }

    fun select(tab: Tab) {
        current?.takeIf { it != tab }?.session?.setActive(false)
        current = tab
        tab.session.setActive(true)
    }

    fun close(tab: Tab) {
        val i = tabs.indexOf(tab)
        if (i < 0) return
        tabs.removeAt(i)
        tab.session.close()
        if (tabs.isEmpty()) newTab(null)
        else if (current == tab) select(tabs[minOf(i, tabs.size - 1)])
        save()
    }

    fun load(text: String, tab: Tab? = current) {
        val t = tab ?: newTab(null)
        t.session.loadUri(toUrl(text))
    }

    fun toUrl(text: String): String {
        val s = text.trim()
        if (s.isEmpty()) return "about:blank"
        if (Regex("^[a-z][a-z0-9+.-]*://", RegexOption.IGNORE_CASE).containsMatchIn(s) || s.startsWith("about:")) return s
        if (!s.contains(' ') && Regex("^[^/]+\\.[a-z]{2,}(:\\d+)?(/.*)?$", RegexOption.IGNORE_CASE).matches(s)) return "https://$s"
        if (Regex("^\\d{1,3}(\\.\\d{1,3}){3}(:\\d+)?(/.*)?$").matches(s)) return "http://$s"
        return "https://duckduckgo.com/?q=" + Uri.encode(s)
    }

    private fun save() {
        val arr = JSONArray()
        tabs.forEach { if (!it.isStart) arr.put(it.url) }
        BeamlineApp.prefs.edit()
            .putString("tabs", arr.toString())
            .putInt("current", tabs.indexOf(current).coerceAtLeast(0))
            .apply()
    }

    private fun restore() {
        val arr = runCatching { JSONArray(BeamlineApp.prefs.getString("tabs", "[]")) }.getOrNull() ?: return
        val cur = BeamlineApp.prefs.getInt("current", 0)
        for (i in 0 until arr.length()) newTab(arr.getString(i), select = i == cur.coerceAtMost(arr.length() - 1))
    }

    // ---------------------------------------------------------------- extensions

    private fun hook(tab: Tab) {
        val finder = Gecko.finder
        if (finder != null && !tab.hookedFinder) {
            tab.hookedFinder = true
            tab.session.webExtensionController.setMessageDelegate(finder, object : WebExtension.MessageDelegate {
                override fun onConnect(port: WebExtension.Port) {
                    tab.port = port
                    port.setDelegate(object : WebExtension.PortDelegate {
                        override fun onPortMessage(message: Any, port: WebExtension.Port) = onFinderMessage(tab, message)
                        override fun onDisconnect(port: WebExtension.Port) { if (tab.port == port) tab.port = null }
                    })
                }
            }, "beamline")
        }
        val ublock = Gecko.ublock
        if (ublock != null && !tab.hookedShield) {
            tab.hookedShield = true
            tab.session.webExtensionController.setActionDelegate(ublock, object : WebExtension.ActionDelegate {
                override fun onBrowserAction(extension: WebExtension, session: GeckoSession?, action: WebExtension.Action) {
                    tab.blocked = action.badgeText ?: ""
                }
            })
        }
    }

    private fun onFinderMessage(tab: Tab, message: Any) {
        val m = message as? JSONObject ?: return
        when (m.optString("type")) {
            "stream" -> {
                val h = m.optJSONObject("headers")
                val headers = mutableMapOf<String, String>()
                h?.keys()?.forEach { k -> headers[k] = h.optString(k) }
                tab.finder.onStream(m.optString("url"), m.optString("kind"), m.optLong("size"), headers)
            }
            "playing" -> tab.finder.onPlaying(VideoFinder.Playing(
                m.optString("src"), m.optDouble("time", 0.0), m.optDouble("duration", 0.0),
                m.optInt("width"), m.optInt("height"), m.optBoolean("paused", false),
            ))
        }
        tab.refreshVideo()
    }

    // ---------------------------------------------------------------- engine delegates

    private fun delegates(tab: Tab) {
        val s = tab.session
        s.navigationDelegate = object : NavigationDelegate {
            override fun onLocationChange(session: GeckoSession, url: String?, perms: MutableList<PermissionDelegate.ContentPermission>, hasUserGesture: Boolean) {
                val new = url ?: ""
                if (sameDocument(tab.url, new).not()) { tab.finder.reset(); tab.refreshVideo(); tab.blocked = "" }
                tab.url = new
                save()
            }
            override fun onCanGoBack(session: GeckoSession, canGoBack: Boolean) { tab.canBack = canGoBack }
            override fun onCanGoForward(session: GeckoSession, canGoForward: Boolean) { tab.canForward = canGoForward }

            override fun onLoadRequest(session: GeckoSession, request: NavigationDelegate.LoadRequest): GeckoResult<AllowOrDeny>? {
                val uri = request.uri
                if (uri.startsWith("http:") || uri.startsWith("https:") || uri.startsWith("about:") ||
                    uri.startsWith("data:") || uri.startsWith("blob:") || uri.startsWith("moz-extension:") ||
                    uri.startsWith("resource:")) return null
                // Other apps (intent:, market:, tel:...) only on a real tap: stops ad redirects into the Play Store.
                if (request.hasUserGesture) openExternally(uri)
                return GeckoResult.fromValue(AllowOrDeny.DENY)
            }

            override fun onNewSession(session: GeckoSession, uri: String): GeckoResult<GeckoSession>? {
                // Gecko's pop-up blocker already stopped windows the user didn't ask for.
                val ns = GeckoSession(GeckoSessionSettings.Builder().build())
                val t = Tab(nextId++, ns)
                delegates(t)
                tabs += t
                hook(t)
                select(t)
                return GeckoResult.fromValue(ns)
            }
        }

        s.progressDelegate = object : GeckoSession.ProgressDelegate {
            override fun onPageStart(session: GeckoSession, url: String) { tab.progress = 5 }
            override fun onPageStop(session: GeckoSession, success: Boolean) { tab.progress = 100 }
            override fun onProgressChange(session: GeckoSession, progress: Int) { tab.progress = progress }
            override fun onSecurityChange(session: GeckoSession, securityInfo: GeckoSession.ProgressDelegate.SecurityInformation) {
                tab.secure = securityInfo.isSecure
            }
        }

        s.contentDelegate = object : GeckoSession.ContentDelegate {
            override fun onTitleChange(session: GeckoSession, title: String?) { tab.title = title ?: "" }
            override fun onFullScreen(session: GeckoSession, fullScreen: Boolean) { tab.fullscreen = fullScreen }
            override fun onCloseRequest(session: GeckoSession) { close(tab) }
            override fun onExternalResponse(session: GeckoSession, response: WebResponse) { download(response) }
            override fun onCrash(session: GeckoSession) { session.close(); restart(tab) }
            override fun onKill(session: GeckoSession) { restart(tab) }
        }

        // Beamline Shield: no notification, location or camera prompts; autoplay is fine.
        s.permissionDelegate = object : PermissionDelegate {
            override fun onContentPermissionRequest(session: GeckoSession, perm: PermissionDelegate.ContentPermission): GeckoResult<Int>? {
                val allow = perm.permission == PermissionDelegate.PERMISSION_AUTOPLAY_AUDIBLE ||
                    perm.permission == PermissionDelegate.PERMISSION_AUTOPLAY_INAUDIBLE
                return GeckoResult.fromValue(
                    if (allow) PermissionDelegate.ContentPermission.VALUE_ALLOW else PermissionDelegate.ContentPermission.VALUE_DENY,
                )
            }
            override fun onAndroidPermissionsRequest(session: GeckoSession, permissions: Array<out String>?, callback: PermissionDelegate.Callback) = callback.reject()
            override fun onMediaPermissionRequest(
                session: GeckoSession, uri: String,
                video: Array<out PermissionDelegate.MediaSource>?, audio: Array<out PermissionDelegate.MediaSource>?,
                callback: PermissionDelegate.MediaCallback,
            ) = callback.reject()
        }

        s.promptDelegate = Prompts
    }

    private fun sameDocument(a: String, b: String) = a.substringBefore('#') == b.substringBefore('#')

    private fun restart(tab: Tab) {
        val url = tab.url
        val i = tabs.indexOf(tab)
        if (i < 0) return
        tabs.removeAt(i)
        val t = newTab(url.ifBlank { null }, select = current == tab)
        tabs.remove(t)
        tabs.add(i, t)
    }

    private fun openExternally(uri: String) {
        val a = activity ?: return
        runCatching {
            val intent = if (uri.startsWith("intent:")) Intent.parseUri(uri, Intent.URI_INTENT_SCHEME) else Intent(Intent.ACTION_VIEW, Uri.parse(uri))
            intent.addCategory(Intent.CATEGORY_BROWSABLE)
            intent.component = null
            intent.selector = null
            a.startActivity(intent)
        }
    }

    private fun download(r: WebResponse) {
        runCatching { r.body?.close() }
        val url = r.uri
        if (!url.startsWith("http")) return
        val disposition = r.headers["Content-Disposition"] ?: r.headers["content-disposition"]
        val mime = r.headers["Content-Type"] ?: r.headers["content-type"]
        val name = URLUtil.guessFileName(url, disposition, mime)
        // Shield: no silent program downloads.
        if (Regex("\\.(apk|exe|msi|bat|scr|cmd|vbs|jar)$", RegexOption.IGNORE_CASE).containsMatchIn(name)) {
            val a = activity ?: return
            AlertDialog.Builder(a)
                .setTitle("Download $name?")
                .setMessage("This is a program file. Only download it if you trust this site.")
                .setPositiveButton("Download") { _, _ -> enqueue(url, name, mime) }
                .setNegativeButton("Cancel", null)
                .show()
            return
        }
        enqueue(url, name, mime)
    }

    private fun enqueue(url: String, name: String, mime: String?) {
        val dm = app.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
        val req = DownloadManager.Request(Uri.parse(url))
            .setTitle(name)
            .setMimeType(mime)
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            .setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, name)
        runCatching { dm.enqueue(req) }
        Toast.makeText(app, "Downloading $name", Toast.LENGTH_SHORT).show()
    }

    // ---------------------------------------------------------------- page dialogs

    private object Prompts : PromptDelegate {
        private fun <T> dialog(build: (AlertDialog.Builder, GeckoResult<T>) -> Unit, onCancel: (GeckoResult<T>) -> Unit): GeckoResult<T>? {
            val a = Browser.activity ?: return null
            val r = GeckoResult<T>()
            a.runOnUiThread {
                val b = AlertDialog.Builder(a).setOnCancelListener { runCatching { onCancel(r) } }
                build(b, r)
                b.show()
            }
            return r
        }

        override fun onAlertPrompt(session: GeckoSession, prompt: PromptDelegate.AlertPrompt): GeckoResult<PromptDelegate.PromptResponse>? =
            dialog({ b, r ->
                b.setMessage(prompt.message ?: "").setPositiveButton("OK") { _, _ -> r.complete(prompt.dismiss()) }
            }, { r -> r.complete(prompt.dismiss()) })

        override fun onButtonPrompt(session: GeckoSession, prompt: PromptDelegate.ButtonPrompt): GeckoResult<PromptDelegate.PromptResponse>? =
            dialog({ b, r ->
                b.setMessage(prompt.message ?: "")
                    .setPositiveButton("OK") { _, _ -> r.complete(prompt.confirm(PromptDelegate.ButtonPrompt.Type.POSITIVE)) }
                    .setNegativeButton("Cancel") { _, _ -> r.complete(prompt.confirm(PromptDelegate.ButtonPrompt.Type.NEGATIVE)) }
            }, { r -> r.complete(prompt.dismiss()) })

        override fun onTextPrompt(session: GeckoSession, prompt: PromptDelegate.TextPrompt): GeckoResult<PromptDelegate.PromptResponse>? {
            val a = Browser.activity ?: return null
            return dialog({ b, r ->
                val input = EditText(a).apply { setText(prompt.defaultValue ?: "") }
                b.setMessage(prompt.message ?: "").setView(input)
                    .setPositiveButton("OK") { _, _ -> r.complete(prompt.confirm(input.text.toString())) }
                    .setNegativeButton("Cancel") { _, _ -> r.complete(prompt.dismiss()) }
            }, { r -> r.complete(prompt.dismiss()) })
        }

        override fun onChoicePrompt(session: GeckoSession, prompt: PromptDelegate.ChoicePrompt): GeckoResult<PromptDelegate.PromptResponse>? {
            val flat = mutableListOf<PromptDelegate.ChoicePrompt.Choice>()
            fun walk(list: Array<out PromptDelegate.ChoicePrompt.Choice>) {
                list.forEach { c -> if (c.items != null) walk(c.items!!) else if (!c.separator) flat += c }
            }
            walk(prompt.choices)
            val labels = flat.map { it.label }.toTypedArray()
            return if (prompt.type == PromptDelegate.ChoicePrompt.Type.MULTIPLE) {
                val checked = flat.map { it.selected }.toBooleanArray()
                dialog({ b, r ->
                    b.setMultiChoiceItems(labels, checked) { _, i, v -> checked[i] = v }
                        .setPositiveButton("OK") { _, _ -> r.complete(prompt.confirm(flat.filterIndexed { i, _ -> checked[i] }.toTypedArray())) }
                }, { r -> r.complete(prompt.dismiss()) })
            } else {
                dialog({ b, r ->
                    b.setSingleChoiceItems(labels, flat.indexOfFirst { it.selected }) { d, i ->
                        r.complete(prompt.confirm(flat[i])); d.dismiss()
                    }
                }, { r -> r.complete(prompt.dismiss()) })
            }
        }
    }
}
