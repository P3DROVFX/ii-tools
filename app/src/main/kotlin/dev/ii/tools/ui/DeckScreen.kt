package dev.ii.tools.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.animateIntOffsetAsState
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.gestures.awaitLongPressOrCancellation
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.drag
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.navigationBars
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBars
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.pager.HorizontalPager
import androidx.compose.foundation.pager.rememberPagerState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.IconButtonDefaults
import androidx.compose.material3.MaterialShapes
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TextField
import androidx.compose.material3.TextFieldDefaults
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.hapticfeedback.HapticFeedbackType
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalHapticFeedback
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.zIndex
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import dev.ii.tools.BuildConfig
import dev.ii.tools.R
import dev.ii.tools.deck.DeckKey
import dev.ii.tools.deck.DeckPageLayout
import dev.ii.tools.deck.DeckStore
import dev.ii.tools.deck.PlacedDeckItem
import dev.ii.tools.deck.computeDeckGridSpec
import dev.ii.tools.deck.nextDeckSpan
import dev.ii.tools.deck.packDeckPages
import dev.ii.tools.link.DeckAction
import dev.ii.tools.link.LinkHub
import dev.ii.tools.link.LinkStatus
import dev.ii.tools.ui.theme.Expressive
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.absoluteValue
import kotlin.math.hypot
import kotlin.math.roundToInt

private val TileGap = 10.dp

private val FolderSymbols = listOf(
    "folder", "folder_open", "work", "sports_esports", "music_note", "palette",
    "dashboard", "desktop_windows", "smart_toy", "star", "bolt", "tune",
    "apps", "videocam", "photo_library", "memory", "headphones", "notifications",
)

private sealed interface DeckSlot {
    val slotId: String
    val colSpan: Int get() = 1
    val rowSpan: Int get() = 1
    data object Back : DeckSlot { override val slotId = "+back" }
    data class Key(val item: DeckKey) : DeckSlot {
        override val slotId get() = item.key
        override val colSpan get() = item.colSpan
        override val rowSpan get() = item.rowSpan
    }
    data object Add : DeckSlot { override val slotId = "+add" }
}

