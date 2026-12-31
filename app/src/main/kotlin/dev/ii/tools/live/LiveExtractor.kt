package dev.ii.tools.live

import android.app.Notification
import android.content.Context
import android.graphics.Bitmap
import android.graphics.drawable.BitmapDrawable
import android.graphics.drawable.Icon
import android.os.SystemClock
import android.service.notification.StatusBarNotification
import android.util.Base64
import android.util.Log
import android.view.View
import android.view.ViewGroup
import android.widget.Button
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.ProgressBar
import android.widget.RemoteViews
import android.widget.TextView
import androidx.core.graphics.drawable.toBitmap
import androidx.core.os.BundleCompat
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream

/** Structured sports match metadata extracted from live sports cards (e.g. Sports from Google). */
data class LiveMatch(
    val home: String,
    val away: String,
    val homeScore: String,
    val awayScore: String,
    val status: String,
    val kickoff: String,
    val league: String,
    val summary: String,
    val homeLogo: String = "",
    val awayLogo: String = "",
) {
    fun toJson(includeMedia: Boolean): JSONObject = JSONObject().apply {
        put("home", home)
        put("away", away)
        if (homeScore.isNotEmpty()) put("homeScore", homeScore)
        if (awayScore.isNotEmpty()) put("awayScore", awayScore)
        if (status.isNotEmpty()) put("status", status)
        if (kickoff.isNotEmpty()) put("kickoff", kickoff)
        if (league.isNotEmpty()) put("league", league)
        if (summary.isNotEmpty()) put("summary", summary)
        if (includeMedia && homeLogo.isNotEmpty()) put("homeLogo", homeLogo)
        if (includeMedia && awayLogo.isNotEmpty()) put("awayLogo", awayLogo)
    }
}

/** What the shell receives for one live notification (the relay's JSON payload). */
data class LivePayload(
    val id: String,
    val pkg: String,
    val app: String,
    val posted: Long,
    val color: Int?,
    val title: String,
    val text: String,
    val sub: String,
    val critical: String,
    val lines: List<String>,
    val progress: Int,
    val max: Int,
    val indeterminate: Boolean,
    val chrono: Long?,
    val countdown: Boolean,
    val match: LiveMatch? = null,
) {
    val fraction: Float? get() = if (max > 0) progress.toFloat() / max else null

    val hasContent: Boolean
        get() = title.isNotEmpty() || text.isNotEmpty() || lines.isNotEmpty() ||
            critical.isNotEmpty() || chrono != null || max > 0 || indeterminate || match != null

    /** Wire JSON. `withPosted = false` gives the content signature used for dedupe. */
    fun toJson(withPosted: Boolean = true, includeMedia: Boolean = true): String = JSONObject().apply {
        put("v", 1)
        put("id", id)
        put("pkg", pkg)
        put("app", app)
        if (withPosted) put("posted", posted)
        color?.let { put("color", String.format("#%06x", it and 0xffffff)) }
        put("title", title)
        put("text", text)
        if (sub.isNotEmpty()) put("sub", sub)
        if (critical.isNotEmpty()) put("crit", critical)
        put("lines", JSONArray(lines))
        if (max > 0) {
            put("progress", progress)
            put("max", max)
        }
        if (indeterminate) put("indeterminate", true)
        chrono?.let {
            put("chrono", it)
            put("countdown", countdown)
        }
        match?.let { put("match", it.toJson(includeMedia)) }
    }.toString()
}

/**
 * Turns a live notification into a [LivePayload].
 *
 * Standard templates (Android 16 Live Updates / ProgressStyle, BigText…) keep their
 * content in extras. Samsung One UI Now Bar (`OngoingActivityStyle`) stores custom
 * RemoteViews in `android.ongoingActivityNoti.*` extras without setting
 * `FLAG_ONGOING_EVENT`. Apps such as iFood draw a custom layout and leave extras empty,
 * so RemoteViews are inflated off screen and their visible TextViews/ProgressBars are
 * read back.
 */
