import type { ComponentChildren } from 'preact';
import { useComputed, type ReadonlySignal } from '@preact/signals';
import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { t } from '../i18n';
import { linkHub } from '../link/hub';
import { findActiveLyricIndex, formatDuration } from '../link/mediaClock';
import {
  computeSyncPosition,
  computeWordProgress,
  formatLyricsOffset,
  NUDGE_MAX_MS,
  NUDGE_MIN_MS,
  NUDGE_STEP_MS,
  rgbToCss,
  sampleCoverAccent,
  stepLyricsOffset,
} from '../link/playerHelpers';
import type { LyricLine, LyricWord, PcLyricsMsg, PcMediaOn, PcQueueOn } from '../link/types';
import { ScreenWakeLock } from '../link/wakeLock';
import { BigSlider, FilledPill } from '../ui/Design';
import { Icon } from '../ui/Icon';
import { shapePath } from '../ui/shapes';
import { usePcMedia } from '../ui/usePcMedia';
import { useSlider } from '../ui/useSlider';

const ONLY_LYRICS_CHROME_TIMEOUT_MS = 3_800;
const AUTO_SCROLL_RESUME_MS = 3_000;
const LYRICS_ANCHOR_FRACTION = 0.38;
const COOKIE12_PATH = shapePath('cookie12');

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true
  );
}