/**
 * The phone as a Neural Expressive Stream Deck: landscape-first console with resizable
 * tiles (1x1, 2x1, 1x2, 2x2), horizontal swipeable pages, live toggle state, one-level
 * profile folders, and full-screen dock mode.
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun DeckScreen(
    onBack: () -> Unit,
    dock: Boolean,
    onDock: (Boolean) -> Unit,
    initialFolder: String? = null,
    folderNonce: Int = 0,
    demoMode: Boolean = false,
    demoEdit: Boolean = false,
    demoPage: Int = 0,
) {
    val cs = MaterialTheme.colorScheme
    val haptics = LocalHapticFeedback.current
    val status by LinkHub.status.collectAsStateWithLifecycle()
    val pc by LinkHub.pc.collectAsStateWithLifecycle()
    val shell by LinkHub.shell.collectAsStateWithLifecycle()
    val catalog by LinkHub.deck.collectAsStateWithLifecycle()
    val apps by LinkHub.apps.collectAsStateWithLifecycle()
    val storedKeys by DeckStore.keys.collectAsStateWithLifecycle()

    val isDemo = BuildConfig.DEBUG && demoMode
    val demoKeys = remember(isDemo) { if (isDemo) buildDemoDeckKeys() else emptyList() }
    val demoActive = remember(isDemo) {
        if (isDemo) setOf("g:mediaPlayPause", "g:micMute", "g:regionRecord") else emptySet()
    }
    val keys = if (isDemo) demoKeys else storedKeys

    var editing by rememberSaveable { mutableStateOf(isDemo && demoEdit) }
    var picking by rememberSaveable { mutableStateOf(false) }
    var creatingFolder by rememberSaveable { mutableStateOf(false) }
    var editingFolderRef by rememberSaveable { mutableStateOf<String?>(null) }
    var deletingFolderRef by rememberSaveable { mutableStateOf<String?>(null) }
    var openFolderRef by rememberSaveable { mutableStateOf(initialFolder) }

    LaunchedEffect(folderNonce) {
        if (folderNonce > 0) openFolderRef = initialFolder
    }
    val openFolder = remember(keys, openFolderRef) {
        openFolderRef?.let { ref -> keys.firstOrNull { it.isFolder && it.ref == ref } }
    }
    LaunchedEffect(openFolderRef, openFolder) {
        if (openFolderRef != null && openFolder == null) openFolderRef = null
    }

    BackHandler(openFolder != null) { openFolderRef = null }
    BackHandler(editing) { editing = false }
    BackHandler(dock) { onDock(false) }

    LaunchedEffect(catalog) {
        catalog?.let { list -> DeckStore.seed(list.associate { it.id to (it.name to it.icon) }) }
    }
    LaunchedEffect(apps) {
        apps?.let(DeckStore::updateAppIcons)
    }

    val currentStatus = status
    val currentPc = pc
    val currentShell = shell
    val byId = remember(catalog) { catalog.orEmpty().associateBy { it.id } }
    val ready = isDemo || (currentPc != null && currentStatus is LinkStatus.Online && currentShell != null)

    // Profile folders: subscribe to focused PC window only while needed.
    val focus by LinkHub.focus.collectAsStateWithLifecycle()
    val hasProfiles = remember(keys) { keys.any { it.isFolder && it.match.isNotEmpty() } }
    val wantFocus = !isDemo && (hasProfiles || creatingFolder || editingFolderRef != null) &&
        ready && shell?.caps?.contains("deckFocus") == true
    DisposableEffect(wantFocus) {
        if (wantFocus) LinkHub.subscribeFocus(true)
        onDispose { if (wantFocus) LinkHub.subscribeFocus(false) }
    }
    var autoFolderRef by remember { mutableStateOf<String?>(null) }
    val focusCls = focus?.cls
    LaunchedEffect(focusCls, hasProfiles, editing) {
        if (isDemo || focus == null || editing) return@LaunchedEffect
        val hit = keys.firstOrNull { it.isFolder && it.matches(focusCls.orEmpty()) }
        if (hit != null) {
            if (openFolderRef != hit.ref) openFolderRef = hit.ref
            autoFolderRef = hit.ref
        } else {
            if (autoFolderRef != null && openFolderRef == autoFolderRef) openFolderRef = null
            autoFolderRef = null
        }
    }
    val folders = remember(keys) { keys.filter { it.isFolder } }
    val activeKeys = openFolder?.keys ?: keys

    val safeInsets = WindowInsets.displayCutout
        .union(if (dock) WindowInsets(0) else WindowInsets.statusBars.union(WindowInsets.navigationBars))
        .asPaddingValues()

    Surface(
        color = Layer.page,
        contentColor = cs.onSurface,
        modifier = Modifier.fillMaxSize(),
    ) {
        Column(
            Modifier
                .fillMaxSize()
                .padding(safeInsets),
        ) {
            if (!dock) {
                DeckConsoleHeader(
                    title = openFolder?.label ?: stringResource(R.string.deck_title),
                    pcName = if (isDemo) "hypr-desktop" else currentPc?.name,
                    autoProfile = openFolder != null && autoFolderRef == openFolder.ref,
                    ready = ready,
                    editing = editing,
                    inFolder = openFolder != null,
                    onBack = {
                        haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                        if (openFolder != null) openFolderRef = null else onBack()
                    },
                    onToggleEdit = {
                        haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                        editing = !editing
                    },
                    onAdd = {
                        haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                        picking = true
                    },
                    onNewFolder = {
                        haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                        creatingFolder = true
                    },
                    onRenameFolder = {
                        openFolder?.let {
                            haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                            editingFolderRef = it.ref
                        }
                    },
                    onDeleteFolder = {
                        openFolder?.let {
                            haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                            deletingFolderRef = it.ref
                        }
                    },
                    onDock = {
                        haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                        editing = false
                        onDock(true)
                    },
                )
            }

            Box(Modifier.weight(1f).fillMaxWidth()) {
                when {
                    !isDemo && currentPc == null -> Box(Modifier.padding(20.dp)) {
                        Hint(stringResource(R.string.link_needed))
                    }
                    !ready -> Box(Modifier.padding(20.dp)) {
                        currentPc?.let { CardGroup { StatusRow(it, currentStatus) } }
                    }
                    !isDemo && (currentShell == null || "deck" !in currentShell.caps) -> Box(Modifier.padding(20.dp)) {
                        Hint(stringResource(R.string.deck_off))
                    }
                    openFolder == null && keys.isEmpty() && !editing -> Box(Modifier.padding(20.dp)) {
                        Hint(stringResource(R.string.deck_empty))
                    }
                    else -> DeckPages(
                        keys = activeKeys,
                        openFolder = openFolder,
                        folders = folders,
                        catalog = byId,
                        editing = editing,
                        dock = dock,
                        pcName = if (isDemo) "hypr-desktop" else currentPc?.name,
                        demoActive = if (isDemo) demoActive else null,
                        initialPage = if (isDemo) demoPage else 0,
                        onAdd = { picking = true },
                        onOpenFolder = { openFolderRef = it },
                        onCloseFolder = { openFolderRef = null },
                        onRenameFolder = { editingFolderRef = it.ref },
                        onDeleteFolder = { deletingFolderRef = it.ref },
                        onExitDock = {
                            haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                            onDock(false)
                        },
                    )
                }
            }
        }
    }

    if (picking) {
        DeckPicker(
            catalog = catalog.orEmpty(),
            onDeck = remember(activeKeys) { activeKeys.map { it.key }.toSet() },
            allowFolders = openFolder == null,
            onPick = { DeckStore.add(it, openFolder?.ref) },
            onNewFolder = {
                picking = false
                creatingFolder = true
            },
            onDismiss = { picking = false },
        )
    }

    if (creatingFolder) {
        FolderEditorDialog(
            initial = null,
            openClasses = focus?.open.orEmpty(),
            onConfirm = { name, icon, match ->
                DeckStore.createFolder(name, icon, match)
                creatingFolder = false
            },
            onDismiss = { creatingFolder = false },
        )
    }

    editingFolderRef?.let { ref ->
        val folder = keys.firstOrNull { it.isFolder && it.ref == ref }
        if (folder == null) {
            editingFolderRef = null
        } else {
            FolderEditorDialog(
                initial = folder,
                openClasses = focus?.open.orEmpty(),
                onConfirm = { name, icon, match ->
                    DeckStore.renameFolder(folder.ref, name, icon, match)
                    editingFolderRef = null
                },
                onDismiss = { editingFolderRef = null },
            )
        }
    }

    deletingFolderRef?.let { ref ->
        val folder = keys.firstOrNull { it.isFolder && it.ref == ref }
        if (folder == null) {
            deletingFolderRef = null
        } else {
            DeleteFolderDialog(
                folder = folder,
                onMoveOut = {
                    DeckStore.deleteFolder(folder.ref, moveKeysOut = true)
                    if (openFolderRef == folder.ref) openFolderRef = null
                    deletingFolderRef = null
                },
                onDeleteAll = {
                    DeckStore.deleteFolder(folder.ref, moveKeysOut = false)
                    if (openFolderRef == folder.ref) openFolderRef = null
                    deletingFolderRef = null
                },
                onDismiss = { deletingFolderRef = null },
            )
        }
    }
}

/**
 * Slim landscape-first console header: leaves almost the entire screen for the Stream Deck
 * tiles while keeping title, live PC/profile pill, edit actions, and dock toggle within reach.
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun DeckConsoleHeader(
    title: String,
    pcName: String?,
    autoProfile: Boolean,
    ready: Boolean,
    editing: Boolean,
    inFolder: Boolean,
    onBack: () -> Unit,
    onToggleEdit: () -> Unit,
    onAdd: () -> Unit,
    onNewFolder: () -> Unit,
    onRenameFolder: () -> Unit,
    onDeleteFolder: () -> Unit,
    onDock: () -> Unit,
) {
    val cs = MaterialTheme.colorScheme
    Row(
        modifier = Modifier
            .fillMaxWidth()
            .padding(horizontal = 14.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(8.dp),
    ) {
        IconButton(
            onClick = onBack,
            colors = IconButtonDefaults.iconButtonColors(
                containerColor = Layer.onPane,
                contentColor = cs.onSurface,
            ),
            modifier = Modifier.size(38.dp),
        ) {
            Icon(
                painterResource(R.drawable.rounded_arrow_back),
                stringResource(R.string.back),
                modifier = Modifier.size(20.dp),
            )
        }

        Text(
            text = title,
            style = Expressive.xwide(22.sp),
            color = cs.onSurface,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )

        if (autoProfile) {
            NeuralPill(
                label = stringResource(R.string.deck_auto_profile),
                icon = R.drawable.rounded_bolt,
                containerColor = cs.tertiaryContainer,
                contentColor = cs.onTertiaryContainer,
                height = 26.dp,
            )
        } else if (editing) {
            NeuralPill(
                label = stringResource(R.string.deck_edit_hint),
                containerColor = cs.secondaryContainer.copy(alpha = 0.7f),
                contentColor = cs.onSecondaryContainer,
                height = 26.dp,
                modifier = Modifier.weight(1f, fill = false),
            )
        } else if (!pcName.isNullOrEmpty() && ready) {
            NeuralPill(
                label = pcName,
                icon = R.drawable.rounded_desktop_windows,
                containerColor = cs.primary.copy(alpha = 0.14f),
                contentColor = cs.primary,
                height = 26.dp,
            )
        }

        Spacer(Modifier.weight(1f))

        if (ready) {
            if (editing) {
                IconButton(
                    onClick = onAdd,
                    colors = IconButtonDefaults.iconButtonColors(
                        containerColor = cs.primaryContainer,
                        contentColor = cs.onPrimaryContainer,
                    ),
                    modifier = Modifier.size(38.dp),
                ) {
                    Icon(painterResource(R.drawable.rounded_add), stringResource(R.string.deck_add), Modifier.size(20.dp))
                }
                if (!inFolder) {
                    IconButton(
                        onClick = onNewFolder,
                        colors = IconButtonDefaults.iconButtonColors(
                            containerColor = Layer.onPane,
                            contentColor = cs.onSurface,
                        ),
                        modifier = Modifier.size(38.dp),
                    ) {
                        Icon(painterResource(R.drawable.rounded_folder_open), stringResource(R.string.deck_new_folder), Modifier.size(20.dp))
                    }
                } else {
                    IconButton(
                        onClick = onRenameFolder,
                        colors = IconButtonDefaults.iconButtonColors(
                            containerColor = Layer.onPane,
                            contentColor = cs.onSurface,
                        ),
                        modifier = Modifier.size(38.dp),
                    ) {
                        Icon(painterResource(R.drawable.rounded_edit), stringResource(R.string.deck_folder_rename), Modifier.size(19.dp))
                    }
                    IconButton(
                        onClick = onDeleteFolder,
                        colors = IconButtonDefaults.iconButtonColors(
                            containerColor = cs.errorContainer,
                            contentColor = cs.onErrorContainer,
                        ),
                        modifier = Modifier.size(38.dp),
                    ) {
                        Icon(painterResource(R.drawable.rounded_delete), stringResource(R.string.deck_folder_delete), Modifier.size(19.dp))
                    }
                }
            }

            if (editing) {
                FilledPill(
                    text = stringResource(R.string.deck_done),
                    onClick = onToggleEdit,
                    icon = R.drawable.rounded_check,
                    height = 38.dp,
                    container = cs.primary,
                    content = cs.onPrimary,
                )
            } else {
                TonalPill(
                    text = stringResource(R.string.deck_edit),
                    onClick = onToggleEdit,
                    icon = R.drawable.rounded_edit,
                    height = 38.dp,
                    color = Layer.onPane,
                    contentColor = cs.onSurface,
                )
            }

            IconButton(
                onClick = onDock,
                colors = IconButtonDefaults.iconButtonColors(
                    containerColor = Layer.onPane,
                    contentColor = cs.onSurface,
                ),
                modifier = Modifier.size(38.dp),
            ) {
                Icon(
                    painterResource(R.drawable.rounded_fullscreen),
                    stringResource(R.string.deck_dock),
                    modifier = Modifier.size(20.dp),
                )
            }
        }
    }
}

/**
 * Horizontal swipeable deck pages packed with a 2D bin-packer that respects each key's
 * custom (colSpan, rowSpan), filling the full landscape console cleanly.
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun DeckPages(
    keys: List<DeckKey>,
    openFolder: DeckKey?,
    folders: List<DeckKey>,
    catalog: Map<String, DeckAction>,
    editing: Boolean,
    dock: Boolean,
    pcName: String?,
    demoActive: Set<String>?,
    initialPage: Int,
    onAdd: () -> Unit,
    onOpenFolder: (String) -> Unit,
    onCloseFolder: () -> Unit,
    onRenameFolder: (DeckKey) -> Unit,
    onDeleteFolder: (DeckKey) -> Unit,
    onExitDock: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val haptics = LocalHapticFeedback.current
    val cs = MaterialTheme.colorScheme
    val footerH = 34.dp

    BoxWithConstraints(
        Modifier
            .fillMaxSize()
            .padding(horizontal = if (dock) 14.dp else 14.dp, vertical = if (dock) 10.dp else 4.dp),
    ) {
        val stageW = maxWidth
        val stageH = (maxHeight - footerH - 6.dp).coerceAtLeast(120.dp)
        val gridSpec = remember(stageW, stageH) { computeDeckGridSpec(stageW.value, stageH.value) }
        val cols = gridSpec.cols
        val rows = gridSpec.rows
        val cellW = (stageW - TileGap * (cols - 1)) / cols
        val cellH = (stageH - TileGap * (rows - 1)) / rows

        val keyStart = if (openFolder != null) 1 else 0
        val slots: List<DeckSlot> = remember(keys, openFolder, editing) {
            buildList {
                if (openFolder != null) add(DeckSlot.Back)
                keys.forEach { add(DeckSlot.Key(it)) }
                if (editing) add(DeckSlot.Add)
            }
        }
        val pages: List<DeckPageLayout<DeckSlot>> = remember(slots, cols, rows) {
            packDeckPages(slots, cols = cols, rows = rows) { it.colSpan to it.rowSpan }
        }

        val pager = rememberPagerState(
            initialPage = initialPage.coerceIn(0, (pages.size - 1).coerceAtLeast(0)),
            pageCount = { pages.size },
        )
        var dragging by remember { mutableStateOf<String?>(null) }

        LaunchedEffect(openFolder?.ref) {
            pager.scrollToPage(0)
        }

        Column(Modifier.fillMaxSize()) {
            HorizontalPager(
                state = pager,
                beyondViewportPageCount = 1,
                userScrollEnabled = dragging == null,
                pageSpacing = 16.dp,
                modifier = Modifier
                    .weight(1f)
                    .fillMaxWidth(),
            ) { pageIndex ->
                val pageOffset = ((pager.currentPage - pageIndex) + pager.currentPageOffsetFraction).absoluteValue.coerceIn(0f, 1f)
                val pageLayout = pages[pageIndex]
                Box(
                    Modifier
                        .fillMaxSize()
                        .graphicsLayer {
                            val s = 1f - 0.04f * pageOffset
                            scaleX = s
                            scaleY = s
                            alpha = 1f - 0.28f * pageOffset
                        },
                ) {
                    DeckPageCanvas(
                        layout = pageLayout,
                        allKeys = keys,
                        openFolder = openFolder,
                        folders = folders,
                        keyStart = keyStart,
                        cellW = cellW,
                        cellH = cellH,
                        catalog = catalog,
                        editing = editing,
                        dragging = dragging,
                        demoActive = demoActive,
                        onDragging = { dragging = it },
                        onAdd = onAdd,
                        onOpenFolder = onOpenFolder,
                        onCloseFolder = onCloseFolder,
                        onRenameFolder = onRenameFolder,
                        onDeleteFolder = onDeleteFolder,
                    )
                }
            }

            Spacer(Modifier.height(6.dp))

            // Expressive bottom bar: folder/PC chip on left, morphing page pills center, dock exit right.
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(footerH),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Box(Modifier.weight(1f), contentAlignment = Alignment.CenterStart) {
                    if (dock) {
                        val label = openFolder?.label ?: pcName
                        if (!label.isNullOrEmpty()) {
                            NeuralPill(
                                label = label,
                                icon = if (openFolder != null) R.drawable.rounded_folder_open else R.drawable.rounded_desktop_windows,
                                containerColor = Layer.pane.copy(alpha = 0.8f),
                                contentColor = cs.onSurfaceVariant,
                                height = 26.dp,
                            )
                        }
                    } else if (pages.size > 1) {
                        Text(
                            text = stringResource(R.string.deck_page, pager.currentPage + 1, pages.size),
                            style = Expressive.digitsSoft(13.sp),
                            color = cs.onSurfaceVariant,
                            modifier = Modifier.padding(start = 4.dp),
                        )
                    }
                }

                // Tappable expressive page pills.
                Row(
                    horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    if (pages.size > 1) {
                        repeat(pages.size) { i ->
                            val selected = i == pager.currentPage
                            val w by animateDpAsState(
                                targetValue = if (selected) 34.dp else 10.dp,
                                animationSpec = MaterialTheme.motionScheme.defaultSpatialSpec(),
                                label = "pillW",
                            )
                            val color by animateColorAsState(
                                targetValue = if (selected) cs.primary else cs.surfaceContainerHighest,
                                animationSpec = MaterialTheme.motionScheme.defaultEffectsSpec(),
                                label = "pillC",
                            )
                            Box(
                                Modifier
                                    .size(width = w, height = 10.dp)
                                    .clip(CircleShape)
                                    .background(color)
                                    .clickable {
                                        haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                                        scope.launch { pager.animateScrollToPage(i) }
                                    },
                            )
                        }
                    }
                }

                Box(Modifier.weight(1f), contentAlignment = Alignment.CenterEnd) {
                    if (dock) {
                        Row(
                            modifier = Modifier
                                .height(28.dp)
                                .clip(CircleShape)
                                .background(Layer.pane.copy(alpha = 0.78f))
                                .clickable(onClick = onExitDock)
                                .padding(horizontal = 10.dp),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(4.dp),
                        ) {
                            Icon(
                                painterResource(R.drawable.rounded_fullscreen_exit),
                                stringResource(R.string.deck_exit_dock),
                                tint = cs.onSurfaceVariant,
                                modifier = Modifier.size(15.dp),
                            )
                            Text(
                                stringResource(R.string.deck_exit_dock),
                                style = Expressive.title(11.sp),
                                color = cs.onSurfaceVariant,
                                maxLines = 1,
                            )
                        }
                    }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun DeckPageCanvas(
    layout: DeckPageLayout<DeckSlot>,
    allKeys: List<DeckKey>,
    openFolder: DeckKey?,
    folders: List<DeckKey>,
    keyStart: Int,
    cellW: Dp,
    cellH: Dp,
    catalog: Map<String, DeckAction>,
    editing: Boolean,
    dragging: String?,
    demoActive: Set<String>?,
    onDragging: (String?) -> Unit,
    onAdd: () -> Unit,
    onOpenFolder: (String) -> Unit,
    onCloseFolder: () -> Unit,
    onRenameFolder: (DeckKey) -> Unit,
    onDeleteFolder: (DeckKey) -> Unit,
) {
    val haptics = LocalHapticFeedback.current
    val scope = rememberCoroutineScope()
    val liveActive by LinkHub.active.collectAsStateWithLifecycle()
    val active = demoActive ?: liveActive
    val modes by LinkHub.modes.collectAsStateWithLifecycle()
    val presets by LinkHub.presets.collectAsStateWithLifecycle()
    val workspaces by LinkHub.workspaces.collectAsStateWithLifecycle()
    val notes = remember { mutableStateMapOf<String, String>() }
    val lockedNote = stringResource(R.string.action_locked)
    val unavailableNote = stringResource(R.string.deck_unavailable)

    val density = LocalDensity.current
    val stepXPx = with(density) { (cellW + TileGap).toPx() }
    val stepYPx = with(density) { (cellH + TileGap).toPx() }
    var dragOffset by remember { mutableStateOf(Offset.Zero) }
    val currentKeys by rememberUpdatedState(allKeys)
    val currentPlaced by rememberUpdatedState(layout.items)
    val folderRef = openFolder?.ref

    Box(Modifier.fillMaxSize()) {
        layout.items.forEach { placed ->
            val slot = placed.item
            key(slot.slotId) {
                val targetX = (placed.col * stepXPx).roundToInt()
                val targetY = (placed.row * stepYPx).roundToInt()
                val targetOffset = IntOffset(targetX, targetY)
                val targetW = cellW * placed.colSpan + TileGap * (placed.colSpan - 1)
                val targetH = cellH * placed.rowSpan + TileGap * (placed.rowSpan - 1)

                val animOffset by animateIntOffsetAsState(
                    targetOffset,
                    animationSpec = MaterialTheme.motionScheme.defaultSpatialSpec(),
                    label = "tilePos",
                )
                val animW by animateDpAsState(
                    targetW,
                    animationSpec = MaterialTheme.motionScheme.defaultSpatialSpec(),
                    label = "tileW",
                )
                val animH by animateDpAsState(
                    targetH,
                    animationSpec = MaterialTheme.motionScheme.defaultSpatialSpec(),
                    label = "tileH",
                )

                val held = slot is DeckSlot.Key && slot.item.key == dragging
                val scale by animateFloatAsState(
                    if (held) 1.05f else 1f,
                    animationSpec = MaterialTheme.motionScheme.fastSpatialSpec(),
                    label = "dragScale",
                )
                val tileModifier = Modifier
                    .zIndex(if (held) 4f else 0f)
                    .offset {
                        if (held) targetOffset + IntOffset(dragOffset.x.roundToInt(), dragOffset.y.roundToInt())
                        else animOffset
                    }
                    .size(width = animW, height = animH)
                    .graphicsLayer {
                        scaleX = scale
                        scaleY = scale
                    }

                when (slot) {
                    DeckSlot.Back -> BackKey(
                        modifier = tileModifier,
                        onBack = {
                            haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                            onCloseFolder()
                        },
                    )
                    DeckSlot.Add -> AddKey(tileModifier, onAdd)
                    is DeckSlot.Key -> {
                        val item = slot.item
                        var menuOpen by remember { mutableStateOf(false) }

                        val dragAndMenu = if (editing) {
                            Modifier.pointerInput(item.key, stepXPx, stepYPx, keyStart, folderRef) {
                                awaitEachGesture {
                                    val down = awaitFirstDown(requireUnconsumed = false)
                                    val dragStart = awaitLongPressOrCancellation(down.id)
                                    if (dragStart != null) {
                                        haptics.performHapticFeedback(HapticFeedbackType.LongPress)
                                        dragOffset = Offset.Zero
                                        onDragging(item.key)
                                        try {
                                            drag(dragStart.id) { change ->
                                                val delta = change.positionChange()
                                                change.consume()
                                                dragOffset += delta

                                                val list = currentKeys
                                                val fromKey = list.indexOfFirst { it.key == item.key }
                                                if (fromKey < 0) return@drag
                                                val selfPlaced = currentPlaced.firstOrNull {
                                                    it.item is DeckSlot.Key && it.item.item.key == item.key
                                                } ?: return@drag

                                                val centerX = (selfPlaced.col + selfPlaced.colSpan * 0.5f) * stepXPx + dragOffset.x
                                                val centerY = (selfPlaced.row + selfPlaced.rowSpan * 0.5f) * stepYPx + dragOffset.y

                                                // Find closest other key on this page whose center we crossed into.
                                                val nearest = currentPlaced
                                                    .filter { it.item is DeckSlot.Key && it.item.item.key != item.key }
                                                    .minByOrNull { other ->
                                                        val ox = (other.col + other.colSpan * 0.5f) * stepXPx
                                                        val oy = (other.row + other.rowSpan * 0.5f) * stepYPx
                                                        hypot(centerX - ox, centerY - oy)
                                                    } ?: return@drag

                                                val nx = (nearest.col + nearest.colSpan * 0.5f) * stepXPx
                                                val ny = (nearest.row + nearest.rowSpan * 0.5f) * stepYPx
                                                val threshold = minOf(stepXPx, stepYPx) * 0.45f
                                                if (hypot(centerX - nx, centerY - ny) < threshold) {
                                                    val targetKey = (nearest.item as DeckSlot.Key).item
                                                    val toKey = list.indexOfFirst { it.key == targetKey.key }
                                                    if (toKey >= 0 && toKey != fromKey) {
                                                        val oldX = selfPlaced.col * stepXPx
                                                        val oldY = selfPlaced.row * stepYPx
                                                        val newX = nearest.col * stepXPx
                                                        val newY = nearest.row * stepYPx
                                                        DeckStore.move(fromKey, toKey, folderRef)
                                                        haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                                                        dragOffset -= Offset(newX - oldX, newY - oldY)
                                                    }
                                                }
                                            }
                                        } finally {
                                            onDragging(null)
                                            dragOffset = Offset.Zero
                                        }
                                    } else {
                                        val up = currentEvent.changes.firstOrNull { it.id == down.id }
                                        if (up != null && !up.pressed && !up.isConsumed &&
                                            (up.position - down.position).getDistance() < viewConfiguration.touchSlop
                                        ) {
                                            haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                                            menuOpen = true
                                        }
                                    }
                                }
                            }
                        } else Modifier

                        val view = if (demoActive != null) {
                            KeyView(item.label, item.icon, available = true)
                        } else {
                            keyView(item, catalog, modes?.list?.map { it.id to it.name }, presets?.list)
                        }
                        val on = when (item.kind) {
                            "action" -> item.ref in active
                            "mode" -> (demoActive != null && "mode:${item.ref}" in active) || modes?.active == item.ref
                            "preset" -> presets?.active == item.ref
                            "workspace" -> (demoActive != null && item.ref == "1") || workspaces?.active?.toString() == item.ref
                            else -> false
                        }

                        Box(tileModifier.then(dragAndMenu)) {
                            NeuralDeckTile(
                                slot = item,
                                label = notes[item.key] ?: view.label,
                                icon = view.icon,
                                on = on,
                                available = view.available,
                                warning = notes[item.key] != null,
                                editing = editing,
                                colSpan = placed.colSpan,
                                rowSpan = placed.rowSpan,
                                lightIndex = placed.index,
                                modifier = Modifier.fillMaxSize(),
                                onRemove = {
                                    haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                                    if (item.isFolder) onDeleteFolder(item)
                                    else DeckStore.remove(item, folderRef)
                                },
                                onCycleSize = {
                                    haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                                    val (nw, nh) = nextDeckSpan(item.colSpan, item.rowSpan)
                                    DeckStore.resize(item, nw, nh, folderRef)
                                },
                                onTap = {
                                    if (demoActive != null) return@NeuralDeckTile
                                    if (item.isFolder) {
                                        haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                                        onOpenFolder(item.ref)
                                    } else {
                                        haptics.performHapticFeedback(HapticFeedbackType.ToggleOn)
                                        when (item.kind) {
                                            "mode" -> LinkHub.send("mode", item.ref)
                                            "preset" -> LinkHub.send("preset", item.ref)
                                            "workspace" -> item.ref.toIntOrNull()?.let { LinkHub.send("workspace", it) }
                                            else -> scope.launch {
                                                val id = if (item.kind == "app") "app:${item.ref}" else item.ref
                                                val why = LinkHub.run("deck", id) ?: return@launch
                                                haptics.performHapticFeedback(HapticFeedbackType.Reject)
                                                notes[item.key] = if (why == "locked") lockedNote else unavailableNote
                                                delay(1_800)
                                                notes.remove(item.key)
                                            }
                                        }
                                    }
                                },
                            )

                            if (editing) {
                                TileEditMenu(
                                    expanded = menuOpen,
                                    item = item,
                                    folderRef = folderRef,
                                    folders = folders,
                                    onDismiss = { menuOpen = false },
                                    onResize = { w, h ->
                                        menuOpen = false
                                        haptics.performHapticFeedback(HapticFeedbackType.SegmentTick)
                                        DeckStore.resize(item, w, h, folderRef)
                                    },
                                    onOpenFolder = {
                                        menuOpen = false
                                        onOpenFolder(item.ref)
                                    },
                                    onRenameFolder = {
                                        menuOpen = false
                                        onRenameFolder(item)
                                    },
                                    onDeleteFolder = {
                                        menuOpen = false
                                        onDeleteFolder(item)
                                    },
                                    onMoveToFolder = { target ->
                                        menuOpen = false
                                        DeckStore.moveToFolder(item, folderRef, target)
                                    },
                                    onRemove = {
                                        menuOpen = false
                                        DeckStore.remove(item, folderRef)
                                    },
                                )
                            }
                        }
                    }
                }
            }
        }
    }
}

internal data class KeyView(val label: String, val icon: String, val available: Boolean)

/** What a key reads as now: the live catalog when it has the key, else what it was saved as. */
internal fun keyView(k: DeckKey, catalog: Map<String, DeckAction>, modes: List<Pair<String, String>>?, presets: List<String>?): KeyView =
    when (k.kind) {
        "action" -> catalog[k.ref]?.let { KeyView(it.name, it.icon, true) } ?: KeyView(k.label, k.icon, false)
        "mode" -> KeyView(modes?.firstOrNull { it.first == k.ref }?.second ?: k.label, k.icon, modes?.any { it.first == k.ref } != false)
        "preset" -> KeyView(k.label, k.icon, presets?.contains(k.ref) != false)
        else -> KeyView(k.label, k.icon, true)
    }