object LiveExtractor {
    /** Notification.FLAG_PROMOTED_ONGOING (API 36). */
    const val FLAG_PROMOTED_ONGOING = 0x00040000
    private const val MAX_LINES = 12
    private val SAMSUNG_REMOTE_VIEW_KEYS = arrayOf(
        "android.ongoingActivityNoti.expandedRemoteView",
        "android.ongoingActivityCustomExpandedCardView",
        "android.ongoingActivityNoti.nowbarRemoteView",
        "android.ongoingActivityNoti.chipExpandedView",
    )

    private fun Notification.template(): String =
        extras.getCharSequence(Notification.EXTRA_TEMPLATE)?.toString().orEmpty()

    fun isMedia(n: Notification): Boolean =
        n.template().contains("MediaStyle") || n.category == Notification.CATEGORY_TRANSPORT

    fun isOngoing(n: Notification): Boolean =
        n.flags and Notification.FLAG_ONGOING_EVENT != 0 &&
            n.flags and Notification.FLAG_GROUP_SUMMARY == 0

    /** Samsung One UI Now Bar / Live Notifications (e.g. Sports from Google via aodservice). */
    fun isSamsungOngoingActivity(n: Notification): Boolean =
        n.flags and Notification.FLAG_GROUP_SUMMARY == 0 &&
            n.template().contains("OngoingActivityStyle") &&
            n.extras.getBoolean("android.ongoingActivityNoti.show", true)

    /** Any notification eligible for live relay (Auto or per-app Always). */
    fun isLiveCandidate(n: Notification): Boolean =
        (isOngoing(n) || isSamsungOngoingActivity(n)) && !isMedia(n)

    /** The automatic rule: does this notification look like a real live update? */
    fun looksLive(sbn: StatusBarNotification): Boolean {
        val n = sbn.notification
        if (!isLiveCandidate(n)) return false
        if (isSamsungOngoingActivity(n)) return true
        if (n.flags and FLAG_PROMOTED_ONGOING != 0) return true
        if (n.template().contains("ProgressStyle")) return true
        // Heuristic fallback for pre-API-36 live trackers (e.g. iFood): skip LOCAL_ONLY
        // (explicitly non-bridgeable pinned cards such as OneFootball) and foreground services.
        if (n.flags and (Notification.FLAG_LOCAL_ONLY or Notification.FLAG_FOREGROUND_SERVICE) != 0) return false
        return hasLiveWord(n.channelId) || hasLiveWord(n.group)
    }

    /** "LiveNotificationGroup", "live_updates" → true; "keep_alive", "Delivery" → false. */
    fun hasLiveWord(id: String?): Boolean {
        if (id == null) return false
        return id.replace(Regex("([a-z0-9])([A-Z])"), "$1 $2")
            .lowercase()
            .split(Regex("[^a-z0-9]+"))
            .any { it == "live" }
    }

    fun appLabel(ctx: Context, pkg: String): String = runCatching {
        val pm = ctx.packageManager
        pm.getApplicationLabel(pm.getApplicationInfo(pkg, 0)).toString()
    }.getOrDefault(pkg)

    /** Effective package name: maps Samsung's Google Sports proxy to the Google app. */
    fun effectivePackage(sbn: StatusBarNotification): String {
        val pkg = sbn.packageName
        if (pkg == "com.samsung.android.app.aodservice") {
            val ch = sbn.notification.channelId.orEmpty()
            val subst = sbn.notification.extras.getCharSequence("android.ongoingActivityNoti.aodRemoteAppName")?.toString().orEmpty()
            if (ch.startsWith("google_sports") || subst.contains("Google", ignoreCase = true)) {
                return "com.google.android.googlequicksearchbox"
            }
        }
        return pkg
    }

    /** Optional icon carried directly on the notification (e.g. Samsung Now Bar remote app icon). */
    fun notificationIcon(ctx: Context, n: Notification): Bitmap? {
        val x = n.extras
        val icon = runCatching {
            BundleCompat.getParcelable(x, "android.ongoingActivityNoti.aodRemoteAppIcon", Icon::class.java)
                ?: BundleCompat.getParcelable(x, "android.ongoingActivityChipIcon", Icon::class.java)
        }.getOrNull() ?: return null
        return runCatching { icon.loadDrawable(ctx)?.toBitmap(128, 128) }.getOrNull()
    }

