package app.beamline.android

import android.Manifest
import android.content.Context
import android.content.Intent
import android.os.Build
import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.compose.setContent
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.rememberCoroutineScope
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import app.beamline.android.browser.Browser
import app.beamline.android.browser.Watch
import app.beamline.android.tv.TvHub
import app.beamline.android.ui.BeamlineTheme
import app.beamline.android.ui.BrowserScreen
import app.beamline.android.vpn.Warp
import kotlinx.coroutines.launch

object BuildConfigInfo {
    fun version(ctx: Context): String = runCatching { ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName }.getOrNull() ?: ""
}

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        WindowCompat.setDecorFitsSystemWindows(window, false)
        Browser.init(this)
        Browser.activity = this
        handle(intent)

        setContent {
            BeamlineTheme {
                val scope = rememberCoroutineScope()
                val vpnPermission = rememberLauncherForActivityResult(ActivityResultContracts.StartActivityForResult()) { result ->
                    if (result.resultCode == RESULT_OK) scope.launch { Warp.connect(this@MainActivity) }
                }
                val notifPermission = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }

                LaunchedEffect(Unit) {
                    TvHub.scan(this@MainActivity)
                    if (Warp.wanted && Warp.permissionIntent(this@MainActivity) == null) Warp.connect(this@MainActivity)
                    if (Build.VERSION.SDK_INT >= 33) notifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
                }

                val tab = Browser.current
                LaunchedEffect(tab?.fullscreen) {
                    val ctl = WindowInsetsControllerCompat(window, window.decorView)
                    if (tab?.fullscreen == true) {
                        ctl.systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
                        ctl.hide(WindowInsetsCompat.Type.systemBars())
                    } else ctl.show(WindowInsetsCompat.Type.systemBars())
                }

                BackHandler(enabled = Watch.visible || (tab != null && (tab.fullscreen || tab.canBack))) {
                    if (Watch.visible) { Watch.hide(); return@BackHandler }
                    val t = Browser.current ?: return@BackHandler
                    if (t.fullscreen) t.session.exitFullScreen() else t.session.goBack()
                }

                BrowserScreen(onVpn = { on ->
                    if (on) {
                        val ask = Warp.permissionIntent(this@MainActivity)
                        if (ask != null) vpnPermission.launch(ask) else scope.launch { Warp.connect(this@MainActivity) }
                    } else scope.launch { Warp.disconnect() }
                })
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        handle(intent)
    }

    override fun onResume() {
        super.onResume()
        Browser.activity = this
    }

    override fun onDestroy() {
        if (Browser.activity === this) Browser.activity = null
        super.onDestroy()
    }

    private fun handle(intent: Intent?) {
        val url = when (intent?.action) {
            Intent.ACTION_VIEW -> intent.dataString
            Intent.ACTION_SEND -> intent.getStringExtra(Intent.EXTRA_TEXT)?.let { t ->
                Regex("https?://\\S+").find(t)?.value ?: t
            }
            else -> null
        } ?: return
        Browser.newTab(Browser.toUrl(url))
    }
}