/**
 * One Neural Expressive Stream Deck key:
 * - AGSL halftone dot-matrix + soft corner light washes (4 rotating presets so neighbors vary).
 * - Shape is state: rounded soft card at rest, tighter squircle when active/pressed, morphing
 *   MaterialShape icon badge (Circle -> Cookie9Sided) when ON.
 * - Adaptive layout for 1x1 (compact), 2x1 (wide card), 1x2 (tall card), and 2x2 (Neural Hero).
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun NeuralDeckTile(
    slot: DeckKey,
    label: String,
    icon: String,
    on: Boolean,
    available: Boolean,
    warning: Boolean,
    editing: Boolean,
    colSpan: Int,
    rowSpan: Int,
    lightIndex: Int,
    modifier: Modifier,
    onRemove: () -> Unit,
    onCycleSize: () -> Unit,
    onTap: () -> Unit,
) {
    val cs = MaterialTheme.colorScheme
    val dark = isSystemInDarkTheme()
    val scope = rememberCoroutineScope()
    val press = rememberNeuralPressState()
    var pressed by remember { mutableStateOf(false) }

    val isHero = colSpan >= 2 && rowSpan >= 2
    val isWide = colSpan >= 2 && rowSpan == 1
    val isTall = colSpan == 1 && rowSpan >= 2

    val palette = neuralTilePalette(dark = dark, active = on, warning = warning, kind = slot.kind)
    val emphasis by animateFloatAsState(
        targetValue = when {
            warning -> 1f
            on -> 1f
            isHero -> 0.45f
            else -> 0f
        },
        animationSpec = MaterialTheme.motionScheme.defaultEffectsSpec(),
        label = "tileEmph",
    )
    val radius by animateDpAsState(
        targetValue = when {
            pressed -> 16.dp
            on -> 20.dp
            isHero -> 30.dp
            else -> 26.dp
        },
        animationSpec = MaterialTheme.motionScheme.fastSpatialSpec(),
        label = "tileRad",
    )
    val pressScale by animateFloatAsState(
        targetValue = if (pressed) 0.965f else 1f,
        animationSpec = MaterialTheme.motionScheme.fastSpatialSpec(),
        label = "pressScale",
    )

    val tapModifier = if (!editing && available) {
        Modifier.pointerInput(slot.key, onTap) {
            detectTapGestures(
                onPress = { offset ->
                    pressed = true
                    scope.launch { press.trigger(offset) }
                    scope.launch { press.runWave() }
                    val released = tryAwaitRelease()
                    pressed = false
                    if (released) onTap()
                },
            )
        }
    } else Modifier

    Box(modifier.alpha(if (available || editing) 1f else 0.42f)) {
        NeuralSurfaceBox(
            palette = palette,
            radius = radius,
            heroCard = isHero,
            lightIndex = lightIndex,
            emphasis = emphasis,
            press = press,
            modifier = Modifier
                .fillMaxSize()
                .graphicsLayer {
                    scaleX = pressScale
                    scaleY = pressScale
                }
                .then(tapModifier),
        ) {
            // Subtle clipped MaterialShape ornament on hero, wide active, tall, or folder tiles.
            if (isHero || slot.isFolder || (on && (isWide || isTall))) {
                val ornamentShape = when {
                    slot.isFolder -> MaterialShapes.SoftBurst
                    slot.kind == "mode" || slot.kind == "preset" -> MaterialShapes.Clover4Leaf
                    on -> MaterialShapes.Cookie9Sided
                    else -> MaterialShapes.Flower
                }
                Ornament(
                    shape = ornamentShape,
                    size = if (isHero) 150.dp else 96.dp,
                    color = palette.accent,
                    alignment = Alignment.BottomEnd,
                    x = if (isHero) 28.dp else 20.dp,
                    y = if (isHero) 28.dp else 20.dp,
                    alpha = if (on) 0.16f else 0.10f,
                )
            }

            when {
                isHero -> HeroTileFace(slot, label, icon, on, palette)
                isWide -> WideTileFace(slot, label, icon, on, palette)
                isTall -> TallTileFace(slot, label, icon, on, palette)
                else -> CompactTileFace(slot, label, icon, on, palette)
            }

            // Live active dot or folder count pill in the top-right corner (when not editing).
            if (!editing) {
                if (slot.isFolder) {
                    val count = slot.keys.size
                    Box(
                        Modifier
                            .align(Alignment.TopEnd)
                            .padding(10.dp)
                            .clip(CircleShape)
                            .background(cs.secondaryContainer.copy(alpha = 0.85f))
                            .padding(horizontal = 7.dp, vertical = 2.dp),
                    ) {
                        Text(
                            text = count.toString(),
                            style = Expressive.digitsSoft(11.sp),
                            color = cs.onSecondaryContainer,
                        )
                    }
                } else if (on && !isHero) {
                    Box(
                        Modifier
                            .align(Alignment.TopEnd)
                            .padding(11.dp)
                            .size(8.dp)
                            .clip(CircleShape)
                            .background(palette.content),
                    )
                }
            }
        }

        // Edit mode overlays: remove pill (top-right) and tactile size cycle chip (bottom-right).
        if (editing) {
            Box(
                Modifier
                    .align(Alignment.TopEnd)
                    .offset(4.dp, (-4).dp)
                    .size(26.dp)
                    .clip(CircleShape)
                    .background(cs.error)
                    .clickable(onClick = onRemove),
                contentAlignment = Alignment.Center,
            ) {
                Icon(
                    painterResource(R.drawable.rounded_close),
                    stringResource(R.string.deck_remove),
                    tint = cs.onError,
                    modifier = Modifier.size(16.dp),
                )
            }

            val chipAlign = when {
                isHero -> Alignment.BottomStart
                colSpan == 1 -> Alignment.TopStart
                else -> Alignment.BottomEnd
            }
            Row(
                modifier = Modifier
                    .align(chipAlign)
                    .padding(6.dp)
                    .clip(CircleShape)
                    .background(cs.secondaryContainer.copy(alpha = 0.94f))
                    .clickable(onClick = onCycleSize)
                    .padding(horizontal = 7.dp, vertical = 3.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(3.dp),
            ) {
                Icon(
                    painterResource(R.drawable.rounded_aspect_ratio),
                    stringResource(R.string.deck_resize_hint),
                    tint = cs.onSecondaryContainer,
                    modifier = Modifier.size(12.dp),
                )
                Text(
                    text = "${colSpan}×${rowSpan}",
                    style = Expressive.digitsSoft(11.sp),
                    color = cs.onSecondaryContainer,
                )
            }
        }
    }
}

/** 1x1 Standard key: expressive morphing shape badge over crisp centered label. */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun CompactTileFace(
    slot: DeckKey,
    label: String,
    icon: String,
    on: Boolean,
    palette: NeuralPalette,
) {
    BoxWithConstraints(
        Modifier
            .fillMaxSize()
            .padding(horizontal = 8.dp, vertical = 8.dp),
    ) {
        val compact = maxHeight < 104.dp
        val badgeSize = if (compact) 38.dp else 46.dp
        Column(
            Modifier.fillMaxSize(),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(if (compact) 5.dp else 8.dp, Alignment.CenterVertically),
        ) {
            TileGlyph(slot, label, icon, on, palette, badgeSize = badgeSize, digitSp = if (compact) 34f else 42f)
            if (slot.kind != "workspace") {
                Text(
                    text = label,
                    style = Expressive.title(if (compact) 12.sp else 13.sp),
                    color = palette.content,
                    textAlign = TextAlign.Center,
                    maxLines = if (compact) 1 else 2,
                    overflow = TextOverflow.Ellipsis,
                )
            } else {
                Text(
                    text = stringResource(R.string.deck_workspace_short),
                    style = Expressive.caption,
                    color = palette.content.copy(alpha = 0.72f),
                    maxLines = 1,
                )
            }
        }
    }
}

