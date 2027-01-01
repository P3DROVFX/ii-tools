package dev.ii.tools.ui

import androidx.collection.LruCache
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.produceState
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.graphics.drawable.toBitmap
import kotlinx.coroutines.CoroutineDispatcher
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

/** Process-wide bounded cache for decoded Android launcher icons, shared across screens. */
internal object AppIconCache {
    internal const val MAX_ENTRIES = 200
    private val cache = LruCache<String, ImageBitmap>(MAX_ENTRIES)

    fun get(pkg: String): ImageBitmap? = if (pkg.isEmpty()) null else cache[pkg]

    suspend fun load(
        pkg: String,
        dispatcher: CoroutineDispatcher = Dispatchers.IO,
        decode: () -> ImageBitmap?,
    ): ImageBitmap? {
        if (pkg.isEmpty()) return null
        cache[pkg]?.let { return it }
        return withContext(dispatcher) {
            cache[pkg]?.let { return@withContext it }
            runCatching(decode).getOrNull()?.also { cache.put(pkg, it) }
        }
    }

    internal fun clear() {
        cache.evictAll()
    }
}

/** Another app's launcher icon, served from [AppIconCache] or decoded asynchronously on IO. */
@Composable
fun AppIcon(pkg: String, size: Dp = 40.dp) {
    val appCtx = LocalContext.current.applicationContext
    val cached = AppIconCache.get(pkg)
    // A row kept across a background trim may lose a previously cached icon.
    val loaded by produceState<Pair<String, ImageBitmap?>?>(initialValue = null, key1 = pkg, key2 = cached == null) {
        if (cached == null) {
            value = pkg to AppIconCache.load(pkg) {
                appCtx.packageManager.getApplicationIcon(pkg).toBitmap(128, 128).asImageBitmap()
            }
        }
    }
    val bitmap = cached ?: loaded?.takeIf { it.first == pkg }?.second
    val shape = RoundedCornerShape(size * 0.3f)
    if (bitmap != null) {
        Image(bitmap, contentDescription = null, modifier = Modifier.size(size).clip(shape))
    } else {
        Box(Modifier.size(size).clip(shape).background(MaterialTheme.colorScheme.surfaceVariant))
    }
}

/** A small filled pill: status ("On", "Relaying 1") or a badge ("Looks live"). */
@Composable
fun Pill(text: String, container: Color, content: Color) {
    Surface(color = container, contentColor = content, shape = RoundedCornerShape(50)) {
        Text(
            text,
            style = MaterialTheme.typography.labelMedium,
            fontWeight = FontWeight.SemiBold,
            modifier = Modifier.padding(horizontal = 10.dp, vertical = 4.dp),
        )
    }
}
