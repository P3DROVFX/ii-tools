package dev.ii.tools.deck

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class DeckLayoutTest {

    private data class Stub(val id: String, val w: Int = 1, val h: Int = 1)

    @Test
    fun packsUniformTilesAcrossPages() {
        val items = (1..13).map { Stub("k$it") }
        val pages = packDeckPages(items, cols = 5, rows = 2) { it.w to it.h }
        assertEquals(2, pages.size)
        assertEquals(10, pages[0].items.size)
        assertEquals(3, pages[1].items.size)
        assertEquals(0, pages[0].items[0].col)
        assertEquals(0, pages[0].items[0].row)
        assertEquals(4, pages[0].items[9].col)
        assertEquals(1, pages[0].items[9].row)
        assertEquals(0, pages[1].items[0].col)
        assertEquals(0, pages[1].items[0].row)
    }

    @Test
    fun packsMixedSpansWithoutOverlap() {
        val items = listOf(
            Stub("hero", 2, 2),
            Stub("wide", 2, 1),
            Stub("tall", 1, 2),
            Stub("a", 1, 1),
            Stub("b", 1, 1),
            Stub("overflow", 2, 1),
        )
        val pages = packDeckPages(items, cols = 5, rows = 2) { it.w to it.h }
        assertEquals(2, pages.size)
        assertEquals(5, pages[0].items.size)
        assertEquals(1, pages[1].items.size)

        // Verify zero cell overlap on page 0.
        val seen = mutableSetOf<Pair<Int, Int>>()
        pages[0].items.forEach { p ->
            for (r in p.row until p.row + p.rowSpan) {
                for (c in p.col until p.col + p.colSpan) {
                    assertTrue("Overlap at ($c,$r)", seen.add(c to r))
                }
            }
        }
        // All 10 cells of the 5x2 grid are filled.
        assertEquals(10, seen.size)
    }

    @Test
    fun clampsSpansExceedingGrid() {
        val items = listOf(Stub("huge", 4, 4))
        val pages = packDeckPages(items, cols = 3, rows = 2) { it.w to it.h }
        assertEquals(1, pages.size)
        assertEquals(3, pages[0].items[0].colSpan)
        assertEquals(2, pages[0].items[0].rowSpan)
    }

    @Test
    fun cyclesSpansInExpectedOrder() {
        assertEquals(2 to 1, nextDeckSpan(1, 1))
        assertEquals(1 to 2, nextDeckSpan(2, 1))
        assertEquals(2 to 2, nextDeckSpan(1, 2))
        assertEquals(1 to 1, nextDeckSpan(2, 2))
    }

    @Test
    fun landscapeSpecFavorsWideConsoleGrid() {
        val phoneLand = computeDeckGridSpec(widthDp = 820f, heightDp = 310f)
        assertEquals(5, phoneLand.cols)
        assertEquals(2, phoneLand.rows)

        val tallLand = computeDeckGridSpec(widthDp = 820f, heightDp = 360f)
        assertEquals(5, tallLand.cols)
        assertEquals(3, tallLand.rows)

        val portrait = computeDeckGridSpec(widthDp = 390f, heightDp = 740f)
        assertEquals(3, portrait.cols)
        assertEquals(5, portrait.rows)
    }
}