/** 2x1 Wide key: horizontal Neural Expressive card — icon badge on left, bold wide label + live status on right. */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun WideTileFace(
    slot: DeckKey,
    label: String,
    icon: String,
    on: Boolean,
    palette: NeuralPalette,
) {
    Row(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 16.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        TileGlyph(slot, label, icon, on, palette, badgeSize = 52.dp, digitSp = 46f)
        Column(
            modifier = Modifier.weight(1f),
            verticalArrangement = Arrangement.spacedBy(2.dp),
        ) {
            Text(
                text = if (slot.kind == "workspace") "${stringResource(R.string.remote_workspaces)} ${slot.ref}" else label,
                style = Expressive.wide(16.sp),
                color = palette.content,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            val subtitle = when {
                on -> stringResource(R.string.deck_state_on)
                slot.isFolder -> stringResource(R.string.deck_folder_count, slot.keys.size)
                else -> null
            }
            if (subtitle != null) {
                Text(
                    text = subtitle,
                    style = Expressive.live(12.sp),
                    color = palette.content.copy(alpha = 0.78f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

/** 1x2 Tall key: vertical Neural card with generous glyph on top and title + live state anchored below. */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun TallTileFace(
    slot: DeckKey,
    label: String,
    icon: String,
    on: Boolean,
    palette: NeuralPalette,
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(horizontal = 12.dp, vertical = 16.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.SpaceBetween,
    ) {
        Spacer(Modifier.height(2.dp))
        TileGlyph(slot, label, icon, on, palette, badgeSize = 58.dp, digitSp = 54f)
        Column(
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(4.dp),
        ) {
            Text(
                text = if (slot.kind == "workspace") "${stringResource(R.string.remote_workspaces)} ${slot.ref}" else label,
                style = Expressive.wide(14.sp),
                color = palette.content,
                textAlign = TextAlign.Center,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            if (on) {
                Text(
                    text = stringResource(R.string.deck_state_on),
                    style = Expressive.live(12.sp),
                    color = palette.content.copy(alpha = 0.8f),
                    maxLines = 1,
                )
            }
        }
    }
}

/** 2x2 Hero key: Neural Expressive layout — crisp title & live pill in the quiet top-left, oversized glyph in the lit bottom-right. */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun HeroTileFace(
    slot: DeckKey,
    label: String,
    icon: String,
    on: Boolean,
    palette: NeuralPalette,
) {
    Column(
        modifier = Modifier
            .fillMaxSize()
            .padding(18.dp),
        verticalArrangement = Arrangement.SpaceBetween,
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                text = if (slot.kind == "workspace") "${stringResource(R.string.remote_workspaces)} ${slot.ref}" else label,
                style = Expressive.wide(21.sp),
                color = palette.content,
                maxLines = 2,
                overflow = TextOverflow.Ellipsis,
            )
            if (on) {
                NeuralPill(
                    label = stringResource(R.string.deck_state_on),
                    containerColor = palette.content.copy(alpha = 0.16f),
                    contentColor = palette.content,
                    height = 26.dp,
                )
            } else if (slot.isFolder) {
                NeuralPill(
                    label = stringResource(R.string.deck_folder_count, slot.keys.size),
                    containerColor = palette.content.copy(alpha = 0.12f),
                    contentColor = palette.content,
                    height = 26.dp,
                )
            }
        }
        Row(
            modifier = Modifier.fillMaxWidth(),
            verticalAlignment = Alignment.Bottom,
            horizontalArrangement = Arrangement.SpaceBetween,
        ) {
            if (slot.isFolder && slot.match.isNotEmpty()) {
                Text(
                    text = slot.match.joinToString(" · "),
                    style = Expressive.live(12.sp),
                    color = palette.content.copy(alpha = 0.75f),
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    modifier = Modifier.weight(1f).padding(end = 12.dp),
                )
            } else {
                Spacer(Modifier.weight(1f))
            }
            TileGlyph(slot, label, icon, on, palette, badgeSize = 68.dp, digitSp = 64f)
        }
    }
}

/**
 * Expressive glyph for a deck tile: morphing MaterialShape badge for icons/folders,
 * oversized condensed digits for workspaces, and full-color desktop icon for apps.
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
private fun TileGlyph(
    slot: DeckKey,
    label: String,
    icon: String,
    on: Boolean,
    palette: NeuralPalette,
    badgeSize: Dp,
    digitSp: Float,
) {
    when (slot.kind) {
        "workspace" -> Text(
            text = slot.ref,
            style = Expressive.digits(digitSp.sp),
            color = palette.content,
        )
        "app" -> {
            val iconName = if (icon.isEmpty() || icon == "apps") slot.ref.removeSuffix(".desktop") else icon
            val bmp = appIconBitmap(iconName)
            if (bmp != null) {
                Image(
                    bitmap = bmp,
                    contentDescription = null,
                    contentScale = ContentScale.Fit,
                    modifier = Modifier.size(badgeSize * 0.84f),
                )
            } else {
                StateShape(
                    active = on,
                    size = badgeSize,
                    color = palette.accent.copy(alpha = 0.22f),
                ) {
                    Text(label.take(1).uppercase(), style = Expressive.wide((badgeSize.value * 0.45f).sp), color = palette.content)
                }
            }
        }
        else -> {
            val badgeBg = if (on) palette.content.copy(alpha = 0.16f) else palette.accent.copy(alpha = 0.18f)
            val iconTint = if (on) palette.content else palette.content
            val activeShape = when (slot.kind) {
                "folder" -> MaterialShapes.SoftBurst
                "mode", "preset" -> MaterialShapes.Clover4Leaf
                else -> MaterialShapes.Cookie9Sided
            }
            StateShape(
                active = on || slot.isFolder,
                size = badgeSize,
                color = badgeBg,
                on = activeShape,
            ) {
                val fallback = if (slot.isFolder) R.drawable.rounded_folder_open else R.drawable.rounded_bolt
                Icon(
                    painter = symbolPainter(icon.ifEmpty { if (slot.isFolder) "folder" else "" }, fallback = fallback),
                    contentDescription = null,
                    tint = iconTint,
                    modifier = Modifier.size(badgeSize * 0.52f),
                )
            }
        }
    }
}

/** Kept internal for HomeControls.kt's compact home deck card. */
@Composable
internal fun KeyFace(slot: DeckKey, label: String, icon: String, modifier: Modifier) {
    Column(
        modifier.fillMaxSize(),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterVertically),
    ) {
        when (slot.kind) {
            "workspace" -> Text(slot.ref, style = Expressive.digits(40.sp))
            "app" -> {
                val iconName = if (icon.isEmpty() || icon == "apps") slot.ref.removeSuffix(".desktop") else icon
                val bmp = appIconBitmap(iconName)
                if (bmp != null) {
                    Image(
                        bitmap = bmp,
                        contentDescription = null,
                        contentScale = ContentScale.Fit,
                        modifier = Modifier.size(34.dp),
                    )
                } else {
                    Text(label.take(1).uppercase(), style = Expressive.wide(30.sp))
                }
            }
            "folder" -> Icon(
                symbolPainter(icon.ifEmpty { "folder" }, fallback = R.drawable.rounded_folder_open),
                contentDescription = null,
                modifier = Modifier.size(34.dp),
            )
            else -> Icon(symbolPainter(icon), contentDescription = null, modifier = Modifier.size(34.dp))
        }
        Text(
            label,
            style = Expressive.title(13.sp),
            textAlign = TextAlign.Center,
            maxLines = 2,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/** Edit-mode menu for a tile: visual 4-size selector + folder actions + remove. */
@Composable
private fun TileEditMenu(
    expanded: Boolean,
    item: DeckKey,
    folderRef: String?,
    folders: List<DeckKey>,
    onDismiss: () -> Unit,
    onResize: (Int, Int) -> Unit,
    onOpenFolder: () -> Unit,
    onRenameFolder: () -> Unit,
    onDeleteFolder: () -> Unit,
    onMoveToFolder: (String?) -> Unit,
    onRemove: () -> Unit,
) {
    val cs = MaterialTheme.colorScheme
    DropdownMenu(
        expanded = expanded,
        onDismissRequest = onDismiss,
        shape = RoundedCornerShape(22.dp),
        containerColor = cs.surfaceContainerHigh,
    ) {
        Column(Modifier.padding(horizontal = 12.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text(
                stringResource(R.string.deck_size),
                style = Expressive.caption,
                color = cs.onSurfaceVariant,
            )
            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                val sizes = listOf(
                    Triple(1, 1, R.string.deck_size_1x1),
                    Triple(2, 1, R.string.deck_size_2x1),
                    Triple(1, 2, R.string.deck_size_1x2),
                    Triple(2, 2, R.string.deck_size_2x2),
                )
                sizes.forEach { (w, h, labelRes) ->
                    val selected = item.colSpan == w && item.rowSpan == h
                    Box(
                        Modifier
                            .clip(RoundedCornerShape(if (selected) 12.dp else 18.dp))
                            .background(if (selected) cs.primaryContainer else Layer.field)
                            .clickable { onResize(w, h) }
                            .padding(horizontal = 10.dp, vertical = 7.dp),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            text = stringResource(labelRes),
                            style = Expressive.title(12.sp),
                            color = if (selected) cs.onPrimaryContainer else cs.onSurface,
                            maxLines = 1,
                        )
                    }
                }
            }
        }

        if (item.isFolder) {
            DropdownMenuItem(
                text = { Text(stringResource(R.string.deck_folder_open)) },
                leadingIcon = { Icon(painterResource(R.drawable.rounded_folder_open), null) },
                onClick = onOpenFolder,
            )
            DropdownMenuItem(
                text = { Text(stringResource(R.string.deck_folder_rename)) },
                leadingIcon = { Icon(painterResource(R.drawable.rounded_edit), null) },
                onClick = onRenameFolder,
            )
            DropdownMenuItem(
                text = { Text(stringResource(R.string.deck_folder_delete)) },
                leadingIcon = { Icon(painterResource(R.drawable.rounded_delete), null) },
                onClick = onDeleteFolder,
            )
        } else {
            if (folderRef != null) {
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.deck_move_to_top)) },
                    leadingIcon = { Icon(painterResource(R.drawable.rounded_arrow_back), null) },
                    onClick = { onMoveToFolder(null) },
                )
            }
            folders.filter { it.ref != folderRef }.forEach { targetFolder ->
                DropdownMenuItem(
                    text = { Text(stringResource(R.string.deck_move_to_folder, targetFolder.label)) },
                    leadingIcon = {
                        Icon(
                            symbolPainter(targetFolder.icon, fallback = R.drawable.rounded_folder_open),
                            null,
                            modifier = Modifier.size(20.dp),
                        )
                    },
                    onClick = { onMoveToFolder(targetFolder.ref) },
                )
            }
            DropdownMenuItem(
                text = { Text(stringResource(R.string.deck_remove)) },
                leadingIcon = { Icon(painterResource(R.drawable.rounded_close), null) },
                onClick = onRemove,
            )
        }
    }
}

@Composable
private fun BackKey(modifier: Modifier, onBack: () -> Unit) {
    val cs = MaterialTheme.colorScheme
    Surface(
        onClick = onBack,
        shape = RoundedCornerShape(26.dp),
        color = cs.secondaryContainer,
        contentColor = cs.onSecondaryContainer,
        modifier = modifier,
    ) {
        Column(
            Modifier.fillMaxSize().padding(8.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterVertically),
        ) {
            Icon(painterResource(R.drawable.rounded_arrow_back), contentDescription = null, modifier = Modifier.size(30.dp))
            Text(stringResource(R.string.back), style = Expressive.title(13.sp), textAlign = TextAlign.Center, maxLines = 1)
        }
    }
}

@Composable
private fun AddKey(modifier: Modifier, onAdd: () -> Unit) {
    val cs = MaterialTheme.colorScheme
    Surface(
        onClick = onAdd,
        shape = RoundedCornerShape(26.dp),
        color = cs.secondaryContainer.copy(alpha = 0.72f),
        contentColor = cs.onSecondaryContainer,
        modifier = modifier,
    ) {
        Column(
            Modifier.fillMaxSize().padding(8.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(4.dp, Alignment.CenterVertically),
        ) {
            Icon(painterResource(R.drawable.rounded_add), stringResource(R.string.deck_add), modifier = Modifier.size(30.dp))
            Text(stringResource(R.string.deck_add), style = Expressive.title(12.sp), maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun FolderEditorDialog(
    initial: DeckKey?,
    openClasses: List<String>,
    onConfirm: (name: String, icon: String, match: List<String>) -> Unit,
    onDismiss: () -> Unit,
) {
    val cs = MaterialTheme.colorScheme
    val haptics = LocalHapticFeedback.current
    var name by remember { mutableStateOf(initial?.label.orEmpty()) }
    var icon by remember { mutableStateOf(initial?.icon?.ifEmpty { "folder" } ?: "folder") }
    var match by remember { mutableStateOf(initial?.match.orEmpty()) }
    var typed by remember { mutableStateOf("") }
    val choices = (match + openClasses).distinctBy { it.lowercase() }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = {
            Text(
                stringResource(if (initial == null) R.string.deck_new_folder else R.string.deck_folder_rename),
                style = Expressive.wide(20.sp),
            )
        },
        text = {
            Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                TextField(
                    value = name,
                    onValueChange = { name = it },
                    placeholder = { Text(stringResource(R.string.deck_folder_name)) },
                    singleLine = true,
                    shape = RoundedCornerShape(20.dp),
                    colors = TextFieldDefaults.colors(
                        focusedContainerColor = Layer.field,
                        unfocusedContainerColor = Layer.field,
                        focusedIndicatorColor = Color.Transparent,
                        unfocusedIndicatorColor = Color.Transparent,
                    ),
                    modifier = Modifier.fillMaxWidth(),
                )
                Text(stringResource(R.string.deck_folder_icon), style = Expressive.title(13.sp), color = cs.onSurfaceVariant)
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    FolderSymbols.forEach { sym ->
                        val selected = sym == icon
                        Box(
                            Modifier
                                .size(44.dp)
                                .clip(RoundedCornerShape(if (selected) 14.dp else 22.dp))
                                .background(if (selected) cs.primaryContainer else Layer.field)
                                .clickable {
                                    haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                                    icon = sym
                                },
                            contentAlignment = Alignment.Center,
                        ) {
                            Icon(
                                symbolPainter(sym, fallback = R.drawable.rounded_folder_open),
                                contentDescription = sym,
                                tint = if (selected) cs.onPrimaryContainer else cs.onSurface,
                                modifier = Modifier.size(24.dp),
                            )
                        }
                    }
                }
                Text(stringResource(R.string.deck_folder_apps), style = Expressive.title(13.sp), color = cs.onSurfaceVariant)
                Text(stringResource(R.string.deck_folder_apps_hint), style = MaterialTheme.typography.bodySmall, color = cs.onSurfaceVariant)
                FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(8.dp),
                    verticalArrangement = Arrangement.spacedBy(8.dp),
                ) {
                    choices.forEach { cls ->
                        val on = match.any { it.equals(cls, ignoreCase = true) }
                        Box(
                            Modifier
                                .clip(RoundedCornerShape(if (on) 12.dp else 20.dp))
                                .background(if (on) cs.primaryContainer else Layer.field)
                                .clickable {
                                    haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                                    match = if (on) match.filterNot { it.equals(cls, ignoreCase = true) } else match + cls
                                }
                                .padding(horizontal = 14.dp, vertical = 8.dp),
                        ) {
                            Text(cls, style = MaterialTheme.typography.labelLarge, color = if (on) cs.onPrimaryContainer else cs.onSurface)
                        }
                    }
                }
                TextField(
                    value = typed,
                    onValueChange = { typed = it },
                    placeholder = { Text(stringResource(R.string.deck_folder_app_other)) },
                    singleLine = true,
                    shape = RoundedCornerShape(20.dp),
                    colors = TextFieldDefaults.colors(
                        focusedContainerColor = Layer.field,
                        unfocusedContainerColor = Layer.field,
                        focusedIndicatorColor = Color.Transparent,
                        unfocusedIndicatorColor = Color.Transparent,
                    ),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Done),
                    keyboardActions = KeyboardActions(onDone = {
                        val c = typed.trim()
                        if (c.isNotEmpty() && match.none { it.equals(c, ignoreCase = true) }) match = match + c
                        typed = ""
                    }),
                    modifier = Modifier.fillMaxWidth(),
                )
            }
        },
        confirmButton = {
            TextButton(
                onClick = {
                    haptics.performHapticFeedback(HapticFeedbackType.VirtualKey)
                    onConfirm(name, icon, match)
                },
                enabled = name.isNotBlank(),
            ) {
                Text(stringResource(if (initial == null) R.string.deck_folder_create else R.string.deck_folder_save))
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) }
        },
    )
}

@Composable
private fun DeleteFolderDialog(
    folder: DeckKey,
    onMoveOut: () -> Unit,
    onDeleteAll: () -> Unit,
    onDismiss: () -> Unit,
) {
    val cs = MaterialTheme.colorScheme
    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text(stringResource(R.string.deck_folder_delete), style = Expressive.wide(20.sp)) },
        text = {
            if (folder.keys.isNotEmpty()) {
                Text(stringResource(R.string.deck_folder_delete_body, folder.keys.size, folder.label))
            } else {
                Text(stringResource(R.string.deck_folder_delete_empty, folder.label))
            }
        },
        confirmButton = {
            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                if (folder.keys.isNotEmpty()) {
                    TextButton(onClick = onMoveOut) {
                        Text(stringResource(R.string.deck_folder_move_out))
                    }
                }
                TextButton(onClick = onDeleteAll) {
                    Text(
                        stringResource(if (folder.keys.isNotEmpty()) R.string.deck_folder_delete_all else R.string.deck_folder_delete),
                        color = cs.error,
                    )
                }
            }
        },
        dismissButton = {
            TextButton(onClick = onDismiss) { Text(stringResource(R.string.cancel)) }
        },
    )
}

