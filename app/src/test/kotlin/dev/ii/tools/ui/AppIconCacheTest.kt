package dev.ii.tools.ui

import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.ImageBitmapConfig
import androidx.compose.ui.graphics.colorspace.ColorSpace
import androidx.compose.ui.graphics.colorspace.ColorSpaces
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.runBlocking
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Before
import org.junit.Test
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

class AppIconCacheTest {
    private class FakeImageBitmap(val id: String) : ImageBitmap {
        override val width: Int = 128
        override val height: Int = 128
        override val config: ImageBitmapConfig = ImageBitmapConfig.Argb8888
        override val colorSpace: ColorSpace = ColorSpaces.Srgb
        override val hasAlpha: Boolean = true
        override fun readPixels(
            buffer: IntArray,
            startX: Int,
            startY: Int,
            width: Int,
            height: Int,
            bufferOffset: Int,
            stride: Int,
        ) = Unit
        override fun prepareToDraw() = Unit
    }

    @Before
    fun setUp() {
        AppIconCache.clear()
    }

    @After
    fun tearDown() {
        AppIconCache.clear()
    }

    @Test
    fun `cache miss decodes on IO dispatcher and subsequent lookups hit cache without re-decoding`() = runBlocking {
        val callerThread = Thread.currentThread().name
        val decodeThread = AtomicReference<String>()
        val decodeCalls = AtomicInteger(0)
        val expected = FakeImageBitmap("com.example.chat")

        assertNull(AppIconCache.get("com.example.chat"))

        val first = AppIconCache.load("com.example.chat", Dispatchers.IO) {
            decodeThread.set(Thread.currentThread().name)
            decodeCalls.incrementAndGet()
            expected
        }

        assertSame(expected, first)
        assertNotEquals("Icon decode must run off the caller thread", callerThread, decodeThread.get())
        assertEquals(1, decodeCalls.get())

        // Synchronous cache hit (used by AppIcon on recomposition / navigation / filtering).
        assertSame(expected, AppIconCache.get("com.example.chat"))

        // Subsequent async load also hits cache without repeating decode work.
        val second = AppIconCache.load("com.example.chat", Dispatchers.IO) {
            decodeCalls.incrementAndGet()
            FakeImageBitmap("should-not-be-created")
        }
        assertSame(expected, second)
        assertEquals(1, decodeCalls.get())
    }

    @Test
    fun `failed or missing package lookups fall back to null safely without crashing`() = runBlocking {
        val result = AppIconCache.load("com.example.uninstalled", Dispatchers.IO) {
            throw IllegalStateException("Package not found")
        }
        assertNull(result)
        assertNull(AppIconCache.get("com.example.uninstalled"))
    }

    @Test
    fun `empty package name returns null without invoking decoder`() = runBlocking {
        val calls = AtomicInteger(0)
        val result = AppIconCache.load("", Dispatchers.IO) {
            calls.incrementAndGet()
            FakeImageBitmap("empty")
        }
        assertNull(result)
        assertNull(AppIconCache.get(""))
        assertEquals(0, calls.get())
    }

    @Test
    fun `cache is bounded by MAX_ENTRIES and evicts least recently used icons`() = runBlocking {
        val total = AppIconCache.MAX_ENTRIES + 25
        for (i in 0 until total) {
            val pkg = "com.example.app$i"
            AppIconCache.load(pkg, Dispatchers.Unconfined) { FakeImageBitmap(pkg) }
        }

        // Oldest entries beyond MAX_ENTRIES were evicted.
        assertNull(AppIconCache.get("com.example.app0"))
        assertNull(AppIconCache.get("com.example.app24"))
        // Most recent MAX_ENTRIES entries remain cached.
        assertEquals("com.example.app25", (AppIconCache.get("com.example.app25") as FakeImageBitmap).id)
        assertEquals("com.example.app${total - 1}", (AppIconCache.get("com.example.app${total - 1}") as FakeImageBitmap).id)
    }
}
