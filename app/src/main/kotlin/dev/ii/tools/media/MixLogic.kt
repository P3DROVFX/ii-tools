package dev.ii.tools.media

import androidx.compose.runtime.Immutable
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.floor
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt
import kotlin.math.sin

@Immutable
data class CurvePoint(val t: Float, val y: Float, val seg: String? = null) {
    fun toJson(): JSONArray = JSONArray().apply {
        put(((t * 100000f).roundToInt() / 100000.0))
        put(((y * 1000f).roundToInt() / 1000.0))
        if (!seg.isNullOrEmpty()) put(seg)
    }

    companion object {
        fun fromJson(arr: JSONArray?): List<CurvePoint> {
            if (arr == null || arr.length() == 0) return emptyList()
            return buildList(arr.length()) {
                for (i in 0 until arr.length()) {
                    val p = arr.optJSONArray(i) ?: continue
                    if (p.length() < 2) continue
                    val t = p.optDouble(0, 0.0).toFloat().coerceIn(0f, 1f)
                    val y = p.optDouble(1, 0.5).toFloat().coerceIn(0f, 1f)
                    val seg = if (p.length() >= 3 && !p.isNull(2)) p.optString(2).ifEmpty { null } else null
                    add(CurvePoint(t, y, seg))
                }
            }
        }
    }
}

@Immutable
data class HarmonyInfo(val id: String, val icon: String)

@Immutable
data class KickOffset(val ms: Int, val steady: Boolean)

@Immutable
data class MixStyleDef(val id: String, val label: String)

@Immutable
data class MixFxVariant(val id: String, val label: String)

@Immutable
data class MixFxFamily(val id: String, val label: String, val variants: List<MixFxVariant>)

/**
 * Pure Kotlin mirror of the shell's `MusicMixLogic.js` for the DJ Transition Editor.
 */
object MixLogic {
    val ALLOWED_BARS = listOf(1, 2, 4, 8, 16, 32)
    val LOOP_BEATS = listOf(0f, 0.125f, 0.25f, 0.5f, 1f, 2f, 4f, 8f, 16f)
    val SOFT_BEATS = listOf(0f, 0.25f, 0.5f, 1f, 2f)

    val SNAP_BEATS = mapOf(
        "1bar" to 4f,
        "1/2" to 2f,
        "1/4" to 1f,
        "1/8" to 0.5f,
        "1/16" to 0.25f,
        "1/32" to 0.125f,
        "free" to 0f,
    )

    val STYLES: List<MixStyleDef> = listOf(
        MixStyleDef("custom", "By hand"),
        MixStyleDef("auto", "Auto"),
        MixStyleDef("club_overlap", "Club Overlap"),
        MixStyleDef("blend", "Blend"),
        MixStyleDef("rise", "Rise"),
        MixStyleDef("afterglow", "Afterglow"),
        MixStyleDef("echo_out", "Echo Out"),
        MixStyleDef("drop_build", "Drop Build"),
        MixStyleDef("stutter_tease", "Stutter Tease"),
        MixStyleDef("surge", "Surge"),
        MixStyleDef("wave", "Wave"),
        MixStyleDef("melt", "Melt"),
        MixStyleDef("voice_first", "Voice First"),
        MixStyleDef("drift", "Drift"),
        MixStyleDef("bridge", "Bridge"),
        MixStyleDef("trail", "Trail"),
        MixStyleDef("dissolve", "Dissolve"),
        MixStyleDef("slam", "Slam"),
        MixStyleDef("echo_drop", "Echo Drop"),
        MixStyleDef("roll_drop", "Beat Roll"),
        MixStyleDef("riser_drop", "Riser"),
        MixStyleDef("brake_drop", "Vinyl Brake"),
        MixStyleDef("pump_blend", "Pump"),
        MixStyleDef("loop_out", "Loop Out"),
        MixStyleDef("loop_tease", "Loop Tease"),
        MixStyleDef("bass_swap", "Bass Swap"),
        MixStyleDef("muffle_out", "Undertow"),
        MixStyleDef("muffle_drop", "Muffle Drop"),
        MixStyleDef("bass_tease", "Bass Tease"),
        MixStyleDef("bass_takeover", "Bass Takeover"),
        MixStyleDef("door_open", "Next Room"),
        MixStyleDef("bass_trade", "Bass Trade"),
        MixStyleDef("handoff", "Handoff"),
        MixStyleDef("dub_out", "Dub Out"),
        MixStyleDef("phase_ride", "Phaser"),
        MixStyleDef("gate_out", "Gate"),
        MixStyleDef("radio_in", "Radio In"),
        MixStyleDef("crush_out", "Crush"),
        MixStyleDef("wash_out", "Wash Out"),
        MixStyleDef("freeze_out", "Freeze"),
        MixStyleDef("spinback_drop", "Spinback"),
        MixStyleDef("snare_drop", "Snare Build"),
        MixStyleDef("impact_drop", "Impact"),
        MixStyleDef("swell_in", "Swell"),
        MixStyleDef("fade", "Fade"),
        MixStyleDef("no_transition", "Hard cut"),
        MixStyleDef("no_mix", "No mix"),
    )

