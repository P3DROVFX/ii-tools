package dev.ii.tools.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectDragGestures
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.displayCutoutPadding
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Switch
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.produceState
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.BlurredEdgeTreatment
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipRect
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.ii.tools.R
import dev.ii.tools.media.CurvePoint
import dev.ii.tools.media.MixAnalysisData
import dev.ii.tools.media.MixEditorState
import dev.ii.tools.media.MixLogic
import dev.ii.tools.media.MixTrackInfo
import dev.ii.tools.media.PcMix
import dev.ii.tools.media.PcQueue
import dev.ii.tools.ui.theme.Expressive
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

private val CurveColorVol = Color(0xFF60A5FA)
private val CurveColorEq = Color(0xFFFBBF24)
private val CurveColorFilter = Color(0xFFF472B6)
private val CurveColorFx = Color(0xFF34D399)

/**
 * Full-screen landscape DJ Transition Editor matching the ii-music shell's `MusicMixEditor.qml`.
 * Edits any consecutive pair of tracks in the PC's queue with live preview on the PC.
 */
@Composable
fun MixEditorScreen(
    initialFromId: String,
    initialToId: String,
    onClose: () -> Unit,
) {
    val st by PcMix.state.collectAsState()
    val queue by PcQueue.queue.collectAsState()
    // What the unsaved edits stand in the way of: closing, or another pair.
    var afterDiscard by remember { mutableStateOf<(() -> Unit)?>(null) }
    var saveProblem by remember { mutableStateOf<String?>(null) }

    WatchPcQueue(after = 40)

    LaunchedEffect(initialFromId, initialToId) {
        if (initialFromId.isNotEmpty() && initialToId.isNotEmpty()) {
            PcMix.open(initialFromId, initialToId)
        }
    }
    DisposableEffect(Unit) {
        onDispose { PcMix.close() }
    }

    val cs = MaterialTheme.colorScheme
    val scroll = rememberScrollState()

    // Adjacent queue pairs so the user can step across the queue right from the mixer.
    val queueItems = queue?.items.orEmpty()
    val currentPairIndex = remember(queueItems, st.fromId, st.toId) {
        queueItems.indexOfFirst { it.id == st.fromId }.takeIf { it >= 0 && it + 1 < queueItems.size } ?: -1
    }

    fun unlessDirty(then: () -> Unit) {
        if (st.dirty) afterDiscard = then else then()
    }

    fun requestClose() = unlessDirty {
        PcMix.close()
        onClose()
    }

    BackHandler(onBack = ::requestClose)

    Box(
        modifier = Modifier
            .fillMaxSize()
            .background(cs.surface)
            .displayCutoutPadding(),
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .verticalScroll(scroll)
                .padding(horizontal = 12.dp, vertical = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            MixHeaderBar(
                st = st,
                hasPrevPair = currentPairIndex > 0,
                hasNextPair = currentPairIndex >= 0 && currentPairIndex + 2 < queueItems.size,
                onPrevPair = {
                    val prev = currentPairIndex - 1
                    if (prev >= 0) unlessDirty { PcMix.open(queueItems[prev].id, queueItems[prev + 1].id) }
                },
                onNextPair = {
                    val nxt = currentPairIndex + 1
                    if (nxt + 1 < queueItems.size) unlessDirty { PcMix.open(queueItems[nxt].id, queueItems[nxt + 1].id) }
                },
                onCancel = ::requestClose,
                onSave = {
                    PcMix.save { ok, why -> if (ok) onClose() else saveProblem = why }
                },
            )

            MixStage(
                st = st,
                stageHeight = if (st.expanded) 304.dp else 252.dp,
                modifier = Modifier
                    .fillMaxWidth()
                    .alpha(if (!st.loading && st.error.isEmpty() && st.draft != null) 1f else 0.4f),
            )

            MixToolRow(st = st)

            MixBottomPanel(st = st)

            AnimatedVisibility(
                visible = !st.expanded,
                enter = fadeIn(tween(180)),
                exit = fadeOut(tween(150)),
            ) {
                MixStylesStrip(st = st)
            }

            Spacer(Modifier.height(6.dp))
        }

        // Loading indicator
        if (st.loading) {
            Surface(
                shape = RoundedCornerShape(22.dp),
                color = cs.surfaceContainerHigh,
                tonalElevation = 6.dp,
                modifier = Modifier.align(Alignment.Center),
            ) {
                Row(
                    modifier = Modifier.padding(horizontal = 20.dp, vertical = 14.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(12.dp),
                ) {
                    CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.5.dp)
                    Text(stringResource(R.string.mix_loading), style = Expressive.title(14.sp), color = cs.onSurface)
                }
            }
        }

        // Error card
        if (!st.loading && st.error.isNotEmpty()) {
            Surface(
                shape = RoundedCornerShape(24.dp),
                color = cs.errorContainer,
                modifier = Modifier.align(Alignment.Center).widthIn(max = 360.dp),
            ) {
                Column(
                    modifier = Modifier.padding(18.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                ) {
                    Text(stringResource(R.string.mix_load_error), style = Expressive.title(16.sp), color = cs.onErrorContainer)
                    val explanation = when (st.error) {
                        "offline", "timeout" -> stringResource(R.string.mix_load_unavailable)
                        else -> st.error
                    }
                    Text(explanation, style = MaterialTheme.typography.bodySmall, color = cs.onErrorContainer.copy(alpha = 0.8f))
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End) {
                        TextButton(onClick = { PcMix.close(); onClose() }) { Text(stringResource(R.string.mix_close)) }
                        TextButton(onClick = { PcMix.open(st.fromId, st.toId) }) { Text(stringResource(R.string.mix_retry)) }
                    }
                }
            }
        }

        // BPM override dialog
        if (st.bpmCardDeck.isNotEmpty()) {
            MixBpmDialog(
                deck = st.bpmCardDeck,
                baseBpm = if (st.bpmCardDeck == "A") st.baseBpmA else st.baseBpmB,
                onApply = { bpm ->
                    PcMix.overrideBpm(st.bpmCardDeck, bpm)
                    PcMix.openBpmCard("")
                },
                onDismiss = { PcMix.openBpmCard("") },
            )
        }

        // Help dialog
        if (st.helpOpen) {
            AlertDialog(
                onDismissRequest = { PcMix.setHelpOpen(false) },
                title = { Text(stringResource(R.string.mix_help_title), style = Expressive.title(18.sp)) },
                text = { Text(stringResource(R.string.mix_help_body), style = MaterialTheme.typography.bodyMedium) },
                confirmButton = { TextButton(onClick = { PcMix.setHelpOpen(false) }) { Text(stringResource(R.string.mix_close)) } },
            )
        }

        saveProblem?.let { why ->
            AlertDialog(
                onDismissRequest = { saveProblem = null },
                title = { Text(stringResource(R.string.mix_save_error), style = Expressive.title(18.sp)) },
                text = {
                    Text(
                        when (why) {
                            "offline", "timeout", "" -> stringResource(R.string.mix_save_error_body)
                            PcMix.OTHER_PC -> stringResource(R.string.mix_save_other_pc)
                            else -> why
                        },
                        style = MaterialTheme.typography.bodyMedium,
                    )
                },
                confirmButton = { TextButton(onClick = { saveProblem = null }) { Text(stringResource(R.string.mix_close)) } },
            )
        }

        // Discard confirmation
        afterDiscard?.let { then ->
            AlertDialog(
                onDismissRequest = { afterDiscard = null },
                title = { Text(stringResource(R.string.mix_discard_title), style = Expressive.title(18.sp)) },
                text = { Text(stringResource(R.string.mix_discard_body), style = MaterialTheme.typography.bodyMedium) },
                confirmButton = {
                    TextButton(onClick = {
                        afterDiscard = null
                        then()
                    }) { Text(stringResource(R.string.mix_discard_confirm)) }
                },
                dismissButton = {
                    TextButton(onClick = { afterDiscard = null }) { Text(stringResource(R.string.mix_cancel)) }
                },
            )
        }
    }
}

// ── Top Header Bar ──────────────────────────────────────────────────────────

