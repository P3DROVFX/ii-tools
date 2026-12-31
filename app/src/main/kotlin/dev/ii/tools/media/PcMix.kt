package dev.ii.tools.media

import android.os.Handler
import android.os.Looper
import androidx.compose.runtime.Immutable
import dev.ii.tools.link.LinkHub
import dev.ii.tools.link.LinkStatus
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import org.json.JSONArray
import org.json.JSONObject
import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

@Immutable
data class MixTrackInfo(
    val uid: String,
    val videoId: String,
    val title: String,
    val artist: String,
    val coverKey: String,
    val durationSec: Float,
)

@Immutable
data class MixAnalysisData(
    val bpm: Float,
    val camelot: String,
    val duration: Float,
    val beats: List<Float>,
    val waveform: List<Float>,
    val waveformLow: List<Float>,
    val waveformMid: List<Float>,
    val waveformHigh: List<Float>,
) {
    companion object {
        fun parse(o: JSONObject?): MixAnalysisData? {
            if (o == null) return null
            fun floats(key: String): List<Float> {
                val arr = o.optJSONArray(key) ?: return emptyList()
                return List(arr.length()) { arr.optDouble(it, 0.0).toFloat() }
            }
            return MixAnalysisData(
                bpm = o.optDouble("bpm", 120.0).toFloat().coerceAtLeast(40f),
                camelot = o.optString("camelot"),
                duration = o.optDouble("duration", 180.0).toFloat().coerceAtLeast(1f),
                beats = floats("beats"),
                waveform = floats("waveform"),
                waveformLow = floats("waveformLow"),
                waveformMid = floats("waveformMid"),
                waveformHigh = floats("waveformHigh"),
            )
        }
    }
}

@Immutable
data class MixPreviewState(
    val playing: Boolean = false,
    val busy: Boolean = false,
    val phase: String = "preroll",
    val timeline: Float = 0f,
    val prerollSec: Float = 0f,
    val postrollSec: Float = 0f,
)

