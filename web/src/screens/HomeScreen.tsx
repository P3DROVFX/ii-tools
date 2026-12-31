import { useEffect, useState } from 'preact/hooks';
import { t } from '../i18n';
import { canDecodeScreen, canMic, canWebcam } from '../link/capabilities';
import { linkHub } from '../link/hub';
import { computeMediaPosition, snapshotFromMedia } from '../link/mediaClock';
import { computeElapsedMs, computeRemainingMs, formatDuration } from '../link/timers';
import {
  audioSig,
  hasCap,
  helloSig,
  isLockedSig,
  isOnlineSig,
  mediaArtUrlsSig,
  modesSig,
  pcLiveSig,
  pcMediaSig,
  sessionSig,
  socketReasonSig,
  socketStatusSig,
  voiceSummarySig,
  wallpaperUrlSig,
  workspacesSig,
} from '../link/topics';
import type { AudioNode, PcLiveItem, PcMediaOn, VoiceSummaryMsg, WorkspacesMsg } from '../link/types';
import {
  BigSlider,
  BottomSheet,
  Caption,
  Card,
  DashedPill,
  FilledPill,
  Ornament,
  RowGroup,
  SectionHeader,
  ShapeBox,
  StateShape,
  TonalPill,
  ToolRow,
  WavyProgress,
} from '../ui/Design';
import { Icon } from '../ui/Icon';
import { useOptimistic } from '../ui/useOptimistic';
import { useSlider } from '../ui/useSlider';

export type SubScreen =
  | 'remote'
  | 'audio'
  | 'media'
  | 'player'
  | 'touchpad'
  | 'deck'
  | 'presenter'
  | 'perf'
  | 'timers'
  | 'clipboard'
  | 'send'
  | 'voice'
  | 'screen'
  | 'camera'
  | 'mic';