@Composable
private fun MixHeaderBar(
    st: MixEditorState,
    hasPrevPair: Boolean,
    hasNextPair: Boolean,
    onPrevPair: () -> Unit,
    onNextPair: () -> Unit,
    onCancel: () -> Unit,
    onSave: () -> Unit,
) {
    val cs = MaterialTheme.colorScheme
    val haptics = LocalHapticFeedback.current
    val camA = st.analysisA?.camelot.orEmpty().ifEmpty { "—" }
    val camB = st.analysisB?.camelot.orEmpty().ifEmpty { "—" }
    val harmonyLabel = when (st.harmony.id) {
        "harmonic" -> stringResource(R.string.mix_harm_harmonic)
        "matched" -> stringResource(R.string.mix_harm_matched)
        "energy" -> stringResource(R.string.mix_harm_energy)
        "clash" -> stringResource(R.string.mix_harm_clash)
        else -> stringResource(R.string.mix_harm_unknown)
    }

    Row(
        modifier = Modifier.fillMaxWidth().height(38.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        // Compact Cancel button (icon only on phone so all actions fit cleanly)
        Box(
            modifier = Modifier
                .size(36.dp)
                .clip(CircleShape)
                .background(cs.surfaceContainerHigh)
                .clickable {
                    haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                    onCancel()
                },
            contentAlignment = Alignment.Center,
        ) {
            Icon(painterResource(R.drawable.rounded_close), stringResource(R.string.mix_cancel), tint = cs.onSurface, modifier = Modifier.size(18.dp))
        }

        Text(
            text = stringResource(R.string.mix_transition),
            style = Expressive.wide(16.sp),
            color = cs.onSurface,
            maxLines = 1,
        )

        // Compact Harmony chip
        Row(
            modifier = Modifier
                .height(28.dp)
                .clip(CircleShape)
                .background(cs.surfaceContainerHigh)
                .padding(horizontal = 8.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Icon(
                painterResource(if (st.harmony.id == "energy") R.drawable.rounded_swap_vert else R.drawable.rounded_check_circle),
                null,
                tint = if (st.harmony.id == "clash") cs.error else cs.onSurface,
                modifier = Modifier.size(14.dp),
            )
            Text(
                "$camA → $camB",
                style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                color = cs.onSurface,
                maxLines = 1,
            )
        }

        // Pair switcher (step through queue pairs without leaving the mixer)
        if (hasPrevPair || hasNextPair) {
            Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                MixSplitIconButton(
                    iconRes = R.drawable.rounded_chevron_left,
                    enabled = hasPrevPair,
                    shape = RoundedCornerShape(topStart = 18.dp, bottomStart = 18.dp, topEnd = 5.dp, bottomEnd = 5.dp),
                    onClick = onPrevPair,
                )
                MixSplitIconButton(
                    iconRes = R.drawable.rounded_chevron_right,
                    enabled = hasNextPair,
                    shape = RoundedCornerShape(topStart = 5.dp, bottomStart = 5.dp, topEnd = 18.dp, bottomEnd = 18.dp),
                    onClick = onNextPair,
                )
            }
        }

        Spacer(Modifier.weight(1f))

        // Undo / Redo split
        Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
            MixSplitIconButton(
                iconRes = R.drawable.rounded_undo,
                enabled = st.canUndo,
                shape = RoundedCornerShape(topStart = 18.dp, bottomStart = 18.dp, topEnd = 5.dp, bottomEnd = 5.dp),
                onClick = { PcMix.undo() },
            )
            MixSplitIconButton(
                iconRes = R.drawable.rounded_redo,
                enabled = st.canRedo,
                shape = RoundedCornerShape(topStart = 5.dp, bottomStart = 5.dp, topEnd = 18.dp, bottomEnd = 18.dp),
                onClick = { PcMix.redo() },
            )
        }

        // Auto mix pill
        Row(
            modifier = Modifier
                .height(36.dp)
                .clip(CircleShape)
                .background(cs.secondaryContainer)
                .clickable {
                    haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                    PcMix.resetToAuto()
                }
                .padding(horizontal = 10.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Icon(painterResource(R.drawable.rounded_star), null, tint = cs.onSecondaryContainer, modifier = Modifier.size(16.dp))
            Text("Auto", style = Expressive.title(12.sp), color = cs.onSecondaryContainer, maxLines = 1)
        }

        // Help
        Box(
            modifier = Modifier
                .size(36.dp)
                .clip(CircleShape)
                .background(if (st.helpOpen) cs.primary else cs.secondaryContainer)
                .clickable { PcMix.setHelpOpen(!st.helpOpen) },
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                painterResource(R.drawable.rounded_help),
                null,
                tint = if (st.helpOpen) cs.onPrimary else cs.onSecondaryContainer,
                modifier = Modifier.size(17.dp),
            )
        }

        // Expand
        Box(
            modifier = Modifier
                .size(36.dp)
                .clip(CircleShape)
                .background(if (st.expanded) cs.primary else cs.secondaryContainer)
                .clickable { PcMix.toggleExpanded() },
            contentAlignment = Alignment.Center,
        ) {
            Icon(
                painterResource(if (st.expanded) R.drawable.rounded_close_fullscreen else R.drawable.rounded_open_in_full),
                null,
                tint = if (st.expanded) cs.onPrimary else cs.onSecondaryContainer,
                modifier = Modifier.size(17.dp),
            )
        }

        // Save pill (always visible on the far right)
        Row(
            modifier = Modifier
                .height(36.dp)
                .clip(CircleShape)
                .background(cs.primary)
                .alpha(if (st.saving || st.draft == null) 0.5f else 1f)
                .clickable(enabled = !st.saving && st.draft != null) {
                    haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                    onSave()
                }
                .padding(horizontal = 12.dp),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(5.dp),
        ) {
            Icon(painterResource(R.drawable.rounded_save), null, tint = cs.onPrimary, modifier = Modifier.size(16.dp))
            Text(stringResource(R.string.mix_save), style = Expressive.title(12.sp), color = cs.onPrimary, maxLines = 1)
        }
    }
}

@Composable
private fun MixSplitIconButton(
    iconRes: Int,
    enabled: Boolean,
    shape: RoundedCornerShape,
    onClick: () -> Unit,
) {
    val cs = MaterialTheme.colorScheme
    val haptics = LocalHapticFeedback.current
    Box(
        modifier = Modifier
            .size(width = 34.dp, height = 36.dp)
            .clip(shape)
            .background(cs.secondaryContainer)
            .alpha(if (enabled) 1f else 0.38f)
            .clickable(enabled = enabled) {
                haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                onClick()
            },
        contentAlignment = Alignment.Center,
    ) {
        Icon(painterResource(iconRes), null, tint = cs.onSecondaryContainer, modifier = Modifier.size(17.dp))
    }
}

// ── Two-Track Stage (Deck A + Bar Ruler + Deck B) ───────────────────────────

