import type { LyricLine, PcMediaOn } from './types';

export interface ClockSnapshot {
  position: number;
  length: number;
  playing: boolean;
  rate: number;
  receivedAt: number;
}

export function snapshotFromMedia(media: PcMediaOn, receivedAt: number): ClockSnapshot {
  return {
    position: Math.max(0, media.position || 0),
    length: Math.max(0, media.length || 0),
    playing: Boolean(media.playing),
    rate: Number.isFinite(media.rate) && media.rate > 0 ? media.rate : 1,
    receivedAt,
  };
}

/** Computes the current playback position in ms without polling the PC. */
export function computeMediaPosition(snap: ClockSnapshot, nowMs: number): number {
  const base = snap.position;
  const raw = snap.playing ? base + Math.max(0, nowMs - snap.receivedAt) * snap.rate : base;
  if (snap.length > 0) {
    return Math.max(0, Math.min(snap.length, Math.round(raw)));
  }
  return Math.max(0, Math.round(raw));
}

/** Formats milliseconds as m:ss or h:mm:ss. */
export function formatDuration(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => (n < 10 ? `0${n}` : `${n}`);
  if (hours > 0) return `${hours}:${pad(mins)}:${pad(secs)}`;
  return `${mins}:${pad(secs)}`;
}

/**
 * Finds the active synced lyric line index for `positionMs` (applying `offsetMs`).
 * Returns -1 before the first line.
 */
export function findActiveLyricIndex(
  lines: readonly LyricLine[],
  positionMs: number,
  offsetMs = 0,
): number {
  if (lines.length === 0) return -1;
  const effective = positionMs + offsetMs;
  if (effective < lines[0]!.ms) return -1;

  // Binary search for the last line whose start <= effective.
  let lo = 0;
  let hi = lines.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (lines[mid]!.ms <= effective) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}
