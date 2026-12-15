package app.beamline.android.ui

import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Add
import androidx.compose.material.icons.rounded.Cast
import androidx.compose.material.icons.rounded.Close
import androidx.compose.material.icons.rounded.Cloud
import androidx.compose.material.icons.rounded.Forward10
import androidx.compose.material.icons.rounded.Groups
import androidx.compose.material.icons.rounded.Pause
import androidx.compose.material.icons.rounded.PlayArrow
import androidx.compose.material.icons.rounded.Refresh
import androidx.compose.material.icons.rounded.Replay10
import androidx.compose.material.icons.rounded.Share
import androidx.compose.material.icons.rounded.Shield
import androidx.compose.material.icons.rounded.Tune
import androidx.compose.material.icons.rounded.Tv
import androidx.compose.material.icons.rounded.Videocam
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Slider
import androidx.compose.material3.SliderDefaults
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import app.beamline.android.BuildConfigInfo
import app.beamline.android.browser.Browser
import app.beamline.android.browser.Gecko
import app.beamline.android.browser.Tab
import app.beamline.android.browser.Watch
import app.beamline.android.tv.Roku
import app.beamline.android.tv.Tv
import app.beamline.android.tv.TvHub
import app.beamline.android.vpn.Warp

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun BeamSheet(title: String, onClose: () -> Unit, content: @Composable () -> Unit) {
    ModalBottomSheet(
        onDismissRequest = onClose,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = C.dusk,
        dragHandle = { Box(Modifier.padding(top = 10.dp).size(36.dp, 4.dp).clip(CircleShape).background(C.line)) },
    ) {
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = 14.dp).navigationBarsPadding()) {
            Text(title, style = MaterialTheme.typography.titleLarge, color = C.text, modifier = Modifier.padding(start = 8.dp, top = 8.dp, bottom = 4.dp))
            content()
            Spacer(Modifier.height(18.dp))
        }
    }
}

@Composable
private fun Card(modifier: Modifier = Modifier, content: @Composable () -> Unit) {
    Column(
        modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(C.night).border(1.dp, C.line, RoundedCornerShape(18.dp)).padding(16.dp),
    ) { content() }
}

@Composable
private fun ItemRow(icon: ImageVector, title: String, subtitle: String?, tint: Color = C.muted, busy: Boolean = false, selected: Boolean = false, onClick: (() -> Unit)?) {
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp))
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(horizontal = 8.dp, vertical = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(
            Modifier.size(42.dp).clip(RoundedCornerShape(12.dp)).background(if (selected) C.lavender.copy(alpha = .18f) else C.raised),
            contentAlignment = Alignment.Center,
        ) { Icon(icon, null, tint = if (selected) C.lavender else tint, modifier = Modifier.size(21.dp)) }
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleMedium, color = C.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (subtitle != null) Text(subtitle, style = MaterialTheme.typography.bodySmall, color = C.faint, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        if (busy) CircularProgressIndicator(Modifier.size(20.dp), color = C.lavender, strokeWidth = 2.dp)
    }
}

// ---------------------------------------------------------------- Send to TV

