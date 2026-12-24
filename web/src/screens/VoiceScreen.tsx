import { useEffect, useState } from 'preact/hooks';
import { t } from '../i18n';
import { linkHub } from '../link/hub';
import { formatDuration } from '../link/timers';
import {
  hasCap,
  isLockedSig,
  isOnlineSig,
  voiceAvatarUrlsSig,
  voiceSig,
  voiceSpeakSig,
} from '../link/topics';
import type { VoiceUser } from '../link/types';
import {
  BigSlider,
  Caption,
  Card,
  FilledPill,
  GroupHeader,
  Hint,
  StateShape,
  TonalPill,
} from '../ui/Design';
import { Icon } from '../ui/Icon';
import { useSlider } from '../ui/useSlider';

export default function VoiceScreen({ onBack }: { onBack: () => void }) {
  const online = isOnlineSig.value;
  const locked = isLockedSig.value;
  const supported = hasCap('voice');
  const voice = voiceSig.value;
  const speakingIds = voiceSpeakSig.value;
  const avatars = voiceAvatarUrlsSig.value;

  const [now, setNow] = useState(() => Date.now());
  const [expandedUid, setExpandedUid] = useState<string | null>(null);

  // Subscribe to full voice state only while this screen is visible and unlocked.
  useEffect(() => {
    if (!online || locked || !supported) return;
    const syncSub = () => {
      const visible = typeof document === 'undefined' || document.visibilityState === 'visible';
      linkHub.subscribe('voice', visible);
    };
    const onHide = () => linkHub.subscribe('voice', false);
    syncSub();
    document.addEventListener('visibilitychange', syncSub);
    window.addEventListener('pagehide', onHide);
    return () => {
      document.removeEventListener('visibilitychange', syncSub);
      window.removeEventListener('pagehide', onHide);
      linkHub.subscribe('voice', false);
    };
  }, [online, locked, supported]);

  const inCall = Boolean(voice?.channel);
  useEffect(() => {
    if (!inCall || !voice?.since) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [inCall, voice?.since]);

  const runVoice = (arg: Record<string, unknown>) => {
    if (!online || locked) return;
    void linkHub.runCmd('voice', arg).catch(() => {});
  };

  const elapsedMs = voice?.since && voice.since > 0 ? Math.max(0, now - voice.since) : 0;

  return (
    <main class="page-scroll">
      <div class="top-bar">
        <button type="button" class="icon-btn icon-btn-pane" aria-label={t('back')} onClick={onBack}>
          <Icon name="arrow_back" size={22} />
        </button>
        <div class="top-bar-title-wrap">
          <h1 class="type-xwide top-bar-title">{t('voiceTitle')}</h1>
          {voice?.channel && (
            <span class="type-live top-bar-sub">
              {voice.channel.name}
              {elapsedMs > 0 ? ` · ${formatDuration(elapsedMs)}` : ''}
            </span>
          )}
        </div>
      </div>

      {!online ? (
        <Hint text={t('offlineBody')} />
      ) : locked ? (
        <Hint text={t('toolsLockedHint')} />
      ) : !supported ? (
        <Hint text={t('voiceDisabled')} />
      ) : !voice ? (
        <Hint text={t('loading')} />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }} data-testid="voice-content">
          {voice.channel ? (
            <Card tone="primary-container">
              <div class="volume-card-body">
                <div class="display-header-row">
                  <div>
                    <Caption text={t('voiceInCall')} />
                    <div class="type-xwide" style={{ fontSize: '24px' }}>
                      {voice.channel.name}
                    </div>
                  </div>
                  {elapsedMs > 0 && (
                    <span class="type-digits" style={{ fontSize: '24px' }}>
                      {formatDuration(elapsedMs)}
                    </span>
                  )}
                </div>

                <div class="bento-top">
                  <button
                    type="button"
                    class={`voice-big-btn ${voice.self.mute ? 'is-off' : ''}`}
                    aria-pressed={voice.self.mute}
                    data-testid="voice-mute-btn"
                    onClick={() => runVoice({ a: 'mute', on: !voice.self.mute })}
                  >
                    <StateShape
                      active={voice.self.mute}
                      size={52}
                      color={voice.self.mute ? 'var(--m3-error)' : 'var(--m3-primary)'}
                      fg={voice.self.mute ? 'var(--m3-on-error)' : 'var(--m3-on-primary)'}
                      on="softBurst"
                    >
                      <Icon name={voice.self.mute ? 'mic_off' : 'mic_fill1'} size={24} />
                    </StateShape>
                    <span class="type-title" style={{ fontSize: '15px' }}>
                      {voice.self.mute ? t('voiceMuted') : t('voiceMute')}
                    </span>
                  </button>

                  <button
                    type="button"
                    class={`voice-big-btn ${voice.self.deaf ? 'is-off' : ''}`}
                    aria-pressed={voice.self.deaf}
                    data-testid="voice-deaf-btn"
                    onClick={() => runVoice({ a: 'deaf', on: !voice.self.deaf })}
                  >
                    <StateShape
                      active={voice.self.deaf}
                      size={52}
                      color={voice.self.deaf ? 'var(--m3-error)' : 'var(--m3-primary)'}
                      fg={voice.self.deaf ? 'var(--m3-on-error)' : 'var(--m3-on-primary)'}
                      on="cookie9"
                    >
                      <Icon name={voice.self.deaf ? 'headset_off' : 'headphones'} size={24} />
                    </StateShape>
                    <span class="type-title" style={{ fontSize: '15px' }}>
                      {voice.self.deaf ? t('voiceDeafened') : t('voiceDeafen')}
                    </span>
                  </button>
                </div>

                {voice.self.canMode && (
                  <div class="bento-top">
                    <button
                      type="button"
                      class={`tab-pill ${voice.self.mode !== 'PUSH_TO_TALK' ? 'is-active' : ''}`}
                      onClick={() => runVoice({ a: 'mode', mode: 'VOICE_ACTIVITY' })}
                    >
                      {t('voiceActivity')}
                    </button>
                    <button
                      type="button"
                      class={`tab-pill ${voice.self.mode === 'PUSH_TO_TALK' ? 'is-active' : ''}`}
                      onClick={() => runVoice({ a: 'mode', mode: 'PUSH_TO_TALK' })}
                    >
                      {t('voicePtt')}
                    </button>
                  </div>
                )}
              </div>
            </Card>
          ) : (
            <Card tone="pane">
              <div class="volume-card-body">
                <Caption text={t('voiceTitle')} />
                <div class="type-wide" style={{ fontSize: '20px' }}>
                  {t('voiceNotInCall')}
                </div>
                {voice.status === 'auth_required' ? (
                  <FilledPill
                    text={t('voiceAuthorize')}
                    icon="link"
                    onClick={() => runVoice({ a: 'authorize' })}
                  />
                ) : voice.status === 'disconnected' || voice.status === 'unavailable' ? (
                  <TonalPill
                    text={t('voiceConnect')}
                    icon="refresh"
                    onClick={() => runVoice({ a: 'connect' })}
                  />
                ) : null}
              </div>
            </Card>
          )}

          {voice.channel && voice.users.length > 0 && (
            <>
              <GroupHeader text={t('voiceMembers', { n: voice.users.length })} />
              <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                {voice.users.map((user) => {
                  const isSelf = user.id === voice.self.id;
                  const canAdjust = !isSelf && voice.self.canUserVoice;
                  const expanded = canAdjust && expandedUid === user.id;
                  const speaking = speakingIds.includes(user.id);
                  const avatarUrl = user.avatar ? avatars[user.avatar] : undefined;
                  return (
                    <VoiceMemberCard
                      key={user.id}
                      user={user}
                      isSelf={isSelf}
                      speaking={speaking}
                      avatarUrl={avatarUrl}
                      canAdjust={canAdjust}
                      expanded={expanded}
                      onToggleExpand={() => setExpandedUid(expanded ? null : user.id)}
                      onVolume={(vol) => runVoice({ a: 'userVolume', id: user.id, vol })}
                      onLocalMute={(mute) => runVoice({ a: 'userMute', id: user.id, mute })}
                    />
                  );
                })}
              </div>
            </>
          )}

          {voice.privacy && voice.privacy.length > 0 && (
            <>
              <GroupHeader text={t('voiceSensors')} />
              <Card tone="pane">
                <div class="volume-card-body">
                  <div class="chips-wrap">
                    {voice.privacy.map((p, idx) => (
                      <span key={`${p.kind}-${p.app}-${idx}`} class="kbd-chip is-active">
                        <Icon
                          name={p.kind === 'camera' ? 'videocam' : p.kind === 'microphone' ? 'mic' : 'screen_share'}
                          size={16}
                        />
                        <span>{p.app ? `${p.kind} · ${p.app}` : p.kind}</span>
                      </span>
                    ))}
                  </div>
                </div>
              </Card>
            </>
          )}
        </div>
      )}
    </main>
  );
}