@Immutable
data class MixEditorState(
    val open: Boolean = false,
    /** Fingerprint of the PC whose transition this is. */
    val pc: String? = null,
    val loading: Boolean = false,
    val saving: Boolean = false,
    val error: String = "",
    val playlistId: String = "",
    val fromId: String = "",
    val toId: String = "",
    val fromTrack: MixTrackInfo? = null,
    val toTrack: MixTrackInfo? = null,
    val analysisA: MixAnalysisData? = null,
    val analysisB: MixAnalysisData? = null,
    val draftJson: String = "",
    val autoPreset: String = "club_overlap",
    val canUndo: Boolean = false,
    val canRedo: Boolean = false,
    val dirty: Boolean = false,
    val preview: MixPreviewState = MixPreviewState(),
    // View state (mirrors MixEditorController.qml)
    val tool: String = "waves",
    val eqBand: String = "low",
    val fxSlotA: Int = 0,
    val fxSlotB: Int = 0,
    val curveTarget: String = "both",
    val snapId: String = "1/4",
    val segmentMode: String = "smooth",
    val rangeStartBar: Int = 1,
    val rangeEndBar: Int = 8,
    val alternatePhase: Boolean = true,
    val zoom: Float = 1f,
    val scrollFrac: Float = 0f,
    val showOtherCurves: Boolean = true,
    val showKickMarks: Boolean = false,
    val expanded: Boolean = false,
    val helpOpen: Boolean = false,
    val bpmCardDeck: String = "",
    val revision: Int = 0,
) {
    /** Why the edits cannot be saved now, null if they can: only [pc] knows these tracks. */
    fun saveProblem(selected: String?, online: Boolean): String? = when {
        pc != selected -> PcMix.OTHER_PC
        !online -> "offline"
        else -> null
    }

    val draft: JSONObject? get() = if (draftJson.isEmpty()) null else runCatching { JSONObject(draftJson) }.getOrNull()

    val baseBpmA: Float get() = analysisA?.bpm ?: 120f
    val baseBpmB: Float get() = analysisB?.bpm ?: 120f
    val speedA: Float get() = draft?.optDouble("speed_override_a", draft?.optDouble("speedA", 1.0) ?: 1.0)?.toFloat() ?: 1f
    val speedB: Float get() = draft?.optDouble("speed_override_b", draft?.optDouble("speedB", 1.0) ?: 1.0)?.toFloat() ?: 1f
    val bpmA: Float get() = baseBpmA * speedA
    val bpmB: Float get() = baseBpmB * speedB
    val durA: Float get() = analysisA?.duration ?: fromTrack?.durationSec ?: 180f
    val durB: Float get() = analysisB?.duration ?: toTrack?.durationSec ?: 180f

    val bars: Int get() = draft?.optInt("bars", 8) ?: 8
    val outCueSec: Float get() = draft?.optDouble("out_start_sec", draft?.optDouble("outCueSec", 0.0) ?: 0.0)?.toFloat() ?: 0f
    val inCueSec: Float get() = draft?.optDouble("in_start_sec", draft?.optDouble("inCueSec", 0.0) ?: 0.0)?.toFloat() ?: 0f
    val beatmatchMode: String get() = draft?.optString("beatmatch_mode").orEmpty().ifEmpty {
        if (draft?.optBoolean("beatmatch", true) == false) "off" else "ramp"
    }
    val loopABeats: Float get() = draft?.optDouble("loop_a_beats", 0.0)?.toFloat() ?: 0f
    val loopBBeats: Float get() = draft?.optDouble("loop_b_beats", 0.0)?.toFloat() ?: 0f
    val softEntryBeats: Float get() = draft?.optDouble("soft_entry_beats", 0.0)?.toFloat() ?: 0f
    val presetName: String get() = draft?.optString("preset_name", draft?.optString("presetName", "auto") ?: "auto").orEmpty().ifEmpty { "auto" }
    val volumePreset: String get() = draft?.optString("volume_preset", "custom").orEmpty().ifEmpty { "custom" }
    val eqPreset: String get() = draft?.optString("eq_preset", "custom").orEmpty().ifEmpty { "custom" }
    val filterPreset: String get() = draft?.optString("filter_preset", "custom").orEmpty().ifEmpty { "custom" }
    val isNoMix: Boolean get() = MixLogic.isNoMix(draft)
    val isHardCut: Boolean get() = !isNoMix && (bars <= 0 || draft?.optString("mode") == "none" || presetName == "no_transition")
    val isFullRange: Boolean get() = bars <= 0 || (rangeStartBar <= 1 && rangeEndBar >= bars)

    val beatSecA: Float get() = 60f / bpmA.coerceAtLeast(40f)
    val beatSecB: Float get() = 60f / bpmB.coerceAtLeast(40f)
    val windowSecA: Float get() = max(0.5f, (if (bars > 0) bars else 2) * 4f * beatSecA)
    val tempoSynced: Boolean get() {
        val (a, b) = MixLogic.effectiveBpmMatch(bpmA * speedA, bpmB * speedB)
        return beatmatchMode != "off" && bars > 0 && (max(a, b) / min(a, b) - 1f) <= 0.15f
    }
    val windowSecB: Float get() {
        val (a, b) = MixLogic.effectiveBpmMatch(bpmA * speedA, bpmB * speedB)
        return if (tempoSynced) max(0.5f, bars * 240f * speedB / b) else windowSecA * speedB / speedA
    }

    val alignmentErrorMs: Int get() {
        val beats = analysisA?.beats.orEmpty()
        if (beats.isEmpty()) return 0
        var best = 1e9f
        for (bt in beats) {
            val d = bt - outCueSec
            if (abs(d) < abs(best)) best = d
        }
        return if (abs(best) > 2f) 0 else (best * 1000f).roundToInt()
    }
    val beatsAligned: Boolean get() = abs(alignmentErrorMs) <= 12
    val harmony: HarmonyInfo get() = MixLogic.harmonyInfo(analysisA?.camelot.orEmpty(), analysisB?.camelot.orEmpty())

    fun activeCurveKey(isDeckA: Boolean): String = when (tool) {
        "eq" -> (if (isDeckA) "a_" else "b_") + eqBand
        "filter" -> if (isDeckA) "filter_a" else "filter_b"
        "fx" -> {
            val slot = if (isDeckA) fxSlotA else fxSlotB
            (if (isDeckA) "fx_a" else "fx_b") + if (slot == 1) "_2" else ""
        }
        else -> if (isDeckA) "vol_a" else "vol_b"
    }

    fun curvePointsFor(key: String): List<CurvePoint> {
        val arr = draft?.optJSONObject("curves")?.optJSONArray(key)
        val parsed = CurvePoint.fromJson(arr)
        if (parsed.size >= 2) return parsed
        return when {
            key.startsWith("fx_") -> listOf(CurvePoint(0f, 0f), CurvePoint(1f, 0f))
            key.startsWith("vol_") -> listOf(CurvePoint(0f, 1f), CurvePoint(1f, 1f))
            else -> listOf(CurvePoint(0f, 0.5f), CurvePoint(1f, 0.5f))
        }
    }

    fun curveInterpFor(key: String): String =
        if (key.startsWith("vol_")) draft?.optJSONObject("curves")?.optString("vol_interp", "smooth").orEmpty().ifEmpty { "smooth" }
        else "smooth"

    fun fxType(isDeckA: Boolean, slot: Int): String {
        val key = (if (isDeckA) "fx_a" else "fx_b") + if (slot == 1) "_2" else ""
        return draft?.optJSONObject(key)?.optString("type", "none").orEmpty().ifEmpty { "none" }
    }
}

/**
 * Remote DJ Transition Editor hub talking to ii-music over `pcMix` (through `IiLinkService`).
 * Keeps all editing responsive locally on the phone while streaming live preview updates to the PC.
 */
object PcMix {
    const val OTHER_PC = "other_pc"

    private val main = Handler(Looper.getMainLooper())
    private val _state = MutableStateFlow(MixEditorState())
    val state: StateFlow<MixEditorState> = _state.asStateFlow()