    val VOLUME_PRESETS = listOf(
        "smooth_crossfade" to "Smooth cross",
        "crossfade" to "Linear cross",
        "overlap" to "Overlap",
        "fade_in_fade_out" to "Fade & enter",
        "cut_in_fade_out" to "Hard enter",
        "fade_in_cut_out" to "Hard exit",
        "fade_in_fast_out" to "Fast exit",
        "center_cut" to "Center cut",
        "custom" to "By hand",
    )

    val EQ_PRESETS = listOf(
        "none" to "Flat",
        "center_bass" to "Center bass",
        "start_bass_swap" to "Early bass",
        "end_bass_swap" to "Late bass",
        "quick_bass_cut" to "Quick cut",
        "long_bass_cut" to "Long cut",
        "bass_fade_out" to "Bass out",
        "start_fade_out" to "A fades early",
        "3_band_fade" to "Three bands",
        "custom" to "By hand",
    )

    val FILTER_PRESETS = listOf(
        "none" to "No filter",
        "lpf_out" to "A muffles",
        "lpf_in" to "B opens",
        "hpf_out" to "A thins",
        "hpf_in" to "B gains bass",
        "lpf_in_hpf_out" to "Muffle & thin",
        "lpf_in_lpf_out" to "Muffle both",
        "hpf_in_hpf_out" to "Thin both",
        "hpf_in_lpf_out" to "Thin & muffle",
        "hpf_half_out" to "A thins late",
        "noise_out_end" to "Noise at end",
    )