    fun build(ctx: Context, sbn: StatusBarNotification): LivePayload {
        val n = sbn.notification
        val x = n.extras
        fun cs(key: String) = x.getCharSequence(key)?.toString()?.trim().orEmpty()

        var title = cs(Notification.EXTRA_TITLE_BIG).ifEmpty { cs(Notification.EXTRA_TITLE) }
        var text = cs(Notification.EXTRA_BIG_TEXT).ifEmpty { cs(Notification.EXTRA_TEXT) }
        var progress = x.getInt(Notification.EXTRA_PROGRESS, 0)
        var max = x.getInt(Notification.EXTRA_PROGRESS_MAX, 0)
        var indeterminate = x.getBoolean(Notification.EXTRA_PROGRESS_INDETERMINATE, false)

        val isSamsungOngoing = isSamsungOngoingActivity(n)
        val isGoogleSports = isSamsungOngoing && isSamsungGoogleSports(sbn)
        var rawLines = emptyList<String>()
        val rawLogos = mutableListOf<String>()

        fun absorb(rv: RemoteViews?, collectLogos: Boolean = false) {
            if (rv == null) return
            val inf = inflate(ctx, sbn.packageName, rv, keepRepeats = isGoogleSports, collectLogos = collectLogos)
            rawLines = addTexts(rawLines, inf.texts, keepRepeats = isGoogleSports)
            if (collectLogos && rawLogos.isEmpty() && inf.logos.isNotEmpty()) {
                rawLogos += inf.logos
            }
            if (max <= 0 && inf.max > 0) {
                max = 1000
                progress = (inf.progress * 1000 / inf.max).toInt()
            }
            if (inf.indeterminate && max <= 0) indeterminate = true
        }

        if (isSamsungOngoing) {
            for (key in SAMSUNG_REMOTE_VIEW_KEYS) {
                val rv = runCatching {
                    BundleCompat.getParcelable(x, key, RemoteViews::class.java)
                }.getOrNull()
                if (rv != null) {
                    val before = rawLines.size
                    absorb(rv, collectLogos = isGoogleSports)
                    // Prefer the richest view (expandedRemoteView); fall back to nowbar/chip if empty.
                    if (rawLines.size > before && key == SAMSUNG_REMOTE_VIEW_KEYS[0]) break
                }
            }
        } else {
            @Suppress("DEPRECATION")
            val rv = n.bigContentView ?: n.contentView
            absorb(rv)
            @Suppress("DEPRECATION")
            if (rawLines.isEmpty() && n.bigContentView != null && n.contentView != null) {
                absorb(n.contentView)
            }
        }

        var sub = cs(Notification.EXTRA_SUB_TEXT)
        var critical = cs("android.shortCriticalText")
        val lines = mutableListOf<String>()
        var match: LiveMatch? = null

        val parsedSports = if (isGoogleSports) {
            parseSamsungSports(title, rawLines, rawLogos)
        } else {
            null
        }

        if (parsedSports != null) {
            title = parsedSports.title
            text = parsedSports.text
            if (critical.isEmpty()) critical = parsedSports.critical
            if (sub.isEmpty()) sub = parsedSports.sub
            lines += parsedSports.lines
            match = parsedSports.match
        } else {
            for (t in rawLines.distinct()) {
                if (t != title && t != text) lines += t
            }
            if (title.isEmpty() && lines.isNotEmpty()) title = lines.removeAt(0)
            if (text.isEmpty() && lines.isNotEmpty()) text = lines.removeAt(0)
            if (isSamsungOngoing && text.isEmpty()) {
                val sec = cs("android.ongoingActivityNoti.secondaryInfo")
                if (sec.isNotEmpty() && !sec.contains(":/") && !sec.startsWith("ambientData:")) {
                    text = sec
                }
            }
        }

        var chrono: Long? = null
        var countdown = false
        if (x.getBoolean(Notification.EXTRA_SHOW_CHRONOMETER, false)) {
            chrono = n.`when`
            countdown = x.getBoolean(Notification.EXTRA_CHRONOMETER_COUNT_DOWN, false)
        } else if (x.getBoolean("android.ongoingActivityChronometerStart", false)) {
            val base = x.getLong("android.ongoingActivityChronometerBase", 0L)
            if (base > 0L) {
                chrono = if (base < 1_000_000_000_000L) {
                    System.currentTimeMillis() + (base - SystemClock.elapsedRealtime())
                } else {
                    base
                }
                countdown = x.getBoolean("android.ongoingActivityChronometerCountdown", false)
            }
        }

        val app = cs("android.ongoingActivityNoti.aodRemoteAppName")
            .ifEmpty { cs("android.substName") }
            .ifEmpty { appLabel(ctx, sbn.packageName) }
        val color = n.color.takeIf { it != 0 }
            ?: x.getInt("android.ongoingActivityNoti.chipBgColor", 0).takeIf { it != 0 }

        return LivePayload(
            id = Integer.toHexString(sbn.key.hashCode()),
            pkg = effectivePackage(sbn),
            app = app,
            posted = sbn.postTime,
            color = color,
            title = title,
            text = text,
            sub = sub,
            critical = critical,
            lines = lines,
            progress = progress,
            max = max,
            indeterminate = indeterminate,
            chrono = chrono,
            countdown = countdown,
            match = match,
        )
    }