    private var catalog: JSONObject? = null
    private val undoStack = ArrayDeque<String>()
    private val redoStack = ArrayDeque<String>()
    private var initialDraftJson = ""
    private var onSaveResult: ((Boolean, String) -> Unit)? = null
    private var previewUpdatePending = false
    private val previewFlush = Runnable {
        previewUpdatePending = false
        val st = _state.value
        val d = st.draft ?: return@Runnable
        if (st.preview.playing || st.preview.busy) {
            send(JSONObject().put("a", "preview").put("action", "update").put("draft", d))
        }
    }

    /** To the PC the editor was opened on, and to no other that was chosen since. */
    private fun send(arg: JSONObject): Boolean {
        val pc = _state.value.pc ?: return false
        return LinkHub.sendIfSelected(pc, "pcMix", arg)
    }

    // A socket can stay connected even when the music player stops answering.
    private val replyTimeout = Runnable { failPending("timeout") }

    private fun request(arg: JSONObject) {
        main.removeCallbacks(replyTimeout)
        if (send(arg)) main.postDelayed(replyTimeout, 15_000L) else failPending("offline")
    }

    private fun failPending(why: String) {
        main.removeCallbacks(replyTimeout)
        val st = _state.value
        if (!st.saving && !st.loading) return
        _state.value = st.copy(loading = false, saving = false, error = if (st.loading) why else st.error)
        val callback = onSaveResult
        onSaveResult = null
        if (st.saving) callback?.invoke(false, why)
    }

    fun catalogJson(): JSONObject? = catalog

    fun open(fromId: String, toId: String) {
        onSaveResult = null
        undoStack.clear()
        redoStack.clear()
        initialDraftJson = ""
        val queue = PcQueue.queue.value
        val rowA = queue?.items?.firstOrNull { it.id == fromId }
        val rowB = queue?.items?.firstOrNull { it.id == toId }
        _state.value = MixEditorState(
            open = true,
            pc = LinkHub.selectedKey(),
            loading = true,
            fromId = fromId,
            toId = toId,
            fromTrack = rowA?.let { MixTrackInfo(it.id, "", it.title, it.artist, it.art, it.length / 1000f) },
            toTrack = rowB?.let { MixTrackInfo(it.id, "", it.title, it.artist, it.art, it.length / 1000f) },
        )
        request(
            JSONObject()
                .put("a", "open")
                .put("fromId", fromId)
                .put("toId", toId)
                .put("wantCatalog", catalog == null),
        )
    }

    fun close() {
        main.removeCallbacks(replyTimeout)
        onSaveResult = null
        main.removeCallbacks(previewFlush)
        previewUpdatePending = false
        if (_state.value.open) {
            send(JSONObject().put("a", "close"))
        }
        undoStack.clear()
        redoStack.clear()
        initialDraftJson = ""
        _state.value = MixEditorState()
    }