    val FX_FAMILIES: List<MixFxFamily> = listOf(
        MixFxFamily("none", "None", listOf(MixFxVariant("none", ""))),
        MixFxFamily("reverb", "Reverb", listOf(
            MixFxVariant("reverb_out_center", "In the center"),
            MixFxVariant("reverb_cut_end", "Cut at end"),
            MixFxVariant("reverb_out_end", "Fade at end"),
            MixFxVariant("freeze", "Freeze"),
        )),
        MixFxFamily("echo", "Echo", listOf(
            MixFxVariant("echo_12_cut_end", "½ cut"),
            MixFxVariant("echo_12_out_end", "½ out"),
            MixFxVariant("echo_34_cut_end", "¾ cut"),
            MixFxVariant("echo_34_out_end", "¾ out"),
            MixFxVariant("echo_1_cut_end", "1 cut"),
            MixFxVariant("echo_1_out_end", "1 out"),
            MixFxVariant("dub_echo", "Dub"),
        )),
        MixFxFamily("delay", "Delay", listOf(
            MixFxVariant("delay_12", "½"),
            MixFxVariant("delay_34", "¾"),
        )),
        MixFxFamily("noise", "Noise", listOf(
            MixFxVariant("noise_out_end", "Rises at end"),
            MixFxVariant("downlifter", "Falls"),
            MixFxVariant("swell", "Reversed"),
        )),
        MixFxFamily("volume", "Pump", listOf(
            MixFxVariant("volume_pump_18", "⅛"),
            MixFxVariant("volume_pump_116", "1/16"),
            MixFxVariant("volume_pump_1", "1 beat"),
            MixFxVariant("volume_pump_12_inv", "½ inverted"),
            MixFxVariant("volume_pump_1_inv", "1 inverted"),
            MixFxVariant("gate_116", "Gate"),
        )),
        MixFxFamily("roll", "Loop", listOf(
            MixFxVariant("roll_14", "¼"),
            MixFxVariant("roll_18", "Rise ⅛"),
            MixFxVariant("roll_build", "½ → 1/16"),
        )),
        MixFxFamily("flanger", "Flanger", listOf(
            MixFxVariant("flanger", "Sweep"),
            MixFxVariant("phaser", "Phaser"),
        )),
        MixFxFamily("vinyl", "Vinyl", listOf(
            MixFxVariant("vinyl_brake", "Brake"),
            MixFxVariant("spinback", "Spinback"),
        )),
        MixFxFamily("hit", "Hits", listOf(
            MixFxVariant("impact", "Impact"),
            MixFxVariant("snare_build", "Snare build"),
        )),
        MixFxFamily("lofi", "Lo-fi", listOf(
            MixFxVariant("radio", "Radio"),
            MixFxVariant("bitcrush", "Bitcrush"),
        )),
    )

    fun fxFamilyFor(fxId: String): MixFxFamily =
        FX_FAMILIES.firstOrNull { f -> f.variants.any { it.id == fxId } } ?: FX_FAMILIES.first()

    fun styleLabel(id: String): String {
        val key = id.lowercase()
        val alias = when (key) {
            "sonic" -> "club_overlap"
            "echo" -> "echo_out"
            "buildup" -> "drop_build"
            "brake", "vinyl_brake" -> "brake_drop"
            "by_hand" -> "custom"
            else -> key
        }
        return STYLES.firstOrNull { it.id == alias }?.label ?: "Auto"
    }

    fun isNoMix(draft: JSONObject?): Boolean {
        if (draft == null) return false
        if (draft.optBoolean("bypass", false)) return true
        val mode = draft.optString("mode").lowercase()
        val p = draft.optString("preset_name", draft.optString("presetName")).lowercase()
        return mode == "bypass" || p == "no_mix"
    }

    fun clampBars(bars: Int): Int {
        if (bars <= 0) return 0
        return ALLOWED_BARS.minByOrNull { abs(it - bars) } ?: 8
    }

    fun fxDefaultSubdiv(fxId: String): Double = when (fxId.lowercase()) {
        "echo_12_cut_end", "echo_12_out_end", "delay_12", "volume_pump_18", "volume_pump_12_inv", "flanger" -> 0.5
        "echo_1_cut_end", "echo_1_out_end", "volume_pump_1", "volume_pump_1_inv" -> 1.0
        "volume_pump_116", "roll_14", "gate_116" -> 0.25
        "roll_18" -> 0.125
        else -> 0.75
    }