@Composable
private fun MixStage(
    st: MixEditorState,
    stageHeight: Dp,
    modifier: Modifier = Modifier,
) {
    val cs = MaterialTheme.colorScheme
    val rulerH = 26.dp
    val laneH = ((stageHeight - rulerH) / 2).coerceAtLeast(86.dp)
    val deckW = 156.dp

    Column(modifier = modifier.height(stageHeight), verticalArrangement = Arrangement.spacedBy(2.dp)) {
        // Deck A lane
        MixTrackLane(
            st = st,
            isDeckA = true,
            deckW = deckW,
            modifier = Modifier.fillMaxWidth().height(laneH),
        )

        // Middle bar: Other curves + Kick marks toggles (under Deck A) | Bar Ruler (over overlap)
        Row(
            modifier = Modifier.fillMaxWidth().height(rulerH),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Row(
                modifier = Modifier.width(deckW),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    modifier = Modifier
                        .weight(1f)
                        .height(24.dp)
                        .clip(CircleShape)
                        .background(if (st.showOtherCurves) cs.primary else cs.secondaryContainer)
                        .clickable { PcMix.toggleOtherCurves() }
                        .padding(horizontal = 8.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(4.dp),
                ) {
                    Icon(
                        painterResource(R.drawable.rounded_show_chart),
                        null,
                        tint = if (st.showOtherCurves) cs.onPrimary else cs.onSecondaryContainer,
                        modifier = Modifier.size(14.dp),
                    )
                    Text(
                        stringResource(R.string.mix_other_curves),
                        style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                        color = if (st.showOtherCurves) cs.onPrimary else cs.onSecondaryContainer,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
                Box(
                    modifier = Modifier
                        .size(width = 30.dp, height = 24.dp)
                        .clip(CircleShape)
                        .background(if (st.showKickMarks) cs.primary else cs.secondaryContainer)
                        .clickable { PcMix.toggleKickMarks() },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        painterResource(R.drawable.rounded_graphic_eq),
                        null,
                        tint = if (st.showKickMarks) cs.onPrimary else cs.onSecondaryContainer,
                        modifier = Modifier.size(14.dp),
                    )
                }
            }

            // Bar ruler
            MixBarRuler(
                st = st,
                modifier = Modifier.weight(1f).fillMaxHeight(),
            )
        }

        // Deck B lane
        MixTrackLane(
            st = st,
            isDeckA = false,
            deckW = deckW,
            modifier = Modifier.fillMaxWidth().height(laneH),
        )
    }
}

@Composable
private fun MixBarRuler(st: MixEditorState, modifier: Modifier = Modifier) {
    val cs = MaterialTheme.colorScheme
    var wPx by remember { mutableFloatStateOf(1f) }

    Box(
        modifier = modifier
            .onSizeChanged { wPx = it.width.toFloat().coerceAtLeast(1f) }
            .pointerInput(st.bars, st.zoom, st.scrollFrac, st.preview.playing) {
                detectTapGestures { offset ->
                    val contentW = wPx * st.zoom
                    val scrollPx = st.scrollFrac * contentW
                    val baseOverlap = if (st.bars <= 0) 0f else wPx * 0.5f * st.zoom
                    val startX = contentW * 0.5f - baseOverlap * 0.5f - scrollPx
                    val endX = startX + baseOverlap
                    if (endX > startX && st.preview.playing) {
                        val t = ((offset.x - startX) / (endX - startX)).coerceIn(-0.5f, 1.5f)
                        PcMix.seekPreview(t, immediate = true)
                    }
                }
            },
    ) {
        if (st.bars > 0) {
            val contentW = wPx * st.zoom
            val scrollPx = st.scrollFrac * contentW
            val overlapW = wPx * 0.5f * st.zoom
            val startX = (contentW * 0.5f - overlapW * 0.5f - scrollPx).coerceAtLeast(0f)
            val endX = (contentW * 0.5f + overlapW * 0.5f - scrollPx).coerceAtMost(wPx)
            val visibleW = (endX - startX).coerceAtLeast(0f)
            if (visibleW > 8f) {
                Row(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(start = (startX / wPx * 0f).dp), // drawn on Canvas for pixel-exact alignment
                ) {}
            }
        }
        Canvas(Modifier.fillMaxSize()) {
            if (st.bars <= 0) return@Canvas
            val contentW = size.width * st.zoom
            val scrollPx = st.scrollFrac * contentW
            val overlapW = size.width * 0.5f * st.zoom
            val startX = contentW * 0.5f - overlapW * 0.5f - scrollPx
            val endX = startX + overlapW
            val clampedStart = startX.coerceIn(0f, size.width)
            val clampedEnd = endX.coerceIn(0f, size.width)
            if (clampedEnd > clampedStart + 4f) {
                drawRoundRect(
                    color = cs.surfaceContainerHigh,
                    topLeft = Offset(clampedStart, 2.dp.toPx()),
                    size = Size(clampedEnd - clampedStart, size.height - 4.dp.toPx()),
                    cornerRadius = CornerRadius(12.dp.toPx(), 12.dp.toPx()),
                )
                // Active range highlight when not full range
                if (!st.isFullRange) {
                    val r0 = startX + ((st.rangeStartBar - 1f) / st.bars) * overlapW
                    val r1 = startX + (st.rangeEndBar.toFloat() / st.bars) * overlapW
                    drawRoundRect(
                        color = cs.primary.copy(alpha = 0.28f),
                        topLeft = Offset(r0.coerceIn(clampedStart, clampedEnd), 2.dp.toPx()),
                        size = Size((r1 - r0).coerceAtLeast(2f), size.height - 4.dp.toPx()),
                        cornerRadius = CornerRadius(10.dp.toPx(), 10.dp.toPx()),
                    )
                }
            }
        }
        // Bar numbers centered inside each bar segment
        if (st.bars > 0 && wPx > 1f) {
            val density = LocalDensity.current
            val contentW = wPx * st.zoom
            val scrollPx = st.scrollFrac * contentW
            val overlapW = wPx * 0.5f * st.zoom
            val startX = contentW * 0.5f - overlapW * 0.5f - scrollPx
            val step = overlapW / st.bars
            val skip = when {
                st.bars <= 8 -> 1
                st.bars <= 16 -> 2
                else -> 4
            }
            Box(Modifier.fillMaxSize()) {
                for (b in 1..st.bars step skip) {
                    val cx = startX + (b - 0.5f) * step
                    if (cx in 10f..(wPx - 10f)) {
                        val xDp = with(density) { (cx - 10f).toDp() }
                        Box(
                            modifier = Modifier
                                .offset(x = xDp)
                                .width(20.dp)
                                .fillMaxHeight(),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                text = b.toString(),
                                style = Expressive.digitsSoft(11.sp),
                                color = cs.onSurfaceVariant,
                                textAlign = TextAlign.Center,
                            )
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun MixTrackLane(
    st: MixEditorState,
    isDeckA: Boolean,
    deckW: Dp,
    modifier: Modifier = Modifier,
) {
    val cs = MaterialTheme.colorScheme
    val bg = if (isDeckA) cs.primaryContainer else cs.tertiaryContainer
    val fg = if (isDeckA) cs.onPrimaryContainer else cs.onTertiaryContainer
    val track = if (isDeckA) st.fromTrack else st.toTrack
    val ana = if (isDeckA) st.analysisA else st.analysisB
    val cueSec = if (isDeckA) st.outCueSec else st.inCueSec
    val winSec = if (isDeckA) st.windowSecA else st.windowSecB
    val loopBeats = if (isDeckA) st.loopABeats else st.loopBBeats
    val bpm = if (isDeckA) st.bpmA else st.bpmB
    val speed = if (isDeckA) st.speedA else st.speedB
    val cueMode = st.tool == "waves" || st.bars <= 0
    val showCurve = !cueMode && st.bars > 0
    val dimAlpha = if (st.curveTarget == "both" || (isDeckA && st.curveTarget == "A") || (!isDeckA && st.curveTarget == "B")) 1f else 0.45f

    Row(modifier = modifier, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
        MixDeckCard(
            isDeckA = isDeckA,
            track = track,
            bpm = if (isDeckA) st.baseBpmA else st.baseBpmB,
            camelot = ana?.camelot.orEmpty(),
            speed = speed,
            bg = bg,
            fg = fg,
            modifier = Modifier.width(deckW).fillMaxHeight(),
        )

        // Track waveform + curve canvas
        MixTrackCanvas(
            st = st,
            isDeckA = isDeckA,
            ana = ana,
            cueSec = cueSec,
            winSec = winSec,
            loopBeats = loopBeats,
            bpm = bpm,
            cueMode = cueMode,
            showCurve = showCurve,
            bg = bg,
            fg = fg,
            dimAlpha = dimAlpha,
            modifier = Modifier.weight(1f).fillMaxHeight(),
        )
    }
}

@Composable
private fun MixDeckCard(
    isDeckA: Boolean,
    track: MixTrackInfo?,
    bpm: Float,
    camelot: String,
    speed: Float,
    bg: Color,
    fg: Color,
    modifier: Modifier = Modifier,
) {
    val ctx = LocalContext.current
    val haptics = LocalHapticFeedback.current
    val artKey = track?.coverKey.orEmpty()
    val cover by produceState(PcQueue.coverNow(artKey), artKey) {
        value = PcQueue.coverNow(artKey) ?: PcQueue.cover(ctx, artKey)
    }
    val cardShape = RoundedCornerShape(topStart = 20.dp, bottomStart = 20.dp, topEnd = 8.dp, bottomEnd = 8.dp)
    val chipBg = if (cover != null) bg.copy(alpha = 0.65f) else fg.copy(alpha = 0.16f)

    Box(
        modifier = modifier
            .clip(cardShape)
            .background(bg),
    ) {
        if (cover != null) {
            Image(
                bitmap = cover!!,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                modifier = Modifier
                    .fillMaxSize()
                    .blur(12.dp, BlurredEdgeTreatment.Rectangle),
            )
            Box(
                Modifier
                    .fillMaxSize()
                    .background(
                        Brush.verticalGradient(
                            listOf(bg.copy(alpha = 0.35f), bg.copy(alpha = 0.52f), bg.copy(alpha = 0.68f)),
                        ),
                    ),
            )
        }

        Column(
            modifier = Modifier.fillMaxSize().padding(horizontal = 9.dp, vertical = 7.dp),
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Column(Modifier.weight(1f), verticalArrangement = Arrangement.Center) {
                Text(
                    text = track?.title.orEmpty().ifEmpty { if (isDeckA) "Track A" else "Track B" },
                    style = Expressive.title(12.sp),
                    color = fg,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
                if (!track?.artist.isNullOrEmpty()) {
                    Text(
                        text = track!!.artist,
                        style = MaterialTheme.typography.labelSmall.copy(fontSize = 10.sp),
                        color = fg.copy(alpha = 0.82f),
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }

            // BPM + Camelot split row
            Row(
                modifier = Modifier.fillMaxWidth().height(25.dp),
                horizontalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxHeight()
                        .clip(RoundedCornerShape(topStart = 13.dp, bottomStart = 13.dp, topEnd = 5.dp, bottomEnd = 5.dp))
                        .background(chipBg)
                        .clickable {
                            haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                            PcMix.openBpmCard(if (isDeckA) "A" else "B")
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Text("${bpm.roundToInt()} BPM", style = Expressive.digitsSoft(11.sp), color = fg, maxLines = 1)
                }
                Box(
                    modifier = Modifier
                        .width(36.dp)
                        .fillMaxHeight()
                        .clip(RoundedCornerShape(topStart = 5.dp, bottomStart = 5.dp, topEnd = 13.dp, bottomEnd = 13.dp))
                        .background(chipBg),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(camelot.ifEmpty { "—" }, style = Expressive.title(11.sp), color = fg, maxLines = 1)
                }
            }

            // Speed stepper (- | 100% | +)
            Row(
                modifier = Modifier.fillMaxWidth().height(25.dp),
                horizontalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                Box(
                    modifier = Modifier
                        .width(26.dp)
                        .fillMaxHeight()
                        .clip(RoundedCornerShape(topStart = 13.dp, bottomStart = 13.dp, topEnd = 5.dp, bottomEnd = 5.dp))
                        .background(chipBg)
                        .alpha(if (speed > 0.751f) 1f else 0.45f)
                        .clickable(enabled = speed > 0.751f) {
                            haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                            PcMix.nudgeSpeed(isDeckA, -0.01f)
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(painterResource(R.drawable.rounded_remove), null, tint = fg, modifier = Modifier.size(14.dp))
                }
                Box(
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxHeight()
                        .clip(RoundedCornerShape(5.dp))
                        .background(chipBg)
                        .clickable {
                            haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                            PcMix.setSpeed(isDeckA, 1.0f)
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Text("${(speed * 100f).roundToInt()}%", style = Expressive.digitsSoft(11.sp), color = fg, maxLines = 1)
                }
                Box(
                    modifier = Modifier
                        .width(26.dp)
                        .fillMaxHeight()
                        .clip(RoundedCornerShape(topStart = 5.dp, bottomStart = 5.dp, topEnd = 13.dp, bottomEnd = 13.dp))
                        .background(chipBg)
                        .alpha(if (speed < 1.299f) 1f else 0.45f)
                        .clickable(enabled = speed < 1.299f) {
                            haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                            PcMix.nudgeSpeed(isDeckA, 0.01f)
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(painterResource(R.drawable.rounded_add), null, tint = fg, modifier = Modifier.size(14.dp))
                }
            }
        }
    }
}

@Composable
private fun MixTrackCanvas(
    st: MixEditorState,
    isDeckA: Boolean,
    ana: MixAnalysisData?,
    cueSec: Float,
    winSec: Float,
    loopBeats: Float,
    bpm: Float,
    cueMode: Boolean,
    showCurve: Boolean,
    bg: Color,
    fg: Color,
    dimAlpha: Float,
    modifier: Modifier = Modifier,
) {
    val cs = MaterialTheme.colorScheme
    val laneShape = RoundedCornerShape(topStart = 8.dp, bottomStart = 8.dp, topEnd = 22.dp, bottomEnd = 22.dp)
    var boxW by remember { mutableFloatStateOf(1f) }
    var boxH by remember { mutableFloatStateOf(1f) }
    var draggingNodeIdx by remember { mutableIntStateOf(-1) }
    var dragStartCue by remember { mutableFloatStateOf(0f) }
    var dragAccumX by remember { mutableFloatStateOf(0f) }

    val primaryPts = remember(st.draftJson, st.tool, st.eqBand, st.fxSlotA, st.fxSlotB) {
        st.curvePointsFor(st.activeCurveKey(isDeckA))
    }
    val primaryInterp = remember(st.draftJson, st.tool) {
        st.curveInterpFor(st.activeCurveKey(isDeckA))
    }
    val volPts = remember(st.draftJson) { st.curvePointsFor(if (isDeckA) "vol_a" else "vol_b") }
    val volInterp = remember(st.draftJson) { st.curveInterpFor("vol_a") }

    val contentW = boxW * st.zoom
    val scrollPx = st.scrollFrac * contentW
    val overlapW = if (st.bars <= 0) 0f else boxW * 0.5f * st.zoom
    val overlapStartX = contentW * 0.5f - overlapW * 0.5f - scrollPx
    val overlapEndX = overlapStartX + overlapW

    val padV = 14f
    fun xToT(x: Float): Float = if (overlapW <= 1f) 0f else ((x - overlapStartX) / overlapW).coerceIn(0f, 1f)
    fun yToV(y: Float): Float = ((boxH - padV - y) / max(1f, boxH - padV * 2f)).coerceIn(0f, 1f)
    fun tToX(t: Float): Float = overlapStartX + t * overlapW
    fun vToY(v: Float): Float = boxH - padV - v.coerceIn(0f, 1f) * max(1f, boxH - padV * 2f)

    Box(
        modifier = modifier
            .clip(laneShape)
            .background(cs.surfaceContainer)
            .onSizeChanged {
                boxW = it.width.toFloat().coerceAtLeast(1f)
                boxH = it.height.toFloat().coerceAtLeast(1f)
            }
            .pointerInput(st.tool, st.bars, st.zoom, st.scrollFrac, primaryPts, cueSec, winSec) {
                detectTapGestures(
                    onDoubleTap = { pos ->
                        if (showCurve && overlapW > 1f) {
                            val hit = primaryPts.indexOfFirst { p ->
                                hypot(tToX(p.t) - pos.x, vToY(p.y) - pos.y) < 28f
                            }
                            if (hit > 0 && hit < primaryPts.lastIndex) {
                                PcMix.deletePoint(isDeckA, hit)
                            }
                        }
                    },
                    onTap = { pos ->
                        if (showCurve && overlapW > 1f && pos.x in overlapStartX..overlapEndX) {
                            val hit = primaryPts.indexOfFirst { p ->
                                hypot(tToX(p.t) - pos.x, vToY(p.y) - pos.y) < 26f
                            }
                            if (hit < 0) {
                                PcMix.insertPoint(isDeckA, xToT(pos.x), yToV(pos.y))
                            }
                        }
                    },
                )
            }
            .pointerInput(st.tool, st.bars, st.zoom, st.scrollFrac, primaryPts, cueSec, winSec) {
                detectDragGestures(
                    onDragStart = { start ->
                        if (showCurve && overlapW > 1f) {
                            val hit = primaryPts.indexOfFirst { p ->
                                hypot(tToX(p.t) - start.x, vToY(p.y) - start.y) < 34f
                            }
                            if (hit >= 0) {
                                draggingNodeIdx = hit
                                PcMix.pushUndoSnapshot()
                            } else if (start.x in overlapStartX..overlapEndX) {
                                val inserted = PcMix.insertPoint(isDeckA, xToT(start.x), yToV(start.y))
                                draggingNodeIdx = inserted
                            }
                        } else if (cueMode) {
                            dragStartCue = cueSec
                            dragAccumX = 0f
                            PcMix.pushUndoSnapshot()
                        }
                    },
                    onDrag = { change, dragAmount ->
                        change.consume()
                        if (showCurve && draggingNodeIdx >= 0) {
                            PcMix.movePoint(isDeckA, draggingNodeIdx, xToT(change.position.x), yToV(change.position.y), recordUndo = false)
                        } else if (cueMode && overlapW > 1f) {
                            dragAccumX += dragAmount.x
                            val secPerPx = winSec / overlapW
                            PcMix.setCue(isDeckA, dragStartCue - dragAccumX * secPerPx, recordUndo = false)
                        }
                    },
                    onDragEnd = { draggingNodeIdx = -1 },
                    onDragCancel = { draggingNodeIdx = -1 },
                )
            },
    ) {
        Canvas(Modifier.fillMaxSize()) {
            val w = size.width
            val h = size.height
            val cW = w * st.zoom
            val sPx = st.scrollFrac * cW
            val oW = if (st.bars <= 0) 0f else w * 0.5f * st.zoom
            val oStart = cW * 0.5f - oW * 0.5f - sPx
            val oEnd = oStart + oW
            val cutGap = if (st.isNoMix) 12.dp.toPx() else 2.dp.toPx()
            val blockStart = if (isDeckA) 0f else max(0f, oStart + if (st.bars > 0) 0f else cutGap * 0.5f)
            val blockEnd = if (isDeckA) min(w, oEnd - if (st.bars > 0) 0f else cutGap * 0.5f) else w
            val blockW = (blockEnd - blockStart).coerceAtLeast(0f)

            // 1. Deck colored block
            if (blockW > 1f) {
                drawRoundRect(
                    color = bg,
                    topLeft = Offset(blockStart, 0f),
                    size = Size(blockW, h),
                    cornerRadius = CornerRadius(18.dp.toPx(), 18.dp.toPx()),
                )
            }

            // 2. Overlap subtle highlight + beat/bar grid
            if (st.bars > 0 && oW > 1f) {
                val ovL = max(blockStart, oStart)
                val ovR = min(blockEnd, oEnd)
                if (ovR > ovL) {
                    drawRect(color = fg.copy(alpha = 0.08f), topLeft = Offset(ovL, 0f), size = Size(ovR - ovL, h))
                }
                val beatsCount = min(128, st.bars * 4)
                val stepPx = oW / max(1, beatsCount)
                for (i in 0..beatsCount) {
                    val isBar = i % 4 == 0
                    if (!isBar && stepPx < 6f) continue
                    val x = oStart + i * stepPx
                    if (x in blockStart..blockEnd) {
                        drawLine(
                            color = fg.copy(alpha = if (isBar) 0.30f else 0.10f),
                            start = Offset(x, 4f),
                            end = Offset(x, h - 4f),
                            strokeWidth = if (isBar) 1.4f else 1f,
                        )
                    }
                }
            }

            // 3. Waveform bars clipped to deck block
            val wf = ana?.waveform.orEmpty()
            val dur = max(1f, ana?.duration ?: 180f)
            if (wf.isNotEmpty() && blockW > 4f && oW > 1f) {
                val secPerPx = winSec / oW
                val barStep = 3.2.dp.toPx()
                val barWidth = 1.8.dp.toPx()
                val loopSec = if (loopBeats > 0f && bpm > 0f) loopBeats * (60f / bpm) else 0f
                val wfAlpha = if (cueMode) 0.88f else 0.34f
                clipRect(left = blockStart, top = 0f, right = blockEnd, bottom = h) {
                    var x = blockStart + 2f
                    while (x < blockEnd - 2f) {
                        val relPx = x - oStart
                        var sec = cueSec + relPx * secPerPx
                        if (loopSec > 0f && relPx >= 0f && relPx <= oW) {
                            sec = cueSec + ((relPx * secPerPx) % loopSec)
                        }
                        if (sec in 0f..dur) {
                            val idx = ((sec / dur) * (wf.size - 1)).roundToInt().coerceIn(0, wf.lastIndex)
                            var amp = wf[idx].coerceIn(0.04f, 1f)
                            if (relPx in 0f..oW) {
                                val t = (relPx / oW).coerceIn(0f, 1f)
                                val vol = MixLogic.evalCurve(volPts, t, volInterp, 1f)
                                amp *= (0.18f + 0.82f * vol)
                            }
                            val halfH = (h * 0.42f) * amp
                            drawLine(
                                color = fg.copy(alpha = wfAlpha),
                                start = Offset(x, h * 0.5f - halfH),
                                end = Offset(x, h * 0.5f + halfH),
                                strokeWidth = barWidth,
                                cap = StrokeCap.Round,
                            )
                        }
                        x += barStep
                    }
                }
            }

            // 4. Curves behind (when Other curves is on)
            if (st.showOtherCurves && st.bars > 0 && oW > 1f) {
                val deck = if (isDeckA) "a" else "b"
                fun drawGhost(pts: List<CurvePoint>, interp: String, color: Color, rest: Float) {
                    if (rest >= 0f && pts.none { abs(it.y - rest) > 0.01f }) return
                    val line = MixLogic.curveLine(pts, interp, steps = 64)
                    if (line.size < 2) return
                    val path = Path()
                    line.forEachIndexed { i, (t, v) ->
                        val px = oStart + t * oW
                        val py = h - padV - v * max(1f, h - padV * 2f)
                        if (i == 0) path.moveTo(px, py) else path.lineTo(px, py)
                    }
                    drawPath(path, color = color.copy(alpha = 0.72f), style = Stroke(width = 1.8.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
                }
                if (st.tool != "volume") drawGhost(st.curvePointsFor("vol_$deck"), st.curveInterpFor("vol_$deck"), CurveColorVol, -1f)
                if (st.tool != "eq") for (band in listOf("low", "mid", "high")) drawGhost(st.curvePointsFor("${deck}_$band"), "smooth", CurveColorEq, 0.5f)
                if (st.tool != "filter") drawGhost(st.curvePointsFor("filter_$deck"), "smooth", CurveColorFilter, 0.5f)
                if (st.tool != "fx") for (slot in 0..1) {
                    if (st.fxType(isDeckA, slot) != "none") {
                        drawGhost(st.curvePointsFor("fx_$deck" + if (slot == 1) "_2" else ""), "smooth", CurveColorFx, 0f)
                    }
                }
            }

            // 5. Active interactive curve + draggable nodes
            if (showCurve && oW > 1f) {
                val line = MixLogic.curveLine(primaryPts, primaryInterp, steps = 96)
                if (line.size >= 2) {
                    val path = Path()
                    line.forEachIndexed { i, (t, v) ->
                        val px = oStart + t * oW
                        val py = h - padV - v * max(1f, h - padV * 2f)
                        if (i == 0) path.moveTo(px, py) else path.lineTo(px, py)
                    }
                    drawPath(
                        path = path,
                        color = fg.copy(alpha = dimAlpha),
                        style = Stroke(width = 2.6.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round),
                    )
                }
                for (i in primaryPts.indices) {
                    val p = primaryPts[i]
                    val cx = oStart + p.t * oW
                    val cy = h - padV - p.y * max(1f, h - padV * 2f)
                    val active = i == draggingNodeIdx
                    drawCircle(color = bg, radius = (if (active) 8.dp else 6.dp).toPx(), center = Offset(cx, cy))
                    drawCircle(
                        color = fg.copy(alpha = dimAlpha),
                        radius = (if (active) 8.dp else 6.dp).toPx(),
                        center = Offset(cx, cy),
                        style = Stroke(width = 2.4.dp.toPx()),
                    )
                }
            }

            // 6. Preview playhead
            if (st.preview.playing && oW > 1f) {
                val px = oStart + st.preview.timeline * oW
                if (px in 0f..w) {
                    drawLine(
                        color = cs.onSurface,
                        start = Offset(px, 0f),
                        end = Offset(px, h),
                        strokeWidth = 2.2.dp.toPx(),
                    )
                }
            }
        }

        // "Leaves at 0:56" / "Enters at 0:00" readout in the open margin (matching screenshot)
        val sideRoom = if (isDeckA) (boxW - overlapEndX) else overlapStartX
        if (sideRoom > 88f) {
            Column(
                modifier = Modifier
                    .align(if (isDeckA) Alignment.CenterEnd else Alignment.CenterStart)
                    .padding(horizontal = 12.dp),
            ) {
                Text(
                    text = stringResource(if (isDeckA) R.string.mix_leaves_at else R.string.mix_enters_at),
                    style = MaterialTheme.typography.labelSmall,
                    color = cs.onSurfaceVariant,
                )
                Text(
                    text = MixLogic.formatCue(cueSec),
                    style = Expressive.digits(22.sp),
                    color = cs.onSurface,
                )
            }
        }
    }
}

// ── Middle Tool Row (Tools | Listen | Length in bars | Zoom) ────────────────

@Composable
private fun MixToolRow(st: MixEditorState) {
    val cs = MaterialTheme.colorScheme
    val haptics = LocalHapticFeedback.current
    val tools = listOf(
        Triple("waves", stringResource(R.string.mix_tool_waves), R.drawable.rounded_airwave),
        Triple("volume", stringResource(R.string.mix_tool_volume), R.drawable.rounded_volume_up),
        Triple("eq", stringResource(R.string.mix_tool_eq), R.drawable.rounded_equalizer),
        Triple("filter", stringResource(R.string.mix_tool_filter), R.drawable.rounded_filter_alt),
        Triple("fx", stringResource(R.string.mix_tool_fx), R.drawable.rounded_star),
    )

    // 2-row responsive toolbar matching MixEditorTools.qml stacked mode so nothing clips on phones.
    Column(modifier = Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(6.dp)) {
        // Row 1: Tool tabs (left) + Listen/Stop button (right)
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Row(
                modifier = Modifier.weight(1f).horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(2.dp),
            ) {
                tools.forEachIndexed { idx, (id, label, icon) ->
                    val active = st.tool == id
                    val isFirst = idx == 0
                    val isLast = idx == tools.lastIndex
                    val rStart by animateDpAsState(if (active || isFirst) 18.dp else 6.dp, label = "tab_rs")
                    val rEnd by animateDpAsState(if (active || isLast) 18.dp else 6.dp, label = "tab_re")
                    val bgColor by animateColorAsState(if (active) cs.primary else cs.secondaryContainer, label = "tab_bg")
                    val fgColor = if (active) cs.onPrimary else cs.onSecondaryContainer

                    Row(
                        modifier = Modifier
                            .height(36.dp)
                            .clip(RoundedCornerShape(topStart = rStart, bottomStart = rStart, topEnd = rEnd, bottomEnd = rEnd))
                            .background(bgColor)
                            .clickable {
                                haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                                PcMix.setTool(id)
                            }
                            .padding(horizontal = 10.dp),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp),
                    ) {
                        Box {
                            Icon(painterResource(icon), null, tint = fgColor, modifier = Modifier.size(16.dp))
                            if (st.showOtherCurves && !active && idx > 0) {
                                val dot = when (id) {
                                    "volume" -> CurveColorVol
                                    "eq" -> CurveColorEq
                                    "filter" -> CurveColorFilter
                                    else -> CurveColorFx
                                }
                                Box(
                                    Modifier
                                        .size(6.dp)
                                        .align(Alignment.TopEnd)
                                        .clip(CircleShape)
                                        .background(dot),
                                )
                            }
                        }
                        Text(label, style = Expressive.title(12.sp), color = fgColor, maxLines = 1)
                    }
                }
            }

            Spacer(Modifier.width(8.dp))

            // Listen / Stop pill (always pinned on the right)
            val listening = st.preview.playing
            val busy = st.preview.busy
            Row(
                modifier = Modifier
                    .height(36.dp)
                    .clip(CircleShape)
                    .background(if (listening) cs.tertiary else cs.primary)
                    .alpha(if (st.loading || st.draft == null) 0.45f else 1f)
                    .clickable(enabled = !st.loading && st.draft != null) {
                        haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                        PcMix.togglePreview()
                    }
                    .padding(horizontal = 14.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(5.dp),
            ) {
                if (busy) {
                    CircularProgressIndicator(
                        modifier = Modifier.size(15.dp),
                        strokeWidth = 2.dp,
                        color = if (listening) cs.onTertiary else cs.onPrimary,
                    )
                } else {
                    Icon(
                        painterResource(if (listening) R.drawable.rounded_stop else R.drawable.rounded_play_arrow_fill1),
                        null,
                        tint = if (listening) cs.onTertiary else cs.onPrimary,
                        modifier = Modifier.size(18.dp),
                    )
                }
                Text(
                    text = when {
                        busy -> stringResource(R.string.mix_loading_short)
                        listening -> stringResource(R.string.mix_stop)
                        else -> stringResource(R.string.mix_listen)
                    },
                    style = Expressive.title(12.sp),
                    color = if (listening) cs.onTertiary else cs.onPrimary,
                    maxLines = 1,
                )
            }
        }

        // Row 2: Length in bars (left) + Zoom (right)
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Text(
                    text = stringResource(R.string.mix_length_bars),
                    style = MaterialTheme.typography.labelSmall,
                    color = cs.onSurfaceVariant,
                )
                Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                    MixLogic.ALLOWED_BARS.forEachIndexed { idx, b ->
                        val active = !st.isNoMix && !st.isHardCut && st.bars == b
                        val rStart by animateDpAsState(if (active || idx == 0) 17.dp else 5.dp, label = "bar_rs")
                        val rEnd by animateDpAsState(if (active || idx == MixLogic.ALLOWED_BARS.lastIndex) 17.dp else 5.dp, label = "bar_re")
                        Box(
                            modifier = Modifier
                                .size(width = 36.dp, height = 34.dp)
                                .clip(RoundedCornerShape(topStart = rStart, bottomStart = rStart, topEnd = rEnd, bottomEnd = rEnd))
                                .background(if (active) cs.primary else cs.secondaryContainer)
                                .clickable {
                                    haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                                    PcMix.setBars(b)
                                },
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(
                                b.toString(),
                                style = Expressive.digitsSoft(12.sp),
                                color = if (active) cs.onPrimary else cs.onSecondaryContainer,
                            )
                        }
                    }
                }
            }

            // Zoom controls (- | 1x | +)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                Box(
                    modifier = Modifier
                        .size(32.dp)
                        .clip(CircleShape)
                        .clickable(enabled = st.zoom > 1.01f) { PcMix.setZoom(st.zoom / 1.5f) },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        painterResource(R.drawable.rounded_zoom_out),
                        null,
                        tint = cs.onSurfaceVariant.copy(alpha = if (st.zoom > 1.01f) 1f else 0.35f),
                        modifier = Modifier.size(18.dp),
                    )
                }
                Text(
                    text = if (abs(st.zoom - st.zoom.roundToInt()) < 0.05f) "${st.zoom.roundToInt()}×" else String.format("%.1f×", st.zoom),
                    style = Expressive.digitsSoft(12.sp),
                    color = cs.onSurfaceVariant,
                    modifier = Modifier
                        .clip(CircleShape)
                        .clickable { PcMix.resetZoom() }
                        .padding(horizontal = 4.dp, vertical = 4.dp),
                )
                Box(
                    modifier = Modifier
                        .size(32.dp)
                        .clip(CircleShape)
                        .clickable(enabled = st.zoom < 15.9f) { PcMix.setZoom(st.zoom * 1.5f) },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(
                        painterResource(R.drawable.rounded_zoom_in),
                        null,
                        tint = cs.onSurfaceVariant.copy(alpha = if (st.zoom < 15.9f) 1f else 0.35f),
                        modifier = Modifier.size(18.dp),
                    )
                }
            }
        }
    }
}

// ── Lower Panel (Waves 3-col / Curves 2-col / FX 2-col / Off) ───────────────

@Composable
private fun MixBottomPanel(st: MixEditorState) {
    val cs = MaterialTheme.colorScheme
    when {
        st.isNoMix || st.isHardCut -> {
            Surface(shape = RoundedCornerShape(22.dp), color = cs.surfaceContainer, modifier = Modifier.fillMaxWidth()) {
                Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(
                        stringResource(if (st.isNoMix) R.string.mix_no_mix else R.string.mix_hard_cut),
                        style = Expressive.wide(22.sp),
                        color = cs.onSurface,
                    )
                    Text(
                        stringResource(if (st.isNoMix) R.string.mix_no_mix_desc else R.string.mix_hard_cut_desc),
                        style = MaterialTheme.typography.bodySmall,
                        color = cs.onSurfaceVariant,
                    )
                }
            }
        }
        st.tool == "waves" -> MixWavesPanel(st)
        else -> {
            Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (st.tool == "fx") {
                    MixFxLeftPanel(st, modifier = Modifier.weight(1f))
                } else {
                    MixCurveLeftPanel(st, modifier = Modifier.weight(1f))
                }
                MixCurveRightPanel(st, modifier = Modifier.weight(1f))
            }
        }
    }
}

@Composable
private fun MixWavesPanel(st: MixEditorState) {
    val cs = MaterialTheme.colorScheme
    // Compact mobile layout matching MixEditorWavesPanel.qml compact mode:
    // Row 1: Deck A exit + Deck B entry side by side with full room for Loop & Soft.
    // Row 2: Tempo modes in a full-width 4-up strip.
    Column(modifier = Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(8.dp)) {
        Row(modifier = Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            // Deck A exit card
            Surface(shape = RoundedCornerShape(20.dp), color = cs.surfaceContainer, modifier = Modifier.weight(1f)) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                        Column(Modifier.weight(1f)) {
                            Text(
                                stringResource(R.string.mix_exits_at, st.fromTrack?.title.orEmpty().ifEmpty { "Track A" }),
                                style = MaterialTheme.typography.labelSmall,
                                color = cs.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(MixLogic.formatCue(st.outCueSec), style = Expressive.digits(20.sp), color = cs.onSurface)
                        }
                        MixNudgeGroup(isDeckA = true)
                    }
                    MixLoopRow(label = stringResource(R.string.mix_loop), selected = st.loopABeats) { PcMix.setLoop(true, it) }
                    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                        Icon(
                            painterResource(if (st.beatsAligned) R.drawable.rounded_check_circle else R.drawable.rounded_schedule),
                            null,
                            tint = if (st.beatsAligned) cs.onSurfaceVariant else cs.error,
                            modifier = Modifier.size(16.dp),
                        )
                        Text(
                            text = if (st.beatsAligned) stringResource(R.string.mix_beats_aligned)
                            else stringResource(R.string.mix_off_by_ms, abs(st.alignmentErrorMs)),
                            style = MaterialTheme.typography.labelMedium,
                            color = if (st.beatsAligned) cs.onSurfaceVariant else cs.error,
                        )
                    }
                }
            }

            // Deck B entry card
            Surface(shape = RoundedCornerShape(20.dp), color = cs.surfaceContainer, modifier = Modifier.weight(1f)) {
                Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                        Column(Modifier.weight(1f)) {
                            Text(
                                stringResource(R.string.mix_enters_at_track, st.toTrack?.title.orEmpty().ifEmpty { "Track B" }),
                                style = MaterialTheme.typography.labelSmall,
                                color = cs.onSurfaceVariant,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                            Text(MixLogic.formatCue(st.inCueSec), style = Expressive.digits(20.sp), color = cs.onSurface)
                        }
                        MixNudgeGroup(isDeckA = false)
                    }
                    MixLoopRow(label = stringResource(R.string.mix_loop), selected = st.loopBBeats) { PcMix.setLoop(false, it) }
                    MixSoftRow(selected = st.softEntryBeats) { PcMix.setSoftEntry(it) }
                }
            }
        }

        // Tempo modes strip (4 full cards side by side)
        Surface(shape = RoundedCornerShape(20.dp), color = cs.surfaceContainer, modifier = Modifier.fillMaxWidth()) {
            val modes = listOf(
                Triple("ramp", stringResource(R.string.mix_tempo_ramp), stringResource(R.string.mix_tempo_ramp_sub)),
                Triple("hold_a", stringResource(R.string.mix_tempo_hold_a), stringResource(R.string.mix_tempo_hold_a_sub)),
                Triple("half_double_smart", stringResource(R.string.mix_tempo_half_double), stringResource(R.string.mix_tempo_half_double_sub)),
                Triple("off", stringResource(R.string.mix_tempo_off), stringResource(R.string.mix_tempo_off_sub)),
            )
            Row(Modifier.fillMaxWidth().padding(8.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                modes.forEach { (id, title, sub) ->
                    val active = st.beatmatchMode == id
                    Column(
                        modifier = Modifier
                            .weight(1f)
                            .clip(RoundedCornerShape(if (active) 16.dp else 12.dp))
                            .background(if (active) cs.primary else cs.surfaceContainerHigh)
                            .clickable { PcMix.setBeatmatchMode(id) }
                            .padding(horizontal = 10.dp, vertical = 8.dp),
                    ) {
                        Text(title, style = Expressive.title(12.sp), color = if (active) cs.onPrimary else cs.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(sub, style = MaterialTheme.typography.labelSmall, color = if (active) cs.onPrimary.copy(alpha = 0.85f) else cs.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                }
            }
        }
    }
}

@Composable
private fun MixNudgeGroup(isDeckA: Boolean) {
    val cs = MaterialTheme.colorScheme
    val haptics = LocalHapticFeedback.current
    val items = listOf(
        Triple(R.drawable.rounded_keyboard_double_arrow_left, -1, false),
        Triple(R.drawable.rounded_chevron_left, -1, true),
        Triple(R.drawable.rounded_chevron_right, 1, true),
        Triple(R.drawable.rounded_keyboard_double_arrow_right, 1, false),
    )
    Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
        items.forEachIndexed { idx, (icon, dir, fine) ->
            Box(
                modifier = Modifier
                    .size(width = 30.dp, height = 30.dp)
                    .clip(
                        RoundedCornerShape(
                            topStart = if (idx == 0) 15.dp else 6.dp,
                            bottomStart = if (idx == 0) 15.dp else 6.dp,
                            topEnd = if (idx == 3) 15.dp else 6.dp,
                            bottomEnd = if (idx == 3) 15.dp else 6.dp,
                        ),
                    )
                    .background(cs.secondaryContainer)
                    .clickable {
                        haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                        PcMix.nudgeCue(isDeckA, dir, fine)
                    },
                contentAlignment = Alignment.Center,
            ) {
                Icon(painterResource(icon), null, tint = cs.onSecondaryContainer, modifier = Modifier.size(16.dp))
            }
        }
    }
}

@Composable
private fun MixLoopRow(label: String, selected: Float, onPick: (Float) -> Unit) {
    val cs = MaterialTheme.colorScheme
    val items = listOf(
        0f to stringResource(R.string.mix_no_loop),
        0.125f to "⅛", 0.25f to "¼", 0.5f to "½", 1f to "1", 2f to "2", 4f to "4", 8f to "8", 16f to "16",
    )
    Row(
        modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Text(label, style = MaterialTheme.typography.labelSmall, color = cs.onSurfaceVariant, modifier = Modifier.padding(end = 4.dp))
        items.forEachIndexed { idx, (v, text) ->
            val active = abs(v - selected) < 0.001f
            Box(
                modifier = Modifier
                    .height(26.dp)
                    .clip(
                        RoundedCornerShape(
                            topStart = if (active || idx == 0) 13.dp else 5.dp,
                            bottomStart = if (active || idx == 0) 13.dp else 5.dp,
                            topEnd = if (active || idx == items.lastIndex) 13.dp else 5.dp,
                            bottomEnd = if (active || idx == items.lastIndex) 13.dp else 5.dp,
                        ),
                    )
                    .background(if (active) cs.primary else cs.secondaryContainer)
                    .clickable { onPick(v) }
                    .padding(horizontal = if (idx == 0) 8.dp else 6.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(text, style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold), color = if (active) cs.onPrimary else cs.onSecondaryContainer)
            }
        }
    }
}

@Composable
private fun MixSoftRow(selected: Float, onPick: (Float) -> Unit) {
    val cs = MaterialTheme.colorScheme
    val items = listOf(0f to stringResource(R.string.mix_direct), 0.25f to "¼", 0.5f to "½", 1f to "1", 2f to "2")
    Row(
        modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(2.dp),
    ) {
        Text(stringResource(R.string.mix_soft), style = MaterialTheme.typography.labelSmall, color = cs.onSurfaceVariant, modifier = Modifier.padding(end = 4.dp))
        items.forEachIndexed { idx, (v, text) ->
            val active = abs(v - selected) < 0.001f
            Box(
                modifier = Modifier
                    .height(26.dp)
                    .clip(
                        RoundedCornerShape(
                            topStart = if (active || idx == 0) 13.dp else 5.dp,
                            bottomStart = if (active || idx == 0) 13.dp else 5.dp,
                            topEnd = if (active || idx == items.lastIndex) 13.dp else 5.dp,
                            bottomEnd = if (active || idx == items.lastIndex) 13.dp else 5.dp,
                        ),
                    )
                    .background(if (active) cs.primary else cs.secondaryContainer)
                    .clickable { onPick(v) }
                    .padding(horizontal = if (idx == 0) 8.dp else 7.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(text, style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold), color = if (active) cs.onPrimary else cs.onSecondaryContainer)
            }
        }
    }
}

// ── Curve Sub-Presets Left Panel ────────────────────────────────────────────

@Composable
private fun MixCurveLeftPanel(st: MixEditorState, modifier: Modifier = Modifier) {
    val cs = MaterialTheme.colorScheme
    val kind = when (st.tool) {
        "eq" -> "eq"
        "filter" -> "filter"
        else -> "volume"
    }
    val presets = when (kind) {
        "eq" -> MixLogic.EQ_PRESETS
        "filter" -> MixLogic.FILTER_PRESETS
        else -> MixLogic.VOLUME_PRESETS
    }
    val activeId = when (kind) {
        "eq" -> st.eqPreset
        "filter" -> st.filterPreset
        else -> st.volumePreset
    }
    val cat = PcMix.catalogJson()

    Surface(shape = RoundedCornerShape(22.dp), color = cs.surfaceContainer, modifier = modifier) {
        Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
            presets.chunked(4).forEach { rowItems ->
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    rowItems.forEach { (id, label) ->
                        val active = activeId == id
                        val (ptsA, ptsB, interp) = remember(id, kind, st.draftJson, st.eqBand) {
                            when {
                                id == "custom" -> Triple(
                                    st.curvePointsFor(st.activeCurveKey(true)),
                                    st.curvePointsFor(st.activeCurveKey(false)),
                                    st.curveInterpFor(st.activeCurveKey(true)),
                                )
                                kind == "eq" -> {
                                    val p = cat?.optJSONObject("equalizers")?.optJSONObject(id)
                                    Triple(CurvePoint.fromJson(p?.optJSONArray("a_low")), CurvePoint.fromJson(p?.optJSONArray("b_low")), "smooth")
                                }
                                kind == "filter" -> {
                                    val p = cat?.optJSONObject("filter_subpresets")?.optJSONObject(id)
                                    Triple(CurvePoint.fromJson(p?.optJSONArray("filter_a")), CurvePoint.fromJson(p?.optJSONArray("filter_b")), "smooth")
                                }
                                else -> {
                                    val p = cat?.optJSONObject("volume_subpresets")?.optJSONObject(id)
                                    Triple(CurvePoint.fromJson(p?.optJSONArray("vol_a")), CurvePoint.fromJson(p?.optJSONArray("vol_b")), p?.optString("interp", "smooth") ?: "smooth")
                                }
                            }
                        }
                        Column(
                            modifier = Modifier
                                .weight(1f)
                                .height(62.dp)
                                .clip(RoundedCornerShape(if (active) 16.dp else 10.dp))
                                .background(if (active) cs.secondaryContainer else cs.surfaceContainerHigh)
                                .clickable { PcMix.applySubpreset(kind, id) }
                                .padding(horizontal = 4.dp, vertical = 5.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.SpaceBetween,
                        ) {
                            MixMiniCurveCanvas(ptsA, ptsB, interp, Modifier.fillMaxWidth().height(32.dp))
                            Text(
                                label,
                                style = MaterialTheme.typography.labelSmall,
                                color = if (active) cs.onSecondaryContainer else cs.onSurface,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                    }
                    repeat(4 - rowItems.size) { Spacer(Modifier.weight(1f)) }
                }
            }
        }
    }
}

@Composable
private fun MixMiniCurveCanvas(ptsA: List<CurvePoint>, ptsB: List<CurvePoint>, interp: String, modifier: Modifier) {
    val cs = MaterialTheme.colorScheme
    Canvas(modifier) {
        val pad = 4f
        val w = (size.width - pad * 2).coerceAtLeast(1f)
        val h = (size.height - pad * 2).coerceAtLeast(1f)
        fun drawLine(pts: List<CurvePoint>, color: Color) {
            val line = MixLogic.curveLine(pts.ifEmpty { listOf(CurvePoint(0f, 0.5f), CurvePoint(1f, 0.5f)) }, interp, steps = 28)
            if (line.size < 2) return
            val path = Path()
            line.forEachIndexed { i, (t, v) ->
                val x = pad + t * w
                val y = pad + (1f - v) * h
                if (i == 0) path.moveTo(x, y) else path.lineTo(x, y)
            }
            drawPath(path, color = color, style = Stroke(width = 1.8.dp.toPx(), cap = StrokeCap.Round))
        }
        drawLine(ptsA, cs.primary)
        drawLine(ptsB, cs.tertiary)
    }
}

// ── Effects Left Panel ──────────────────────────────────────────────────────

@Composable
private fun MixFxLeftPanel(st: MixEditorState, modifier: Modifier = Modifier) {
    val cs = MaterialTheme.colorScheme
    val editA = st.curveTarget != "B"
    val slot = if (editA) st.fxSlotA else st.fxSlotB
    val activeType = st.fxType(editA, slot)
    val activeFamily = MixLogic.fxFamilyFor(activeType)
    val variants = activeFamily.variants.filter { it.label.isNotEmpty() }

    Surface(shape = RoundedCornerShape(22.dp), color = cs.surfaceContainer, modifier = modifier) {
        Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
                MixSegmentRow(
                    items = listOf("0" to stringResource(R.string.mix_fx_slot1), "1" to stringResource(R.string.mix_fx_slot2)),
                    selectedId = slot.toString(),
                    onPick = { PcMix.setFxSlot(it.toInt()) },
                )
                val sumA = listOf(st.fxType(true, 0), st.fxType(true, 1)).mapNotNull { t -> MixLogic.fxFamilyFor(t).takeIf { it.id != "none" }?.label }.joinToString("→").ifEmpty { "—" }
                val sumB = listOf(st.fxType(false, 0), st.fxType(false, 1)).mapNotNull { t -> MixLogic.fxFamilyFor(t).takeIf { it.id != "none" }?.label }.joinToString("→").ifEmpty { "—" }
                Text("A $sumA · B $sumB", style = MaterialTheme.typography.labelSmall, color = cs.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }

            Row(
                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                MixLogic.FX_FAMILIES.forEach { fam ->
                    val active = activeFamily.id == fam.id
                    val iconRes = when (fam.id) {
                        "reverb" -> R.drawable.rounded_waves
                        "echo" -> R.drawable.rounded_graphic_eq
                        "delay" -> R.drawable.rounded_timer
                        "noise" -> R.drawable.rounded_blur_on
                        "volume" -> R.drawable.rounded_compress
                        "roll" -> R.drawable.rounded_repeat
                        "flanger" -> R.drawable.rounded_air
                        "vinyl" -> R.drawable.rounded_album
                        "hit" -> R.drawable.rounded_bolt
                        "lofi" -> R.drawable.rounded_radio
                        else -> R.drawable.rounded_block
                    }
                    Column(
                        modifier = Modifier
                            .width(54.dp)
                            .height(54.dp)
                            .clip(RoundedCornerShape(if (active) 16.dp else 10.dp))
                            .background(if (active) cs.secondaryContainer else cs.surfaceContainerHigh)
                            .clickable { PcMix.applyFxType(fam.variants.first().id) },
                        horizontalAlignment = Alignment.CenterHorizontally,
                        verticalArrangement = Arrangement.Center,
                    ) {
                        Icon(painterResource(iconRes), null, tint = if (active) cs.onSecondaryContainer else cs.onSurface, modifier = Modifier.size(18.dp))
                        Text(fam.label, style = MaterialTheme.typography.labelSmall, color = if (active) cs.onSecondaryContainer else cs.onSurface, maxLines = 1)
                    }
                }
            }

            if (variants.isNotEmpty()) {
                Row(modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState())) {
                    MixSegmentRow(
                        items = variants.map { it.id to it.label },
                        selectedId = activeType,
                        onPick = { PcMix.applyFxType(it) },
                    )
                }
            }
        }
    }
}

// ── Curve / FX Right Controls Panel ─────────────────────────────────────────

@Composable
private fun MixCurveRightPanel(st: MixEditorState, modifier: Modifier = Modifier) {
    val cs = MaterialTheme.colorScheme
    Surface(shape = RoundedCornerShape(22.dp), color = cs.surfaceContainer, modifier = modifier) {
        Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            // Row 1: Edit target + optional EQ band
            Row(
                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(stringResource(R.string.mix_edit), style = MaterialTheme.typography.labelSmall, color = cs.onSurfaceVariant)
                MixSegmentRow(
                    items = listOf("A" to "A", "B" to "B", "both" to stringResource(R.string.mix_both_songs)),
                    selectedId = st.curveTarget,
                    onPick = { PcMix.setCurveTarget(it) },
                )
                if (st.tool == "eq") {
                    MixSegmentRow(
                        items = listOf(
                            "high" to stringResource(R.string.mix_eq_high),
                            "mid" to stringResource(R.string.mix_eq_mid),
                            "low" to stringResource(R.string.mix_eq_low),
                        ),
                        selectedId = st.eqBand,
                        onPick = { PcMix.setEqBand(it) },
                    )
                }
            }

            // Row 2: Grid snap
            Row(
                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(stringResource(R.string.mix_grid), style = MaterialTheme.typography.labelSmall, color = cs.onSurfaceVariant)
                MixSegmentRow(
                    items = listOf(
                        "1bar" to stringResource(R.string.mix_1bar),
                        "1/2" to "½", "1/4" to "¼", "1/8" to "⅛", "1/16" to "1/16", "1/32" to "1/32",
                        "free" to stringResource(R.string.mix_free),
                    ),
                    selectedId = st.snapId,
                    onPick = { PcMix.setSnapId(it) },
                )
            }

            // Row 3: Stroke + Range
            Row(
                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
            ) {
                Text(stringResource(R.string.mix_stroke), style = MaterialTheme.typography.labelSmall, color = cs.onSurfaceVariant)
                MixSegmentRow(
                    items = listOf(
                        "smooth" to stringResource(R.string.mix_stroke_smooth),
                        "linear" to stringResource(R.string.mix_stroke_linear),
                        "step" to stringResource(R.string.mix_stroke_step),
                    ),
                    selectedId = st.segmentMode,
                    onPick = { PcMix.setSegmentModeAll(it) },
                )
                Box(
                    modifier = Modifier
                        .height(28.dp)
                        .clip(CircleShape)
                        .background(if (st.isFullRange) cs.primary else cs.secondaryContainer)
                        .clickable { PcMix.resetRange() }
                        .padding(horizontal = 10.dp),
                    contentAlignment = Alignment.Center,
                ) {
                    Text(stringResource(R.string.mix_all_bars), style = MaterialTheme.typography.labelSmall, color = if (st.isFullRange) cs.onPrimary else cs.onSecondaryContainer)
                }
                MixMiniStepper(st.rangeStartBar, st.rangeStartBar > 1, st.rangeStartBar < st.rangeEndBar) {
                    PcMix.setRange(st.rangeStartBar + it, st.rangeEndBar)
                }
                MixMiniStepper(st.rangeEndBar, st.rangeEndBar > st.rangeStartBar, st.rangeEndBar < max(1, st.bars)) {
                    PcMix.setRange(st.rangeStartBar, st.rangeEndBar + it)
                }
            }

            // Row 4: Generators (Gate / Wave / Pump) + Alternate + Clear
            Row(
                modifier = Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(6.dp),
            ) {
                Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
                    listOf(
                        "gate" to stringResource(R.string.mix_gen_gate),
                        "wave" to stringResource(R.string.mix_gen_wave),
                        "pump" to stringResource(R.string.mix_gen_pump),
                    ).forEachIndexed { idx, (id, lbl) ->
                        Box(
                            modifier = Modifier
                                .height(30.dp)
                                .clip(
                                    RoundedCornerShape(
                                        topStart = if (idx == 0) 15.dp else 6.dp,
                                        bottomStart = if (idx == 0) 15.dp else 6.dp,
                                        topEnd = if (idx == 2) 15.dp else 6.dp,
                                        bottomEnd = if (idx == 2) 15.dp else 6.dp,
                                    ),
                                )
                                .background(cs.tertiaryContainer)
                                .clickable { PcMix.applyGenerator(id) }
                                .padding(horizontal = 10.dp),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(lbl, style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold), color = cs.onTertiaryContainer)
                        }
                    }
                }

                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                    Text(stringResource(R.string.mix_alternate), style = MaterialTheme.typography.labelSmall, color = cs.onSurfaceVariant)
                    Switch(checked = st.alternatePhase, onCheckedChange = { PcMix.setAlternatePhase(it) })
                }

                Box(
                    modifier = Modifier
                        .size(30.dp)
                        .clip(CircleShape)
                        .background(cs.secondaryContainer)
                        .clickable { PcMix.clearActiveCurve() },
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(painterResource(R.drawable.rounded_delete), null, tint = cs.onSecondaryContainer, modifier = Modifier.size(16.dp))
                }
            }
        }
    }
}

