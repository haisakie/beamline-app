package app.beamline.android.ui

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.systemBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.ArrowForward
import androidx.compose.material.icons.rounded.Cast
import androidx.compose.material.icons.rounded.CastConnected
import androidx.compose.material.icons.rounded.Groups
import androidx.compose.material.icons.rounded.Lock
import androidx.compose.material.icons.rounded.MoreVert
import androidx.compose.material.icons.rounded.Public
import androidx.compose.material.icons.rounded.Search
import androidx.compose.material.icons.rounded.Shield
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import app.beamline.android.R
import app.beamline.android.browser.Browser
import app.beamline.android.browser.Tab
import app.beamline.android.browser.Watch
import app.beamline.android.tv.TvHub
import app.beamline.android.vpn.Warp
import org.mozilla.geckoview.GeckoView

enum class Sheet { TV, SHIELD, VPN, TABS, MENU }

@Composable
fun BrowserScreen(onVpn: (Boolean) -> Unit) {
    val tab = Browser.current ?: return
    var sheet by remember { mutableStateOf<Sheet?>(null) }
    val ctx = LocalContext.current
    val full = tab.fullscreen

    Column(
        Modifier.fillMaxSize().background(C.night)
            .then(if (full) Modifier else Modifier.systemBarsPadding().imePadding()),
    ) {
        if (!full) TopBar(tab, onShield = { sheet = Sheet.SHIELD }, onVpn = { sheet = Sheet.VPN })
        Box(Modifier.weight(1f).fillMaxWidth()) {
            if (tab.isStart) StartPage(tab) else if (!Watch.visible) GeckoHost(tab)
            if (tab.progress < 100) {
                LinearProgressIndicator(
                    progress = { tab.progress / 100f },
                    modifier = Modifier.fillMaxWidth().height(2.dp),
                    color = C.lavender, trackColor = C.dusk,
                )
            }
        }
        if (!full) BottomBar(
            tab,
            onSend = { sheet = Sheet.TV; TvHub.scan(ctx) },
            onTabs = { sheet = Sheet.TABS },
            onMenu = { sheet = Sheet.MENU },
        )
    }

    if (Watch.visible) WatchOverlay()

    when (sheet) {
        Sheet.TV -> TvSheet(tab) { sheet = null }
        Sheet.SHIELD -> ShieldSheet(tab) { sheet = null }
        Sheet.VPN -> VpnSheet(onVpn) { sheet = null }
        Sheet.TABS -> TabsSheet { sheet = null }
        Sheet.MENU -> MenuSheet(tab) { sheet = null }
        null -> {}
    }
}

/** Watch Together's room (chat, sync, a friend's stream) over the browser. */
@Composable
private fun WatchOverlay() {
    val s = Watch.session ?: return
    Box(Modifier.fillMaxSize().background(C.dusk).systemBarsPadding().imePadding()) {
        AndroidView(
            factory = { c -> GeckoView(c).apply { setViewBackend(GeckoView.BACKEND_TEXTURE_VIEW); setSession(s) } },
            modifier = Modifier.fillMaxSize(),
        )
    }
}

@Composable
private fun GeckoHost(tab: Tab) {
    AndroidView(
        factory = { c -> GeckoView(c).apply { setSession(tab.session) } },
        update = { v -> if (v.session !== tab.session) { v.releaseSession(); v.setSession(tab.session) } },
        modifier = Modifier.fillMaxSize(),
    )
}

// ---------------------------------------------------------------- top bar