export function HomeScreen({
  onOpen,
  onOpenUnlock,
}: {
  onOpen: (screen: SubScreen) => void;
  onOpenUnlock: () => void;
}) {
  const status = socketStatusSig.value;
  const reason = socketReasonSig.value;
  const online = isOnlineSig.value;
  const locked = isLockedSig.value;
  const session = sessionSig.value;
  const hello = helloSig.value;
  const workspaces = workspacesSig.value;
  const modes = modesSig.value;
  const audio = audioSig.value;
  const media = pcMediaSig.value;
  const pcLive = pcLiveSig.value;
  const voiceSummary = voiceSummarySig.value;
  const wallpaper = wallpaperUrlSig.value;

  const [deviceSheetOpen, setDeviceSheetOpen] = useState(false);

  const hostName = hello?.name || session?.host || t('appName');
  const activeMode = modes?.list.find((m) => m.id === modes.active)?.name;
  const heroSubtitle = locked
    ? t('homeLocked')
    : [
        workspaces?.active ? t('homeWorkspace', { n: workspaces.active }) : null,
        activeMode || null,
      ]
        .filter(Boolean)
        .join(' · ');

  const statusText = !online
    ? reason === 'replaced'
      ? t('statusReplaced')
      : status === 'connecting'
        ? t('statusConnecting')
        : t('statusOffline')
    : locked
      ? t('statusLocked')
      : t('statusOnline');

  const canLock = online && hasCap('remote');

  const handleHeroLockClick = () => {
    if (!online) return;
    if (locked) {
      onOpenUnlock();
    } else {
      void linkHub.runCmd('lock').catch(() => {});
    }
  };

  if (!online) {
    const isReplaced = reason === 'replaced';
    return (
      <main class="page-scroll">
        <div class="top-bar">
          <div class="top-bar-title-wrap">
            <h1 class="type-xwide top-bar-title">{t('appName')}</h1>
          </div>
        </div>
        <Card tone="pane" class="grid-span-full">
          <Ornament shape="softBurst" size={260} top={-80} right={-70} opacity={0.1} />
          <div class="volume-card-body">
            <div class="hero-pill">
              <span class="status-dot is-offline" />
              <span class="type-title">{statusText}</span>
            </div>
            <h2 class="type-xwide" style={{ margin: 0, fontSize: '26px' }}>
              {isReplaced ? t('replacedTitle') : t('offlineTitle')}
            </h2>
            <p class="hint" style={{ margin: 0 }}>
              {isReplaced ? t('replacedBody') : t('offlineBody')}
            </p>
            <FilledPill
              text={t('retry')}
              icon="refresh"
              onClick={() => void linkHub.retry()}
              class="pill-full"
            />
          </div>
        </Card>
      </main>
    );
  }

  const outDevice = audio?.outputs.find((d) => d.id === audio.out) ?? audio?.outputs[0] ?? null;
  const micDevice = audio?.inputs.find((d) => d.id === audio.in) ?? audio?.inputs[0] ?? null;
  const screenCap = canDecodeScreen();
  const camCap = canWebcam();
  const micCap = canMic();
  const quickTools = [
    hasCap('touchpad') ? { id: 'touchpad' as const, label: t('toolTouchpad'), icon: 'touch_app', shape: 'cookie9' as const, supported: true, reason: undefined } : null,
    hasCap('deck') ? { id: 'deck' as const, label: t('toolDeck'), icon: 'dashboard', shape: 'cookie12' as const, supported: true, reason: undefined } : null,
    hasCap('present') ? { id: 'presenter' as const, label: t('toolPresenter'), icon: 'co_present', shape: 'clover4' as const, supported: true, reason: undefined } : null,
    hasCap('remote') ? { id: 'remote' as const, label: t('toolRemote'), icon: 'settings_remote', shape: 'sunny' as const, supported: true, reason: undefined } : null,
    hasCap('audio') ? { id: 'audio' as const, label: t('toolAudio'), icon: 'speaker', shape: 'softBurst' as const, supported: true, reason: undefined } : null,
    hasCap('pcMedia') ? { id: 'media' as const, label: t('toolMedia'), icon: 'music_note', shape: 'flower' as const, supported: true, reason: undefined } : null,
    hasCap('screen') && hasCap('screenWifi')
      ? { id: 'screen' as const, label: t('toolScreen'), icon: 'desktop_windows', shape: 'cookie12' as const, supported: screenCap.supported, reason: screenCap.supported ? undefined : t('screenErrNoWebCodecs') }
      : null,
    hasCap('camera')
      ? { id: 'camera' as const, label: t('toolCamera'), icon: 'videocam', shape: 'clover4' as const, supported: camCap.supported, reason: camCap.supported ? undefined : camCap.reason === 'videoEncoder' ? t('cameraErrNoEncoder') : t('cameraErrNoApi') }
      : null,
    hasCap('mic')
      ? { id: 'mic' as const, label: t('toolMic'), icon: 'mic', shape: 'sunny' as const, supported: micCap.supported, reason: micCap.supported ? undefined : micCap.reason === 'audioWorklet' ? t('micErrNoWorklet') : t('micErrNoApi') }
      : null,
  ].filter((x): x is NonNullable<typeof x> => x !== null);

  return (
    <main class="page-scroll">
      <div class="top-bar">
        <div class="top-bar-title-wrap">
          <h1 class="type-xwide top-bar-title">{t('appName')}</h1>
        </div>
      </div>

      <div class="dashboard-grid">
        {/* 1. PC Hero */}
        <Card tone="primary-container" class="hero-card grid-span-full">
          {wallpaper ? (
            <img class="hero-wallpaper" src={wallpaper} alt="" />
          ) : (
            <>
              <Ornament shape="cookie12" size={340} top={-110} right={-110} opacity={0.14} />
              <Ornament shape="flower" size={220} bottom={-90} left={-80} opacity={0.08} />
            </>
          )}

          <div class="hero-pill">
            <span class={`status-dot ${locked ? 'is-locked' : ''}`} />
            <span class="type-title">{statusText}</span>
          </div>

          <div class="hero-footer">
            <div class="hero-info">
              <span class="type-xwide hero-host">{hostName}</span>
              {heroSubtitle && <span class="type-live hero-sub">{heroSubtitle}</span>}
            </div>

            {canLock && (
              <button
                type="button"
                class={`hero-lock-btn ${locked ? 'is-locked' : ''}`}
                onClick={handleHeroLockClick}
                data-testid="hero-lock-btn"
              >
                <StateShape
                  active={locked}
                  size={44}
                  color={locked ? 'var(--m3-tertiary-container)' : 'var(--m3-primary-container)'}
                  fg={locked ? 'var(--m3-on-tertiary-container)' : 'var(--m3-on-primary-container)'}
                  on="cookie9"
                >
                  <Icon name={locked ? 'lock_open_right' : 'lock'} size={22} />
                </StateShape>
                <span class="type-title" style={{ fontSize: '13px' }}>
                  {locked ? t('homeUnlock') : t('homeLock')}
                </span>
              </button>
            )}
          </div>
        </Card>

        {locked && (
          <Card tone="pane" class="grid-span-full">
            <div class="volume-card-body">
              <p class="hint" style={{ margin: 0 }}>
                {t('toolsLockedHint')}
              </p>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                <FilledPill
                  text={t('homeUnlock')}
                  icon="lock_open_right"
                  onClick={onOpenUnlock}
                  class="pill-full"
                />
                {hasCap('touchpad') && (
                  <TonalPill
                    text={t('toolTouchpad')}
                    icon="touch_app"
                    onClick={() => onOpen('touchpad')}
                    class="pill-full"
                  />
                )}
              </div>
            </div>
          </Card>
        )}

        {/* 2. Media Card */}
        {!locked && hasCap('pcMedia') && media && (
          <HomeMediaCard
            media={media}
            onOpen={() => onOpen('media')}
            onOpenPlayer={() => onOpen('player')}
          />
        )}

        {/* 3. Live Activity Card */}
        {!locked && hasCap('pcLive') && pcLive.length > 0 && (
          <HomeLiveCard
            items={pcLive}
            onOpenTimers={hasCap('focus') ? () => onOpen('timers') : undefined}
          />
        )}

        {/* 4. Voice Call Summary Card */}
        {!locked && hasCap('voice') && voiceSummary?.inCall && (
          <HomeVoiceCard summary={voiceSummary} onOpen={() => onOpen('voice')} />
        )}

        {/* 3. Volume Card */}
        {!locked && hasCap('audio') && outDevice && (
          <HomeVolumeCard
            key={outDevice.id}
            output={outDevice}
            mic={micDevice}
            onOpenAudio={() => onOpen('audio')}
            onOpenDevices={() => setDeviceSheetOpen(true)}
          />
        )}

        {/* 4. Workspaces Row */}
        {!locked && hasCap('workspaces') && workspaces && (
          <Card tone="pane" class="grid-span-full">
            <div class="volume-card-body">
              <Caption text={t('homeWorkspaces')} />
              <WorkspacesRow ws={workspaces} />
            </div>
          </Card>
        )}

        {/* 5. Quick Tools */}
        {!locked && quickTools.length > 0 && (
          <div class="grid-span-full" style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
            <SectionHeader title={t('homeTools')} />
            <Card tone="pane">
              <div class="tools-strip">
                {quickTools.map((tool) => (
                  <button
                    key={tool.id}
                    type="button"
                    class={`round-action ${tool.supported ? '' : 'is-disabled'}`}
                    disabled={!tool.supported}
                    title={tool.reason}
                    data-testid={`quick-tool-${tool.id}`}
                    onClick={() => onOpen(tool.id)}
                  >
                    <ShapeBox
                      shape={tool.shape}
                      size={64}
                      color={tool.supported ? 'var(--m3-secondary-container)' : 'var(--m3-surface-container-highest)'}
                      fg={tool.supported ? 'var(--m3-on-secondary-container)' : 'var(--m3-on-surface-variant)'}
                    >
                      <Icon name={tool.icon} size={26} />
                    </ShapeBox>
                    <span class="type-title round-action-label">{tool.label}</span>
                  </button>
                ))}
              </div>
            </Card>
          </div>
        )}
      </div>

      {audio && (
        <BottomSheet
          open={deviceSheetOpen}
          title={t('audioSheetTitle')}
          onClose={() => setDeviceSheetOpen(false)}
        >
          <RowGroup>
            {audio.outputs.map((dev) => {
              const selected = dev.id === audio.out;
              return (
                <ToolRow
                  key={dev.id}
                  title={dev.name}
                  summary={selected ? `${Math.round(dev.vol * 100)}%` : undefined}
                  icon="speaker"
                  active={selected}
                  trailing={selected ? <Icon name="check" size={20} /> : undefined}
                  onClick={() => {
                    if (!selected) linkHub.sendCmd('default', dev.id);
                    setDeviceSheetOpen(false);
                  }}
                />
              );
            })}
          </RowGroup>
          <DashedPill
            text={t('audioAll')}
            icon="arrow_forward"
            onClick={() => {
              setDeviceSheetOpen(false);
              onOpen('audio');
            }}
            class="pill-full"
          />
        </BottomSheet>
      )}
    </main>
  );
}