@Composable
private fun MixSegmentRow(
    items: List<Pair<String, String>>,
    selectedId: String,
    onPick: (String) -> Unit,
) {
    val cs = MaterialTheme.colorScheme
    Row(horizontalArrangement = Arrangement.spacedBy(2.dp)) {
        items.forEachIndexed { idx, (id, label) ->
            val active = selectedId == id
            Box(
                modifier = Modifier
                    .height(28.dp)
                    .clip(
                        RoundedCornerShape(
                            topStart = if (active || idx == 0) 14.dp else 5.dp,
                            bottomStart = if (active || idx == 0) 14.dp else 5.dp,
                            topEnd = if (active || idx == items.lastIndex) 14.dp else 5.dp,
                            bottomEnd = if (active || idx == items.lastIndex) 14.dp else 5.dp,
                        ),
                    )
                    .background(if (active) cs.primary else cs.secondaryContainer)
                    .clickable { onPick(id) }
                    .padding(horizontal = 9.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(label, style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold), color = if (active) cs.onPrimary else cs.onSecondaryContainer, maxLines = 1)
            }
        }
    }
}

@Composable
private fun MixMiniStepper(value: Int, canDec: Boolean, canInc: Boolean, onStep: (Int) -> Unit) {
    val cs = MaterialTheme.colorScheme
    Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
        Box(
            modifier = Modifier
                .size(26.dp)
                .clip(CircleShape)
                .background(cs.secondaryContainer)
                .alpha(if (canDec) 1f else 0.35f)
                .clickable(enabled = canDec) { onStep(-1) },
            contentAlignment = Alignment.Center,
        ) {
            Icon(painterResource(R.drawable.rounded_remove), null, tint = cs.onSecondaryContainer, modifier = Modifier.size(14.dp))
        }
        Text(value.toString(), style = Expressive.digitsSoft(12.sp), color = cs.onSurface, modifier = Modifier.padding(horizontal = 3.dp))
        Box(
            modifier = Modifier
                .size(26.dp)
                .clip(CircleShape)
                .background(cs.secondaryContainer)
                .alpha(if (canInc) 1f else 0.35f)
                .clickable(enabled = canInc) { onStep(1) },
            contentAlignment = Alignment.Center,
        ) {
            Icon(painterResource(R.drawable.rounded_add), null, tint = cs.onSecondaryContainer, modifier = Modifier.size(14.dp))
        }
    }
}