export default function PlayerScreen({ onBack }: { onBack: () => void }) {
  const [onlyLyrics, setOnlyLyrics] = useState(false);
  const [queueOpen, setQueueOpen] = useState(false);
  const [nudgeMs, setNudgeMs] = useState(0);
  const [nudgeOpen, setNudgeOpen] = useState(false);
  const [chromeVisible, setChromeVisible] = useState(true);
  const [interactionTick, setInteractionTick] = useState(0);
  const [scrubbing, setScrubbing] = useState(false);
  const [accentCss, setAccentCss] = useState<string | null>(null);

  const wakeLockRef = useRef<ScreenWakeLock | null>(null);

  const { online, locked, hasMediaCap, media, lyrics, queue, coverUrl, queueArtUrls, posMsSig } =
    usePcMedia({
      wantQueueArt: queueOpen && !onlyLyrics,
      clockMode: 'frame',
    });

  // Keep the screen awake while this full-screen player is open; reacquire when visible again.
  useEffect(() => {
    const wake = wakeLockRef.current ?? new ScreenWakeLock();
    wakeLockRef.current = wake;
    void wake.acquire();

    const onVis = () => {
      if (document.visibilityState === 'visible') {
        void wake.acquire();
      } else {
        wake.release();
      }
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      wake.release();
    };
  }, []);

  // Sample an accent colour from the cover art (blob URL); fall back to theme colours without one.
  useEffect(() => {
    if (!online || locked || !coverUrl) {
      setAccentCss(null);
      return;
    }
    let cancelled = false;
    void sampleCoverAccent(coverUrl).then((rgb) => {
      if (!cancelled) setAccentCss(rgb ? rgbToCss(rgb) : null);
    });
    return () => {
      cancelled = true;
    };
  }, [online, locked, coverUrl]);

  // Auto-hide chrome and compact transport bar in lyrics-only mode after inactivity.
  useEffect(() => {
    if (!onlyLyrics) {
      setChromeVisible(true);
      return;
    }
    setChromeVisible(true);
    if (scrubbing || nudgeOpen) return;
    const id = setTimeout(() => setChromeVisible(false), ONLY_LYRICS_CHROME_TIMEOUT_MS);
    return () => clearTimeout(id);
  }, [onlyLyrics, interactionTick, scrubbing, nudgeOpen]);

  const wakeChrome = useCallback(() => {
    setInteractionTick((n) => n + 1);
    setChromeVisible(true);
  }, []);

  const canShowMedia = online && !locked && hasMediaCap && media !== null;
  const showsQueue = Boolean(canShowMedia && media?.queue && queueOpen && !onlyLyrics);
  const topBarVisible = !canShowMedia || !onlyLyrics || chromeVisible;

  const handleRootClick = () => {
    if (canShowMedia && onlyLyrics) {
      wakeChrome();
    }
  };

  return (
    <div
      class={`player-screen ${onlyLyrics ? 'is-only-lyrics' : ''}`}
      style={accentCss ? { '--player-accent': accentCss } : undefined}
      onClick={handleRootClick}
      data-testid="player-screen"
    >
      {/* Blurred & dimmed cover backdrop (hidden while locked or idle) */}
      {canShowMedia && (
        <div class="player-backdrop" aria-hidden="true">
          {coverUrl && <img class="player-backdrop-img" src={coverUrl} alt="" />}
          <div class="player-backdrop-wash" />
          <div class="player-backdrop-scrim" />
        </div>
      )}

      {/* Top overlay chrome: Back always visible in non-playing states; auto-hides in lyrics-only */}
      <header class={`player-top-bar ${topBarVisible ? '' : 'is-hidden'}`}>
        <button
          type="button"
          class="player-glass-icon"
          aria-label={t('back')}
          onClick={(ev) => {
            ev.stopPropagation();
            onBack();
          }}
        >
          <Icon name="arrow_back" size={22} />
        </button>

        {canShowMedia && media && (
          <div
            class="player-top-actions"
            onClick={(ev) => {
              ev.stopPropagation();
              if (onlyLyrics) wakeChrome();
            }}
          >
            {!showsQueue && (
              <button
                type="button"
                class={`player-glass-icon ${nudgeOpen || nudgeMs !== 0 ? 'is-active' : ''}`}
                aria-label={t('playerSync')}
                aria-expanded={nudgeOpen}
                onClick={() => setNudgeOpen((v) => !v)}
                data-testid="player-sync-btn"
              >
                <Icon name="tune" size={20} />
              </button>
            )}

            {media.queue && !onlyLyrics && (
              <button
                type="button"
                class={`player-glass-pill ${showsQueue ? 'is-active' : ''}`}
                onClick={() => {
                  setQueueOpen((v) => !v);
                  setNudgeOpen(false);
                }}
                data-testid="player-queue-toggle"
              >
                <Icon name={showsQueue ? 'lyrics' : 'queue_music'} size={18} />
                <span class="type-title player-pill-label">
                  {showsQueue ? t('mediaTabLyrics') : t('mediaTabQueue')}
                </span>
              </button>
            )}

            <button
              type="button"
              class={`player-glass-pill ${onlyLyrics ? 'is-active' : ''}`}
              onClick={() => {
                setOnlyLyrics((v) => !v);
                setNudgeOpen(false);
                wakeChrome();
              }}
              data-testid="player-only-lyrics-toggle"
            >
              <Icon name={onlyLyrics ? 'music_note' : 'lyrics'} size={18} />
              <span class="type-title player-pill-label">
                {onlyLyrics ? t('playerShowPlayer') : t('playerOnlyLyrics')}
              </span>
            </button>
          </div>
        )}
      </header>

      {/* Local lyrics sync offset popover (-/+ 100 ms with reset) */}
      {canShowMedia && nudgeOpen && !showsQueue && topBarVisible && (
        <div
          class="player-nudge-bar"
          role="group"
          aria-label={t('playerSync')}
          onClick={(ev) => ev.stopPropagation()}
          data-testid="player-nudge-bar"
        >
          <button
            type="button"
            class="player-nudge-step"
            aria-label={t('playerNudgeEarlier')}
            disabled={nudgeMs <= NUDGE_MIN_MS}
            onClick={() => setNudgeMs((v) => stepLyricsOffset(v, -NUDGE_STEP_MS))}
          >
            −
          </button>
          <button
            type="button"
            class="player-nudge-value type-digits-soft"
            aria-label={t('playerNudgeReset')}
            disabled={nudgeMs === 0}
            onClick={() => setNudgeMs(0)}
          >
            {t('playerNudgeValue', { ms: formatLyricsOffset(nudgeMs) })}
          </button>
          <button
            type="button"
            class="player-nudge-step"
            aria-label={t('playerNudgeLater')}
            disabled={nudgeMs >= NUDGE_MAX_MS}
            onClick={() => setNudgeMs((v) => stepLyricsOffset(v, NUDGE_STEP_MS))}
          >
            +
          </button>
        </div>
      )}

      {/* Main content area */}
      {!online ? (
        <PlayerStatusView
          icon="link_off"
          title={t('offlineTitle')}
          body={t('offlineBody')}
          action={
            <FilledPill
              text={t('retry')}
              icon="refresh"
              onClick={() => void linkHub.retry()}
            />
          }
        />
      ) : locked ? (
        <PlayerStatusView
          icon="lock"
          title={t('homeLocked')}
          body={t('toolsLockedHint')}
        />
      ) : !hasMediaCap ? (
        <PlayerStatusView icon="music_note" title={t('playerTitle')} body={t('mediaDisabled')} />
      ) : !media ? (
        <PlayerStatusView icon="music_note" title={t('playerIdle')} body={t('playerIdleSub')} />
      ) : onlyLyrics ? (
        <div class="player-lyrics-only-wrap">
          <PlayerLyricsPane
            lyrics={lyrics}
            posMsSig={posMsSig}
            nudgeMs={nudgeMs}
            canSeek={media.canSeek}
            centered
            onLineTap={(ms) => {
              if (!chromeVisible) {
                wakeChrome();
                return;
              }
              wakeChrome();
              if (media.canSeek) {
                linkHub.sendCmd('pcMedia', { a: 'seek', value: ms });
              }
            }}
          />

          <CompactTransportBar
            media={media}
            coverUrl={coverUrl}
            posMsSig={posMsSig}
            visible={chromeVisible}
            onInteraction={wakeChrome}
            onScrubbingChange={setScrubbing}
          />
        </div>
      ) : (
        <div class="player-body">
          <section class="player-pane" aria-label={t('playerTitle')}>
            <div class="player-identity">
              <PlayerCover coverUrl={coverUrl} title={media.title} />
              <div class="player-meta">
                <h1 class="player-track-title" data-testid="player-track-title">
                  {media.title}
                </h1>
                {media.artist && <div class="type-caption player-track-artist">{media.artist}</div>}
              </div>
            </div>

            <div class="player-controls">
              <div class="player-transport-row">
                <button
                  type="button"
                  class={`player-play-btn ${media.playing ? 'is-playing' : ''}`}
                  aria-label={media.playing ? t('mediaPause') : t('mediaPlay')}
                  onClick={() =>
                    linkHub.sendCmd('pcMedia', { a: media.playing ? 'pause' : 'play' })
                  }
                  data-testid="player-play-btn"
                >
                  <Icon name={media.playing ? 'pause_fill1' : 'play_arrow_fill1'} size={24} />
                  <span class="type-title player-play-label">
                    {media.playing ? t('mediaPause') : t('mediaPlay')}
                  </span>
                </button>

                <button
                  type="button"
                  class="player-sec-btn"
                  aria-label={t('mediaPrevious')}
                  disabled={!media.canPrevious}
                  onClick={() => linkHub.sendCmd('pcMedia', { a: 'previous' })}
                  data-testid="player-prev-btn"
                >
                  <Icon name="skip_previous_fill1" size={24} />
                </button>
              </div>

              <div class="player-seek-row">
                <button
                  type="button"
                  class="player-sec-btn"
                  aria-label={t('mediaNext')}
                  disabled={!media.canNext}
                  onClick={() => linkHub.sendCmd('pcMedia', { a: 'next' })}
                  data-testid="player-next-btn"
                >
                  <Icon name="skip_next_fill1" size={24} />
                </button>

                <PlayerSeekControl
                  media={media}
                  posMsSig={posMsSig}
                  onScrubbingChange={setScrubbing}
                />
              </div>
            </div>
          </section>

          <section class="player-stage">
            {showsQueue ? (
              <PlayerQueueList
                queue={queue}
                playing={media.playing}
                queueArtUrls={queueArtUrls}
              />
            ) : (
              <PlayerLyricsPane
                lyrics={lyrics}
                posMsSig={posMsSig}
                nudgeMs={nudgeMs}
                canSeek={media.canSeek}
                centered={false}
                onLineTap={(ms) => {
                  if (media.canSeek) {
                    linkHub.sendCmd('pcMedia', { a: 'seek', value: ms });
                  }
                }}
              />
            )}
          </section>
        </div>
      )}
    </div>
  );
}

