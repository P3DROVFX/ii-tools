import { describe, expect, it } from 'vitest';
import {
  computeElapsedMs,
  computeLiveProgress,
  computeRemainingMs,
  formatDuration,
  formatPresetSeconds,
  formatStopwatch,
} from '../../src/link/timers';
import type { PcLiveItem } from '../../src/link/types';

describe('timers clock helpers', () => {
  it('computes countdown remaining locally from end timestamp when running and from remaining when paused', () => {
    const running: PcLiveItem = {
      id: 't1',
      kind: 'timer',
      title: 'Tea',
      total: 300_000,
      end: 1_000_000 + 125_000,
      paused: false,
    };
    expect(computeRemainingMs(running, 1_000_000)).toBe(125_000);
    expect(computeRemainingMs(running, 1_050_000)).toBe(75_000);
    expect(computeRemainingMs(running, 1_200_000)).toBe(0);

    const paused: PcLiveItem = {
      id: 't1',
      kind: 'timer',
      title: 'Tea',
      total: 300_000,
      remaining: 90_000,
      paused: true,
    };
    expect(computeRemainingMs(paused, 9_999_999)).toBe(90_000);
  });

  it('computes stopwatch elapsed locally from start timestamp and respects paused elapsedMs', () => {
    const running: PcLiveItem = {
      id: 'stopwatch',
      kind: 'stopwatch',
      title: 'Stopwatch',
      start: 500_000,
      paused: false,
    };
    expect(computeElapsedMs(running, 512_340)).toBe(12_340);

    const paused: PcLiveItem = {
      id: 'stopwatch',
      kind: 'stopwatch',
      title: 'Stopwatch',
      elapsedMs: 42_500,
      paused: true,
    };
    expect(computeElapsedMs(paused, 999_999)).toBe(42_500);
  });

  it('computes progress and formats durations, stopwatches and presets', () => {
    const item: PcLiveItem = {
      id: 'pomodoro',
      kind: 'timer',
      title: 'Pomodoro',
      total: 100_000,
      end: 1_025_000,
      paused: false,
    };
    expect(computeLiveProgress(item, 1_000_000)).toBeCloseTo(0.75, 4);
    expect(formatDuration(65_000, true)).toBe('1:05');
    expect(formatDuration(3_661_000, false)).toBe('1:01:01');
    expect(formatStopwatch(61_450)).toBe('1:01.4');
    expect(formatPresetSeconds(300)).toBe('5m');
    expect(formatPresetSeconds(90)).toBe('1m 30s');
    expect(formatPresetSeconds(3600)).toBe('1h');
  });
});