    /**
     * [texts] of one more view after [lines], without what an earlier view already said.
     * [keepRepeats] keeps a text that shows twice in the same view: both sides of a tied score.
     */
    internal fun addTexts(lines: List<String>, texts: List<String>, keepRepeats: Boolean): List<String> {
        val new = texts.filter { it !in lines }
        return lines + if (keepRepeats) new else new.distinct()
    }

    internal data class SportsFields(
        val title: String,
        val text: String,
        val critical: String,
        val sub: String,
        val lines: List<String>,
        val match: LiveMatch,
    )

    private fun isSamsungGoogleSports(sbn: StatusBarNotification): Boolean {
        if (sbn.packageName != "com.samsung.android.app.aodservice") return false
        val ch = sbn.notification.channelId.orEmpty()
        val appName = sbn.notification.extras
            .getCharSequence("android.ongoingActivityNoti.aodRemoteAppName")?.toString().orEmpty()
        return ch.startsWith("google_sports") || appName.contains("Sports from Google", ignoreCase = true)
    }

    /**
     * Samsung's Google Sports Now Bar card inflates as:
     * - Upcoming: [time, HOME, league, AWAY, ("Win Probability", p1, p2, p3)?]
     * - Live/Final: [homeScore, matchStatus, awayScore, HOME, league, AWAY, commentary?]
     */
    internal fun parseSamsungSports(league: String, raw: List<String>, logos: List<String>): SportsFields? {
        if (league.isEmpty() || raw.size < 4) return null
        val leagueIdx = raw.indexOf(league)
        if (leagueIdx < 2 || leagueIdx >= raw.lastIndex) return null

        val home = raw[leagueIdx - 1]
        val away = raw[leagueIdx + 1]
        val head = raw.subList(0, leagueIdx - 1)
        val tail = raw.subList(leagueIdx + 2, raw.size)

        val matchup = "$home vs $away"
        var critical = ""
        var matchStatus = ""
        var homeScore = ""
        var awayScore = ""
        var kickoff = ""

        if (head.size >= 3 && head[0].all(Char::isDigit) && head[2].all(Char::isDigit)) {
            homeScore = head[0]
            awayScore = head[2]
            critical = "$homeScore - $awayScore"
            matchStatus = head[1]
        } else if (head.isNotEmpty()) {
            kickoff = head[0]
            critical = head[0]
            if (head.size > 1) matchStatus = head.drop(1).joinToString(" · ")
        }

        val tailSummary = when {
            tail.isEmpty() -> ""
            tail[0].equals("Win Probability", ignoreCase = true) && tail.size >= 3 -> {
                val probs = tail.drop(1)
                if (probs.size == 3) "$home ${probs[0]} · $away ${probs[2]}"
                else "$home ${probs[0]} · $away ${probs[1]}"
            }
            else -> tail.first()
        }

        val detailParts = listOf(matchStatus, league).filter { it.isNotEmpty() }
        val primaryDetail = if (matchStatus.isNotEmpty()) {
            detailParts.joinToString(" · ")
        } else {
            listOf(league, tailSummary).filter { it.isNotEmpty() }.joinToString(" · ")
        }
        val extraLines = buildList {
            if (matchStatus.isNotEmpty() && tailSummary.isNotEmpty()) add(tailSummary)
        }

        val match = LiveMatch(
            home = home,
            away = away,
            homeScore = homeScore,
            awayScore = awayScore,
            status = matchStatus,
            kickoff = kickoff,
            league = league,
            summary = tailSummary,
            homeLogo = logos.getOrElse(0) { "" },
            awayLogo = logos.getOrElse(1) { "" },
        )

        return SportsFields(
            title = matchup,
            text = primaryDetail,
            critical = critical,
            sub = league,
            lines = extraLines,
            match = match,
        )
    }