function PlayerStatusView({
  icon,
  title,
  body,
  action,
}: {
  icon: string;
  title: string;
  body: string;
  action?: ComponentChildren;
}) {
  return (
    <div class="player-status-view" data-testid="player-status-view">
      <div class="player-status-badge">
        <Icon name={icon} size={30} />
      </div>
      <h1 class="type-wide player-status-title">{title}</h1>
      <p class="player-status-body">{body}</p>
      {action}
    </div>
  );
}

function PlayerCover({ coverUrl, title }: { coverUrl: string | undefined; title: string }) {
  return (
    <div class="player-cover-box" aria-hidden={coverUrl ? undefined : true}>
      {coverUrl ? (
        <svg class="player-cover-svg" viewBox="0 0 100 100" role="img" aria-label={title}>
          <defs>
            <clipPath id="player-cover-cookie12">
              <path d={COOKIE12_PATH} />
            </clipPath>
          </defs>
          <path d={COOKIE12_PATH} class="player-cover-bg-fill" />
          <image
            href={coverUrl}
            x="0"
            y="0"
            width="100"
            height="100"
            preserveAspectRatio="xMidYMid slice"
            clip-path="url(#player-cover-cookie12)"
          />
        </svg>
      ) : (
        <div class="player-cover-fallback">
          <svg class="player-cover-svg" viewBox="0 0 100 100" aria-hidden="true">
            <path d={COOKIE12_PATH} class="player-cover-bg-fill" />
          </svg>
          <span class="player-cover-fallback-icon">
            <Icon name="music_note_fill1" size={40} />
          </span>
        </div>
      )}
    </div>
  );
}

