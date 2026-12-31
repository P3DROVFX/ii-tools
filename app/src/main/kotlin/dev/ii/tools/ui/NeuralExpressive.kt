package dev.ii.tools.ui

import android.graphics.RuntimeShader
import android.os.Build
import androidx.annotation.DrawableRes
import androidx.annotation.RequiresApi
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.FastOutSlowInEasing
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3ExpressiveApi
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ShaderBrush
import androidx.compose.ui.graphics.isSpecified
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import dev.ii.tools.ui.theme.Expressive

/*
 * Android port of the ii shell's Neural Expressive surface (modules/common/widgets/shaders/neural.frag
 * and docs/design/neural-expressive.md).
 *
 * Uses AGSL RuntimeShader on Android 13+ (API 33+) for exact signed-distance light washes,
 * staggered halftone dot-matrix fields, and touch dot-ring ripples, with a fast Compose Canvas
 * gradient fallback on older versions. Zero idle GPU loops: animations run only on interaction.
 */

/** Four resting light-arc placements rotated across neighboring tiles so a grid never looks stamped. */
private val LightPresets = arrayOf(
    floatArrayOf(0.07f, 0.14f, 0.86f, 0.94f),
    floatArrayOf(0.06f, 0.20f, 0.35f, 1.00f),
    floatArrayOf(0.56f, 0.02f, 0.93f, 0.19f),
    floatArrayOf(0.94f, 0.80f, 0.98f, 0.57f),
)

/** Theme-derived palette for a Neural Expressive surface. Never hard-coded. */
@Immutable
data class NeuralPalette(
    val surface: Color,
    val accent: Color,
    val ink: Color,
    val content: Color,
)

/** Computes the Neural Expressive card & tile palettes strictly from [MaterialTheme.colorScheme]. */
@Composable
fun neuralCardPalette(
    dark: Boolean,
    accentRole: Color = Color.Unspecified,
): NeuralPalette {
    val cs = MaterialTheme.colorScheme
    val base = if (dark) lerp(cs.surfaceContainerLowest, cs.scrim, 0.38f) else cs.surfaceContainerLowest
    val light = when {
        accentRole.isSpecified -> accentRole
        dark -> lerp(cs.inversePrimary, cs.primary, 0.72f)
        else -> cs.primary
    }
    val dots = if (dark) cs.primary else cs.primary.copy(alpha = 0.72f)
    return NeuralPalette(
        surface = base,
        accent = light,
        ink = dots,
        content = cs.onSurface,
    )
}

/**
 * Palette for a Stream Deck tile based on its state and kind:
 * - Active/toggled ON: luminous primary container with bright accent & crisp onPrimaryContainer text.
 * - Warning/locked: error container wash.
 * - Folder/profile: secondary-tinted deep surface so folders stand apart immediately.
 * - Mode/preset: tertiary-tinted light wash.
 * - Standard idle action: quiet deep surface with primary corner washes and subtle halftone dots.
 */
@Composable
fun neuralTilePalette(
    dark: Boolean,
    active: Boolean,
    warning: Boolean,
    kind: String,
): NeuralPalette {
    val cs = MaterialTheme.colorScheme
    return when {
        warning -> NeuralPalette(
            surface = cs.errorContainer,
            accent = cs.error,
            ink = cs.onErrorContainer,
            content = cs.onErrorContainer,
        )
        active -> {
            val surface = when (kind) {
                "mode", "preset" -> cs.tertiaryContainer
                else -> cs.primaryContainer
            }
            val content = when (kind) {
                "mode", "preset" -> cs.onTertiaryContainer
                else -> cs.onPrimaryContainer
            }
            val accent = when (kind) {
                "mode", "preset" -> cs.tertiary
                else -> cs.primary
            }
            NeuralPalette(
                surface = surface,
                accent = accent,
                ink = content,
                content = content,
            )
        }
        kind == "folder" -> NeuralPalette(
            surface = if (dark) lerp(cs.surfaceContainerLow, cs.secondaryContainer, 0.28f) else lerp(cs.surfaceContainerLowest, cs.secondaryContainer, 0.35f),
            accent = cs.secondary,
            ink = cs.onSecondaryContainer,
            content = cs.onSurface,
        )
        kind == "mode" || kind == "preset" -> NeuralPalette(
            surface = if (dark) lerp(cs.surfaceContainerLowest, cs.scrim, 0.28f) else cs.surfaceContainerLow,
            accent = cs.tertiary,
            ink = if (dark) cs.tertiary else cs.onTertiaryContainer,
            content = cs.onSurface,
        )
        else -> NeuralPalette(
            surface = if (dark) lerp(cs.surfaceContainerLowest, cs.scrim, 0.32f) else cs.surfaceContainerLow,
            accent = if (dark) lerp(cs.inversePrimary, cs.primary, 0.68f) else cs.primary,
            ink = if (dark) cs.primary else cs.primary.copy(alpha = 0.78f),
            content = cs.onSurface,
        )
    }
}

