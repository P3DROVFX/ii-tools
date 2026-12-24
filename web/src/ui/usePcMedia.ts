import { useSignal, type ReadonlySignal } from '@preact/signals';
import { useEffect, useRef } from 'preact/hooks';
import { linkHub } from '../link/hub';
import { computeMediaPosition, snapshotFromMedia, type ClockSnapshot } from '../link/mediaClock';
import {
  hasCap,
  isLockedSig,
  isOnlineSig,
  mediaArtUrlsSig,
  pcLyricsSig,
  pcMediaSig,
  pcQueueSig,
  queueArtUrlsSig,
} from '../link/topics';
import type { PcLyricsMsg, PcMediaOn, PcQueueOn } from '../link/types';

export interface UsePcMediaOptions {
  /** Request missing queue cover art while the queue view is visible. */
  wantQueueArt: boolean;
  /**
   * 'frame' updates the position signal via requestAnimationFrame while playing & visible
   * (falling back to 250 ms when prefers-reduced-motion is enabled);
   * 'interval' updates every 250 ms while playing & visible.
   */
  clockMode?: 'frame' | 'interval';
}

export interface PcMediaState {
  online: boolean;
  locked: boolean;
  hasMediaCap: boolean;
  media: PcMediaOn | null;
  lyrics: PcLyricsMsg | null;
  queue: PcQueueOn | null;
  coverUrl: string | undefined;
  queueArtUrls: Record<string, string>;
  /** Signal carrying the interpolated playback position in ms. Read only in components that should update per tick. */
  posMsSig: ReadonlySignal<number>;
}

/**
 * Shared subscription, playback clock, and on-demand queue cover art loader for MediaScreen and PlayerScreen.
 */
export function usePcMedia({ wantQueueArt, clockMode = 'interval' }: UsePcMediaOptions): PcMediaState {
  const online = isOnlineSig.value;
  const locked = isLockedSig.value;
  const hasMediaCap = hasCap('pcMedia');
  const media = pcMediaSig.value;
  const lyrics = pcLyricsSig.value;
  const queue = pcQueueSig.value;
  const mediaArtUrls = mediaArtUrlsSig.value;
  const queueArtUrls = queueArtUrlsSig.value;

  const snapRef = useRef<ClockSnapshot | null>(media ? snapshotFromMedia(media, Date.now()) : null);
  const posMsSig = useSignal<number>(snapRef.current ? computeMediaPosition(snapRef.current, Date.now()) : 0);
  const askedQueueArt = useRef(new Set<string>());

  // Subscribe to lyrics and queue only while mounted, online and unlocked.
  useEffect(() => {
    if (!online || locked) return;
    if (hasCap('pcLyrics') || hasCap('pcMedia')) {
      linkHub.sendCmd('pcLyrics', { a: 'watch', on: true });
    }
    if (hasCap('pcQueue') && media?.queue) {
      linkHub.sendCmd('pcQueue', { a: 'watch', on: true, after: 60 });
    }
    return () => {
      linkHub.sendCmd('pcLyrics', { a: 'watch', on: false });
      linkHub.sendCmd('pcQueue', { a: 'watch', on: false });
    };
  }, [online, locked, media?.queue]);

  // Reset local clock anchor whenever the server sends a new media snapshot.
  useEffect(() => {
    const tNow = Date.now();
    const nextSnap = media ? snapshotFromMedia(media, tNow) : null;
    snapRef.current = nextSnap;
    posMsSig.value = nextSnap ? computeMediaPosition(nextSnap, tNow) : 0;
  }, [media?.id, media?.position, media?.playing, media?.rate, media?.length, posMsSig]);

  // Advance local clock only while playing and the page is visible.
  useEffect(() => {
    if (!media?.playing) return;

    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
    const useFrames = clockMode === 'frame' && !reduced && typeof requestAnimationFrame === 'function';

    let rafId = 0;
    let timerId: ReturnType<typeof setInterval> | null = null;

    const tick = () => {
      const snap = snapRef.current;
      if (snap) {
        posMsSig.value = computeMediaPosition(snap, Date.now());
      }
    };

    const stopLoop = () => {
      if (rafId !== 0) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      if (timerId !== null) {
        clearInterval(timerId);
        timerId = null;
      }
    };

    const startLoop = () => {
      stopLoop();
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      tick();
      if (useFrames) {
        const step = () => {
          tick();
          rafId = requestAnimationFrame(step);
        };
        rafId = requestAnimationFrame(step);
      } else {
        timerId = setInterval(tick, 250);
      }
    };

    const onVis = () => {
      if (document.visibilityState === 'visible') {
        startLoop();
      } else {
        stopLoop();
      }
    };

    startLoop();
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVis);
    }
    return () => {
      stopLoop();
      if (typeof document !== 'undefined') {
        document.removeEventListener('visibilitychange', onVis);
      }
    };
  }, [media?.playing, clockMode, posMsSig]);

  // Reset asked queue art keys whenever the socket comes back online.
  useEffect(() => {
    if (online) {
      askedQueueArt.current.clear();
    }
  }, [online]);

  // Request missing queue covers on demand in batches of 64.
  useEffect(() => {
    if (!online || locked || !queue || !wantQueueArt) return;
    const missing: string[] = [];
    for (const item of queue.items) {
      if (item.art && !queueArtUrls[item.art] && !askedQueueArt.current.has(item.art)) {
        askedQueueArt.current.add(item.art);
        missing.push(item.art);
      }
    }
    for (let i = 0; i < missing.length; i += 64) {
      linkHub.sendCmd('pcQueue', { a: 'art', keys: missing.slice(i, i + 64) });
    }
  }, [online, locked, queue, queueArtUrls, wantQueueArt]);

  const coverUrl = media?.art ? mediaArtUrls[media.art] : undefined;

  return {
    online,
    locked,
    hasMediaCap,
    media,
    lyrics,
    queue,
    coverUrl,
    queueArtUrls,
    posMsSig,
  };
}