    fun defaultFxCurve(fxId: String, isDeckA: Boolean): List<CurvePoint> = when (fxId.lowercase()) {
        "none" -> listOf(CurvePoint(0f, 0f), CurvePoint(1f, 0f))
        "reverb_out_center" -> listOf(CurvePoint(0f, 0f), CurvePoint(0.5f, 0.72f), CurvePoint(1f, 0f))
        "reverb_cut_end", "echo_12_cut_end", "echo_34_cut_end", "echo_1_cut_end" ->
            listOf(CurvePoint(0f, 0f, "linear"), CurvePoint(0.5f, 0f, "linear"), CurvePoint(1f, 0.5f))
        "reverb_out_end", "echo_12_out_end", "echo_34_out_end", "echo_1_out_end" ->
            listOf(CurvePoint(0f, 0f), CurvePoint(0.58f, 0.36f), CurvePoint(1f, 0.78f))
        "delay_12", "delay_34" -> if (isDeckA) {
            listOf(CurvePoint(0f, 0f), CurvePoint(0.45f, 0.55f), CurvePoint(0.92f, 0.65f), CurvePoint(1f, 0f))
        } else {
            listOf(CurvePoint(0f, 0.55f), CurvePoint(0.45f, 0.25f), CurvePoint(0.85f, 0f), CurvePoint(1f, 0f))
        }
        "noise_out_end", "noise_sweep" ->
            listOf(CurvePoint(0f, 0f), CurvePoint(0.55f, 0.18f), CurvePoint(0.92f, 0.82f), CurvePoint(1f, 0f))
        "volume_pump_18", "volume_pump_116", "volume_pump_1", "volume_pump_12_inv", "volume_pump_1_inv" ->
            listOf(CurvePoint(0f, 0f), CurvePoint(0.125f, 1f), CurvePoint(0.875f, 1f), CurvePoint(1f, 0f))
        "roll_14", "roll_18" ->
            listOf(CurvePoint(0f, 0f), CurvePoint(0.5f, 1f), CurvePoint(0.94f, 1f), CurvePoint(1f, 0f))
        "vinyl_brake" -> listOf(CurvePoint(0f, 0f), CurvePoint(0.74f, 0f), CurvePoint(0.76f, 1f), CurvePoint(1f, 1f))
        "flanger" -> listOf(CurvePoint(0f, 0f), CurvePoint(0.5f, 0.65f), CurvePoint(0.94f, 0.80f), CurvePoint(1f, 0f))
        "roll_build" -> listOf(
            CurvePoint(0f, 0f), CurvePoint(0.24f, 0f), CurvePoint(0.25f, 0.3f),
            CurvePoint(0.5f, 0.5f), CurvePoint(0.75f, 0.8f), CurvePoint(0.97f, 1f), CurvePoint(1f, 0f),
        )
        "phaser" -> listOf(CurvePoint(0f, 0f), CurvePoint(0.4f, 0.7f), CurvePoint(0.9f, 0.9f), CurvePoint(1f, 0f))
        "bitcrush" -> listOf(CurvePoint(0f, 0f), CurvePoint(0.6f, 0.45f), CurvePoint(1f, 1f))
        "gate_116" -> listOf(CurvePoint(0f, 0f), CurvePoint(0.2f, 0.9f), CurvePoint(0.94f, 1f), CurvePoint(1f, 0f))
        "spinback" -> listOf(CurvePoint(0f, 0f), CurvePoint(0.7f, 0f), CurvePoint(0.71f, 1f), CurvePoint(1f, 1f))
        "dub_echo" -> listOf(CurvePoint(0f, 0f), CurvePoint(0.4f, 0.5f), CurvePoint(0.8f, 0.85f), CurvePoint(1f, 0f))
        "freeze" -> listOf(CurvePoint(0f, 0f), CurvePoint(0.45f, 0f), CurvePoint(0.5f, 0.7f), CurvePoint(1f, 0.6f))
        "impact" -> listOf(CurvePoint(0f, 0f), CurvePoint(0.485f, 0f), CurvePoint(0.5f, 0.9f), CurvePoint(0.6f, 0f), CurvePoint(1f, 0f))
        "downlifter" -> listOf(CurvePoint(0f, 0.8f), CurvePoint(0.8f, 0.1f), CurvePoint(1f, 0f))
        "swell" -> listOf(CurvePoint(0f, 0f), CurvePoint(0.6f, 0.25f), CurvePoint(0.96f, 1f), CurvePoint(0.98f, 0f), CurvePoint(1f, 0f))
        "snare_build" -> listOf(CurvePoint(0f, 0f), CurvePoint(0.05f, 0.2f), CurvePoint(0.5f, 0.5f), CurvePoint(0.96f, 1f), CurvePoint(0.98f, 0f), CurvePoint(1f, 0f))
        "radio" -> if (isDeckA) {
            listOf(CurvePoint(0f, 0f), CurvePoint(0.35f, 1f), CurvePoint(1f, 1f))
        } else {
            listOf(CurvePoint(0f, 1f), CurvePoint(0.6f, 0.9f), CurvePoint(0.8f, 0f), CurvePoint(1f, 0f))
        }
        else -> if (isDeckA) {
            listOf(CurvePoint(0f, 0f), CurvePoint(0.55f, 0.38f), CurvePoint(0.92f, 0.62f), CurvePoint(1f, 0f))
        } else {
            listOf(CurvePoint(0f, 0.45f), CurvePoint(0.45f, 0.20f), CurvePoint(0.85f, 0f), CurvePoint(1f, 0f))
        }
    }