    fun onMessage(m: JSONObject) {
        main.post {
            val ev = m.optString("event")
            val cur = _state.value
            if (!cur.open || cur.pc != LinkHub.selectedKey()) return@post
            when (ev) {
                "data" -> {
                    if (!cur.loading || m.optString("fromId", cur.fromId) != cur.fromId ||
                        m.optString("toId", cur.toId) != cur.toId) return@post
                    main.removeCallbacks(replyTimeout)
                    m.optJSONObject("catalog")?.let { catalog = it }
                    val draftObj = m.optJSONObject("draft")
                    if (draftObj == null) {
                        _state.value = cur.copy(loading = false, error = "invalid_transition_data")
                        return@post
                    }
                    val aObj = m.optJSONObject("fromTrack")
                    val bObj = m.optJSONObject("toTrack")
                    val anaA = MixAnalysisData.parse(m.optJSONObject("analysisA"))
                    val anaB = MixAnalysisData.parse(m.optJSONObject("analysisB"))
                    val fromId = m.optString("fromId", cur.fromId)
                    val toId = m.optString("toId", cur.toId)
                    val normalized = syncAliases(draftObj, anaA, anaB)
                    val json = normalized.toString()
                    initialDraftJson = json
                    undoStack.clear()
                    redoStack.clear()
                    val bars = normalized.optInt("bars", 8).coerceAtLeast(1)
                    val autoInfo = m.optJSONObject("autoInfo")
                    val autoName = autoInfo?.optString("preset_name", autoInfo.optString("presetName", "club_overlap")).orEmpty().ifEmpty { "club_overlap" }
                    _state.value = cur.copy(
                        open = true,
                        loading = false,
                        error = "",
                        playlistId = m.optString("playlistId"),
                        fromId = fromId,
                        toId = toId,
                        fromTrack = MixTrackInfo(
                            uid = fromId,
                            videoId = aObj?.optString("videoId").orEmpty(),
                            title = aObj?.optString("title").orEmpty().ifEmpty { cur.fromTrack?.title.orEmpty() },
                            artist = aObj?.optString("artistsText").orEmpty().ifEmpty { cur.fromTrack?.artist.orEmpty() },
                            coverKey = cur.fromTrack?.coverKey.orEmpty(),
                            durationSec = anaA?.duration ?: aObj?.optDouble("duration", 180.0)?.toFloat() ?: 180f,
                        ),
                        toTrack = MixTrackInfo(
                            uid = toId,
                            videoId = bObj?.optString("videoId").orEmpty(),
                            title = bObj?.optString("title").orEmpty().ifEmpty { cur.toTrack?.title.orEmpty() },
                            artist = bObj?.optString("artistsText").orEmpty().ifEmpty { cur.toTrack?.artist.orEmpty() },
                            coverKey = cur.toTrack?.coverKey.orEmpty(),
                            durationSec = anaB?.duration ?: bObj?.optDouble("duration", 180.0)?.toFloat() ?: 180f,
                        ),
                        analysisA = anaA,
                        analysisB = anaB,
                        draftJson = json,
                        autoPreset = autoName,
                        rangeStartBar = 1,
                        rangeEndBar = bars,
                        canUndo = false,
                        canRedo = false,
                        dirty = false,
                        revision = cur.revision + 1,
                    )
                }
                "auto" -> {
                    val draftObj = m.optJSONObject("draft") ?: return@post
                    pushUndoSnapshot()
                    val normalized = syncAliases(draftObj, cur.analysisA, cur.analysisB)
                    val autoInfo = m.optJSONObject("autoInfo")
                    val autoName = autoInfo?.optString("preset_name", autoInfo.optString("presetName", cur.autoPreset)).orEmpty().ifEmpty { cur.autoPreset }
                    commitDraft(normalized, autoPreset = autoName)
                }
                "preview" -> {
                    _state.value = cur.copy(
                        preview = MixPreviewState(
                            playing = m.optBoolean("playing"),
                            busy = m.optBoolean("busy"),
                            phase = m.optString("phase", "preroll"),
                            timeline = m.optDouble("timeline", 0.0).toFloat(),
                            prerollSec = m.optDouble("prerollSec", 0.0).toFloat(),
                            postrollSec = m.optDouble("postrollSec", 0.0).toFloat(),
                        ),
                    )
                }
                "saved" -> {
                    if (!cur.saving) return@post
                    main.removeCallbacks(replyTimeout)
                    val ok = m.optBoolean("ok")
                    val err = m.optString("error")
                    _state.value = cur.copy(saving = false, dirty = if (ok) false else cur.dirty)
                    val cb = onSaveResult
                    onSaveResult = null
                    if (ok) close()
                    cb?.invoke(ok, err)
                }
                "bpm" -> {
                    val deck = m.optString("deck", "A")
                    val ana = MixAnalysisData.parse(m.optJSONObject("analysis")) ?: return@post
                    _state.value = if (deck == "A") cur.copy(analysisA = ana, revision = cur.revision + 1)
                    else cur.copy(analysisB = ana, revision = cur.revision + 1)
                    schedulePreviewUpdate()
                }
                "error" -> {
                    val why = m.optString("code", "error")
                    if (cur.loading || cur.saving) failPending(why)
                    else _state.value = cur.copy(error = why)
                }
            }
        }
    }

    /** Nothing asked of the PC gets its answer any more. The edits stay, to save once it is back. */
    internal fun onLinkLost() {
        main.post {
            val st = _state.value
            if (!st.open) return@post
            _state.value = st.copy(preview = MixPreviewState())
            failPending("offline")
        }
    }

    // ── View controls ────────────────────────────────────────────────────────
    fun setTool(tool: String) {
        if (tool !in listOf("waves", "volume", "eq", "filter", "fx")) return
        _state.value = _state.value.copy(tool = tool)
    }

    fun setEqBand(band: String) {
        if (band in listOf("low", "mid", "high")) _state.value = _state.value.copy(eqBand = band)
    }

    fun setFxSlot(slot: Int) {
        val s = if (slot == 1) 1 else 0
        val st = _state.value
        _state.value = when (st.curveTarget) {
            "A" -> st.copy(fxSlotA = s)
            "B" -> st.copy(fxSlotB = s)
            else -> st.copy(fxSlotA = s, fxSlotB = s)
        }
    }

    fun setCurveTarget(target: String) {
        if (target in listOf("A", "B", "both")) _state.value = _state.value.copy(curveTarget = target)
    }

    fun setSnapId(id: String) {
        if (id in MixLogic.SNAP_BEATS) _state.value = _state.value.copy(snapId = id)
    }

    fun setRange(startBar: Int, endBar: Int) {
        val maxB = max(1, _state.value.bars)
        val s = startBar.coerceIn(1, maxB)
        val e = endBar.coerceIn(s, maxB)
        _state.value = _state.value.copy(rangeStartBar = s, rangeEndBar = e)
    }

    fun resetRange() = setRange(1, max(1, _state.value.bars))

    fun setAlternatePhase(on: Boolean) { _state.value = _state.value.copy(alternatePhase = on) }
    fun toggleOtherCurves() { _state.value = _state.value.copy(showOtherCurves = !_state.value.showOtherCurves) }
    fun toggleKickMarks() { _state.value = _state.value.copy(showKickMarks = !_state.value.showKickMarks) }
    fun toggleExpanded() { _state.value = _state.value.copy(expanded = !_state.value.expanded) }
    fun setHelpOpen(open: Boolean) { _state.value = _state.value.copy(helpOpen = open) }
    fun openBpmCard(deck: String) {
        val cur = _state.value.bpmCardDeck
        _state.value = _state.value.copy(bpmCardDeck = if (cur == deck) "" else deck)
    }