/** Everything the deck can hold, grouped and searchable; what is already on it is left out. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun DeckPicker(
    catalog: List<DeckAction>,
    onDeck: Set<String>,
    allowFolders: Boolean,
    onPick: (DeckKey) -> Unit,
    onNewFolder: () -> Unit,
    onDismiss: () -> Unit,
) {
    val cs = MaterialTheme.colorScheme
    val modes by LinkHub.modes.collectAsStateWithLifecycle()
    val presets by LinkHub.presets.collectAsStateWithLifecycle()
    val apps by LinkHub.apps.collectAsStateWithLifecycle()
    LaunchedEffect(Unit) { LinkHub.requestApps() }
    var query by remember { mutableStateOf("") }
    val q = query.trim().lowercase()
    val match = { name: String -> q.isEmpty() || name.lowercase().contains(q) }
    val pick = { k: DeckKey ->
        onPick(k)
        onDismiss()
    }
    val workspaceLabel = stringResource(R.string.remote_workspaces)
    val newFolderLabel = stringResource(R.string.deck_new_folder)

    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = cs.surfaceContainerHigh) {
        TextField(
            value = query,
            onValueChange = { query = it },
            placeholder = { Text(stringResource(R.string.deck_search)) },
            leadingIcon = { Icon(painterResource(R.drawable.rounded_search), null) },
            singleLine = true,
            shape = RoundedCornerShape(28.dp),
            colors = TextFieldDefaults.colors(
                focusedContainerColor = Layer.field,
                unfocusedContainerColor = Layer.field,
                focusedIndicatorColor = Color.Transparent,
                unfocusedIndicatorColor = Color.Transparent,
            ),
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
        )
        LazyColumn(
            contentPadding = PaddingValues(16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
        ) {
            if (allowFolders && match(newFolderLabel)) {
                item(key = "new-folder") {
                    CardGroup {
                        ToolRow(
                            title = newFolderLabel,
                            icon = R.drawable.rounded_folder_open,
                            tint = Tint.PRIMARY,
                            onClick = onNewFolder,
                        )
                    }
                }
            }
            val groups = listOf(
                "shell" to R.string.deck_group_shell,
                "capture" to R.string.deck_group_capture,
                "media" to R.string.deck_group_media,
                "windows" to R.string.deck_group_windows,
                "look" to R.string.deck_group_look,
                "discord" to R.string.deck_group_discord,
                "custom" to R.string.deck_group_custom,
            )
            for ((group, title) in groups) {
                val list = catalog.filter { it.group == group && "action:${it.id}" !in onDeck && match(it.name) }
                if (list.isEmpty()) continue
                item(key = "h-$group") { GroupHeader(stringResource(title)) }
                item(key = "g-$group") {
                    CardGroup {
                        list.forEach { a ->
                            ToolRow(
                                title = a.name,
                                painter = symbolPainter(a.icon),
                                tint = if (a.toggle) Tint.PRIMARY else Tint.SECONDARY,
                                onClick = { pick(DeckKey("action", a.id, a.name, a.icon)) },
                            )
                        }
                    }
                }
            }
            modes?.list?.filter { "mode:${it.id}" !in onDeck && match(it.name) }?.takeIf { it.isNotEmpty() }?.let { list ->
                item(key = "h-modes") { GroupHeader(stringResource(R.string.remote_modes)) }
                item(key = "g-modes") {
                    CardGroup {
                        list.forEach { m ->
                            ToolRow(
                                title = m.name,
                                painter = symbolPainter(m.icon, fallback = R.drawable.rounded_tune),
                                tint = Tint.TERTIARY,
                                onClick = { pick(DeckKey("mode", m.id, m.name, m.icon)) },
                            )
                        }
                    }
                }
            }
            presets?.list?.filter { "preset:$it" !in onDeck && match(it) }?.takeIf { it.isNotEmpty() }?.let { list ->
                item(key = "h-presets") { GroupHeader(stringResource(R.string.remote_presets)) }
                item(key = "g-presets") {
                    CardGroup {
                        list.forEach { name ->
                            ToolRow(
                                title = name,
                                icon = R.drawable.rounded_palette,
                                tint = Tint.TERTIARY,
                                onClick = { pick(DeckKey("preset", name, name, "palette")) },
                            )
                        }
                    }
                }
            }
            (1..10).filter { "workspace:$it" !in onDeck && match("$workspaceLabel $it") }.takeIf { it.isNotEmpty() }?.let { list ->
                item(key = "h-ws") { GroupHeader(workspaceLabel) }
                item(key = "g-ws") {
                    CardGroup {
                        list.forEach { n ->
                            ToolRow(
                                title = "$workspaceLabel $n",
                                leading = { Monogram(n.toString(), Tint.SECONDARY) },
                                onClick = { pick(DeckKey("workspace", n.toString(), n.toString(), "grid_view")) },
                            )
                        }
                    }
                }
            }
            apps?.filter { "app:${it.id}" !in onDeck && match(it.name) }?.takeIf { it.isNotEmpty() }?.let { list ->
                item(key = "h-apps") { GroupHeader(stringResource(R.string.deck_group_apps)) }
                item(key = "g-apps") {
                    CardGroup {
                        list.forEach { app ->
                            ToolRow(
                                title = app.name,
                                leading = {
                                    val bmp = appIconBitmap(app.icon)
                                    if (bmp != null) {
                                        Image(
                                            bitmap = bmp,
                                            contentDescription = null,
                                            contentScale = ContentScale.Fit,
                                            modifier = Modifier.size(40.dp),
                                        )
                                    } else {
                                        Monogram(app.name.take(1).uppercase(), Tint.PRIMARY)
                                    }
                                },
                                onClick = { pick(DeckKey("app", app.id, app.name, app.icon.ifEmpty { "apps" })) },
                            )
                        }
                    }
                }
            }
        }
    }
}

/** A letter or number in the row badge, where an icon would go. */
@Composable
private fun Monogram(text: String, tint: Tint) {
    val cs = MaterialTheme.colorScheme
    val (bg, fg) = when (tint) {
        Tint.PRIMARY -> cs.primaryContainer to cs.onPrimaryContainer
        Tint.TERTIARY -> cs.tertiaryContainer to cs.onTertiaryContainer
        Tint.ERROR -> cs.errorContainer to cs.onErrorContainer
        Tint.SECONDARY -> cs.secondaryContainer to cs.onSecondaryContainer
    }
    Box(Modifier.size(40.dp).clip(CircleShape).background(bg), contentAlignment = Alignment.Center) {
        Text(text, style = MaterialTheme.typography.titleMedium, color = fg)
    }
}

