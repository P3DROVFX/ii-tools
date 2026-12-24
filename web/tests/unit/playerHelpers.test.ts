import { describe, expect, it } from 'vitest';
import {
  clampLyricsOffset,
  computeSyncPosition,
  computeWordProgress,
  formatLyricsOffset,
  hsvToRgb,
  NUDGE_MAX_MS,
  NUDGE_MIN_MS,
  NUDGE_STEP_MS,
  pickAccentFromRgba,
  rgbToCss,
  rgbToHsv,
  stepLyricsOffset,
} from '../../src/link/playerHelpers';

describe('playerHelpers offset maths', () => {
  it('clamps and steps local lyrics offsets within bounds', () => {
    expect(clampLyricsOffset(0)).toBe(0);
    expect(clampLyricsOffset(149.6)).toBe(150);
    expect(clampLyricsOffset(NUDGE_MAX_MS + 500)).toBe(NUDGE_MAX_MS);
    expect(clampLyricsOffset(NUDGE_MIN_MS - 500)).toBe(NUDGE_MIN_MS);
    expect(clampLyricsOffset(Number.NaN)).toBe(0);
    expect(clampLyricsOffset(Number.POSITIVE_INFINITY)).toBe(0);

    expect(stepLyricsOffset(0, NUDGE_STEP_MS)).toBe(100);
    expect(stepLyricsOffset(100, -NUDGE_STEP_MS)).toBe(0);
    expect(stepLyricsOffset(NUDGE_MAX_MS, NUDGE_STEP_MS)).toBe(NUDGE_MAX_MS);
    expect(stepLyricsOffset(NUDGE_MIN_MS, -NUDGE_STEP_MS)).toBe(NUDGE_MIN_MS);
  });

  it('formats signed millisecond offsets', () => {
    expect(formatLyricsOffset(0)).toBe('0');
    expect(formatLyricsOffset(100)).toBe('+100');
    expect(formatLyricsOffset(-300)).toBe('-300');
    expect(formatLyricsOffset(9_999)).toBe(`+${NUDGE_MAX_MS}`);
  });

  it('combines playback position, track offset, and local offset', () => {
    expect(computeSyncPosition(12_000, undefined, 0)).toBe(12_000);
    expect(computeSyncPosition(12_000, 250, -100)).toBe(12_150);
    expect(computeSyncPosition(12_000, -500, -200)).toBe(11_300);
    expect(computeSyncPosition(Number.NaN, 100, 200)).toBe(300);
  });

  it('computes normalized word karaoke progress', () => {
    expect(computeWordProgress(1_000, 2_000, 500)).toBe(0);
    expect(computeWordProgress(1_000, 2_000, 1_500)).toBe(0.5);
    expect(computeWordProgress(1_000, 2_000, 2_500)).toBe(1);
    expect(computeWordProgress(1_000, 1_000, 1_000)).toBe(0);
    expect(computeWordProgress(1_000, 1_000, 1_001)).toBe(1);
  });
});

describe('playerHelpers accent sampling', () => {
  it('returns null for empty or fully transparent buffers', () => {
    expect(pickAccentFromRgba([], 0, 0)).toBeNull();
    expect(pickAccentFromRgba([255, 0, 0, 255], 2, 2)).toBeNull();

    const transparent = new Uint8ClampedArray(4 * 4 * 4);
    expect(pickAccentFromRgba(transparent, 4, 4)).toBeNull();
  });

  it('prefers vibrant pixels over neutral background pixels', () => {
    // 4x1 image: 3 dark grey pixels + 1 vibrant coral-red pixel.
    const data = new Uint8ClampedArray([
      20, 20, 20, 255,
      30, 30, 30, 255,
      240, 240, 240, 255,
      220, 60, 40, 255,
    ]);
    const accent = pickAccentFromRgba(data, 4, 1);
    expect(accent).not.toBeNull();
    // Red channel should clearly dominate over green and blue.
    expect(accent!.r).toBeGreaterThan(accent!.g);
    expect(accent!.r).toBeGreaterThan(accent!.b);
    expect(rgbToCss(accent!)).toMatch(/^rgb\(\d+, \d+, \d+\)$/);
  });

  it('falls back to average when no pixels are vibrant and clamps value for legibility', () => {
    // All-white opaque 2x2 buffer.
    const white = new Uint8ClampedArray(2 * 2 * 4).fill(255);
    const accent = pickAccentFromRgba(white, 2, 2);
    expect(accent).not.toBeNull();
    const [, s, v] = rgbToHsv(accent!.r, accent!.g, accent!.b);
    expect(s).toBeGreaterThanOrEqual(0.24);
    expect(v).toBeGreaterThanOrEqual(0.41);
    expect(v).toBeLessThanOrEqual(0.83);
  });

  it('round-trips RGB and HSV accurately', () => {
    const [h, s, v] = rgbToHsv(50, 120, 210);
    const back = hsvToRgb(h, s, v);
    expect(Math.abs(back.r - 50)).toBeLessThanOrEqual(1);
    expect(Math.abs(back.g - 120)).toBeLessThanOrEqual(1);
    expect(Math.abs(back.b - 210)).toBeLessThanOrEqual(1);
  });
});