    private fun isCanonicalEqualPower(pts: List<CurvePoint>, rising: Boolean): Boolean {
        if (pts.size != 3) return false
        val p0 = pts[0]
        val p1 = pts[1]
        val p2 = pts[2]
        if (abs(p0.t) > 1e-3f || abs(p1.t - 0.5f) > 1e-3f || abs(p2.t - 1f) > 1e-3f) return false
        if (abs(p1.y - 0.707f) > 0.005f) return false
        return if (rising) abs(p0.y) <= 1e-3f && abs(p2.y - 1f) <= 1e-3f
        else abs(p0.y - 1f) <= 1e-3f && abs(p2.y) <= 1e-3f
    }

    fun evalCurve(points: List<CurvePoint>, t: Float, defaultInterp: String = "smooth", fallback: Float = 0.5f): Float {
        if (points.isEmpty()) return fallback
        val tc = t.coerceIn(0f, 1f)
        if (defaultInterp == "cosine" && points.size == 3) {
            if (isCanonicalEqualPower(points, false)) return cos(PI * 0.5 * tc).toFloat().coerceIn(0f, 1f)
            if (isCanonicalEqualPower(points, true)) return sin(PI * 0.5 * tc).toFloat().coerceIn(0f, 1f)
        }
        if (tc <= points.first().t) return points.first().y.coerceIn(0f, 1f)
        if (tc >= points.last().t) return points.last().y.coerceIn(0f, 1f)
        for (i in 0 until points.lastIndex) {
            val p0 = points[i]
            val p1 = points[i + 1]
            if (tc < p0.t || tc > p1.t) continue
            if (p1.t <= p0.t + 1e-7f) return p1.y.coerceIn(0f, 1f)
            val seg = p0.seg ?: defaultInterp
            if (seg == "step") return (if (tc >= p1.t - 1e-7f) p1.y else p0.y).coerceIn(0f, 1f)
            val u = ((tc - p0.t) / (p1.t - p0.t)).coerceIn(0f, 1f)
            val v = when (seg) {
                "linear" -> p0.y + (p1.y - p0.y) * u
                "cosine" -> p0.y + (p1.y - p0.y) * (0.5f * (1f - cos(PI * u).toFloat()))
                else -> p0.y + (p1.y - p0.y) * (u * u * (3f - 2f * u))
            }
            return v.coerceIn(0f, 1f)
        }
        return points.last().y.coerceIn(0f, 1f)
    }

