package dev.ii.tools.ui

import android.Manifest
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.stringResource
import androidx.lifecycle.compose.LifecycleResumeEffect
import dev.ii.tools.R
import dev.ii.tools.files.FileServer
import dev.ii.tools.link.PhoneWall

/**
 * This phone's wallpaper on the PC, as a row of a [CardGroup]: turning it on without the
 * permission to read the wallpaper asks for it. Shown in Settings and in Wallpaper, both
 * over the same preference.
 */
@Composable
fun PhoneWallRow() {
    val ctx = LocalContext.current
    var on by remember { mutableStateOf(PhoneWall.isEnabled(ctx)) }
    var readable by remember { mutableStateOf(PhoneWall.canRead(ctx)) }
    // Back from the permission's dialog or its page in the system settings.
    LifecycleResumeEffect(Unit) {
        val now = PhoneWall.canRead(ctx)
        if (now != readable) PhoneWall.onPermissionChanged(ctx)
        readable = now
        on = PhoneWall.isEnabled(ctx)
        onPauseOrDispose { }
    }
    val askStorage = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { }
    SwitchRow(
        title = stringResource(R.string.phonewall_title),
        checked = on,
        onCheckedChange = {
            on = it
            PhoneWall.setEnabled(ctx, it)
            if (it && !readable) {
                if (PhoneWall.needsAllFiles()) ctx.startActivity(FileServer.permissionIntent(ctx))
                else askStorage.launch(Manifest.permission.READ_EXTERNAL_STORAGE)
            }
        },
        icon = R.drawable.rounded_smartphone,
        summary = stringResource(
            when {
                !on || readable -> R.string.phonewall_summary
                PhoneWall.needsAllFiles() -> R.string.settings_needs_files
                else -> R.string.settings_needs_photos
            },
        ),
    )
}