function VoiceMemberCard({
  user,
  isSelf,
  speaking,
  avatarUrl,
  canAdjust,
  expanded,
  onToggleExpand,
  onVolume,
  onLocalMute,
}: {
  user: VoiceUser;
  isSelf: boolean;
  speaking: boolean;
  avatarUrl?: string;
  canAdjust: boolean;
  expanded: boolean;
  onToggleExpand: () => void;
  onVolume: (vol: number) => void;
  onLocalMute: (mute: boolean) => void;
}) {
  const slider = useSlider(Math.max(0, Math.min(1, user.volume / 200)), (v) => {
    onVolume(Math.round(v * 200));
  });
  const pct = Math.round(slider.value * 200);

  return (
    <Card tone={speaking ? 'secondary-container' : 'pane'} radius="row">
      <div class="volume-card-body">
        <div
          class="voice-member-row"
          role={canAdjust ? 'button' : undefined}
          tabIndex={canAdjust ? 0 : undefined}
          onClick={canAdjust ? onToggleExpand : undefined}
          onKeyDown={
            canAdjust
              ? (ev) => {
                  if (ev.key === 'Enter' || ev.key === ' ') {
                    ev.preventDefault();
                    onToggleExpand();
                  }
                }
              : undefined
          }
        >
          {avatarUrl ? (
            <img class={`voice-avatar ${speaking ? 'is-speaking' : ''}`} src={avatarUrl} alt="" />
          ) : (
            <span class={`voice-avatar voice-avatar-fallback ${speaking ? 'is-speaking' : ''}`}>
              <Icon name="person" size={20} />
            </span>
          )}
          <div style={{ flex: 1, minWidth: 0 }}>
            <div class="type-title" style={{ fontSize: '15px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {user.name}
              {isSelf ? ` (${t('voiceYou')})` : ''}
            </div>
            <div class="hint" style={{ margin: 0 }}>
              {user.localMute
                ? t('voiceLocalMuted')
                : user.deaf
                  ? t('voiceDeafened')
                  : user.mute
                    ? t('voiceMuted')
                    : `${pct}%`}
            </div>
          </div>
          {user.mute && <Icon name="mic_off" size={18} />}
          {user.deaf && <Icon name="headset_off" size={18} />}
          {canAdjust && <Icon name={expanded ? 'expand_less' : 'keyboard_arrow_down'} size={20} />}
        </div>

        {expanded && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <BigSlider
              value={slider.value}
              onDrag={slider.onDrag}
              onEnd={slider.onEnd}
              label={`${user.name} ${t('audioVolume')}`}
              valueText={`${pct}%`}
              height={44}
              disabled={user.localMute}
            />
            <TonalPill
              text={user.localMute ? t('voiceUnmuteUser') : t('voiceMuteUser')}
              icon={user.localMute ? 'volume_up' : 'volume_off'}
              onClick={() => onLocalMute(!user.localMute)}
            />
          </div>
        )}
      </div>
    </Card>
  );
}