/**
 * Interactive press state for a Neural tile: drives the 1 -> 0 press flash and the expanding
 * halftone dot-ring ripple from the exact touch point.
 */
class NeuralPressState {
    val flash = Animatable(0f)
    val wave = Animatable(0f)
    var waveOrigin: Offset = Offset.Zero
        private set

    suspend fun trigger(at: Offset) {
        waveOrigin = at
        flash.snapTo(1f)
        wave.snapTo(0.01f)
        flash.animateTo(0f, tween(durationMillis = 340, easing = FastOutSlowInEasing))
    }

    suspend fun runWave() {
        wave.snapTo(0.01f)
        wave.animateTo(1f, tween(durationMillis = 420, easing = FastOutSlowInEasing))
        wave.snapTo(0f)
    }
}

@Composable
fun rememberNeuralPressState(): NeuralPressState = remember { NeuralPressState() }

/**
 * Draws the Neural Expressive surface behind its children.
 * [heroCard] switches between the broad banner washes (for 2x2 hero tiles & deck headers)
 * and the two-arc button treatment (for 1x1, 2x1, 1x2 tiles).
 */
@OptIn(ExperimentalMaterial3ExpressiveApi::class)
@Composable
fun NeuralSurfaceBox(
    palette: NeuralPalette,
    radius: Dp,
    modifier: Modifier = Modifier,
    heroCard: Boolean = false,
    lightIndex: Int = 0,
    emphasis: Float = 0f,
    press: NeuralPressState? = null,
    content: @Composable BoxScope.() -> Unit,
) {
    val motion = MaterialTheme.motionScheme.defaultEffectsSpec<Color>()
    val surfaceColor = animateColorAsState(palette.surface, motion, label = "nSurf").value
    val accentColor = animateColorAsState(palette.accent, motion, label = "nAcc").value
    val inkColor = animateColorAsState(palette.ink, motion, label = "nInk").value
    val preset = LightPresets[lightIndex.mod(LightPresets.size)]

    val bgModifier = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
        Modifier.neuralAgslBackground(
            radius = radius,
            heroCard = heroCard,
            surface = surfaceColor,
            accent = accentColor,
            ink = inkColor,
            lights = preset,
            emphasis = emphasis,
            press = press,
        )
    } else {
        Modifier.neuralFallbackBackground(
            radius = radius,
            heroCard = heroCard,
            surface = surfaceColor,
            accent = accentColor,
            emphasis = emphasis,
            press = press,
        )
    }

    Box(
        modifier = modifier
            .clip(RoundedCornerShape(radius))
            .then(bgModifier),
        content = content,
    )
}

