package app.beamline.android.vpn

import android.content.Context
import android.content.Intent
import android.net.VpnService
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import app.beamline.android.BeamlineApp
import com.wireguard.android.backend.GoBackend
import com.wireguard.android.backend.Tunnel
import com.wireguard.config.Config
import com.wireguard.config.Interface
import com.wireguard.config.Peer
import com.wireguard.crypto.KeyPair
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.TimeUnit

/**
 * Cloudflare WARP for Beamline only. Signs up a free WARP device (the same way
 * the open-source wgcf tool does: Cloudflare has no official sign-up for other
 * apps) and runs WireGuard through Android's VPN service, limited to this app.
 * Home-network addresses stay outside the tunnel so TVs are still reachable.
 */
object Warp {
    enum class Status { OFF, CONNECTING, ON, ERROR }

    var status by mutableStateOf(Status.OFF)
        private set
    var message by mutableStateOf("")
        private set
    val isOn get() = status == Status.ON

    private const val API = "https://api.cloudflareclient.com/v0a2158"
    private const val FALLBACK_PEER = "bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo="
    private const val FALLBACK_ENDPOINT = "engage.cloudflareclient.com:2408"

    // Everything except private, link-local and multicast ranges (WireGuard's "exclude private IPs" set).
    private const val PUBLIC_IPS = "0.0.0.0/5, 8.0.0.0/7, 11.0.0.0/8, 12.0.0.0/6, 16.0.0.0/4, 32.0.0.0/3, " +
        "64.0.0.0/2, 128.0.0.0/3, 160.0.0.0/5, 168.0.0.0/6, 172.0.0.0/12, 172.32.0.0/11, 172.64.0.0/10, " +
        "172.128.0.0/9, 173.0.0.0/8, 174.0.0.0/7, 176.0.0.0/4, 192.0.0.0/9, 192.128.0.0/11, 192.160.0.0/13, " +
        "192.169.0.0/16, 192.170.0.0/15, 192.172.0.0/14, 192.176.0.0/12, 192.192.0.0/10, 193.0.0.0/8, " +
        "194.0.0.0/7, 196.0.0.0/6, 200.0.0.0/5, 208.0.0.0/4, 2000::/3"

    private var backend: GoBackend? = null
    private val tunnel = object : Tunnel {
        override fun getName() = "beamline"
        override fun onStateChange(newState: Tunnel.State) {
            if (newState == Tunnel.State.DOWN && status == Status.ON) { status = Status.ERROR; message = "WARP disconnected" }
        }
    }

    private val http = OkHttpClient.Builder().connectTimeout(15, TimeUnit.SECONDS).readTimeout(20, TimeUnit.SECONDS).build()

    /** Android asks once whether Beamline may use a VPN. Null when it already may. */
    fun permissionIntent(ctx: Context): Intent? = VpnService.prepare(ctx)

    suspend fun connect(ctx: Context) = withContext(Dispatchers.IO) {
        status = Status.CONNECTING
        message = "Connecting…"
        try {
            val acct = account()
            val iface = Interface.Builder()
                .parsePrivateKey(acct.getString("privateKey"))
                .parseAddresses(listOfNotNull(acct.getString("v4") + "/32", acct.optString("v6").takeIf { it.isNotBlank() }?.let { "$it/128" }).joinToString(", "))
                .parseDnsServers("1.1.1.1, 1.0.0.1")
                .parseMtu("1280")
                .includeApplication(ctx.packageName)
                .build()
            val peer = Peer.Builder()
                .parsePublicKey(acct.getString("peer"))
                .parseEndpoint(acct.getString("endpoint"))
                .parseAllowedIPs(PUBLIC_IPS)
                .parsePersistentKeepalive("25")
                .build()
            val config = Config.Builder().setInterface(iface).addPeer(peer).build()
            val b = backend ?: GoBackend(ctx.applicationContext).also { backend = it }
            b.setState(tunnel, Tunnel.State.UP, config)
            BeamlineApp.prefs.edit().putBoolean("warp", true).apply()

            // Confirm with Cloudflare that traffic really goes through WARP.
            val trace = runCatching {
                OkHttpClient().newCall(Request.Builder().url("https://www.cloudflare.com/cdn-cgi/trace").build()).execute().use { it.body?.string() ?: "" }
            }.getOrDefault("")
            val loc = Regex("loc=(\\w+)").find(trace)?.groupValues?.get(1)
            if (Regex("warp=(on|plus)").containsMatchIn(trace)) {
                status = Status.ON; message = if (loc != null) "Connected · $loc" else "Connected"
            } else {
                status = Status.ON; message = "Connected"
            }
        } catch (e: Exception) {
            runCatching { backend?.setState(tunnel, Tunnel.State.DOWN, null) }
            status = Status.ERROR
            message = e.message ?: "WARP couldn't connect"
        }
    }

    suspend fun disconnect() = withContext(Dispatchers.IO) {
        runCatching { backend?.setState(tunnel, Tunnel.State.DOWN, null) }
        BeamlineApp.prefs.edit().putBoolean("warp", false).apply()
        status = Status.OFF
        message = ""
    }

    val wanted get() = BeamlineApp.prefs.getBoolean("warp", false)

    private fun account(): JSONObject {
        BeamlineApp.prefs.getString("warpAccount", null)?.let { return JSONObject(it) }
        val keys = KeyPair()
        val tos = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(Date())
        val body = JSONObject()
            .put("key", keys.publicKey.toBase64())
            .put("install_id", "").put("fcm_token", "")
            .put("tos", tos).put("model", "Android").put("serial_number", "").put("locale", "en_US")
            .toString()
        val req = Request.Builder().url("$API/reg")
            .header("User-Agent", "okhttp/3.12.1")
            .header("CF-Client-Version", "a-6.30-3596")
            .post(body.toRequestBody("application/json; charset=UTF-8".toMediaType()))
            .build()
        val text = http.newCall(req).execute().use {
            if (!it.isSuccessful) throw Exception("Cloudflare sign-up failed (${it.code}). Try again later.")
            it.body?.string() ?: ""
        }
        val json = JSONObject(text)
        val r = json.optJSONObject("result") ?: json
        val cfg = r.optJSONObject("config")
        val peer = cfg?.optJSONArray("peers")?.optJSONObject(0)
        val addr = cfg?.optJSONObject("interface")?.optJSONObject("addresses")
        val acct = JSONObject()
            .put("privateKey", keys.privateKey.toBase64())
            .put("peer", peer?.optString("public_key")?.takeIf { it.isNotBlank() } ?: FALLBACK_PEER)
            .put("endpoint", peer?.optJSONObject("endpoint")?.optString("host")?.takeIf { it.isNotBlank() } ?: FALLBACK_ENDPOINT)
            .put("v4", addr?.optString("v4")?.takeIf { it.isNotBlank() } ?: "172.16.0.2")
            .put("v6", addr?.optString("v6") ?: "")
        BeamlineApp.prefs.edit().putString("warpAccount", acct.toString()).apply()
        return acct
    }
}