/** Debug-only sample deck spanning 2 pages with mixed 2x2, 2x1, 1x2, and 1x1 tiles for visual QA. */
private fun buildDemoDeckKeys(): List<DeckKey> = listOf(
    DeckKey("action", "g:mediaPlayPause", "Play / Pause", "music_note", colSpan = 2, rowSpan = 2),
    DeckKey("action", "g:micMute", "Mute Mic", "mic_off", colSpan = 2, rowSpan = 1),
    DeckKey("action", "g:regionRecord", "Record", "videocam", colSpan = 1, rowSpan = 2),
    DeckKey("action", "g:audioMute", "Mute Audio", "volume_off"),
    DeckKey("folder", "gaming", "Gaming", "sports_esports", keys = listOf(
        DeckKey("action", "g:overview", "Overview", "dashboard"),
        DeckKey("action", "g:lock", "Lock", "lock"),
    )),
    // Page 2
    DeckKey("mode", "focus", "Focus Mode", "tune", colSpan = 2, rowSpan = 1),
    DeckKey("workspace", "1", "1", "grid_view"),
    DeckKey("workspace", "2", "2", "grid_view"),
    DeckKey("action", "g:regionScreenshot", "Screenshot", "photo_library"),
    DeckKey("preset", "Catppuccin", "Catppuccin", "palette", colSpan = 2, rowSpan = 1),
    DeckKey("action", "g:toggleLightDark", "Dark Theme", "brightness_empty"),
    DeckKey("action", "g:lock", "Lock PC", "lock", colSpan = 2, rowSpan = 1),
)