@RequiresApi(Build.VERSION_CODES.TIRAMISU)
@Composable
private fun Modifier.neuralAgslBackground(
    radius: Dp,
    heroCard: Boolean,
    surface: Color,
    accent: Color,
    ink: Color,
    lights: FloatArray,
    emphasis: Float,
    press: NeuralPressState?,
): Modifier {
    val shader = remember { RuntimeShader(NEURAL_AGSL) }
    return this.drawBehind {
        val d = density.coerceAtLeast(1f)
        val wDp = (size.width / d).coerceAtLeast(1f)
        val hDp = (size.height / d).coerceAtLeast(1f)
        val flashVal = press?.flash?.value ?: 0f
        val waveVal = press?.wave?.value ?: 0f
        val waveX = if (press != null && press.waveOrigin != Offset.Zero) press.waveOrigin.x / d else wDp * 0.5f
        val waveY = if (press != null && press.waveOrigin != Offset.Zero) press.waveOrigin.y / d else hDp * 0.5f

        shader.setFloatUniform("uSize", wDp, hDp)
        shader.setFloatUniform("uDensity", d)
        shader.setFloatUniform("uRadius", radius.value)
        shader.setFloatUniform("uIsCard", if (heroCard) 1f else 0f)
        shader.setFloatUniform("uEmphasis", emphasis)
        shader.setFloatUniform("uFlash", flashVal)
        shader.setFloatUniform("uLights", lights[0], lights[1], lights[2], lights[3])
        shader.setFloatUniform("uWave", waveX, waveY, waveVal)
        shader.setFloatUniform("uSurface", surface.red, surface.green, surface.blue, surface.alpha)
        shader.setFloatUniform("uAccent", accent.red, accent.green, accent.blue, accent.alpha)
        shader.setFloatUniform("uInk", ink.red, ink.green, ink.blue, ink.alpha)

        drawRect(brush = ShaderBrush(shader))
    }
}

private fun Modifier.neuralFallbackBackground(
    radius: Dp,
    heroCard: Boolean,
    surface: Color,
    accent: Color,
    emphasis: Float,
    press: NeuralPressState?,
): Modifier = drawBehind {
    val r = radius.toPx()
    val flashVal = press?.flash?.value ?: 0f
    drawRoundRect(color = surface, cornerRadius = CornerRadius(r, r))
    val glowAlpha = (if (heroCard) 0.34f else 0.24f) + 0.16f * emphasis + 0.22f * flashVal
    drawRoundRect(
        brush = Brush.radialGradient(
            colors = listOf(accent.copy(alpha = glowAlpha.coerceIn(0f, 0.7f)), Color.Transparent),
            center = Offset(size.width * 0.88f, size.height * 0.9f),
            radius = maxOf(size.width, size.height) * 0.75f,
        ),
        cornerRadius = CornerRadius(r, r),
    )
    drawRoundRect(
        brush = Brush.radialGradient(
            colors = listOf(accent.copy(alpha = (glowAlpha * 0.65f).coerceIn(0f, 0.5f)), Color.Transparent),
            center = Offset(size.width * 0.1f, size.height * 0.12f),
            radius = maxOf(size.width, size.height) * 0.55f,
        ),
        cornerRadius = CornerRadius(r, r),
    )
}

/**
 * Small translucent status pill matching `NeuralPill.qml` (branch, PC connection, folder count).
 */
