export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

export const NUDGE_STEP_MS = 100;
export const NUDGE_MIN_MS = -5_000;
export const NUDGE_MAX_MS = 5_000;

/** Clamps a local lyrics sync offset (ms) to the supported range. */
export function clampLyricsOffset(ms: number): number {
  if (!Number.isFinite(ms)) return 0;
  return Math.max(NUDGE_MIN_MS, Math.min(NUDGE_MAX_MS, Math.round(ms)));
}

/** Steps a local lyrics sync offset by `deltaMs`, clamped to [NUDGE_MIN_MS, NUDGE_MAX_MS]. */
export function stepLyricsOffset(currentMs: number, deltaMs: number): number {
  return clampLyricsOffset(currentMs + deltaMs);
}

/** Formats a signed millisecond offset ("+100", "-200", "0"). */
export function formatLyricsOffset(ms: number): string {
  const clamped = clampLyricsOffset(ms);
  return clamped > 0 ? `+${clamped}` : `${clamped}`;
}

/** Computes the effective playback position (ms) used for synced lyrics lookup. */
export function computeSyncPosition(
  positionMs: number,
  trackOffsetMs: number | undefined,
  localOffsetMs: number,
): number {
  const base = Number.isFinite(positionMs) ? positionMs : 0;
  const track = trackOffsetMs !== undefined && Number.isFinite(trackOffsetMs) ? trackOffsetMs : 0;
  const local = Number.isFinite(localOffsetMs) ? localOffsetMs : 0;
  return base + track + local;
}

/** Computes normalized [0, 1] fill progress for a karaoke word at `syncPosMs`. */
export function computeWordProgress(wordStartMs: number, wordEndMs: number, syncPosMs: number): number {
  const duration = Math.max(1, wordEndMs - wordStartMs);
  const raw = (syncPosMs - wordStartMs) / duration;
  return Math.max(0, Math.min(1, raw));
}

/** Converts 8-bit RGB channels (0..255) to HSV ([0..360), [0..1], [0..1]). */
export function rgbToHsv(r: number, g: number, b: number): [number, number, number] {
  const rn = Math.max(0, Math.min(255, r)) / 255;
  const gn = Math.max(0, Math.min(255, g)) / 255;
  const bn = Math.max(0, Math.min(255, b)) / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;

  let h = 0;
  if (delta > 0) {
    if (max === rn) {
      h = 60 * (((gn - bn) / delta) % 6);
    } else if (max === gn) {
      h = 60 * ((bn - rn) / delta + 2);
    } else {
      h = 60 * ((rn - gn) / delta + 4);
    }
    if (h < 0) h += 360;
  }

  const s = max === 0 ? 0 : delta / max;
  return [h, s, max];
}

/** Converts HSV ([0..360), [0..1], [0..1]) back to 8-bit RGB channels. */
export function hsvToRgb(h: number, s: number, v: number): RgbColor {
  const hn = ((h % 360) + 360) % 360;
  const sn = Math.max(0, Math.min(1, s));
  const vn = Math.max(0, Math.min(1, v));

  const c = vn * sn;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = vn - c;

  let rn = 0;
  let gn = 0;
  let bn = 0;
  if (hn < 60) {
    rn = c;
    gn = x;
  } else if (hn < 120) {
    rn = x;
    gn = c;
  } else if (hn < 180) {
    gn = c;
    bn = x;
  } else if (hn < 240) {
    gn = x;
    bn = c;
  } else if (hn < 300) {
    rn = x;
    bn = c;
  } else {
    rn = c;
    bn = x;
  }

  return {
    r: Math.round((rn + m) * 255),
    g: Math.round((gn + m) * 255),
    b: Math.round((bn + m) * 255),
  };
}

/**
 * Samples a vibrant, legible accent colour from an RGBA pixel buffer (e.g. a small canvas).
 * Returns null when the image has no opaque pixels so callers can fall back to theme colours.
 */
export function pickAccentFromRgba(
  data: ArrayLike<number>,
  width: number,
  height: number,
): RgbColor | null {
  if (width <= 0 || height <= 0 || data.length < width * height * 4) return null;

  const stepX = Math.max(1, Math.floor(width / 20));
  const stepY = Math.max(1, Math.floor(height / 20));

  let vibR = 0;
  let vibG = 0;
  let vibB = 0;
  let vibCount = 0;

  let avgR = 0;
  let avgG = 0;
  let avgB = 0;
  let avgCount = 0;

  for (let y = 0; y < height; y += stepY) {
    for (let x = 0; x < width; x += stepX) {
      const idx = (y * width + x) * 4;
      const a = data[idx + 3] ?? 0;
      if (a < 128) continue;

      const r = data[idx] ?? 0;
      const g = data[idx + 1] ?? 0;
      const b = data[idx + 2] ?? 0;

      avgR += r;
      avgG += g;
      avgB += b;
      avgCount += 1;

      const [, s, v] = rgbToHsv(r, g, b);
      if (s >= 0.25 && v >= 0.18 && v <= 0.92) {
        vibR += r;
        vibG += g;
        vibB += b;
        vibCount += 1;
      }
    }
  }

  if (avgCount === 0) return null;

  const chosenR = vibCount > 0 ? Math.round(vibR / vibCount) : Math.round(avgR / avgCount);
  const chosenG = vibCount > 0 ? Math.round(vibG / vibCount) : Math.round(avgG / avgCount);
  const chosenB = vibCount > 0 ? Math.round(vibB / vibCount) : Math.round(avgB / avgCount);

  const [h, s, v] = rgbToHsv(chosenR, chosenG, chosenB);
  const boostedS = Math.max(0.25, Math.min(0.85, s * 1.15));
  const clampedV = Math.max(0.42, Math.min(0.82, v));
  return hsvToRgb(h, boostedS, clampedV);
}

export function rgbToCss(rgb: RgbColor): string {
  return `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`;
}

/**
 * Loads a cover art URL (blob URL) into a tiny offscreen canvas and samples an accent colour.
 * Resolves to null on error or empty image so the caller keeps theme colours.
 */
export function sampleCoverAccent(url: string): Promise<RgbColor | null> {
  if (typeof document === 'undefined' || typeof Image === 'undefined') {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      try {
        const size = 24;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        if (!ctx) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0, size, size);
        const imageData = ctx.getImageData(0, 0, size, size);
        resolve(pickAccentFromRgba(imageData.data, size, size));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}