function PlayerSeekControl({
  media,
  posMsSig,
  compact = false,
  onInteraction,
  onScrubbingChange,
}: {
  media: PcMediaOn;
  posMsSig: ReadonlySignal<number>;
  compact?: boolean;
  onInteraction?: () => void;
  onScrubbingChange: (scrubbing: boolean) => void;
}) {
  const posMs = posMsSig.value;
  const lengthMs = media.length;
  const serverRatio = lengthMs > 0 ? posMs / lengthMs : 0;

  const slider = useSlider(
    serverRatio,
    (ratio) => {
      if (!media.canSeek || lengthMs <= 0) return;
      linkHub.sendCmd('pcMedia', { a: 'seek', value: Math.round(ratio * lengthMs) });
    },
    { sendOnReleaseOnly: true, echoIgnoreMs: 1_500 },
  );

  useEffect(() => {
    const nextRatio = media.length > 0 ? media.position / media.length : 0;
    slider.acceptServerNow(nextRatio);
  }, [media.id, media.position, media.length, slider.acceptServerNow]);

  const shownMs = lengthMs > 0 ? Math.round(slider.value * lengthMs) : posMs;

  return (
    <div class={`player-seek-wrap ${compact ? 'is-compact' : ''}`}>
      <BigSlider
        value={slider.value}
        onDrag={(v) => {
          onInteraction?.();
          onScrubbingChange(true);
          slider.onDrag(v);
        }}
        onEnd={(v) => {
          onInteraction?.();
          onScrubbingChange(false);
          slider.onEnd(v);
        }}
        label={t('playerSeek')}
        valueText={`${formatDuration(shownMs)} / ${lengthMs > 0 ? formatDuration(lengthMs) : '--:--'}`}
        height={compact ? 14 : 18}
        disabled={!media.canSeek || lengthMs <= 0}
      />
      {!compact && (
        <div class="player-seek-times type-digits-soft">
          <span>{formatDuration(shownMs)}</span>
          <span>{lengthMs > 0 ? formatDuration(lengthMs) : '--:--'}</span>
        </div>
      )}
    </div>
  );
}