    fun curveLine(points: List<CurvePoint>, defaultInterp: String = "smooth", steps: Int = 120): List<Pair<Float, Float>> {
        if (points.size < 2) return emptyList()
        val whole = defaultInterp == "cosine" && (isCanonicalEqualPower(points, false) || isCanonicalEqualPower(points, true))
        val out = ArrayList<Pair<Float, Float>>(points.size + steps)
        if (points.first().t > 0f) out.add(0f to points.first().y)
        for (i in points.indices) {
            val p0 = points[i]
            out.add(p0.t to if (whole) evalCurve(points, p0.t, defaultInterp) else p0.y)
            if (i == points.lastIndex) break
            val p1 = points[i + 1]
            if (p1.t <= p0.t + 1e-7f || (p0.y == p1.y && !whole)) continue
            val seg = p0.seg ?: defaultInterp
            if (seg == "step") {
                out.add(p1.t to p0.y)
                continue
            }
            if (!whole && seg == "linear") continue
            val n = max(4, ceil((p1.t - p0.t) * steps).toInt())
            val pair = if (whole) points else listOf(p0, p1)
            for (k in 1 until n) {
                val tk = p0.t + (p1.t - p0.t) * k / n
                out.add(tk to evalCurve(pair, tk, defaultInterp))
            }
        }
        if (points.last().t < 1f) out.add(1f to points.last().y)
        return out
    }

    fun sortCurveStable(points: List<CurvePoint>, fallbackY: Float = 0.5f): List<CurvePoint> {
        if (points.isEmpty()) return listOf(CurvePoint(0f, fallbackY), CurvePoint(1f, fallbackY))
        val sorted = points.mapIndexed { idx, p -> idx to p.copy(t = p.t.coerceIn(0f, 1f), y = p.y.coerceIn(0f, 1f)) }
            .sortedWith(compareBy<Pair<Int, CurvePoint>> { it.second.t }.thenBy { it.first })
            .map { it.second }
        return if (sorted.size == 1) listOf(CurvePoint(0f, sorted[0].y), CurvePoint(1f, sorted[0].y)) else sorted
    }

    fun cleanCurvePoints(tool: String): List<CurvePoint> = when (tool) {
        "vol", "volume" -> listOf(CurvePoint(0f, 1f), CurvePoint(1f, 1f))
        "fx" -> listOf(CurvePoint(0f, 0f), CurvePoint(1f, 0f))
        else -> listOf(CurvePoint(0f, 0.5f), CurvePoint(1f, 0.5f))
    }

    private fun roundT(v: Float) = ((v.coerceIn(0f, 1f) * 100000f).roundToInt() / 100000f)
    private fun roundY(v: Float) = ((v.coerceIn(0f, 1f) * 1000f).roundToInt() / 1000f)

    private fun sanitizeAscendingGap(pts: List<CurvePoint>, minGap: Float = 0.0005f): List<CurvePoint> {
        val sorted = sortCurveStable(pts, 0.5f)
        if (sorted.size < 2) return sorted
        val out = ArrayList<CurvePoint>(sorted.size)
        out.add(sorted.first().copy(t = 0f))
        for (i in 1 until sorted.lastIndex) {
            val cur = sorted[i]
            val prev = out.last()
            if (cur.t >= 1f - minGap * 0.5f) continue
            if (cur.t <= prev.t + minGap * 0.5f) {
                val snapped = cur.copy(t = prev.t)
                if (snapped.y == prev.y) out[out.lastIndex] = snapped
                else if (out.size > 1 && out[out.lastIndex - 1].t == prev.t) out[out.lastIndex] = snapped
                else out.add(snapped)
                continue
            }
            out.add(cur.copy(t = roundT(cur.t)))
        }
        out.add(sorted.last().copy(t = 1f))
        return out
    }