@Composable
fun TvSheet(tab: Tab, onClose: () -> Unit) {
    val ctx = LocalContext.current
    BeamSheet("Send to TV", onClose) {
        TvHub.error?.let { msg ->
            Row(
                Modifier.fillMaxWidth().padding(top = 8.dp).clip(RoundedCornerShape(14.dp)).background(C.bad.copy(alpha = .10f))
                    .border(1.dp, C.bad.copy(alpha = .3f), RoundedCornerShape(14.dp)).padding(14.dp),
                verticalAlignment = Alignment.Top,
            ) {
                Text(msg, style = MaterialTheme.typography.bodyMedium, color = Color(0xFFFFD2D2), modifier = Modifier.weight(1f))
                Icon(Icons.Rounded.Close, "Dismiss", tint = C.muted, modifier = Modifier.size(18.dp).clickable { TvHub.error = null })
            }
        }

        TvHub.playing?.let { np ->
            Spacer(Modifier.height(8.dp))
            Card(Modifier.background(Brush.radialGradient(listOf(C.lavender.copy(alpha = .14f), Color.Transparent)))) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(8.dp).clip(CircleShape).background(if (np.state == "playing") C.safe else C.keep))
                    Spacer(Modifier.width(8.dp))
                    Text(
                        np.tv.name + if (np.relayed) " · through this phone" else " · phone can sleep",
                        style = MaterialTheme.typography.labelMedium, color = C.muted,
                    )
                }
                Spacer(Modifier.height(8.dp))
                Text(np.title, style = MaterialTheme.typography.titleMedium, color = C.text, maxLines = 2, overflow = TextOverflow.Ellipsis)
                if (np.duration > 0) {
                    var dragging by remember { mutableStateOf<Float?>(null) }
                    Slider(
                        value = dragging ?: (np.position / np.duration).toFloat().coerceIn(0f, 1f),
                        onValueChange = { dragging = it },
                        onValueChangeFinished = { dragging?.let { TvHub.control(ctx, "seek", it * np.duration) }; dragging = null },
                        colors = SliderDefaults.colors(thumbColor = C.lavenderHi, activeTrackColor = C.lavender, inactiveTrackColor = C.line),
                    )
                    Row(Modifier.fillMaxWidth()) {
                        Text(clock(np.position), style = MaterialTheme.typography.labelSmall, color = C.faint)
                        Spacer(Modifier.weight(1f))
                        Text("-" + clock(np.duration - np.position), style = MaterialTheme.typography.labelSmall, color = C.faint)
                    }
                } else Spacer(Modifier.height(12.dp))
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
                    IconButton(onClick = { TvHub.control(ctx, "skip", -10.0) }) { Icon(Icons.Rounded.Replay10, "Back 10 seconds", tint = C.text, modifier = Modifier.size(28.dp)) }
                    Spacer(Modifier.width(18.dp))
                    Box(
                        Modifier.size(60.dp).clip(CircleShape).background(C.text).clickable { TvHub.control(ctx, "toggle") },
                        contentAlignment = Alignment.Center,
                    ) {
                        when (np.state) {
                            "loading", "buffering" -> CircularProgressIndicator(Modifier.size(24.dp), color = C.ink, strokeWidth = 2.5.dp)
                            "paused" -> Icon(Icons.Rounded.PlayArrow, "Play", tint = C.ink, modifier = Modifier.size(30.dp))
                            else -> Icon(Icons.Rounded.Pause, "Pause", tint = C.ink, modifier = Modifier.size(30.dp))
                        }
                    }
                    Spacer(Modifier.width(18.dp))
                    IconButton(onClick = { TvHub.control(ctx, "skip", 10.0) }) { Icon(Icons.Rounded.Forward10, "Forward 10 seconds", tint = C.text, modifier = Modifier.size(28.dp)) }
                }
                Text(
                    "Stop on TV",
                    style = MaterialTheme.typography.labelLarge, color = C.muted, textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth().padding(top = 6.dp).clip(RoundedCornerShape(10.dp)).clickable { TvHub.control(ctx, "stop") }.padding(8.dp),
                )
            }
        }

        SectionTitle("On this page")
        if (tab.videoLabel.isBlank()) {
            Card { Text("No video found yet. Press play on the video and it shows up here.", style = MaterialTheme.typography.bodyMedium, color = C.muted) }
        } else {
            ItemRow(Icons.Rounded.Videocam, tab.videoLabel, tab.host, selected = true, onClick = null)
        }

        SectionTitle("TVs") {
            if (TvHub.scanning) CircularProgressIndicator(Modifier.padding(end = 12.dp).size(18.dp), color = C.lavender, strokeWidth = 2.dp)
            else IconButton(onClick = { TvHub.scan(ctx) }) { Icon(Icons.Rounded.Refresh, "Look again", tint = C.muted, modifier = Modifier.size(20.dp)) }
        }
        if (TvHub.tvs.isEmpty()) {
            Card {
                Text(
                    if (TvHub.scanning) "Looking for TVs on your Wi-Fi…"
                    else "No TVs found. Check that the TV is on and on the same Wi-Fi as this phone.",
                    style = MaterialTheme.typography.bodyMedium, color = C.muted,
                )
                if (!TvHub.scanning) {
                    Spacer(Modifier.height(8.dp))
                    Text(
                        "Roku? Add the Beamline channel first",
                        style = MaterialTheme.typography.labelLarge, color = C.lavender,
                        modifier = Modifier.clickable { onClose(); Browser.newTab(Roku.INSTALL_LINK) },
                    )
                }
            }
        }
        TvHub.tvs.forEach { tv ->
            val busy = TvHub.sending == tv.id
            val here = TvHub.playing?.tv?.id == tv.id
            ItemRow(
                icon = if (tv.type == Tv.Type.CAST) Icons.Rounded.Cast else Icons.Rounded.Tv,
                title = tv.name,
                subtitle = when { busy -> "Connecting…"; here -> "Playing now"; else -> tv.model },
                busy = busy, selected = here,
                onClick = { TvHub.send(ctx, tab, tv) },
            )
        }
    }
}

// ---------------------------------------------------------------- Shield

@Composable
private fun Hero(icon: ImageVector, tint: Color, big: String, small: String) {
    Card(Modifier.padding(top = 8.dp)) {
        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
            Box(Modifier.size(56.dp).clip(RoundedCornerShape(16.dp)).background(tint.copy(alpha = .14f)), contentAlignment = Alignment.Center) {
                Icon(icon, null, tint = tint, modifier = Modifier.size(28.dp))
            }
            Spacer(Modifier.height(10.dp))
            Text(big, style = MaterialTheme.typography.headlineMedium, color = C.text)
            Text(small, style = MaterialTheme.typography.bodyMedium, color = C.muted, textAlign = TextAlign.Center)
        }
    }
}