function HomeMediaCard({
  media,
  onOpen,
  onOpenPlayer,
}: {
  media: PcMediaOn;
  onOpen: () => void;
  onOpenPlayer: () => void;
}) {
  const artUrl = media.art ? mediaArtUrlsSig.value[media.art] : undefined;
  const [now, setNow] = useState(() => Date.now());
  const [snap, setSnap] = useState(() => snapshotFromMedia(media, Date.now()));

  useEffect(() => {
    const tNow = Date.now();
    setSnap(snapshotFromMedia(media, tNow));
    setNow(tNow);
  }, [media.id, media.position, media.playing, media.rate, media.length]);

  useEffect(() => {
    if (!media.playing) return;
    const id = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(id);
  }, [media.playing]);

  const pos = computeMediaPosition(snap, now);
  const fraction = media.length > 0 ? pos / media.length : 0;

  return (
    <Card tone="secondary-container" data-testid="home-media-card">
      {artUrl ? (
        <>
          <img class="media-bg-art" src={artUrl} alt="" />
          <div class="media-bg-scrim" aria-hidden="true" />
        </>
      ) : (
        <Ornament shape="softBurst" size={240} top={-90} right={-50} opacity={0.1} />
      )}
      <div class="media-card-body">
        <div class="media-top-row">
          <span class="media-badge">
            <Icon name="music_note" size={16} />
          </span>
          <Caption text={media.app || t('mediaTitle')} />
          <span style={{ flex: 1 }} />
          <button
            type="button"
            class="icon-btn"
            aria-label={t('toolPlayer')}
            onClick={onOpenPlayer}
            data-testid="home-media-player-mp3"
          >
            <Icon name="graphic_eq" size={20} />
          </button>
          <button type="button" class="icon-btn" aria-label={t('homeMediaOpen')} onClick={onOpen}>
            <Icon name="lyrics" size={20} />
          </button>
        </div>

        <div class="media-main-row">
          <button type="button" class="media-meta" style={{ textAlign: 'left' }} onClick={onOpen}>
            <span class="type-wide media-title">{media.title || t('homeMediaEmpty')}</span>
            {media.artist && <span class="media-artist">{media.artist}</span>}
          </button>

          <button
            type="button"
            class={`media-play-btn ${media.playing ? 'is-playing' : ''}`}
            aria-label={media.playing ? t('mediaPause') : t('mediaPlay')}
            onClick={() => linkHub.sendCmd('pcMedia', { a: media.playing ? 'pause' : 'play' })}
            data-testid="home-media-play"
          >
            <Icon name={media.playing ? 'pause_fill1' : 'play_arrow_fill1'} size={28} />
          </button>
        </div>

        <div class="media-transport">
          <button
            type="button"
            class="icon-btn"
            aria-label={t('mediaPrevious')}
            disabled={!media.canPrevious}
            onClick={() => linkHub.sendCmd('pcMedia', { a: 'previous' })}
          >
            <Icon name="skip_previous_fill1" size={22} />
          </button>
          <WavyProgress fraction={fraction} playing={media.playing} />
          <button
            type="button"
            class="icon-btn"
            aria-label={t('mediaNext')}
            disabled={!media.canNext}
            onClick={() => linkHub.sendCmd('pcMedia', { a: 'next' })}
          >
            <Icon name="skip_next_fill1" size={22} />
          </button>
        </div>
      </div>
    </Card>
  );
}