    private fun mergeRange(
        existing: List<CurvePoint>,
        generated: List<CurvePoint>,
        tStart: Float,
        tEnd: Float,
        defInterp: String,
        fallbackY: Float,
    ): List<CurvePoint> {
        val s = roundT(tStart)
        val e = roundT(tEnd)
        if (s <= 0.0001f && e >= 0.9999f) return sanitizeAscendingGap(generated)
        val base = sortCurveStable(existing, fallbackY)
        val before = base.filter { it.t < s - 1e-5f }
        val after = base.filter { it.t > e + 1e-5f }
        val yAfter = roundY(evalCurve(base, e, defInterp, fallbackY))
        val out = ArrayList<CurvePoint>()
        out.addAll(before)
        if (out.isEmpty()) out.add(CurvePoint(0f, roundY(evalCurve(base, 0f, defInterp, fallbackY))))
        for (gp in generated) {
            if (gp.t >= e - 1e-5f && e < 0.9999f) continue
            out.add(gp)
        }
        if (e < 0.9999f) {
            val restoreSeg = after.firstOrNull()?.seg ?: defInterp
            out.add(CurvePoint(e, yAfter, restoreSeg))
        } else if (generated.isNotEmpty()) {
            out.add(generated.last())
        }
        out.addAll(after)
        if (out.last().t < 0.9999f) {
            out.add(CurvePoint(1f, roundY(evalCurve(base, 1f, defInterp, fallbackY))))
        }
        return sanitizeAscendingGap(out)
    }

    fun generatePattern(
        genKind: String,
        bars: Int,
        snapBeats: Float,
        isDeckA: Boolean,
        tool: String,
        rangeStartBar: Int,
        rangeEndBar: Int,
        existing: List<CurvePoint>,
        defInterp: String,
        invertPhase: Boolean,
    ): List<CurvePoint> {
        val b = max(1, bars)
        val sb = rangeStartBar.coerceIn(1, b)
        val eb = rangeEndBar.coerceIn(sb, b)
        val isFull = sb == 1 && eb == b
        val tStart = (sb - 1f) / b
        val tEnd = eb.toFloat() / b
        val spanT = tEnd - tStart
        val spanBars = eb - sb + 1
        val stepBeats = if (snapBeats > 0f) snapBeats else 1f
        val steps = ((spanBars * 4f) / max(0.125f, stepBeats)).roundToInt().coerceIn(2, 512)
        val kind = if (tool == "volume") "vol" else tool
        val pts = ArrayList<CurvePoint>(steps + 2)

        when (genKind) {
            "gate" -> {
                for (i in 0 until steps) {
                    val t = roundT(tStart + (i.toFloat() / steps) * spanT)
                    val on = if (invertPhase) i % 2 == 1 else i % 2 == 0
                    val prog = i.toFloat() / steps
                    val y = when (kind) {
                        "eq" -> if (on) 0.5f else 0f
                        "filter" -> if (on) (if (isDeckA) 0.86f else 0.14f) else 0.5f
                        "fx" -> if (on) roundY(if (isFull) (if (isDeckA) 0.45f + 0.35f * prog else 0.75f - 0.45f * prog) else 0.85f) else 0f
                        else -> if (on) roundY(if (isFull) (if (isDeckA) 1f - 0.45f * prog else 0.55f + 0.45f * prog) else 1f) else 0f
                    }
                    pts.add(CurvePoint(t, y, "step"))
                }
                val endY = when (kind) {
                    "eq" -> if (isDeckA) 0f else 0.5f
                    "filter" -> 0.5f
                    "fx" -> 0f
                    else -> if (isDeckA) 0f else 1f
                }
                pts.add(CurvePoint(roundT(tEnd), endY, "step"))
            }
            "wave" -> {
                for (i in 0..steps) {
                    val frac = i.toFloat() / steps
                    val t = roundT(tStart + frac * spanT)
                    val hi = if (invertPhase) i % 2 == 0 else i % 2 == 1
                    val y = when (kind) {
                        "filter" -> when {
                            i == 0 -> if (isFull && !isDeckA) 0.16f else 0.5f
                            i == steps -> if (isFull && isDeckA) 0.86f else 0.5f
                            else -> if (hi) 0.85f else 0.15f
                        }
                        "eq" -> when {
                            i == 0 -> if (isFull && !isDeckA) 0.15f else 0.5f
                            i == steps -> if (isFull && isDeckA) 0f else 0.5f
                            else -> if (hi) 0.74f else 0.16f
                        }
                        "fx" -> if (isFull && (i == 0 || i == steps)) 0f else if (hi) 0.78f else 0.08f
                        else -> {
                            val peak = if (invertPhase) i % 2 == 1 else i % 2 == 0
                            if (isFull) when {
                                i == 0 -> if (peak) 1f else 0f
                                i == steps -> if (isDeckA) 0f else 1f
                                else -> if (peak) roundY(if (isDeckA) 1f - 0.30f * frac else 0.70f + 0.30f * frac) else 0.08f
                            } else if (peak) 1f else 0.05f
                        }
                    }
                    pts.add(CurvePoint(t, y, "linear"))
                }
            }
            else -> { // pump
                for (i in 0 until steps) {
                    val t = roundT(tStart + (i.toFloat() / steps) * spanT)
                    val high = if (invertPhase) i % 2 == 1 else i % 2 == 0
                    val y = when (kind) {
                        "eq" -> if (high) 0.5f else 0.05f
                        "filter" -> if (high) 0.82f else 0.18f
                        "fx" -> if (high) 0.90f else 0f
                        else -> if (high) 1f else 0f
                    }
                    pts.add(CurvePoint(t, y, "step"))
                }
                val endY = when (kind) {
                    "vol" -> if (isDeckA) 0f else 1f
                    "fx" -> 0f
                    else -> 0.5f
                }
                pts.add(CurvePoint(roundT(tEnd), endY, "step"))
            }
        }
        val fb = when (kind) {
            "vol" -> 1f
            "fx" -> 0f
            else -> 0.5f
        }
        return if (!isFull && existing.size >= 2) mergeRange(existing, pts, tStart, tEnd, defInterp, fb)
        else sanitizeAscendingGap(pts)
    }