    /** What one view says, up to [MAX_LINES] texts; [keepRepeats] as in [addTexts]. */
    internal class Inflated(private val keepRepeats: Boolean) {
        val texts = ArrayList<String>()
        val logos = ArrayList<String>(2)
        // Segmented steppers draw one bar per step; their sum is the real progress.
        var progress = 0L
        var max = 0L
        var indeterminate = false

        fun add(text: String) {
            if (texts.size < MAX_LINES && (keepRepeats || text !in texts)) texts += text
        }
    }

    private fun inflate(ctx: Context, pkg: String, rv: RemoteViews, keepRepeats: Boolean, collectLogos: Boolean): Inflated {
        val out = Inflated(keepRepeats)
        val root = runCatching { rv.apply(ctx, FrameLayout(ctx)) }.getOrElse { firstErr ->
            runCatching {
                val pkgCtx = ctx.createPackageContext(pkg, Context.CONTEXT_IGNORE_SECURITY)
                rv.apply(pkgCtx, FrameLayout(pkgCtx))
            }.getOrElse { secondErr ->
                Log.w(LiveListener.TAG, "RemoteViews inflate failed for $pkg: ${firstErr.message}; fallback: ${secondErr.message}")
                null
            }
        }
        if (root != null) walk(root, out, collectLogos)
        return out
    }

    private fun encodeCrest(iv: ImageView): String? = runCatching {
        val d = iv.drawable ?: return null
        val bmp = (d as? BitmapDrawable)?.bitmap
            ?: if (d.intrinsicWidth >= 24 && d.intrinsicHeight >= 24) d.toBitmap(64, 64) else return null
        if (bmp.width < 24 || bmp.height < 24) return null
        // Skip wide banners/bars; club crests are roughly square.
        val ratio = bmp.width.toFloat() / bmp.height.coerceAtLeast(1)
        if (ratio < 0.65f || ratio > 1.55f) return null
        val scaled = if (bmp.width > 64 || bmp.height > 64) {
            Bitmap.createScaledBitmap(bmp, 64, 64, true)
        } else {
            bmp
        }
        val out = ByteArrayOutputStream()
        scaled.compress(Bitmap.CompressFormat.PNG, 90, out)
        "data:image/png;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
    }.getOrNull()

    private fun walk(v: View, out: Inflated, collectLogos: Boolean) {
        if (v.visibility != View.VISIBLE) return
        if (v is Button) return
        when (v) {
            is TextView -> {
                val s = v.text?.toString()?.trim().orEmpty()
                if (s.isNotEmpty()) out.add(s)
            }
            is ImageView -> {
                if (collectLogos && out.logos.size < 2) {
                    encodeCrest(v)?.let { out.logos += it }
                }
            }
            is ProgressBar -> when {
                v.isIndeterminate -> out.indeterminate = true
                v.max > 0 -> {
                    out.progress += minOf(v.progress, v.max)
                    out.max += v.max
                }
            }
        }
        if (v is ViewGroup) for (i in 0 until v.childCount) walk(v.getChildAt(i), out, collectLogos)
    }
}
