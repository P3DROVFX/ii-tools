package dev.ii.tools.link

import android.Manifest
import android.app.WallpaperManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.PackageManager
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import android.os.Environment
import android.system.Os
import androidx.core.content.ContextCompat
import androidx.core.graphics.drawable.toBitmap
import androidx.core.graphics.scale
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.io.FileDescriptor
import java.security.MessageDigest

/**
 * This phone's wallpaper for the PC's drawing of the phone (PROTOCOL.md, "Phone wallpaper").
 * Off by default: it is a personal picture, and only a paired PC that asks gets it.
 *
 * A PC is told the home and lock images by their md5 and asks for the ones it lacks. They are
 * small JPEGs made once per wallpaper and kept, so a reconnect makes and sends nothing again.
 * Nothing runs until a PC asks; from then on it only listens for the wallpaper changing.
 */
object PhoneWall {
    private const val PREFS = "phonewall"
    private const val ENABLED = "enabled"
    /** The PC never draws the phone's screen taller than this. */
    private const val MAX_HEIGHT = 1440
    private const val QUALITY = 85
    /** Home and lock set together are two broadcasts: one look after the last. */
    private const val SETTLE_MS = 1_500L

    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    /** Held while the kept images are read or replaced. */
    private val images = Mutex()
    private var receiver: BroadcastReceiver? = null
    private var settling: Job? = null
    /** What the last change told every PC, not to repeat it. Cleared when one asks: the next is told to all. */
    @Volatile private var told = ""

    fun isEnabled(c: Context) = prefs(c).getBoolean(ENABLED, false)

    fun setEnabled(c: Context, on: Boolean) {
        val app = c.applicationContext
        prefs(app).edit().putBoolean(ENABLED, on).apply()
        if (!on) {
            unwatch(app)
            scope.launch { images.withLock { if (!isEnabled(app)) dir(app).deleteRecursively() } }
        }
        // A PC asks a phone that starts sharing, and deletes its images once it stops.
        LinkHub.announceCaps()
    }

    fun caps(c: Context): List<String> = if (isEnabled(c)) listOf("phoneWall") else emptyList()

