package dev.ii.tools.deck

/**
 * A single tile placed onto a deck page's 2D grid.
 * [col], [row] are 0-based grid coordinates; [colSpan], [rowSpan] are the effective
 * cell dimensions after clamping to the page's grid bounds.
 */
data class PlacedDeckItem<T>(
    val item: T,
    val index: Int,
    val col: Int,
    val row: Int,
    val colSpan: Int,
    val rowSpan: Int,
)

/** One horizontal page of packed deck tiles. */
data class DeckPageLayout<T>(
    val pageIndex: Int,
    val items: List<PlacedDeckItem<T>>,
)

/** Chosen grid dimensions for a given viewport size in dp. */
data class DeckGridSpec(
    val cols: Int,
    val rows: Int,
)

/**
 * Computes a Stream Deck grid that fills the available space cleanly in both landscape
 * and portrait. Landscape favors wide, tactile console rows (typically 5x2, 6x2, or 6x3
 * on phones/tablets) so tiles feel substantial and quick to recognize at a glance.
 */
fun computeDeckGridSpec(widthDp: Float, heightDp: Float): DeckGridSpec {
    val landscape = widthDp >= heightDp
    return if (landscape) {
        val cols = when {
            widthDp >= 960f -> 6
            widthDp >= 640f -> 5
            widthDp >= 480f -> 4
            else -> 3
        }
        val rows = when {
            heightDp >= 520f -> 4
            heightDp >= 340f -> 3
            else -> 2
        }
        DeckGridSpec(cols = cols, rows = rows)
    } else {
        val cols = when {
            widthDp >= 600f -> 4
            else -> 3
        }
        val rows = when {
            heightDp >= 720f -> 5
            heightDp >= 540f -> 4
            else -> 3
        }
        DeckGridSpec(cols = cols, rows = rows)
    }
}

/**
 * Cycles a key's tile size through the four expressive footprints:
 * 1x1 (Standard) -> 2x1 (Wide) -> 1x2 (Tall) -> 2x2 (Hero) -> 1x1.
 */
fun nextDeckSpan(colSpan: Int, rowSpan: Int): Pair<Int, Int> = when (colSpan.coerceIn(1, 2) to rowSpan.coerceIn(1, 2)) {
    1 to 1 -> 2 to 1
    2 to 1 -> 1 to 2
    1 to 2 -> 2 to 2
    else -> 1 to 1
}

/**
 * Packs [items] into horizontal pages of [cols] x [rows] cells, respecting each item's
 * requested `(colSpan, rowSpan)` (clamped to grid bounds). When a tile does not fit
 * anywhere on the current page, a new page begins so no tile is ever clipped or dropped.
 */
fun <T> packDeckPages(
    items: List<T>,
    cols: Int,
    rows: Int,
    spanOf: (T) -> Pair<Int, Int>,
): List<DeckPageLayout<T>> {
    val safeCols = cols.coerceAtLeast(1)
    val safeRows = rows.coerceAtLeast(1)
    if (items.isEmpty()) return listOf(DeckPageLayout(0, emptyList()))

    val pages = mutableListOf<DeckPageLayout<T>>()
    var occupied = BooleanArray(safeCols * safeRows)
    var current = mutableListOf<PlacedDeckItem<T>>()

    fun findSpot(w: Int, h: Int): Pair<Int, Int>? {
        for (r in 0..(safeRows - h)) {
            for (c in 0..(safeCols - w)) {
                var free = true
                outer@ for (dr in 0 until h) {
                    for (dc in 0 until w) {
                        if (occupied[(r + dr) * safeCols + (c + dc)]) {
                            free = false
                            break@outer
                        }
                    }
                }
                if (free) return c to r
            }
        }
        return null
    }

    fun mark(c: Int, r: Int, w: Int, h: Int) {
        for (dr in 0 until h) {
            for (dc in 0 until w) {
                occupied[(r + dr) * safeCols + (c + dc)] = true
            }
        }
    }

    items.forEachIndexed { idx, item ->
        val (reqW, reqH) = spanOf(item)
        val w = reqW.coerceIn(1, safeCols)
        val h = reqH.coerceIn(1, safeRows)
        var spot = findSpot(w, h)
        if (spot == null && current.isNotEmpty()) {
            pages += DeckPageLayout(pages.size, current)
            occupied = BooleanArray(safeCols * safeRows)
            current = mutableListOf()
            spot = findSpot(w, h)
        }
        val (col, row) = spot ?: (0 to 0)
        mark(col, row, w, h)
        current += PlacedDeckItem(item, idx, col, row, w, h)
    }

    if (current.isNotEmpty() || pages.isEmpty()) {
        pages += DeckPageLayout(pages.size, current)
    }
    return pages
}