// ── Bottom Styles Strip (with real MixSeam curve thumbnails) ────────────────

@Composable
private fun MixStylesStrip(st: MixEditorState) {
    val cs = MaterialTheme.colorScheme
    val haptics = LocalHapticFeedback.current
    val activeStyleId = when {
        st.isNoMix -> "no_mix"
        st.isHardCut -> "no_transition"
        else -> st.presetName
    }
    val listState = rememberLazyListState()
    val cat = PcMix.catalogJson()

    LaunchedEffect(activeStyleId) {
        val idx = MixLogic.STYLES.indexOfFirst { it.id == activeStyleId }
        if (idx >= 0) listState.animateScrollToItem((idx - 2).coerceAtLeast(0))
    }

    LazyRow(
        state = listState,
        horizontalArrangement = Arrangement.spacedBy(4.dp),
        contentPadding = PaddingValues(horizontal = 2.dp),
        modifier = Modifier.fillMaxWidth().height(72.dp),
    ) {
        items(MixLogic.STYLES, key = { it.id }) { style ->
            val active = activeStyleId == style.id
            val corner by animateDpAsState(if (active) 18.dp else 10.dp, label = "style_corner")
            val (volA, volB, interp) = remember(style.id, st.draftJson, st.autoPreset) {
                val patch = when (style.id) {
                    "custom" -> st.draft
                    "auto" -> cat?.optJSONObject("patches")?.optJSONObject(st.autoPreset) ?: st.draft
                    else -> cat?.optJSONObject("patches")?.optJSONObject(style.id)
                }
                val curves = patch?.optJSONObject("curves")
                Triple(
                    CurvePoint.fromJson(curves?.optJSONArray("vol_a")).ifEmpty { listOf(CurvePoint(0f, 1f), CurvePoint(0.5f, 0.707f), CurvePoint(1f, 0f)) },
                    CurvePoint.fromJson(curves?.optJSONArray("vol_b")).ifEmpty { listOf(CurvePoint(0f, 0f), CurvePoint(0.5f, 0.707f), CurvePoint(1f, 1f)) },
                    curves?.optString("vol_interp", "smooth") ?: "smooth",
                )
            }

            Column(
                modifier = Modifier
                    .widthIn(min = 66.dp)
                    .fillMaxHeight()
                    .clip(RoundedCornerShape(corner))
                    .background(if (active) cs.primary else cs.surfaceContainerHigh)
                    .clickable {
                        haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                        PcMix.applyPreset(style.id)
                    }
                    .padding(horizontal = 7.dp, vertical = 7.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.SpaceBetween,
            ) {
                MixSeamChip(
                    kind = when (style.id) {
                        "no_mix" -> "nomix"
                        "no_transition" -> "cut"
                        else -> "mix"
                    },
                    volA = volA,
                    volB = volB,
                    interp = interp,
                    gapColor = if (active) cs.primary else cs.surfaceContainerHigh,
                    modifier = Modifier.size(width = 50.dp, height = 34.dp),
                )
                Text(
                    text = style.label,
                    style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                    color = if (active) cs.onPrimary else cs.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    textAlign = TextAlign.Center,
                )
            }
        }
    }
}

/** Mini seam thumbnail matching `MixSeam.qml`: Deck A (primaryContainer) & Deck B (tertiaryContainer) split by the mix curve. */
@Composable
fun MixSeamChip(
    kind: String,
    volA: List<CurvePoint>,
    volB: List<CurvePoint>,
    interp: String,
    gapColor: Color,
    modifier: Modifier = Modifier,
) {
    val cs = MaterialTheme.colorScheme
    Canvas(modifier.clip(RoundedCornerShape(8.dp))) {
        val w = size.width
        val h = size.height
        if (kind == "nomix" || kind == "cut") {
            val gap = if (kind == "nomix") 4.dp.toPx() else 1.5.dp.toPx()
            drawRect(cs.primaryContainer, topLeft = Offset.Zero, size = Size(w * 0.5f - gap * 0.5f, h))
            drawRect(cs.tertiaryContainer, topLeft = Offset(w * 0.5f + gap * 0.5f, 0f), size = Size(w * 0.5f - gap * 0.5f, h))
            return@Canvas
        }
        // Deck A on left, Deck B on right, separated by the crossfade seam curve
        val samples = 24
        val pathA = Path().apply {
            moveTo(0f, 0f)
            for (i in 0..samples) {
                val t = i.toFloat() / samples
                val a = MixLogic.evalCurve(volA, t, interp, 1f - t)
                val b = MixLogic.evalCurve(volB, t, interp, t)
                val split = (a / max(0.001f, a + b)).coerceIn(0.08f, 0.92f)
                lineTo(split * w, t * h)
            }
            lineTo(0f, h)
            close()
        }
        drawRect(cs.tertiaryContainer)
        drawPath(pathA, color = cs.primaryContainer)
        // Seam stroke
        val seamPath = Path()
        for (i in 0..samples) {
            val t = i.toFloat() / samples
            val a = MixLogic.evalCurve(volA, t, interp, 1f - t)
            val b = MixLogic.evalCurve(volB, t, interp, t)
            val split = (a / max(0.001f, a + b)).coerceIn(0.08f, 0.92f)
            val x = split * w
            val y = t * h
            if (i == 0) seamPath.moveTo(x, y) else seamPath.lineTo(x, y)
        }
        drawPath(seamPath, color = gapColor, style = Stroke(width = 2.dp.toPx(), cap = StrokeCap.Round))
    }
}

// ── BPM Override Dialog ─────────────────────────────────────────────────────

@Composable
private fun MixBpmDialog(
    deck: String,
    baseBpm: Float,
    onApply: (Float) -> Unit,
    onDismiss: () -> Unit,
) {
    var bpm by remember(baseBpm) { mutableFloatStateOf(baseBpm) }
    val cs = MaterialTheme.colorScheme
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.mix_bpm_title, deck), style = Expressive.title(18.sp)) },
        text = {
            Column(horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(12.dp), modifier = Modifier.fillMaxWidth()) {
                Text("${bpm.roundToInt()} BPM", style = Expressive.digits(32.sp), color = cs.primary)
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    TextButton(onClick = { bpm = (bpm * 0.5f).coerceIn(40f, 260f) }) { Text("÷2") }
                    TextButton(onClick = { bpm = (bpm - 1f).coerceIn(40f, 260f) }) { Text("−1") }
                    TextButton(onClick = { bpm = (bpm + 1f).coerceIn(40f, 260f) }) { Text("+1") }
                    TextButton(onClick = { bpm = (bpm * 2f).coerceIn(40f, 260f) }) { Text("×2") }
                }
            }
        },
        confirmButton = { TextButton(onClick = { onApply(bpm) }) { Text(stringResource(R.string.mix_apply)) } },
        dismissButton = { TextButton(onClick = onDismiss) { Text(stringResource(R.string.mix_cancel)) } },
    )
}
