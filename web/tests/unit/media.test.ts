import { describe, expect, it } from 'vitest';
import {
  computeMediaPosition,
  findActiveLyricIndex,
  formatDuration,
} from '../../src/link/mediaClock';

describe('mediaClock', () => {
  it('advances position while playing and stays fixed when paused', () => {
    const playing = { position: 10_000, length: 60_000, playing: true, rate: 1, receivedAt: 1_000 };
    expect(computeMediaPosition(playing, 6_000)).toBe(15_000);
    // Clamps to track length.
    expect(computeMediaPosition(playing, 90_000)).toBe(60_000);

    const fast = { position: 10_000, length: 60_000, playing: true, rate: 1.5, receivedAt: 1_000 };
    expect(computeMediaPosition(fast, 3_000)).toBe(13_000);

    const paused = { position: 10_000, length: 60_000, playing: false, rate: 1, receivedAt: 1_000 };
    expect(computeMediaPosition(paused, 25_000)).toBe(10_000);
  });

  it('formats durations cleanly', () => {
    expect(formatDuration(0)).toBe('0:00');
    expect(formatDuration(65_000)).toBe('1:05');
    expect(formatDuration(3_661_000)).toBe('1:01:01');
  });

  it('finds active synced lyric line with offset', () => {
    const lines = [
      { ms: 5_000, text: 'Line 1' },
      { ms: 12_000, text: 'Line 2' },
      { ms: 20_000, text: 'Line 3' },
    ];
    expect(findActiveLyricIndex(lines, 2_000)).toBe(-1);
    expect(findActiveLyricIndex(lines, 5_000)).toBe(0);
    expect(findActiveLyricIndex(lines, 11_999)).toBe(0);
    expect(findActiveLyricIndex(lines, 12_000)).toBe(1);
    expect(findActiveLyricIndex(lines, 25_000)).toBe(2);
    // Positive offset shifts lookup forward.
    expect(findActiveLyricIndex(lines, 11_500, 600)).toBe(1);
    expect(findActiveLyricIndex([], 10_000)).toBe(-1);
  });
});