@Composable
private fun ToggleRow(title: String, subtitle: String, on: Boolean, color: Color = C.lavender, onChange: (Boolean) -> Unit) {
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).clickable { onChange(!on) }.padding(horizontal = 8.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleMedium, color = C.text)
            Text(subtitle, style = MaterialTheme.typography.bodySmall, color = C.faint)
        }
        Switch(on, onChange, colors = SwitchDefaults.colors(checkedTrackColor = color, checkedThumbColor = Color.White, uncheckedTrackColor = C.raised, uncheckedBorderColor = C.line))
    }
}

@Composable
fun ShieldSheet(tab: Tab, onClose: () -> Unit) {
    val on = Gecko.shieldOn
    BeamSheet("Shield", onClose) {
        Hero(
            Icons.Rounded.Shield, if (on) C.safe else C.faint,
            if (on) tab.blocked.ifBlank { "0" } else "Off",
            if (on) "ads and trackers blocked on ${tab.host.ifBlank { "this page" }}" else "Ads and trackers aren't being blocked",
        )
        Spacer(Modifier.height(6.dp))
        ToggleRow("Block ads & trackers", "uBlock Origin with its full filter lists, cookie banners included", on) { Gecko.setShield(it) }
        Gecko.shieldSettingsUrl?.let { url ->
            ItemRow(Icons.Rounded.Tune, "Filter lists & trusted sites", "Pause blocking on a site, or add more lists", onClick = { onClose(); Browser.newTab(url) })
        }
        Hint("Always on: Firefox's strict tracking protection, Safe Browsing against malware and scam sites, no pop-ups you didn't tap, and no notification, location or camera prompts.")
    }
}

// ---------------------------------------------------------------- VPN

@Composable
fun VpnSheet(onVpn: (Boolean) -> Unit, onClose: () -> Unit) {
    val s = Warp.status
    BeamSheet("Cloudflare WARP", onClose) {
        Hero(
            Icons.Rounded.Cloud, if (s == Warp.Status.ON) C.warp else C.faint,
            when (s) { Warp.Status.ON -> "Protected"; Warp.Status.CONNECTING -> "Connecting…"; Warp.Status.ERROR -> "Not connected"; else -> "Off" },
            Warp.message.ifBlank { "Your browsing goes out normally" },
        )
        Spacer(Modifier.height(6.dp))
        ToggleRow("Use WARP", "Encrypts Beamline's traffic through Cloudflare", s == Warp.Status.ON || s == Warp.Status.CONNECTING, C.warp) { onVpn(it) }
        Hint("Only Beamline goes through WARP; your other apps don't. While it's on, videos sent to a TV go through this phone so the site sees the same address. Android shows a key icon while a VPN is on.")
    }
}

// ---------------------------------------------------------------- tabs & menu

@Composable
fun TabsSheet(onClose: () -> Unit) {
    BeamSheet("Tabs", onClose) {
        Spacer(Modifier.height(6.dp))
        Browser.tabs.toList().forEach { t ->
            val active = t == Browser.current
            Row(
                Modifier.fillMaxWidth().padding(vertical = 3.dp).clip(RoundedCornerShape(14.dp))
                    .background(if (active) C.raised else C.night).clickable { Browser.select(t); onClose() }
                    .padding(start = 14.dp, top = 10.dp, bottom = 10.dp, end = 4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(if (t.isStart) "New tab" else t.title.ifBlank { t.host }, style = MaterialTheme.typography.titleMedium, color = C.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    if (!t.isStart) Text(t.host, style = MaterialTheme.typography.bodySmall, color = C.faint, maxLines = 1)
                }
                if (t.videoLabel.isNotBlank()) Box(Modifier.padding(end = 6.dp).size(7.dp).clip(CircleShape).background(C.lavender))
                IconButton(onClick = { Browser.close(t) }) { Icon(Icons.Rounded.Close, "Close tab", tint = C.muted, modifier = Modifier.size(18.dp)) }
            }
        }
        ItemRow(Icons.Rounded.Add, "New tab", null, tint = C.lavender, onClick = { Browser.newTab(null); onClose() })
    }
}

@Composable
fun MenuSheet(tab: Tab, onClose: () -> Unit) {
    val ctx = LocalContext.current
    BeamSheet("Beamline", onClose) {
        Spacer(Modifier.height(6.dp))
        ItemRow(Icons.Rounded.Groups, "Watch Together", "Watch at the same moment as a friend, or see their stream", tint = C.lavender, onClick = { onClose(); Watch.open(ctx) })
        ItemRow(Icons.Rounded.Refresh, "Reload", null, onClick = { tab.session.reload(); onClose() })
        if (!tab.isStart) ItemRow(Icons.Rounded.Share, "Share page", tab.host, onClick = {
            ctx.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, tab.url), null))
            onClose()
        })
        ItemRow(Icons.Rounded.Add, "New tab", null, onClick = { Browser.newTab(null); onClose() })
        Text(
            "Beamline ${BuildConfigInfo.version(ctx)} · open source (AGPL-3.0)",
            style = MaterialTheme.typography.bodySmall, color = C.faint, fontSize = 12.sp, fontWeight = FontWeight.Normal,
            modifier = Modifier.padding(8.dp),
        )
    }
}