    fun effectiveBpmMatch(bpmA: Float, bpmB: Float): Pair<Float, Float> {
        val a = bpmA.coerceAtLeast(40f)
        val b = bpmB.coerceAtLeast(40f)
        var bestB = b
        var bestDist = abs(a - b)
        for (mul in listOf(0.5f, 2f)) {
            val cand = b * mul
            val d = abs(a - cand)
            if (d < bestDist) {
                bestDist = d
                bestB = cand
            }
        }
        return a to bestB
    }

    fun harmonyInfo(camA: String, camB: String): HarmonyInfo {
        val a = parseCamelot(camA)
        val b = parseCamelot(camB)
        if (a == null || b == null) return HarmonyInfo("unknown", "music_note")
        val (na, ma) = a
        val (nb, mb) = b
        val diff = ((nb - na) % 12 + 12) % 12
        val circ = min(diff, 12 - diff)
        return when {
            na == nb && ma == mb -> HarmonyInfo("matched", "check_circle")
            (circ == 1 && ma == mb) || (na == nb && ma != mb) -> HarmonyInfo("harmonic", "check_circle")
            circ == 2 && ma == mb -> HarmonyInfo("energy", "swap_vert")
            circ <= 2 -> HarmonyInfo("energy", "swap_vert")
            else -> HarmonyInfo("clash", "warning")
        }
    }

    private fun parseCamelot(s: String): Pair<Int, Char>? {
        val t = s.trim().uppercase()
        if (t.length < 2) return null
        val mode = t.last()
        if (mode != 'A' && mode != 'B') return null
        val num = t.dropLast(1).toIntOrNull() ?: return null
        return if (num in 1..12) num to mode else null
    }

    fun formatCue(sec: Float): String {
        val total = abs(sec).toInt()
        val neg = sec < 0f && total > 0
        val m = total / 60
        val r = total % 60
        return (if (neg) "−" else "") + "$m:${r.toString().padStart(2, '0')}"
    }
}