function CompactTransportBar({
  media,
  coverUrl,
  posMsSig,
  visible,
  onInteraction,
  onScrubbingChange,
}: {
  media: PcMediaOn;
  coverUrl: string | undefined;
  posMsSig: ReadonlySignal<number>;
  visible: boolean;
  onInteraction: () => void;
  onScrubbingChange: (scrubbing: boolean) => void;
}) {
  return (
    <div
      class={`player-compact-bar ${visible ? '' : 'is-hidden'}`}
      onClick={(ev) => {
        ev.stopPropagation();
        onInteraction();
      }}
      data-testid="player-compact-bar"
    >
      <div class="player-compact-thumb">
        {coverUrl ? (
          <img src={coverUrl} alt="" />
        ) : (
          <Icon name="music_note" size={18} />
        )}
      </div>

      <span class="type-title player-compact-title">{media.title}</span>

      <button
        type="button"
        class="player-compact-btn"
        aria-label={t('mediaPrevious')}
        disabled={!media.canPrevious}
        onClick={() => {
          onInteraction();
          linkHub.sendCmd('pcMedia', { a: 'previous' });
        }}
      >
        <Icon name="skip_previous_fill1" size={20} />
      </button>

      <button
        type="button"
        class={`player-compact-play ${media.playing ? 'is-playing' : ''}`}
        aria-label={media.playing ? t('mediaPause') : t('mediaPlay')}
        onClick={() => {
          onInteraction();
          linkHub.sendCmd('pcMedia', { a: media.playing ? 'pause' : 'play' });
        }}
      >
        <Icon name={media.playing ? 'pause_fill1' : 'play_arrow_fill1'} size={22} />
      </button>

      <button
        type="button"
        class="player-compact-btn"
        aria-label={t('mediaNext')}
        disabled={!media.canNext}
        onClick={() => {
          onInteraction();
          linkHub.sendCmd('pcMedia', { a: 'next' });
        }}
      >
        <Icon name="skip_next_fill1" size={20} />
      </button>

      <PlayerSeekControl
        media={media}
        posMsSig={posMsSig}
        compact
        onInteraction={onInteraction}
        onScrubbingChange={onScrubbingChange}
      />
    </div>
  );
}

function PlayerLyricsPane({
  lyrics,
  posMsSig,
  nudgeMs,
  canSeek,
  centered,
  onLineTap,
}: {
  lyrics: PcLyricsMsg | null;
  posMsSig: ReadonlySignal<number>;
  nudgeMs: number;
  canSeek: boolean;
  centered: boolean;
  onLineTap: (ms: number) => void;
}) {
  if (!lyrics || lyrics.state === 'searching') {
    return (
      <div class={`player-lyrics-searching ${centered ? 'is-centered' : ''}`}>
        <span class="type-caption player-lyrics-tag">{t('playerSearching')}</span>
        <div class="player-skeleton-bar" style={{ width: '72%' }} />
        <div class="player-skeleton-bar" style={{ width: '90%' }} />
        <div class="player-skeleton-bar" style={{ width: '58%' }} />
        <div class="player-skeleton-bar" style={{ width: '84%' }} />
      </div>
    );
  }

  if (lyrics.state === 'instrumental') {
    return (
      <div class="player-lyrics-msg">
        <div class="player-status-badge">
          <Icon name="music_note" size={26} />
        </div>
        <span class="type-title">{t('playerInstrumental')}</span>
      </div>
    );
  }

  if (lyrics.state === 'plain' && lyrics.plain) {
    return (
      <div class={`player-lyrics-scroll ${centered ? 'is-centered' : ''}`}>
        <span class="type-caption player-lyrics-tag">{t('playerPlainTag')}</span>
        <div class="player-plain-lyrics">
          {lyrics.plain.split('\n').map((line, i) =>
            line.trim().length === 0 ? (
              <div key={i} class="player-plain-gap" />
            ) : (
              <p key={i} class="player-plain-line">
                {line}
              </p>
            ),
          )}
        </div>
      </div>
    );
  }

  if (lyrics.state === 'synced' && lyrics.lines && lyrics.lines.length > 0) {
    return (
      <SyncedLyricsList
        lines={lyrics.lines}
        trackKey={lyrics.track}
        trackOffsetMs={lyrics.offset}
        posMsSig={posMsSig}
        nudgeMs={nudgeMs}
        canSeek={canSeek}
        centered={centered}
        onLineTap={onLineTap}
      />
    );
  }

  return (
    <div class="player-lyrics-msg">
      <div class="player-status-badge">
        <Icon name="lyrics" size={26} />
      </div>
      <span class="type-title">{t('playerNone')}</span>
    </div>
  );
}