@Composable
private fun TopBar(tab: Tab, onShield: () -> Unit, onVpn: () -> Unit) {
    val focus = LocalFocusManager.current
    var editing by remember { mutableStateOf(false) }
    var field by remember { mutableStateOf(TextFieldValue("")) }

    Row(
        Modifier.fillMaxWidth().background(C.dusk).padding(horizontal = 10.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(
            Modifier.weight(1f).height(44.dp).clip(RoundedCornerShape(14.dp)).background(C.night)
                .border(1.dp, if (editing) C.lavender.copy(alpha = .6f) else C.line.copy(alpha = .0f), RoundedCornerShape(14.dp))
                .padding(start = 12.dp, end = 4.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(
                when { editing || tab.isStart -> Icons.Rounded.Search; tab.secure -> Icons.Rounded.Lock; else -> Icons.Rounded.Public },
                null, tint = if (tab.secure && !editing) C.muted else C.faint, modifier = Modifier.size(17.dp),
            )
            Spacer(Modifier.width(8.dp))
            BasicTextField(
                value = if (editing) field else TextFieldValue(display(tab)),
                onValueChange = { field = it },
                singleLine = true,
                textStyle = MaterialTheme.typography.bodyLarge.copy(color = C.text, fontSize = 15.sp),
                cursorBrush = SolidColor(C.lavender),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Uri, imeAction = ImeAction.Go),
                keyboardActions = KeyboardActions(onGo = {
                    Browser.load(field.text, tab); focus.clearFocus()
                }),
                modifier = Modifier.weight(1f).onFocusChanged {
                    if (it.isFocused && !editing) {
                        val u = if (tab.isStart) "" else tab.url
                        field = TextFieldValue(u, TextRange(0, u.length))
                    }
                    editing = it.isFocused
                },
                decorationBox = { inner ->
                    Box(contentAlignment = Alignment.CenterStart) {
                        if ((editing && field.text.isEmpty()) || (!editing && tab.isStart)) {
                            Text("Search or enter address", color = C.faint, style = MaterialTheme.typography.bodyLarge, fontSize = 15.sp)
                        }
                        inner()
                    }
                },
            )
            if (!editing && !tab.isStart) {
                val on = app.beamline.android.browser.Gecko.shieldOn
                Row(
                    Modifier.clip(RoundedCornerShape(10.dp)).clickable(onClick = onShield).padding(horizontal = 8.dp, vertical = 6.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(Icons.Rounded.Shield, "Shield", tint = if (on) C.safe else C.faint, modifier = Modifier.size(17.dp))
                    if (on && tab.blocked.isNotBlank()) {
                        Spacer(Modifier.width(4.dp))
                        Text(tab.blocked, color = C.safe, style = MaterialTheme.typography.labelMedium)
                    }
                }
            }
        }
        if (Watch.joined) {
            Spacer(Modifier.width(8.dp))
            val ctx = LocalContext.current
            Box(
                Modifier.height(44.dp).clip(RoundedCornerShape(14.dp)).background(C.lavender.copy(alpha = .18f))
                    .clickable { Watch.open(ctx) }.padding(horizontal = 12.dp),
                contentAlignment = Alignment.Center,
            ) { Icon(Icons.Rounded.Groups, "Watch Together", tint = C.lavenderHi, modifier = Modifier.size(20.dp)) }
        }
        Spacer(Modifier.width(8.dp))
        VpnPill(onVpn)
    }
}

private fun display(tab: Tab): String {
    if (tab.isStart) return ""
    val u = android.net.Uri.parse(tab.url)
    val host = u.host?.removePrefix("www.") ?: return tab.url
    val path = (u.encodedPath ?: "").let { if (it == "/") "" else it }
    return host + path
}

@Composable
private fun VpnPill(onClick: () -> Unit) {
    val dot = when (Warp.status) { Warp.Status.ON, Warp.Status.CONNECTING -> C.warp; Warp.Status.ERROR -> C.bad; else -> C.faint }
    Row(
        Modifier.height(44.dp).clip(RoundedCornerShape(14.dp)).background(C.raised).clickable(onClick = onClick).padding(horizontal = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(8.dp).clip(CircleShape).background(dot))
        Spacer(Modifier.width(7.dp))
        Text("VPN", style = MaterialTheme.typography.labelLarge, color = if (Warp.isOn) C.text else C.muted)
    }
}

// ---------------------------------------------------------------- bottom bar

@Composable
private fun BottomBar(tab: Tab, onSend: () -> Unit, onTabs: () -> Unit, onMenu: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().background(C.dusk).padding(horizontal = 6.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        IconButton(onClick = { tab.session.goBack() }, enabled = tab.canBack) {
            Icon(Icons.AutoMirrored.Rounded.ArrowBack, "Back", tint = if (tab.canBack) C.text else C.faint.copy(alpha = .5f))
        }
        IconButton(onClick = { tab.session.goForward() }, enabled = tab.canForward) {
            Icon(Icons.AutoMirrored.Rounded.ArrowForward, "Forward", tint = if (tab.canForward) C.text else C.faint.copy(alpha = .5f))
        }
        SendButton(tab, Modifier.weight(1f), onSend)
        IconButton(onClick = onTabs) {
            Box(
                Modifier.size(22.dp).border(1.8.dp, C.text, RoundedCornerShape(6.dp)),
                contentAlignment = Alignment.Center,
            ) { Text(Browser.tabs.size.coerceAtMost(99).toString(), style = MaterialTheme.typography.labelSmall, color = C.text) }
        }
        IconButton(onClick = onMenu) { Icon(Icons.Rounded.MoreVert, "Menu", tint = C.text) }
    }
}

@Composable
private fun SendButton(tab: Tab, modifier: Modifier, onClick: () -> Unit) {
    val playing = TvHub.playing
    val found = tab.videoLabel.isNotBlank()
    val shape = RoundedCornerShape(16.dp)
    val bg = when {
        playing != null -> Modifier.background(C.raised).border(1.dp, C.lavender.copy(alpha = .5f), shape)
        found -> Modifier.background(Brush.linearGradient(listOf(C.lavenderHi, C.lavender)))
        else -> Modifier.background(C.raised)
    }
    val fg = if (found && playing == null) C.ink else C.text
    Row(
        modifier.padding(horizontal = 6.dp).height(46.dp).clip(shape).then(bg).clickable(onClick = onClick).padding(horizontal = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.Center,
    ) {
        Icon(if (playing != null) Icons.Rounded.CastConnected else Icons.Rounded.Cast, null,
            tint = if (playing != null) C.lavender else fg, modifier = Modifier.size(19.dp))
        Spacer(Modifier.width(8.dp))
        Column {
            Text(
                if (playing != null) "On ${playing.tv.name}" else "Send to TV",
                style = MaterialTheme.typography.labelLarge, color = fg, maxLines = 1, overflow = TextOverflow.Ellipsis,
            )
            if (playing == null && found) Text(tab.videoLabel, style = MaterialTheme.typography.labelSmall, color = fg.copy(alpha = .7f), maxLines = 1)
        }
    }
}

// ---------------------------------------------------------------- start page

@Composable
private fun StartPage(tab: Tab) {
    LazyColumn(
        Modifier.fillMaxSize().background(
            Brush.radialGradient(listOf(C.lavender.copy(alpha = .16f), C.night), radius = 1400f),
        ),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        item {
            Spacer(Modifier.height(72.dp))
            Image(painterResource(R.drawable.logo), null, Modifier.size(84.dp))
            Spacer(Modifier.height(14.dp))
            Text("Beamline", style = MaterialTheme.typography.headlineMedium, color = C.text)
            Spacer(Modifier.height(6.dp))
            Text(
                "Play a video, then tap Send to TV.",
                style = MaterialTheme.typography.bodyMedium, color = C.muted,
            )
            Spacer(Modifier.height(36.dp))
        }
        if (TvHub.history.isNotEmpty()) {
            item {
                Text(
                    "CONTINUE WATCHING", style = MaterialTheme.typography.labelSmall, color = C.faint,
                    modifier = Modifier.fillMaxWidth().padding(horizontal = 24.dp, vertical = 8.dp),
                )
            }
            items(TvHub.history.take(8)) { w ->
                Row(
                    Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 3.dp).clip(RoundedCornerShape(14.dp))
                        .background(C.dusk).clickable { Browser.load(w.url, tab) }.padding(14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f)) {
                        Text(w.title, style = MaterialTheme.typography.titleMedium, color = C.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        val host = android.net.Uri.parse(w.url).host?.removePrefix("www.") ?: ""
                        Text(
                            if (w.position > 30) "$host · stopped at ${clock(w.position)}" else host,
                            style = MaterialTheme.typography.bodySmall, color = C.faint, maxLines = 1,
                        )
                    }
                }
            }
        }
        item { Spacer(Modifier.height(40.dp)) }
    }
}

fun clock(sec: Double): String {
    val s = sec.toLong().coerceAtLeast(0)
    val h = s / 3600; val m = (s / 60) % 60; val x = s % 60
    return if (h > 0) "%d:%02d:%02d".format(h, m, x) else "%d:%02d".format(m, x)
}

@Composable
fun Hint(text: String) {
    Text(text, style = MaterialTheme.typography.bodySmall, color = C.faint, modifier = Modifier.padding(horizontal = 8.dp, vertical = 6.dp))
}

@Composable
fun SectionTitle(text: String, trailing: @Composable () -> Unit = {}) {
    Row(Modifier.fillMaxWidth().padding(start = 8.dp, top = 18.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(text.uppercase(), style = MaterialTheme.typography.labelSmall, color = C.faint, fontWeight = FontWeight.Bold, modifier = Modifier.weight(1f))
        trailing()
    }
}
