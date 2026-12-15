package app.beamline.android.browser

/**
 * Picks the real video out of everything a tab loads (same scoring as the PC
 * app's finder): master playlists beat variants, big files beat previews,
 * whatever the page's <video> is actually playing gets a boost.
 */
class VideoFinder {
    data class Candidate(
        val url: String,
        var kind: String,
        var size: Long,
        var headers: Map<String, String>,
        val firstSeen: Long,
        var hits: Int,
        val order: Int,
    )

    data class Playing(val src: String, val time: Double, val duration: Double, val width: Int, val height: Int,
                       val paused: Boolean = false, val at: Long = System.currentTimeMillis())

    private val candidates = LinkedHashMap<String, Candidate>()
    var playing: Playing? = null
        private set
    private var counter = 0

    @Synchronized fun reset() { candidates.clear(); playing = null; counter = 0 }

    @Synchronized fun onStream(url: String, kind: String, size: Long, headers: Map<String, String>) {
        val c = candidates[url]
        if (c != null) {
            c.hits++
            c.size = maxOf(c.size, size)
            if (headers.isNotEmpty()) c.headers = headers
        } else {
            candidates[url] = Candidate(url, kind, size, headers, System.currentTimeMillis(), 1, counter++)
            if (candidates.size > 60) candidates.remove(candidates.keys.first())
        }
    }

    @Synchronized fun onPlaying(p: Playing) {
        playing = p
        val src = p.src
        if (src.startsWith("http") && !candidates.containsKey(src)) {
            val kind = when {
                Regex("\\.m3u8(\\?|$)", RegexOption.IGNORE_CASE).containsMatchIn(src) -> "hls"
                Regex("\\.mpd(\\?|$)", RegexOption.IGNORE_CASE).containsMatchIn(src) -> "dash"
                Regex("\\.webm(\\?|$)", RegexOption.IGNORE_CASE).containsMatchIn(src) -> "webm"
                else -> "mp4"
            }
            candidates[src] = Candidate(src, kind, 0, emptyMap(), System.currentTimeMillis(), 1, counter++)
        }
    }

    private fun score(c: Candidate, firstHls: Int?): Double {
        var s = 0.0
        when (c.kind) {
            "hls" -> s += if (c.order == firstHls) 100.0 else 60.0   // the first playlist is usually the master
            "dash" -> s += 90.0
            else -> {
                s += 40.0
                s += when {
                    c.size > 50_000_000 -> 30.0
                    c.size > 5_000_000 -> 15.0
                    c.size in 1 until 2_000_000 -> -50.0             // tiny: ad or preview
                    else -> 0.0
                }
            }
        }
        val p = playing
        if (p != null && p.src == c.url) s += 50.0
        if (p != null && p.duration in 0.1..45.0) s -= 30.0             // short clip playing: probably an ad
        s += minOf(c.hits, 10)
        s += c.order / 1000.0
        return s
    }

    @Synchronized fun best(): Candidate? {
        if (candidates.isEmpty()) return null
        val firstHls = candidates.values.filter { it.kind == "hls" }.minOfOrNull { it.order }
        return candidates.values.maxByOrNull { score(it, firstHls) }
    }

    /** "1080p HLS stream", "Video file · 840 MB" … */
    @Synchronized fun label(): String {
        val c = best() ?: return ""
        val h = playing?.height ?: 0
        val res = if (h > 0) "${h}p " else ""
        return when (c.kind) {
            "hls", "dash" -> "${res}stream"
            else -> if (c.size > 0) "${res}video · ${c.size / 1_000_000} MB" else "${res}video"
        }.trim().replaceFirstChar { it.uppercase() }
    }
}
