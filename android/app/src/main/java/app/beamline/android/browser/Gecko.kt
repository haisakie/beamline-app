package app.beamline.android.browser

import android.content.Context
import android.util.Log
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.beamline.android.BeamlineApp
import org.mozilla.geckoview.ContentBlocking
import org.mozilla.geckoview.GeckoRuntime
import org.mozilla.geckoview.GeckoRuntimeSettings
import org.mozilla.geckoview.WebExtension
import org.mozilla.geckoview.WebExtensionController

/**
 * One Gecko engine for the whole app, with:
 *  - Firefox's strict tracking protection and Safe Browsing (malware/phishing),
 *  - uBlock Origin built in (full filter lists, cosmetic filtering, scriptlets),
 *  - Beamline's video finder extension.
 */
object Gecko {
    private const val TAG = "Beamline"
    private var rt: GeckoRuntime? = null

    var finder: WebExtension? = null
        private set
    var ublock by mutableStateOf<WebExtension?>(null)
        private set
    var shieldOn by mutableStateOf(BeamlineApp.prefs.getBoolean("shield", true))
        private set

    /** Called each time an extension finishes loading, so tabs can hook into it. */
    val listeners = mutableListOf<() -> Unit>()
    private fun changed() = listeners.toList().forEach { it() }

    fun runtime(ctx: Context): GeckoRuntime {
        rt?.let { return it }
        val blocking = ContentBlocking.Settings.Builder()
            .antiTracking(ContentBlocking.AntiTracking.STRICT)
            .safeBrowsing(ContentBlocking.SafeBrowsing.DEFAULT)
            .cookieBehavior(ContentBlocking.CookieBehavior.ACCEPT_FIRST_PARTY_AND_ISOLATE_OTHERS)
            .build()
        val settings = GeckoRuntimeSettings.Builder()
            .contentBlocking(blocking)
            .aboutConfigEnabled(false)
            .build()
        val r = GeckoRuntime.create(ctx.applicationContext, settings)
        rt = r

        val ctl = r.webExtensionController
        ctl.ensureBuiltIn("resource://android/assets/finder/", "finder@beamline.app").accept({ ext ->
            finder = ext
            changed()
        }, { e -> Log.e(TAG, "Video finder failed to load", e) })

        ctl.ensureBuiltIn("resource://android/assets/ublock/", "uBlock0@raymondhill.net").accept({ ext ->
            ublock = ext
            if (ext != null && !shieldOn) ctl.disable(ext, WebExtensionController.EnableSource.USER)
            changed()
        }, { e -> Log.e(TAG, "uBlock Origin failed to load", e) })
        return r
    }

    fun setShield(on: Boolean) {
        shieldOn = on
        BeamlineApp.prefs.edit().putBoolean("shield", on).apply()
        val ext = ublock ?: return
        val ctl = rt?.webExtensionController ?: return
        val result = if (on) ctl.enable(ext, WebExtensionController.EnableSource.USER)
        else ctl.disable(ext, WebExtensionController.EnableSource.USER)
        result.accept({ updated -> if (updated != null) ublock = updated }, { })
    }

    /** uBlock Origin's own settings page (filter lists, trusted sites). */
    val shieldSettingsUrl: String? get() = ublock?.metaData?.optionsPageUrl
}