function HomeVolumeCard({
  output,
  mic,
  onOpenAudio,
  onOpenDevices,
}: {
  output: AudioNode;
  mic: AudioNode | null;
  onOpenAudio: () => void;
  onOpenDevices: () => void;
}) {
  const slider = useSlider(output.vol, (vol) => {
    linkHub.sendCmd('volume', { id: output.id, vol });
  });
  const pct = Math.round(slider.value * 100);

  return (
    <Card tone="pane">
      <div class="volume-card-body">
        <button type="button" class="volume-digits-row" onClick={onOpenAudio}>
          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start' }}>
            <Caption text={t('homeVolume')} />
            <div class="volume-digits">
              <span class="type-digits volume-number" data-testid="home-volume-pct">
                {pct}
              </span>
              <span class="type-digits-soft volume-unit">%</span>
            </div>
          </div>
          <Icon name="arrow_forward" size={22} />
        </button>

        <BigSlider
          value={slider.value}
          onDrag={slider.onDrag}
          onEnd={slider.onEnd}
          label={t('audioVolume')}
          icon={output.mute ? 'volume_off' : 'volume_up'}
          disabled={output.mute}
        />

        <div class="split-btn-row">
          <div class={`split-btn ${output.mute ? 'is-muted' : ''}`}>
            <button
              type="button"
              class="split-btn-main"
              onClick={() => linkHub.sendCmd('mute', { id: output.id, mute: !output.mute })}
            >
              <Icon name={output.mute ? 'volume_off' : 'speaker'} size={20} />
              <span class="type-title" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {output.name}
              </span>
            </button>
            <button
              type="button"
              class="split-btn-arrow"
              aria-label={t('audioOutputs')}
              onClick={onOpenDevices}
            >
              <Icon name="keyboard_arrow_down" size={20} />
            </button>
          </div>

          {mic && (
            <div class={`split-btn is-tertiary ${mic.mute ? 'is-muted' : ''}`}>
              <button
                type="button"
                class="split-btn-main"
                onClick={() => linkHub.sendCmd('mute', { id: mic.id, mute: !mic.mute })}
              >
                <Icon name={mic.mute ? 'mic_off' : 'mic'} size={20} />
                <span class="type-title" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {mic.mute ? t('homeMuted') : mic.name}
                </span>
              </button>
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}

function WorkspacesRow({ ws }: { ws: WorkspacesMsg }) {
  const wsOpt = useOptimistic(ws.active);

  const winMap = new Map(ws.list.map((item) => [item.id, item.windows]));
  const ids = Array.from(
    new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, ...ws.list.map((w) => w.id).filter((id) => id > 10)]),
  ).sort((a, b) => a - b);

  const current = wsOpt.value;

  return (
    <div class="ws-strip" role="group" aria-label={t('homeWorkspaces')}>
      {ids.map((id) => {
        const count = winMap.get(id) ?? 0;
        const active = id === current;
        return (
          <button
            key={id}
            type="button"
            class={`ws-cell ${active ? 'is-active' : count > 0 ? 'has-windows' : ''}`}
            aria-pressed={active}
            aria-label={t('homeWorkspace', { n: id })}
            data-testid={`ws-btn-${id}`}
            onClick={() => {
              if (active) return;
              wsOpt.set(id);
              linkHub.sendCmd('workspace', id);
            }}
          >
            <span class={count > 0 || active ? 'type-digits' : 'type-digits-soft'} style={{ fontSize: '30px' }}>
              {id}
            </span>
            {count > 0 && (
              <span class="ws-dots" aria-hidden="true">
                {Array.from({ length: Math.min(count, 5) }).map((_, idx) => (
                  <span key={idx} class="ws-dot" />
                ))}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

function HomeLiveCard({
  items,
  onOpenTimers,
}: {
  items: PcLiveItem[];
  onOpenTimers?: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());
  const ticking = items.some((i) => !i.paused && (i.kind === 'timer' || i.kind === 'stopwatch' || i.kind === 'record'));

  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [ticking]);

  return (
    <Card tone="tertiary-container" class="grid-span-full" data-testid="home-live-card">
      <div class="volume-card-body">
        <div class="display-header-row">
          <Caption text={t('homeLiveActivity')} />
          {onOpenTimers && (
            <button type="button" class="icon-btn" aria-label={t('timersTitle')} onClick={onOpenTimers}>
              <Icon name="arrow_forward" size={20} />
            </button>
          )}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
          {items.map((item) => {
            const timeText =
              item.kind === 'timer'
                ? formatDuration(computeRemainingMs(item, now), true)
                : item.kind === 'stopwatch' || item.kind === 'record'
                  ? formatDuration(computeElapsedMs(item, now), false)
                  : item.text ?? '';
            return (
              <div key={item.id} class="live-item-row">
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div class="type-title" style={{ fontSize: '15px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {item.title}
                  </div>
                  {item.text && item.kind !== 'progress' && (
                    <div class="type-live" style={{ fontSize: '12px', opacity: 0.85 }}>
                      {item.text}
                    </div>
                  )}
                </div>
                {timeText && (
                  <span class="type-digits" style={{ fontSize: '24px' }}>
                    {timeText}
                  </span>
                )}
                {item.actions && item.actions.length > 0 && (
                  <div style={{ display: 'flex', gap: '6px' }}>
                    {item.actions.slice(0, 2).map((act) => (
                      <button
                        key={act.id}
                        type="button"
                        class="kbd-chip"
                        onClick={() => linkHub.sendCmd('live', { id: item.id, action: act.id })}
                      >
                        {act.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </Card>
  );
}

function HomeVoiceCard({ summary, onOpen }: { summary: VoiceSummaryMsg; onOpen: () => void }) {
  return (
    <Card tone="secondary-container" onClick={onOpen} data-testid="home-voice-card">
      <div class="volume-card-body">
        <div class="display-header-row">
          <div style={{ display: 'flex', alignItems: 'center', gap: '10px', minWidth: 0 }}>
            <Icon name="headset_mic" size={22} />
            <div style={{ minWidth: 0, textAlign: 'left' }}>
              <Caption text={t('voiceInCall')} />
              <div class="type-wide" style={{ fontSize: '18px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {summary.channel || t('voiceTitle')}
              </div>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            {summary.mute && <Icon name="mic_off" size={18} />}
            {summary.deaf && <Icon name="headset_off" size={18} />}
            <Icon name="chevron_right" size={20} />
          </div>
        </div>
      </div>
    </Card>
  );
}