    fun setZoom(nextZoom: Float, anchorFrac: Float = 0.5f) {
        val st = _state.value
        val z = nextZoom.coerceIn(1f, 16f)
        val contentPos = st.scrollFrac + anchorFrac / st.zoom
        val maxScroll = max(0f, 1f - 1f / z)
        val scroll = (contentPos - anchorFrac / z).coerceIn(0f, maxScroll)
        _state.value = st.copy(zoom = (z * 100f).roundToInt() / 100f, scrollFrac = scroll)
    }

    fun setScroll(frac: Float) {
        val st = _state.value
        val maxScroll = max(0f, 1f - 1f / st.zoom)
        _state.value = st.copy(scrollFrac = frac.coerceIn(0f, maxScroll))
    }

    fun resetZoom() { _state.value = _state.value.copy(zoom = 1f, scrollFrac = 0f) }

    // ── Draft mutations ──────────────────────────────────────────────────────
    fun pushUndoSnapshot() {
        val json = _state.value.draftJson
        if (json.isEmpty() || _state.value.saving) return
        undoStack.addLast(json)
        if (undoStack.size > 50) undoStack.removeFirst()
        redoStack.clear()
        _state.value = _state.value.copy(canUndo = undoStack.isNotEmpty(), canRedo = false)
    }

    fun undo() {
        val st = _state.value
        if (undoStack.isEmpty() || st.draftJson.isEmpty() || st.saving) return
        val prev = undoStack.removeLast()
        redoStack.addLast(st.draftJson)
        commitDraft(JSONObject(prev))
    }

    fun redo() {
        val st = _state.value
        if (redoStack.isEmpty() || st.draftJson.isEmpty() || st.saving) return
        val nxt = redoStack.removeLast()
        undoStack.addLast(st.draftJson)
        commitDraft(JSONObject(nxt))
    }

    private fun patch(recordUndo: Boolean = true, mutate: (JSONObject) -> Unit) {
        val st = _state.value
        val d = st.draft ?: return
        if (st.saving) return
        if (recordUndo) pushUndoSnapshot()
        if (d.optString("mode") == "auto") {
            d.put("mode", "custom").put("preset_name", "custom").put("presetName", "custom")
        }
        mutate(d)
        val norm = syncAliases(d, st.analysisA, st.analysisB)
        commitDraft(norm)
    }

    private fun commitDraft(norm: JSONObject, autoPreset: String = _state.value.autoPreset) {
        val st = _state.value
        val json = norm.toString()
        val maxB = max(1, norm.optInt("bars", 8))
        _state.value = st.copy(
            draftJson = json,
            autoPreset = autoPreset,
            rangeStartBar = st.rangeStartBar.coerceIn(1, maxB),
            rangeEndBar = st.rangeEndBar.coerceIn(st.rangeStartBar.coerceIn(1, maxB), maxB),
            canUndo = undoStack.isNotEmpty(),
            canRedo = redoStack.isNotEmpty(),
            dirty = json != initialDraftJson,
            revision = st.revision + 1,
        )
        schedulePreviewUpdate()
    }

    private fun schedulePreviewUpdate() {
        val st = _state.value
        if (!st.preview.playing && !st.preview.busy) return
        if (!previewUpdatePending) {
            previewUpdatePending = true
            main.postDelayed(previewFlush, 40L)
        }
    }

    fun setBars(n: Int) {
        val st = _state.value
        val clamped = MixLogic.clampBars(n)
        val wasOff = st.isNoMix || st.isHardCut
        if (clamped == st.bars && !wasOff) return
        patch { d ->
            d.put("bars", clamped)
            if (clamped == 0) {
                d.put("mode", "none").put("preset_name", "no_transition").put("presetName", "no_transition")
            } else if (wasOff) {
                catalog?.optJSONObject("patches")?.optJSONObject("fade")?.let { copyInto(d, it) }
                d.put("bars", clamped).put("mode", "custom").put("preset_name", "custom").put("presetName", "custom").put("bypass", false)
                // A was playing to its end: step back so the whole overlap has sound.
                val latest = max(0f, st.durA - clamped * 4f * st.beatSecA)
                if (st.outCueSec > latest) {
                    val beat = st.analysisA?.beats?.lastOrNull { it <= latest && latest - it <= st.beatSecA }
                    val cue = (beat ?: latest).toDouble()
                    d.put("out_start_sec", cue).put("outCueSec", cue)
                }
            }
        }
        setRange(1, max(1, clamped))
    }

    fun setBeatmatchMode(mode: String) = patch { d ->
        d.put("beatmatch_mode", mode).put("beatmatch", mode != "off")
    }

    fun setLoop(isDeckA: Boolean, beats: Float) = patch { d ->
        d.put(if (isDeckA) "loop_a_beats" else "loop_b_beats", beats.toDouble())
    }

    fun setSoftEntry(beats: Float) = patch { d ->
        d.put("soft_entry_beats", beats.toDouble())
    }

