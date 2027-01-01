package dev.ii.tools.ui

import androidx.compose.foundation.lazy.LazyItemScope
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import org.junit.Assert.assertEquals
import org.junit.Test

class CardGroupItemsTest {
    private val density = Density(1f)
    private val size = Size(200f, 80f)

    private fun corners(shape: RoundedCornerShape): List<Float> = listOf(
        shape.topStart.toPx(size, density),
        shape.topEnd.toPx(size, density),
        shape.bottomEnd.toPx(size, density),
        shape.bottomStart.toPx(size, density),
    )

    private class RecordingLazyListScope : LazyListScope {
        val itemCountCalls = mutableListOf<Int>()
        val keys = mutableListOf<Any?>()

        override fun item(
            key: Any?,
            contentType: Any?,
            content: @Composable LazyItemScope.() -> Unit,
        ) {
            itemCountCalls += 1
            keys += key
        }

        override fun items(
            count: Int,
            key: ((index: Int) -> Any)?,
            contentType: (index: Int) -> Any?,
            itemContent: @Composable LazyItemScope.(index: Int) -> Unit,
        ) {
            itemCountCalls += count
            for (i in 0 until count) {
                keys += key?.invoke(i)
            }
        }
    }

    @Test
    fun `single item has outer 24dp radius on all corners`() {
        assertEquals(listOf(24f, 24f, 24f, 24f), corners(cardGroupItemShape(index = 0, count = 1)))
    }

    @Test
    fun `first middle and last items match CardGroup outer 24dp and inner 6dp radii`() {
        assertEquals(listOf(24f, 24f, 6f, 6f), corners(cardGroupItemShape(index = 0, count = 4)))
        assertEquals(listOf(6f, 6f, 6f, 6f), corners(cardGroupItemShape(index = 1, count = 4)))
        assertEquals(listOf(6f, 6f, 6f, 6f), corners(cardGroupItemShape(index = 2, count = 4)))
        assertEquals(listOf(6f, 6f, 24f, 24f), corners(cardGroupItemShape(index = 3, count = 4)))
    }

    @Test
    fun `spacing uses 3dp seams inside group and 12dp after preceding sections`() {
        assertEquals(0.dp, cardGroupItemTopSpacing(index = 0, hasPrecedingItems = false))
        assertEquals(12.dp, cardGroupItemTopSpacing(index = 0, hasPrecedingItems = true))
        assertEquals(3.dp, cardGroupItemTopSpacing(index = 1, hasPrecedingItems = false))
        assertEquals(3.dp, cardGroupItemTopSpacing(index = 1, hasPrecedingItems = true))
        assertEquals(3.dp, cardGroupItemTopSpacing(index = 199, hasPrecedingItems = true))
    }

    @Test
    fun `cardGroupItems emits 200 individually keyed lazy items instead of one unvirtualized item`() {
        val delegate = RecordingLazyListScope()
        val scope = ToolListScope(delegate)
        val packages = (0 until 200).map { "com.example.app$it" }

        scope.item(key = "header") {}
        scope.cardGroupItems(items = packages, key = { it }) { _, _ -> }
        scope.item(key = "footer") {}

        assertEquals(listOf(1, 200, 1), delegate.itemCountCalls)
        assertEquals(202, delegate.keys.size)
        assertEquals("header", delegate.keys.first())
        assertEquals("com.example.app0", delegate.keys[1])
        assertEquals("com.example.app199", delegate.keys[200])
        assertEquals("footer", delegate.keys.last())
    }

    @Test
    fun `empty cardGroupItems emits no items`() {
        val delegate = RecordingLazyListScope()
        val scope = ToolListScope(delegate)

        scope.cardGroupItems(items = emptyList<String>(), key = { it }) { _, _ -> }

        assertEquals(emptyList<Int>(), delegate.itemCountCalls)
        assertEquals(emptyList<Any?>(), delegate.keys)
    }
}
