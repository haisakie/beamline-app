package app.beamline.android.tv

import android.content.Context
import androidx.mediarouter.media.MediaRouteSelector
import androidx.mediarouter.media.MediaRouter
import com.google.android.gms.cast.CastMediaControlIntent
import com.google.android.gms.cast.MediaInfo
import com.google.android.gms.cast.MediaLoadRequestData
import com.google.android.gms.cast.MediaMetadata
import com.google.android.gms.cast.MediaSeekOptions
import com.google.android.gms.cast.MediaStatus
import com.google.android.gms.cast.framework.CastContext
import com.google.android.gms.cast.framework.CastOptions
import com.google.android.gms.cast.framework.CastSession
import com.google.android.gms.cast.framework.OptionsProvider
import com.google.android.gms.cast.framework.SessionManagerListener
import com.google.android.gms.cast.framework.SessionProvider
import com.google.android.gms.cast.framework.media.RemoteMediaClient

/** Google's sign-up for the Cast SDK: play with the Default Media Receiver (HLS, DASH, MP4). */
class BeamlineCastOptions : OptionsProvider {
    override fun getCastOptions(context: Context): CastOptions =
        CastOptions.Builder().setReceiverApplicationId(CastMediaControlIntent.DEFAULT_MEDIA_RECEIVER_APPLICATION_ID).build()

    override fun getAdditionalSessionProviders(context: Context): List<SessionProvider>? = null
}

/** Chromecast, Google TV, Android TV and TVs with Chromecast built in. */
object Chromecast {
    private var router: MediaRouter? = null
    private val selector by lazy {
        MediaRouteSelector.Builder()
            .addControlCategory(CastMediaControlIntent.categoryForCast(CastMediaControlIntent.DEFAULT_MEDIA_RECEIVER_APPLICATION_ID))
            .build()
    }
    private val callback = object : MediaRouter.Callback() {}
    private var pending: (() -> Unit)? = null
    private var listener: SessionManagerListener<CastSession>? = null

    private fun cast(ctx: Context): CastContext? = runCatching {
        @Suppress("DEPRECATION")
        CastContext.getSharedInstance(ctx.applicationContext)
    }.getOrNull()

    /** Start looking (main thread). Google Play services are needed; without them there are simply no Chromecasts. */
    fun startScan(ctx: Context) {
        if (cast(ctx) == null) return
        val r = router ?: MediaRouter.getInstance(ctx.applicationContext).also { router = it }
        r.addCallback(selector, callback, MediaRouter.CALLBACK_FLAG_PERFORM_ACTIVE_SCAN)
    }

    fun stopScan() { router?.removeCallback(callback) }

    fun devices(): List<Tv> {
        val r = router ?: return emptyList()
        return r.routes.filter { !it.isDefault && it.matchesSelector(selector) && it.isEnabled }.map { route ->
            val model = route.description ?: "Chromecast"
            Tv(
                id = "cast:" + route.id,
                type = Tv.Type.CAST,
                name = route.name,
                model = model,
                address = "",
                maxHeight = if (Regex("4k|ultra|google tv", RegexOption.IGNORE_CASE).containsMatchIn("${route.name} $model")) 2160 else 1080,
            )
        }
    }

    private fun client(ctx: Context): RemoteMediaClient? = cast(ctx)?.sessionManager?.currentCastSession?.remoteMediaClient

    /** Connects to the TV (if needed) and loads the video. Main thread. */
    fun play(ctx: Context, tv: Tv, url: String, kind: String, title: String, position: Double, onStatus: (String, Double, Double) -> Unit) {
        val cc = cast(ctx) ?: throw Exception("Chromecast needs Google Play services on this phone.")
        val r = router ?: throw Exception("Look for TVs first.")
        val route = r.routes.firstOrNull { "cast:" + it.id == tv.id } ?: throw Exception("That Chromecast is no longer available.")

        val load = {
            val c = cc.sessionManager.currentCastSession?.remoteMediaClient
            if (c != null) {
                val meta = MediaMetadata(MediaMetadata.MEDIA_TYPE_MOVIE).apply { putString(MediaMetadata.KEY_TITLE, title) }
                val type = when (kind) { "hls" -> "application/x-mpegurl"; "dash" -> "application/dash+xml"; "webm" -> "video/webm"; else -> "video/mp4" }
                val info = MediaInfo.Builder(url).setStreamType(MediaInfo.STREAM_TYPE_BUFFERED).setContentType(type).setMetadata(meta).build()
                c.load(MediaLoadRequestData.Builder().setMediaInfo(info).setAutoplay(true).setCurrentTime((position * 1000).toLong()).build())
                c.addProgressListener({ progress, duration ->
                    val state = when (c.playerState) {
                        MediaStatus.PLAYER_STATE_PLAYING -> "playing"
                        MediaStatus.PLAYER_STATE_PAUSED -> "paused"
                        MediaStatus.PLAYER_STATE_BUFFERING, MediaStatus.PLAYER_STATE_LOADING -> "buffering"
                        else -> "stopped"
                    }
                    onStatus(state, progress / 1000.0, duration / 1000.0)
                }, 1000)
            }
        }

        val current = cc.sessionManager.currentCastSession
        if (current != null && current.isConnected && r.selectedRoute.id == route.id) { load(); return }

        listener?.let { cc.sessionManager.removeSessionManagerListener(it, CastSession::class.java) }
        val l = object : SessionManagerListener<CastSession> {
            override fun onSessionStarted(session: CastSession, sessionId: String) { load() }
            override fun onSessionResumed(session: CastSession, wasSuspended: Boolean) { load() }
            override fun onSessionStartFailed(session: CastSession, error: Int) { onStatus("error", 0.0, 0.0) }
            override fun onSessionStarting(session: CastSession) {}
            override fun onSessionEnding(session: CastSession) {}
            override fun onSessionEnded(session: CastSession, error: Int) { onStatus("stopped", 0.0, 0.0) }
            override fun onSessionResuming(session: CastSession, sessionId: String) {}
            override fun onSessionResumeFailed(session: CastSession, error: Int) {}
            override fun onSessionSuspended(session: CastSession, reason: Int) {}
        }
        listener = l
        cc.sessionManager.addSessionManagerListener(l, CastSession::class.java)
        r.selectRoute(route)
    }

    fun pause(ctx: Context) { client(ctx)?.pause() }
    fun resume(ctx: Context) { client(ctx)?.play() }
    fun seek(ctx: Context, sec: Double) { client(ctx)?.seek(MediaSeekOptions.Builder().setPosition((sec * 1000).toLong()).build()) }
    fun stop(ctx: Context) {
        client(ctx)?.stop()
        cast(ctx)?.sessionManager?.endCurrentSession(true)
    }
}