    fun setSpeed(isDeckA: Boolean, speed: Float) = patch { d ->
        val s = ((speed.coerceIn(0.75f, 1.30f) * 1000f).roundToInt() / 1000.0)
        if (isDeckA) d.put("speed_override_a", s).put("speedA", s)
        else d.put("speed_override_b", s).put("speedB", s)
    }

    fun nudgeSpeed(isDeckA: Boolean, delta: Float) {
        val cur = if (isDeckA) _state.value.speedA else _state.value.speedB
        setSpeed(isDeckA, cur + delta)
    }

    fun setCue(isDeckA: Boolean, sec: Float, recordUndo: Boolean = true) = patch(recordUndo = recordUndo) { d ->
        val st = _state.value
        val dur = if (isDeckA) st.durA else st.durB
        val minIn = if (!isDeckA && st.bars > 0) -max(0f, (st.bars * 4f - 1f) * st.beatSecB) else 0f
        val clamped = ((sec.coerceIn(if (isDeckA) 0f else minIn, max(0f, dur - 0.5f)) * 1000f).roundToInt() / 1000.0)
        if (isDeckA) d.put("out_start_sec", clamped).put("outCueSec", clamped)
        else d.put("in_start_sec", clamped).put("inCueSec", clamped)
    }

    fun nudgeCue(isDeckA: Boolean, dir: Int, fineQuarterBeat: Boolean) {
        val st = _state.value
        val bSec = if (isDeckA) st.beatSecA else st.beatSecB
        val step = if (fineQuarterBeat) bSec * 0.25f else bSec * 4f
        val cur = if (isDeckA) st.outCueSec else st.inCueSec
        setCue(isDeckA, cur + if (dir >= 0) step else -step, recordUndo = true)
    }

    fun applyPreset(presetId: String) {
        if (presetId == "auto") {
            resetToAuto()
            return
        }
        if (presetId == "custom") {
            if (_state.value.tool == "waves") setTool("volume")
            return
        }
        val patchObj = catalog?.optJSONObject("patches")?.optJSONObject(presetId) ?: return
        patch { d -> copyInto(d, patchObj) }
    }

    fun resetToAuto() {
        val st = _state.value
        if (st.fromId.isEmpty() || st.toId.isEmpty()) return
        send(JSONObject().put("a", "auto").put("fromId", st.fromId).put("toId", st.toId))
    }

    fun applySubpreset(kind: String, name: String) {
        val cat = catalog ?: return
        val bankKey = when (kind) {
            "volume" -> "volume_subpresets"
            "eq" -> "equalizers"
            "filter" -> "filter_subpresets"
            else -> return
        }
        val keys = when (kind) {
            "volume" -> listOf("vol_a", "vol_b")
            "eq" -> listOf("a_low", "a_mid", "a_high", "b_low", "b_mid", "b_high")
            else -> listOf("filter_a", "filter_b")
        }
        patch { d ->
            d.put("mode", "custom").put("preset_name", "custom").put("presetName", "custom")
            d.put("${kind}_preset", name)
            if (name != "custom") {
                val preset = cat.optJSONObject(bankKey)?.optJSONObject(name) ?: return@patch
                val curves = d.optJSONObject("curves") ?: JSONObject().also { d.put("curves", it) }
                for (k in keys) preset.optJSONArray(k)?.let { curves.put(k, JSONArray(it.toString())) }
                if (kind == "volume") curves.put("vol_interp", preset.optString("interp", "smooth"))
                if (kind == "filter" && name == "noise_out_end" && d.optJSONObject("fx_a")?.optString("type", "none") == "none") {
                    d.put("fx_a", JSONObject().put("type", name).put("subdivision", 0.75))
                    curves.put("fx_a", pointsToJson(MixLogic.defaultFxCurve(name, true)))
                }
            }
        }
    }

    fun applyFxType(fxType: String) {
        val st = _state.value
        patch { d ->
            val curves = d.optJSONObject("curves") ?: JSONObject().also { d.put("curves", it) }
            fun setDeck(isA: Boolean) {
                val slot = if (isA) st.fxSlotA else st.fxSlotB
                val key = (if (isA) "fx_a" else "fx_b") + if (slot == 1) "_2" else ""
                val prev = d.optJSONObject(key)?.optString("type", "none") ?: "none"
                d.put(key, JSONObject().put("type", fxType).put("subdivision", MixLogic.fxDefaultSubdiv(fxType)))
                if (fxType == "none") {
                    curves.put(key, pointsToJson(listOf(CurvePoint(0f, 0f), CurvePoint(1f, 0f))))
                } else if (prev != fxType) {
                    curves.put(key, pointsToJson(MixLogic.defaultFxCurve(fxType, isA)))
                }
            }
            if (st.curveTarget == "A" || st.curveTarget == "both") setDeck(true)
            if (st.curveTarget == "B" || st.curveTarget == "both") setDeck(false)
            d.put("mode", "custom").put("preset_name", "custom").put("presetName", "custom")
        }
    }