@Composable
fun NeuralPill(
    label: String,
    modifier: Modifier = Modifier,
    @DrawableRes icon: Int? = null,
    containerColor: Color = MaterialTheme.colorScheme.primary.copy(alpha = 0.16f),
    contentColor: Color = MaterialTheme.colorScheme.primary,
    height: Dp = 28.dp,
) {
    Row(
        modifier = modifier
            .height(height)
            .clip(CircleShape)
            .background(containerColor)
            .padding(horizontal = if (icon != null) 10.dp else 12.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(5.dp),
    ) {
        if (icon != null) {
            Icon(
                painter = painterResource(icon),
                contentDescription = null,
                tint = contentColor,
                modifier = Modifier.size(14.dp),
            )
        }
        Text(
            text = label,
            style = Expressive.title(12.sp),
            color = contentColor,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
        )
    }
}

/**
 * AGSL fragment shader faithfully adapted from Quickshell's `neural.frag`.
 * Operates in logical dp (`fragCoord / uDensity`) so halftone dot pitch stays visually
 * identical across phone/tablet densities.
 */
private const val NEURAL_AGSL = """
uniform float2 uSize;
uniform float uDensity;
uniform float uRadius;
uniform float uIsCard;
uniform float uEmphasis;
uniform float uFlash;
uniform float4 uLights;
uniform float3 uWave;
uniform float4 uSurface;
uniform float4 uAccent;
uniform float4 uInk;

float glow(float2 offset) {
    return exp(-dot(offset, offset));
}

float halftone(float2 p, float pitch, float amount) {
    p.x += mod(floor(p.y / pitch), 2.0) * pitch * 0.5;
    float d = length(mod(p, pitch) - 0.5 * pitch);
    float r = pitch * 0.26 * amount;
    return (1.0 - smoothstep(r - 0.55, r + 0.55, d)) * smoothstep(0.05, 0.42, amount);
}

float ripple(float2 p, float2 size, float limit, float width) {
    if (uWave.z <= 0.0 || uWave.z >= 1.0) return 0.0;
    float reach = min(length(max(uWave.xy, size - uWave.xy)), limit);
    float ring = (distance(p, uWave.xy) - uWave.z * reach) / width;
    return exp(-ring * ring) * (1.0 - uWave.z);
}

half4 main(float2 fragCoord) {
    float2 size = max(uSize, float2(1.0));
    float2 p = fragCoord / uDensity;
    float r = min(uRadius, min(size.x, size.y) * 0.5);
    float2 d = abs(p - size * 0.5) - size * 0.5 + r;
    float edge = length(max(d, 0.0)) + min(max(d.x, d.y), 0.0) - r;

    float3 col;
    if (uIsCard > 0.5) {
        // Hero card path (NeuralCard): two anchored lower pools + subtle top-left wash + halftone patches.
        float2 uv = p / size;
        float2 span = float2(min(size.x * 0.34, 180.0), min(size.y * 0.52, 130.0));
        float2 left = (p - float2(0.0, size.y)) / span;
        float2 right = (p - size) / span;
        float sweep = glow(left * float2(0.85, 1.18));
        float tip = glow((right + float2(0.10, 0.32)) * float2(0.92, 0.78));
        float wash = max(sweep, tip);
        float rim = exp(-abs(edge) / (18.0 + 24.0 * tip));
        float ring = ripple(p, size, 360.0, 28.0);

        float light = (0.50 + 0.16 * uEmphasis + 0.22 * uFlash) * wash + 0.14 * ring;
        light += 0.12 * glow((uv - float2(0.06, 0.14)) * float2(5.2, 3.0));
        light += rim * (0.22 * wash + 0.18 * uEmphasis + 0.24 * uFlash);

        col = mix(uSurface.rgb, uAccent.rgb, min(light, 0.72));
        col = mix(col, uInk.rgb, (0.12 + 0.16 * tip) * wash * rim + 0.06 * uFlash);

        float field = max(
            glow((left - float2(0.16, -0.06)) * float2(1.48, 1.54)),
            glow((right + float2(0.20, 0.26)) * float2(1.42, 1.12))
        );
        field = min(field * (0.88 + 0.20 * uEmphasis) + ring * (0.55 + 0.5 * field), 1.20);
        col = mix(col, uInk.rgb, 0.34 * halftone(p, 5.2, field));
    } else {
        // Tile/Button path (NeuralButton): two varied resting arcs + edge-hugging halftone + press ripple.
        float2 first = uLights.xy * size;
        float2 second = uLights.zw * size;
        float2 span = float2(min(size.x * 0.32, 60.0), min(size.y * 0.52, 60.0)) * (1.0 + 0.32 * uFlash + 0.18 * uEmphasis);
        float arc = max(glow((p - first) / span), glow((p - second) / span));
        float ring = ripple(p, size, 260.0, 16.0);
        float rim = exp(-abs(edge) / 14.0);
        float light = arc * (0.65 + 0.35 * rim) + 0.32 * ring;

        col = mix(uSurface.rgb, uAccent.rgb, min(0.68, (0.42 + 0.20 * uEmphasis + 0.26 * uFlash) * light));
        float dots = halftone(p, 4.0, min(arc * (0.90 + 0.24 * uEmphasis) + 0.85 * ring, 1.20));
        float edgeMask = max(smoothstep(-20.0, -4.0, edge), 0.45 * ring);
        col = mix(col, uInk.rgb, (0.36 + 0.12 * uEmphasis) * dots * edgeMask);
        col = mix(col, uInk.rgb, 0.10 * rim * (arc + uFlash) * (0.5 + 0.5 * uEmphasis));
    }

    return half4(half3(col), half(uSurface.a));
}
"""
