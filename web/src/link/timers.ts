import type { PcLiveItem } from './types';

/**
 * Computes remaining milliseconds for a countdown timer or pomodoro from the pushed
 * `pcLive` snapshot and the current wall-clock timestamp `nowMs`. No polling needed.
 */
export function computeRemainingMs(item: PcLiveItem, nowMs: number): number {
  if (item.paused) {
    if (typeof item.remaining === 'number' && Number.isFinite(item.remaining)) {
      return Math.max(0, Math.round(item.remaining));
    }
    if (typeof item.end === 'number' && typeof item.start === 'number') {
      return Math.max(0, Math.round(item.end - item.start));
    }
    return 0;
  }
  if (typeof item.end === 'number' && Number.isFinite(item.end)) {
    return Math.max(0, Math.round(item.end - nowMs));
  }
  if (typeof item.remaining === 'number' && Number.isFinite(item.remaining)) {
    return Math.max(0, Math.round(item.remaining));
  }
  return 0;
}

/**
 * Computes elapsed milliseconds for a stopwatch or recording from the pushed `pcLive`
 * snapshot and `nowMs`.
 */
export function computeElapsedMs(item: PcLiveItem, nowMs: number): number {
  if (item.paused) {
    if (typeof item.elapsedMs === 'number' && Number.isFinite(item.elapsedMs)) {
      return Math.max(0, Math.round(item.elapsedMs));
    }
    return 0;
  }
  if (typeof item.start === 'number' && Number.isFinite(item.start)) {
    return Math.max(0, Math.round(nowMs - item.start));
  }
  if (typeof item.elapsedMs === 'number' && Number.isFinite(item.elapsedMs)) {
    return Math.max(0, Math.round(item.elapsedMs));
  }
  return 0;
}

/** Computes 0..1 progress fraction for a timer, pomodoro, or progress item. */
export function computeLiveProgress(item: PcLiveItem, nowMs: number): number | null {
  if (typeof item.progress === 'number' && Number.isFinite(item.progress)) {
    return Math.max(0, Math.min(1, item.progress));
  }
  if (typeof item.total === 'number' && item.total > 0) {
    const rem = computeRemainingMs(item, nowMs);
    return Math.max(0, Math.min(1, 1 - rem / item.total));
  }
  return null;
}

/** Formats milliseconds as `M:SS` or `H:MM:SS` (ceiling for countdowns so 0:01 stays visible). */
export function formatDuration(ms: number, ceil = false): string {
  const clamped = Math.max(0, ms);
  const totalSec = ceil ? Math.ceil(clamped / 1000) : Math.floor(clamped / 1000);
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** Formats stopwatch milliseconds as `M:SS.d` (tenths of a second). */
export function formatStopwatch(ms: number): string {
  const clamped = Math.max(0, ms);
  const tenths = Math.floor((clamped % 1000) / 100);
  return `${formatDuration(clamped, false)}.${tenths}`;
}

/** Formats preset seconds (e.g. 300 -> "5m", 90 -> "1m 30s", 3600 -> "1h"). */
export function formatPresetSeconds(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const rem = s % 60;
  const parts: string[] = [];
  if (h > 0) parts.push(`${h}h`);
  if (m > 0) parts.push(`${m}m`);
  if (rem > 0 || parts.length === 0) parts.push(`${rem}s`);
  return parts.join(' ');
}