    fun insertPoint(isDeckA: Boolean, rawT: Float, rawY: Float): Int {
        val st = _state.value
        if (st.bars <= 0) return -1
        val key = st.activeCurveKey(isDeckA)
        val t = snapT(rawT)
        val y = ((rawY.coerceIn(0f, 1f) * 1000f).roundToInt() / 1000f)
        val pts = st.curvePointsFor(key) + CurvePoint(t, y, st.segmentMode)
        val sorted = MixLogic.sortCurveStable(pts, if (st.tool == "fx") 0f else 0.5f)
        commitCurvePoints(isDeckA, sorted, recordUndo = true)
        return sorted.indexOfFirst { abs(it.t - t) < 1e-4f && abs(it.y - y) < 1e-3f }
    }

    fun movePoint(isDeckA: Boolean, idx: Int, rawT: Float, rawY: Float, recordUndo: Boolean = false) {
        val st = _state.value
        val key = st.activeCurveKey(isDeckA)
        val pts = st.curvePointsFor(key).toMutableList()
        if (idx !in pts.indices) return
        var t = when (idx) {
            0 -> 0f
            pts.lastIndex -> 1f
            else -> snapT(rawT).coerceIn(pts[idx - 1].t, pts[idx + 1].t)
        }
        var y = rawY.coerceIn(0f, 1f)
        if ((st.tool == "eq" || st.tool == "filter") && abs(y - 0.5f) < 0.04f) y = 0.5f
        t = ((t * 10000f).roundToInt() / 10000f)
        y = ((y * 1000f).roundToInt() / 1000f)
        pts[idx] = pts[idx].copy(t = t, y = y)
        commitCurvePoints(isDeckA, pts, recordUndo = recordUndo)
    }

    fun deletePoint(isDeckA: Boolean, idx: Int): Boolean {
        val st = _state.value
        val key = st.activeCurveKey(isDeckA)
        val pts = st.curvePointsFor(key).toMutableList()
        if (pts.size <= 2 || idx <= 0 || idx >= pts.lastIndex) return false
        pts.removeAt(idx)
        commitCurvePoints(isDeckA, pts, recordUndo = true)
        return true
    }

    fun setSegmentModeAll(mode: String) {
        if (mode !in listOf("smooth", "linear", "step")) return
        val st = _state.value
        _state.value = st.copy(segmentMode = mode)
        patch { d ->
            val curves = d.optJSONObject("curves") ?: JSONObject().also { d.put("curves", it) }
            if (st.tool == "volume") curves.put("vol_interp", mode)
            fun apply(isA: Boolean) {
                val k = st.activeCurveKey(isA)
                val updated = st.curvePointsFor(k).map { it.copy(seg = mode) }
                curves.put(k, pointsToJson(updated))
            }
            if (st.curveTarget == "A" || st.curveTarget == "both") apply(true)
            if (st.curveTarget == "B" || st.curveTarget == "both") apply(false)
        }
    }

    fun applyGenerator(genKind: String) {
        val st = _state.value
        if (st.bars <= 0) return
        val sb = MixLogic.SNAP_BEATS[st.snapId] ?: 1f
        patch { d ->
            val curves = d.optJSONObject("curves") ?: JSONObject().also { d.put("curves", it) }
            fun apply(isA: Boolean) {
                val k = st.activeCurveKey(isA)
                val pts = MixLogic.generatePattern(
                    genKind = genKind,
                    bars = st.bars,
                    snapBeats = sb,
                    isDeckA = isA,
                    tool = st.tool,
                    rangeStartBar = st.rangeStartBar,
                    rangeEndBar = st.rangeEndBar,
                    existing = st.curvePointsFor(k),
                    defInterp = st.curveInterpFor(k),
                    invertPhase = !isA && st.alternatePhase,
                )
                curves.put(k, pointsToJson(pts))
            }
            if (st.curveTarget == "A" || st.curveTarget == "both") apply(true)
            if (st.curveTarget == "B" || st.curveTarget == "both") apply(false)
        }
    }

    fun clearActiveCurve() {
        val st = _state.value
        val clean = MixLogic.cleanCurvePoints(st.tool)
        patch { d ->
            val curves = d.optJSONObject("curves") ?: JSONObject().also { d.put("curves", it) }
            if (st.curveTarget == "A" || st.curveTarget == "both") curves.put(st.activeCurveKey(true), pointsToJson(clean))
            if (st.curveTarget == "B" || st.curveTarget == "both") curves.put(st.activeCurveKey(false), pointsToJson(clean))
        }
    }

    fun overrideBpm(deck: String, bpm: Float) {
        val st = _state.value
        val id = if (deck == "A") st.fromId else st.toId
        if (id.isEmpty()) return
        send(JSONObject().put("a", "bpm").put("deck", deck).put("id", id).put("bpm", bpm.toDouble()))
    }

    fun togglePreview() {
        val st = _state.value
        val d = st.draft ?: return
        if (st.pc != LinkHub.selectedKey()) return
        if (st.preview.playing || st.preview.busy) {
            send(JSONObject().put("a", "preview").put("action", "stop"))
            _state.value = st.copy(preview = MixPreviewState())
        } else {
            _state.value = st.copy(preview = st.preview.copy(busy = true))
            send(
                JSONObject()
                    .put("a", "preview")
                    .put("action", "start")
                    .put("fromId", st.fromId)
                    .put("toId", st.toId)
                    .put("draft", d),
            )
        }
    }

