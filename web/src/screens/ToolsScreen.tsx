import { t } from '../i18n';
import { canDecodeScreen, canMic, canWebcam } from '../link/capabilities';
import { canScreenExtend, canScreenMirror, hasCap, isLockedSig, isOnlineSig } from '../link/topics';
import { Hint, RowGroup, ToolRow } from '../ui/Design';
import { Icon } from '../ui/Icon';
import type { SubScreen } from './HomeScreen';

export function ToolsScreen({ onOpen }: { onOpen: (screen: SubScreen) => void }) {
  const online = isOnlineSig.value;
  const locked = isLockedSig.value;
  const screenCap = canDecodeScreen();
  const camCap = canWebcam();
  const micCap = canMic();

  type ToolItem = {
    id: SubScreen;
    title: string;
    summary: string;
    icon: string;
    available: boolean;
    supported?: boolean;
    usableWhileLocked?: boolean;
  };

  const all: ToolItem[] = [
    {
      id: 'touchpad',
      title: t('toolTouchpad'),
      summary: t('toolTouchpadSummary'),
      icon: 'touch_app',
      available: hasCap('touchpad'),
      usableWhileLocked: true,
    },
    {
      id: 'deck',
      title: t('toolDeck'),
      summary: t('toolDeckSummary'),
      icon: 'dashboard',
      available: hasCap('deck'),
    },
    {
      id: 'presenter',
      title: t('toolPresenter'),
      summary: t('toolPresenterSummary'),
      icon: 'co_present',
      available: hasCap('present'),
    },
    {
      id: 'remote',
      title: t('toolRemote'),
      summary: t('toolRemoteSummary'),
      icon: 'settings_remote',
      available: hasCap('remote'),
    },
    {
      id: 'audio',
      title: t('toolAudio'),
      summary: t('toolAudioSummary'),
      icon: 'speaker',
      available: hasCap('audio'),
    },
    {
      id: 'media',
      title: t('toolMedia'),
      summary: t('toolMediaSummary'),
      icon: 'music_note',
      available: hasCap('pcMedia'),
    },
    {
      id: 'player',
      title: t('toolPlayer'),
      summary: t('toolPlayerSummary'),
      icon: 'graphic_eq',
      available: hasCap('pcMedia'),
    },
    {
      id: 'perf',
      title: t('toolPerf'),
      summary: t('toolPerfSummary'),
      icon: 'monitoring',
      available: hasCap('perf'),
    },
    {
      id: 'timers',
      title: t('toolTimers'),
      summary: t('toolTimersSummary'),
      icon: 'timer',
      available: hasCap('focus'),
    },
    {
      id: 'clipboard',
      title: t('toolClipboard'),
      summary: t('toolClipboardSummary'),
      icon: 'content_paste',
      available: hasCap('clip') || hasCap('clipHistory'),
    },
    {
      id: 'send',
      title: t('toolSend'),
      summary: t('toolSendSummary'),
      icon: 'upload_file',
      available: hasCap('share') || hasCap('wallpaper'),
    },
    {
      id: 'voice',
      title: t('toolVoice'),
      summary: t('toolVoiceSummary'),
      icon: 'headset_mic',
      available: hasCap('voice'),
    },
    {
      id: 'screen',
      title: t('toolScreen'),
      summary: screenCap.supported ? t('toolScreenSummary') : t('screenErrNoWebCodecs'),
      icon: 'desktop_windows',
      available: (canScreenMirror() || canScreenExtend()) && hasCap('screenWifi'),
      supported: screenCap.supported,
    },
    {
      id: 'camera',
      title: t('toolCamera'),
      summary: camCap.supported
        ? t('toolCameraSummary')
        : camCap.reason === 'videoEncoder'
          ? t('cameraErrNoEncoder')
          : t('cameraErrNoApi'),
      icon: 'videocam',
      available: hasCap('camera'),
      supported: camCap.supported,
    },
    {
      id: 'mic',
      title: t('toolMic'),
      summary: micCap.supported
        ? t('toolMicSummary')
        : micCap.reason === 'audioWorklet'
          ? t('micErrNoWorklet')
          : t('micErrNoApi'),
      icon: 'mic',
      available: hasCap('mic'),
      supported: micCap.supported,
    },
  ];
  const items = all.filter((item) => item.available);

  return (
    <main class="page-scroll">
      <div class="top-bar">
        <div class="top-bar-title-wrap">
          <h1 class="type-xwide top-bar-title">{t('toolsTitle')}</h1>
          <span class="type-live top-bar-sub">{t('toolsSubtitle')}</span>
        </div>
      </div>

      {locked && <Hint text={t('toolsLockedHint')} />}

      {items.length === 0 ? (
        <Hint text={t('toolsEmpty')} />
      ) : (
        <RowGroup>
          {items.map((item) => {
            const unsupported = item.supported === false;
            const disabled = unsupported || !online || (locked && !item.usableWhileLocked);
            return (
              <ToolRow
                key={item.id}
                title={item.title}
                summary={item.summary}
                icon={item.icon}
                tint={unsupported ? 'secondary' : 'primary'}
                disabled={disabled}
                trailing={unsupported ? undefined : <Icon name="chevron_right" size={20} />}
                onClick={() => onOpen(item.id)}
              />
            );
          })}
        </RowGroup>
      )}
    </main>
  );
}
