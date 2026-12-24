import { useEffect, useRef, useState } from 'preact/hooks';
import { t } from '../i18n';
import { linkHub } from '../link/hub';
import { findActiveLyricIndex, formatDuration } from '../link/mediaClock';
import { BigSlider, Card, Hint, RowGroup, TonalPill } from '../ui/Design';
import { Icon } from '../ui/Icon';
import { usePcMedia } from '../ui/usePcMedia';
import { useSlider } from '../ui/useSlider';

type MediaTab = 'player' | 'lyrics' | 'queue';

export function MediaScreen({
  onBack,
  onOpenPlayer,
}: {
  onBack: () => void;
  onOpenPlayer?: () => void;
}) {
  const [tab, setTab] = useState<MediaTab>('player');
  const activeLyricRef = useRef<HTMLDivElement | null>(null);

  const { online, locked, hasMediaCap, media, lyrics, queue, coverUrl, queueArtUrls, posMsSig } =
    usePcMedia({ wantQueueArt: tab === 'queue', clockMode: 'interval' });

  const posMs = posMsSig.value;
  const lengthMs = media?.length ?? 0;
  const serverRatio = lengthMs > 0 ? posMs / lengthMs : 0;

  const seekSlider = useSlider(
    serverRatio,
    (ratio) => {
      if (!media || !media.canSeek || lengthMs <= 0) return;
      linkHub.sendCmd('pcMedia', { a: 'seek', value: Math.round(ratio * lengthMs) });
    },
    { sendOnReleaseOnly: true, echoIgnoreMs: 1_500 },
  );

  // When a new pcMedia snapshot arrives, accept its position immediately (ending any 1.5 s post-seek hold).
  useEffect(() => {
    if (!media) return;
    const nextRatio = media.length > 0 ? media.position / media.length : 0;
    seekSlider.acceptServerNow(nextRatio);
  }, [media, seekSlider.acceptServerNow]);

  const activeLyricIdx =
    lyrics?.state === 'synced' && lyrics.lines
      ? findActiveLyricIndex(lyrics.lines, posMs, lyrics.offset ?? 0)
      : -1;

  useEffect(() => {
    if (tab === 'lyrics' && activeLyricIdx >= 0 && activeLyricRef.current) {
      const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      activeLyricRef.current.scrollIntoView({
        block: 'center',
        behavior: reduced ? 'auto' : 'smooth',
      });
    }
  }, [tab, activeLyricIdx]);

  return (
    <main class="page-scroll">
      <div class="top-bar">
        <button type="button" class="icon-btn icon-btn-pane" aria-label={t('back')} onClick={onBack}>
          <Icon name="arrow_back" size={22} />
        </button>
        <div class="top-bar-title-wrap">
          <h1 class="type-xwide top-bar-title">{t('mediaTitle')}</h1>
          {!locked && media?.app && <span class="type-live top-bar-sub">{media.app}</span>}
        </div>
        {onOpenPlayer && online && !locked && hasMediaCap && (
          <TonalPill text={t('toolPlayer')} icon="graphic_eq" onClick={onOpenPlayer} />
        )}
      </div>

      {!online ? (
        <Hint text={t('offlineBody')} />
      ) : locked ? (
        <Hint text={t('toolsLockedHint')} />
      ) : !hasMediaCap ? (
        <Hint text={t('mediaDisabled')} />
      ) : !media ? (
        <Card tone="pane">
          <div class="volume-card-body">
            <Hint text={t('homeMediaEmpty')} />
          </div>
        </Card>
      ) : (
        <>
          <div class="media-tabs" role="tablist">
            {(
              [
                ['player', t('mediaTabPlayer'), 'music_note'],
                ['lyrics', t('mediaTabLyrics'), 'lyrics'],
                ['queue', t('mediaTabQueue'), 'queue_music'],
              ] as const
            ).map(([id, label, icon]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                class={`media-tab ${tab === id ? 'is-active' : ''}`}
                onClick={() => setTab(id)}
              >
                <Icon name={icon} size={18} />
                <span class="type-title" style={{ fontSize: '14px' }}>
                  {label}
                </span>
              </button>
            ))}
          </div>

          {tab === 'player' && (
            <Card tone="pane">
              <div class="volume-card-body" style={{ gap: '18px' }}>
                <div class="media-cover-wrap">
                  {coverUrl ? (
                    <img class="media-cover-img" src={coverUrl} alt={media.title} />
                  ) : (
                    <Icon name="music_note_fill1" size={72} />
                  )}
                </div>

                <div>
                  <div class="type-xwide" style={{ fontSize: '26px' }}>
                    {media.title}
                  </div>
                  <div class="type-live" style={{ fontSize: '16px', color: 'var(--m3-on-surface-variant)' }}>
                    {[media.artist, media.album].filter(Boolean).join(' · ')}
                  </div>
                </div>

                <div>
                  <BigSlider
                    value={seekSlider.value}
                    onDrag={seekSlider.onDrag}
                    onEnd={seekSlider.onEnd}
                    label={t('mediaSeek')}
                    valueText={`${formatDuration(Math.round(seekSlider.value * lengthMs))} / ${formatDuration(lengthMs)}`}
                    height={26}
                    disabled={!media.canSeek || lengthMs <= 0}
                  />
                  <div class="media-times type-digits-soft">
                    <span>{formatDuration(Math.round(seekSlider.value * lengthMs))}</span>
                    <span>{formatDuration(lengthMs)}</span>
                  </div>
                </div>

                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '20px' }}>
                  <button
                    type="button"
                    class="icon-btn icon-btn-field"
                    style={{ width: '56px', height: '56px' }}
                    aria-label={t('mediaPrevious')}
                    disabled={!media.canPrevious}
                    onClick={() => linkHub.sendCmd('pcMedia', { a: 'previous' })}
                  >
                    <Icon name="skip_previous_fill1" size={28} />
                  </button>

                  <button
                    type="button"
                    class={`media-play-btn ${media.playing ? 'is-playing' : ''}`}
                    style={{ width: '76px', height: '76px', borderRadius: media.playing ? '24px' : '38px' }}
                    aria-label={media.playing ? t('mediaPause') : t('mediaPlay')}
                    onClick={() => linkHub.sendCmd('pcMedia', { a: media.playing ? 'pause' : 'play' })}
                    data-testid="media-play-btn"
                  >
                    <Icon name={media.playing ? 'pause_fill1' : 'play_arrow_fill1'} size={36} />
                  </button>

                  <button
                    type="button"
                    class="icon-btn icon-btn-field"
                    style={{ width: '56px', height: '56px' }}
                    aria-label={t('mediaNext')}
                    disabled={!media.canNext}
                    onClick={() => linkHub.sendCmd('pcMedia', { a: 'next' })}
                  >
                    <Icon name="skip_next_fill1" size={28} />
                  </button>
                </div>
              </div>
            </Card>
          )}

          {tab === 'lyrics' && (
            <Card tone="pane">
              <div class="volume-card-body">
                {!lyrics || lyrics.state === 'searching' ? (
                  <Hint text={t('mediaLyricsSearching')} />
                ) : lyrics.state === 'instrumental' ? (
                  <Hint text={t('mediaLyricsInstrumental')} />
                ) : lyrics.state === 'synced' && lyrics.lines && lyrics.lines.length > 0 ? (
                  <div class="lyrics-list">
                    {lyrics.lines.map((line, idx) => {
                      const active = idx === activeLyricIdx;
                      return (
                        <div
                          key={`${line.ms}-${idx}`}
                          ref={active ? activeLyricRef : undefined}
                          class={`type-wide lyric-line ${active ? 'is-active' : ''}`}
                        >
                          {line.words && line.words.length > 0
                            ? line.words.map((w, wi) => (
                                <span
                                  key={wi}
                                  class={`lyric-word ${active && posMs + (lyrics.offset ?? 0) >= w.ms ? 'is-lit' : ''}`}
                                >
                                  {w.text}
                                </span>
                              ))
                            : line.text}
                        </div>
                      );
                    })}
                  </div>
                ) : lyrics.state === 'plain' && lyrics.plain ? (
                  <pre
                    class="type-title"
                    style={{ margin: 0, whiteSpace: 'pre-wrap', fontFamily: 'inherit', fontSize: '17px', lineHeight: 1.6 }}
                  >
                    {lyrics.plain}
                  </pre>
                ) : (
                  <Hint text={t('mediaLyricsNone')} />
                )}
              </div>
            </Card>
          )}

          {tab === 'queue' && (
            <>
              {!queue || queue.items.length === 0 ? (
                <Hint text={t('mediaQueueEmpty')} />
              ) : (
                <>
                  <Hint text={t('mediaQueueUpNext', { n: queue.total })} />
                  <RowGroup>
                    {queue.items.map((item, idx) => {
                      const rowNum = queue.start + idx;
                      const current = rowNum === queue.index;
                      const thumb = item.art ? queueArtUrls[item.art] : undefined;
                      return (
                        <button
                          key={item.id}
                          type="button"
                          class={`tool-row ${current ? 'tool-row-active' : ''}`}
                          onClick={() => linkHub.sendCmd('pcQueue', { a: 'select', id: item.id })}
                        >
                          <span class="queue-thumb">
                            {thumb ? (
                              <img src={thumb} alt="" style={{ width: '100%', height: '100%', objectFit: 'cover' }} />
                            ) : (
                              <Icon name="music_note" size={20} />
                            )}
                          </span>
                          <span class="tool-row-text">
                            <span class="type-title tool-row-title">{item.title}</span>
                            <span class="tool-row-summary">{item.artist}</span>
                          </span>
                          <span class="type-digits-soft" style={{ fontSize: '14px', opacity: 0.8 }}>
                            {formatDuration(item.length)}
                          </span>
                        </button>
                      );
                    })}
                  </RowGroup>
                </>
              )}
            </>
          )}
        </>
      )}
    </main>
  );
}