    fun seekPreview(timeline: Float, immediate: Boolean = true) {
        val st = _state.value
        if (!st.preview.playing) return
        send(
            JSONObject()
                .put("a", "preview")
                .put("action", "seek")
                .put("timeline", timeline.toDouble())
                .put("immediate", immediate),
        )
    }

    fun save(onDone: (Boolean, String) -> Unit = { _, _ -> }) {
        val st = _state.value
        val d = st.draft ?: return
        if (st.saving) return
        st.saveProblem(LinkHub.selectedKey(), LinkHub.status.value is LinkStatus.Online)?.let { return onDone(false, it) }
        onSaveResult = onDone
        _state.value = st.copy(saving = true)
        request(
            JSONObject()
                .put("a", "save")
                .put("fromId", st.fromId)
                .put("toId", st.toId)
                .put("playlistId", st.playlistId)
                .put("draft", d),
        )
    }

    private fun snapT(rawT: Float): Float {
        val st = _state.value
        val t = rawT.coerceIn(0f, 1f)
        val sb = MixLogic.SNAP_BEATS[st.snapId] ?: 1f
        if (sb <= 0f) return ((t * 10000f).roundToInt() / 10000f)
        val step = sb / max(1f, st.bars * 4f)
        return ((t / step).roundToInt() * step).coerceIn(0f, 1f)
    }

    private fun commitCurvePoints(isDeckA: Boolean, pts: List<CurvePoint>, recordUndo: Boolean) {
        val st = _state.value
        patch(recordUndo = recordUndo) { d ->
            val curves = d.optJSONObject("curves") ?: JSONObject().also { d.put("curves", it) }
            curves.put(st.activeCurveKey(isDeckA), pointsToJson(pts))
            d.put("mode", "custom").put("preset_name", "custom").put("presetName", "custom")
            when (st.tool) {
                "volume" -> d.put("volume_preset", "custom")
                "eq" -> d.put("eq_preset", "custom")
                "filter" -> d.put("filter_preset", "custom")
            }
        }
    }

    private fun pointsToJson(pts: List<CurvePoint>): JSONArray = JSONArray().apply {
        for (p in pts) put(p.toJson())
    }

    private fun copyInto(target: JSONObject, source: JSONObject) {
        val keys = source.keys()
        while (keys.hasNext()) {
            val k = keys.next()
            val v = source.get(k)
            target.put(k, when (v) {
                is JSONObject -> JSONObject(v.toString())
                is JSONArray -> JSONArray(v.toString())
                else -> v
            })
        }
    }

    private fun syncAliases(tr: JSONObject, anaA: MixAnalysisData?, anaB: MixAnalysisData?): JSONObject {
        val out = JSONObject(tr.toString())
        out.put("schema_version", 2)
        val bars = MixLogic.clampBars(out.optInt("bars", 8))
        out.put("bars", bars)
        val spA = ((out.optDouble("speed_override_a", out.optDouble("speedA", 1.0)).coerceIn(0.75, 1.30) * 1000.0).roundToInt() / 1000.0)
        val spB = ((out.optDouble("speed_override_b", out.optDouble("speedB", 1.0)).coerceIn(0.75, 1.30) * 1000.0).roundToInt() / 1000.0)
        out.put("speed_override_a", spA).put("speedA", spA)
        out.put("speed_override_b", spB).put("speedB", spB)
        val durA = (anaA?.duration ?: 180f).toDouble()
        val durB = (anaB?.duration ?: 180f).toDouble()
        val bSecB = 60.0 / max(40.0, (anaB?.bpm ?: 120f).toDouble() * spB)
        val minIn = if (bars > 0) -max(0.0, (bars * 4.0 - 1.0) * bSecB) else 0.0
        val oSec = ((out.optDouble("out_start_sec", out.optDouble("outCueSec", 0.0)).coerceIn(0.0, max(0.0, durA - 0.5)) * 1000.0).roundToInt() / 1000.0)
        val iSec = ((out.optDouble("in_start_sec", out.optDouble("inCueSec", 0.0)).coerceIn(minIn, max(0.0, durB - 0.5)) * 1000.0).roundToInt() / 1000.0)
        out.put("out_start_sec", oSec).put("outCueSec", oSec)
        out.put("in_start_sec", iSec).put("inCueSec", iSec)
        val bm = out.optString("beatmatch_mode").ifEmpty { if (out.optBoolean("beatmatch", true)) "ramp" else "off" }
        out.put("beatmatch_mode", bm).put("beatmatch", bm != "off")
        val noMix = MixLogic.isNoMix(out)
        out.put("bypass", noMix)
        if (noMix) {
            out.put("mode", "bypass").put("preset_name", "no_mix").put("presetName", "no_mix").put("bars", 0)
            out.put("beatmatch_mode", "off").put("beatmatch", false).put("soft_entry_beats", 0.0)
        }
        return out
    }
}