    /** Up to Android 12 the storage permission reads the wallpaper; since 13 only "All files access". */
    fun canRead(c: Context): Boolean =
        (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R && Environment.isExternalStorageManager()) ||
            (!needsAllFiles() && c.checkSelfPermission(Manifest.permission.READ_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED)

    fun needsAllFiles(): Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU

    fun onPermissionChanged(c: Context) {
        val app = c.applicationContext
        scope.launch {
            images.withLock { if (!canRead(app)) dir(app).deleteRecursively() }
            tellAll(app)
        }
    }

    // ── What the PC asks ──────────────────────────────────────────────────

    /** `{"t":"get","what":"phoneWall"}` from [pc]: which images are in use. */
    fun onAsked(c: Context, pc: String) {
        if (!isEnabled(c)) return
        watch(c)
        scope.launch {
            told = ""
            LinkHub.sendRawToPc(pc, look(c))
        }
    }

    /** `{"t":"get","what":"phoneWallImage"}` from [pc]: the images it lacks, only those in use. */
    fun onImagesAsked(c: Context, pc: String, keys: List<String>) {
        if (!isEnabled(c)) return
        scope.launch {
            val kept = images.withLock {
                if (!isEnabled(c) || !canRead(c)) {
                    dir(c).deleteRecursively()
                    return@launch
                }
                dir(c).listFiles().orEmpty().associateBy { it.nameWithoutExtension }
            }
            fun allowed() = isEnabled(c) && canRead(c) && LinkHub.onlinePcs().any { it.fingerprint == pc }
            for (file in keys.distinct().mapNotNull(kept::get)) {
                if (!allowed()) return@launch
                // The upload can wait behind another file while access is revoked.
                LinkHub.upload(file.name, file.length(), { if (allowed()) file.inputStream() else null },
                    "phoneWall", "", waitForLink = false, toPc = pc) { }
            }
        }
    }

    // ── Changes ───────────────────────────────────────────────────────────

    /**
     * Deprecated for drawing the wallpaper, still sent on every change of either screen. The
     * colours listener is not: an image with the same colours changes nothing for it.
     */
    @Suppress("DEPRECATION")
    @Synchronized
    private fun watch(c: Context) {
        if (receiver != null) return
        val r = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                settling?.cancel()
                settling = scope.launch {
                    delay(SETTLE_MS)
                    tellAll(c)
                }
            }
        }
        ContextCompat.registerReceiver(c, r, IntentFilter(Intent.ACTION_WALLPAPER_CHANGED), ContextCompat.RECEIVER_NOT_EXPORTED)
        receiver = r
    }

    @Synchronized
    private fun unwatch(c: Context) {
        settling?.cancel()
        receiver?.let { r -> runCatching { c.unregisterReceiver(r) } }
        receiver = null
    }

    /** With no PC to tell it stops watching: the next one to connect asks. */
    private suspend fun tellAll(c: Context) {
        if (!isEnabled(c)) return
        val pcs = LinkHub.onlinePcs("phoneWall")
        if (pcs.isEmpty()) return unwatch(c)
        val now = look(c)
        if (now == told) return
        told = now
        pcs.forEach { LinkHub.sendRawToPc(it.fingerprint, now) }
    }

    // ── The images ────────────────────────────────────────────────────────

    /** The `phoneWall` message for the wallpapers in use, making the images not kept yet. */
    private suspend fun look(c: Context): String = images.withLock {
        var home = ""
        var lock = ""
        var why = ""
        try {
            if (!isEnabled(c) || !canRead(c)) throw SecurityException("no wallpaper access")
            val wm = WallpaperManager.getInstance(c)
            // The file of a live wallpaper's screen is an older image, or the factory one.
            if (isLive(wm, WallpaperManager.FLAG_SYSTEM)) why = "live" else home = image(c, wm, WallpaperManager.FLAG_SYSTEM)
            if (!isLive(wm, WallpaperManager.FLAG_LOCK)) lock = image(c, wm, WallpaperManager.FLAG_LOCK)
            if (lock == home) lock = ""
            dir(c).listFiles()?.filter { it.nameWithoutExtension != home && it.nameWithoutExtension != lock }?.forEach { it.delete() }
        } catch (e: Exception) {
            android.util.Log.w("IiLink", "phone wallpaper: $e")
            if (e is SecurityException) dir(c).deleteRecursively()
            home = ""
            lock = ""
            why = if (e is SecurityException) "permission" else ""
        }
        JSONObject().put("t", "phoneWall").put("home", home).put("lock", lock).put("why", why).toString()
    }

    /** Before Android 14 a live wallpaper covers both screens, or the lock screen has its own image. */
    private fun isLive(wm: WallpaperManager, which: Int): Boolean =
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.UPSIDE_DOWN_CAKE) wm.getWallpaperInfo(which) != null
        else which == WallpaperManager.FLAG_SYSTEM && wm.wallpaperInfo != null

    /** The key of the image on that screen, "" when the lock screen has none of its own. */
    private fun image(c: Context, wm: WallpaperManager, which: Int): String {
        val file = wm.getWallpaperFile(which)
        if (file == null) {
            // Never set: the factory wallpaper, which has no file.
            if (which == WallpaperManager.FLAG_LOCK) return ""
            return kept(c, which, "factory ${Build.FINGERPRINT}") {
                wm.drawable?.let { d ->
                    val shrink = shrink(d.intrinsicHeight)
                    d.toBitmap((d.intrinsicWidth * shrink).toInt().coerceAtLeast(1), (d.intrinsicHeight * shrink).toInt().coerceAtLeast(1))
                }.also { wm.forgetLoadedWallpaper() }
            }
        }
        return file.use {
            val stat = Os.fstat(it.fileDescriptor)
            kept(c, which, "${wm.getWallpaperId(which)} ${stat.st_size} ${stat.st_mtime}") { decode(it.fileDescriptor) }
        }
    }

    /** The key of the JPEG made for the wallpaper that [stamp] tells apart, making it on a new one. */
    private fun kept(c: Context, which: Int, stamp: String, make: () -> Bitmap?): String {
        val prefs = prefs(c)
        val known = prefs.getString("key$which", "").orEmpty()
        if (prefs.getString("stamp$which", null) == stamp && File(dir(c), "$known.jpg").length() > 0) return known
        val bytes = ByteArrayOutputStream().use { out ->
            val bitmap = make() ?: return ""
            bitmap.compress(Bitmap.CompressFormat.JPEG, QUALITY, out)
            out.toByteArray()
        }
        val key = MessageDigest.getInstance("MD5").digest(bytes).joinToString("") { "%02x".format(it) }
        File(dir(c), "$key.jpg").writeBytes(bytes)
        prefs.edit().putString("stamp$which", stamp).putString("key$which", key).apply()
        return key
    }

    /** At most [MAX_HEIGHT] tall, never decoded at much more than twice that. */
    private fun decode(fd: FileDescriptor): Bitmap? {
        val options = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        BitmapFactory.decodeFileDescriptor(fd, null, options)
        options.inJustDecodeBounds = false
        options.inSampleSize = 1
        while (options.outHeight / (options.inSampleSize * 2) >= MAX_HEIGHT) options.inSampleSize *= 2
        val bitmap = BitmapFactory.decodeFileDescriptor(fd, null, options) ?: return null
        val shrink = shrink(bitmap.height)
        return if (shrink == 1f) bitmap else bitmap.scale((bitmap.width * shrink).toInt().coerceAtLeast(1), MAX_HEIGHT)
    }

    private fun shrink(height: Int): Float = if (height > MAX_HEIGHT) MAX_HEIGHT.toFloat() / height else 1f

    private fun prefs(c: Context) = c.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun dir(c: Context) = File(c.filesDir, "phonewall").apply { mkdirs() }
}