function SyncedLyricsList({
  lines,
  trackKey,
  trackOffsetMs,
  posMsSig,
  nudgeMs,
  canSeek,
  centered,
  onLineTap,
}: {
  lines: readonly LyricLine[];
  trackKey: string;
  trackOffsetMs: number | undefined;
  posMsSig: ReadonlySignal<number>;
  nudgeMs: number;
  canSeek: boolean;
  centered: boolean;
  onLineTap: (ms: number) => void;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const lineRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const userHoldRef = useRef(false);
  const holdTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const activeIdxSig = useComputed(() =>
    findActiveLyricIndex(lines, computeSyncPosition(posMsSig.value, trackOffsetMs, nudgeMs), 0),
  );
  const activeIdx = activeIdxSig.value;

  const pauseAutoScroll = useCallback(() => {
    userHoldRef.current = true;
    if (holdTimerRef.current !== null) clearTimeout(holdTimerRef.current);
    holdTimerRef.current = setTimeout(() => {
      holdTimerRef.current = null;
      userHoldRef.current = false;
    }, AUTO_SCROLL_RESUME_MS);
  }, []);

  useEffect(() => {
    return () => {
      if (holdTimerRef.current !== null) clearTimeout(holdTimerRef.current);
    };
  }, []);

  // Snap to top or active line when track changes.
  useEffect(() => {
    userHoldRef.current = false;
    const container = scrollRef.current;
    if (!container) return;
    const target = activeIdx >= 0 ? lineRefs.current[activeIdx] : null;
    if (target) {
      const top = Math.max(
        0,
        target.offsetTop - container.clientHeight * LYRICS_ANCHOR_FRACTION + target.clientHeight / 2,
      );
      container.scrollTo({ top, behavior: 'auto' });
    } else {
      container.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [trackKey]);

  // Smoothly follow active line unless the user recently scrolled manually.
  useEffect(() => {
    if (userHoldRef.current || activeIdx < 0) return;
    const container = scrollRef.current;
    const target = lineRefs.current[activeIdx];
    if (!container || !target) return;
    const top = Math.max(
      0,
      target.offsetTop - container.clientHeight * LYRICS_ANCHOR_FRACTION + target.clientHeight / 2,
    );
    container.scrollTo({
      top,
      behavior: prefersReducedMotion() ? 'auto' : 'smooth',
    });
  }, [activeIdx]);

  return (
    <div
      ref={scrollRef}
      class={`player-lyrics-scroll ${centered ? 'is-centered' : ''}`}
      onWheel={pauseAutoScroll}
      onTouchStart={pauseAutoScroll}
      onTouchMove={pauseAutoScroll}
      data-testid="player-lyrics-list"
    >
      <div class="player-lyrics-inner">
        {lines.map((line, idx) => {
          const isCurrent = idx === activeIdx;
          const dist = activeIdx < 0 ? idx + 1 : Math.abs(idx - activeIdx);
          const distClass = isCurrent ? 'is-active' : dist === 1 ? 'is-near' : 'is-far';
          const isBlank = line.text.trim().length === 0 && (!line.words || line.words.length === 0);

          if (isBlank) {
            return <div key={`${line.ms}-${idx}`} class="player-lyric-gap" aria-hidden="true" />;
          }

          return (
            <button
              key={`${line.ms}-${idx}`}
              ref={(el) => {
                lineRefs.current[idx] = el;
              }}
              type="button"
              class={`player-lyric-row ${distClass} ${centered ? 'is-centered' : ''}`}
              disabled={!canSeek && !centered}
              onClick={(ev) => {
                ev.stopPropagation();
                onLineTap(line.ms);
              }}
            >
              {isCurrent && line.words && line.words.length > 0 ? (
                <KaraokeLine
                  words={line.words}
                  posMsSig={posMsSig}
                  trackOffsetMs={trackOffsetMs}
                  nudgeMs={nudgeMs}
                />
              ) : (
                line.text
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}

/** Per-frame word-by-word karaoke fill, isolated to the single active lyric row. */
function KaraokeLine({
  words,
  posMsSig,
  trackOffsetMs,
  nudgeMs,
}: {
  words: readonly LyricWord[];
  posMsSig: ReadonlySignal<number>;
  trackOffsetMs: number | undefined;
  nudgeMs: number;
}) {
  const syncPosMs = computeSyncPosition(posMsSig.value, trackOffsetMs, nudgeMs);
  const reduced = prefersReducedMotion();
  const preservesWhitespace = words.some((w) => /\s/.test(w.text));

  return (
    <>
      {words.map((word, idx) => {
        const progress = computeWordProgress(word.ms, word.end, syncPosMs);
        const sep = !preservesWhitespace && idx < words.length - 1 ? ' ' : '';

        if (reduced) {
          const lit = syncPosMs >= word.ms;
          return (
            <span key={idx} class={`player-word ${lit ? 'is-sung' : 'is-unsung'}`}>
              {word.text}
              {sep}
            </span>
          );
        }

        if (progress <= 0) {
          return (
            <span key={idx} class="player-word is-unsung">
              {word.text}
              {sep}
            </span>
          );
        }
        if (progress >= 1) {
          return (
            <span key={idx} class="player-word is-sung">
              {word.text}
              {sep}
            </span>
          );
        }
        const pct = Math.round(progress * 100);
        return (
          <span key={idx} class="player-word is-filling" style={{ '--word-pct': `${pct}%` }}>
            {word.text}
            {sep}
          </span>
        );
      })}
    </>
  );
}

function PlayerQueueList({
  queue,
  playing,
  queueArtUrls,
}: {
  queue: PcQueueOn | null;
  playing: boolean;
  queueArtUrls: Record<string, string>;
}) {
  if (!queue || queue.items.length === 0) {
    return (
      <div class="player-lyrics-msg">
        <div class="player-status-badge">
          <Icon name="queue_music" size={26} />
        </div>
        <span class="type-title">{queue ? t('playerQueueEmpty') : t('loading')}</span>
      </div>
    );
  }

  return (
    <div class="player-queue-scroll" data-testid="player-queue-list">
      {queue.index >= 0 && (
        <div class="player-queue-header">
          <span class="type-caption">{t('mediaTabQueue')}</span>
          <span class="type-digits-soft">
            {queue.more
              ? `${queue.index + 1}`
              : t('playerQueuePosition', { current: queue.index + 1, total: queue.total })}
          </span>
        </div>
      )}
      <div class="player-queue-items">
        {queue.items.map((item, idx) => {
          const rowNum = queue.start + idx;
          const isCurrent = rowNum === queue.index;
          const isPlayed = rowNum < queue.index;
          const thumb = item.art ? queueArtUrls[item.art] : undefined;

          return (
            <button
              key={item.id}
              type="button"
              class={`player-queue-row ${isCurrent ? 'is-current' : ''} ${isPlayed ? 'is-played' : ''}`}
              aria-current={isCurrent ? 'true' : undefined}
              onClick={() => {
                if (isCurrent) {
                  linkHub.sendCmd('pcMedia', { a: playing ? 'pause' : 'play' });
                } else {
                  linkHub.sendCmd('pcQueue', { a: 'select', id: item.id });
                }
              }}
            >
              <span class="player-queue-thumb">
                {thumb ? (
                  <img src={thumb} alt="" />
                ) : (
                  <Icon name={isCurrent && playing ? 'graphic_eq' : 'music_note'} size={20} />
                )}
              </span>
              <span class="player-queue-text">
                <span class="type-title player-queue-title">{item.title}</span>
                {item.artist && <span class="player-queue-artist">{item.artist}</span>}
              </span>
              {item.length > 0 && (
                <span class="type-digits-soft player-queue-dur">{formatDuration(item.length)}</span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
}
