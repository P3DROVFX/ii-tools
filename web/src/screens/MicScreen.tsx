import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { t, type I18nKey } from '../i18n';
import { canMic } from '../link/capabilities';
import { linkHub } from '../link/hub';
import type { MediaSocketState } from '../link/mediaSocket';
import { hasCap, isLockedSig, isOnlineSig, micEventSig } from '../link/topics';
import { ScreenWakeLock } from '../link/wakeLock';
import { loadMicPrefs, MicEngine, saveMicPrefs, type MicAudioPrefs } from '../mic/micEngine';
import { MIC_TARGET_RATE } from '../mic/pcmResampler';
import { Card, FilledPill, GroupHeader, Hint, RowGroup, StateShape, SwitchRow } from '../ui/Design';
import { Icon } from '../ui/Icon';

type MicPhase = 'idle' | 'starting' | 'live';

function micErrorKey(code: string): I18nKey {
  switch (code) {
    case 'permission':
      return 'micErrPermission';
    case 'mic':
      return 'micErrMic';
    case 'disabled':
      return 'micDisabled';
    case 'device':
      return 'micErrDevice';
    case 'busy':
      return 'micErrBusy';
    case 'timeout':
      return 'micErrTimeout';
    case 'hidden':
      return 'micErrHidden';
    case 'offline':
      return 'offlineBody';
    default:
      return 'micErrGeneric';
  }
}

export default function MicScreen({ onBack }: { onBack: () => void }) {
  const online = isOnlineSig.value;
  const locked = isLockedSig.value;
  const pcHasMic = hasCap('mic');
  const micCap = canMic();
  const lastMicEvent = micEventSig.value;

  const [phase, setPhase] = useState<MicPhase>('idle');
  const [muted, setMuted] = useState(false);
  const [level, setLevel] = useState(0);
  const [kbps, setKbps] = useState(0);
  const [socketState, setSocketState] = useState<MediaSocketState>('closed');
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [prefs, setPrefs] = useState<MicAudioPrefs>(() => loadMicPrefs());

  const engineRef = useRef<MicEngine | null>(null);
  const wakeLockRef = useRef<ScreenWakeLock>(new ScreenWakeLock());
  const startTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handledSeqRef = useRef<number>(lastMicEvent?.seq ?? 0);
  const phaseRef = useRef<MicPhase>(phase);
  phaseRef.current = phase;
  const mutedRef = useRef(muted);
  mutedRef.current = muted;
  const prefsRef = useRef(prefs);
  prefsRef.current = prefs;

  const pushStatus = useCallback((stPhase: MicPhase, err: string, isMuted: boolean) => {
    if (!isOnlineSig.value || !hasCap('mic')) return;
    linkHub.sendRaw({
      t: 'mic',
      status: {
        state: stPhase,
        error: err,
        muted: isMuted,
        rate: MIC_TARGET_RATE,
      },
    });
  }, []);

  const stopSession = useCallback(
    (tellPc: boolean, err?: string | null) => {
      if (startTimeoutRef.current !== null) {
        clearTimeout(startTimeoutRef.current);
        startTimeoutRef.current = null;
      }
      engineRef.current?.close(true);
      engineRef.current = null;
      wakeLockRef.current.release();
      if (tellPc) {
        linkHub.sendRaw({ t: 'mic', a: 'stop' });
      }
      setPhase('idle');
      setSocketState('closed');
      setLevel(0);
      setKbps(0);
      if (err !== undefined) setErrorCode(err);
      pushStatus('idle', err ?? '', mutedRef.current);
    },
    [pushStatus],
  );

  const startSession = useCallback(async () => {
    if (!online || locked || !pcHasMic || !micCap.supported) return;
    if (phaseRef.current !== 'idle') return;
    setErrorCode(null);

    const engine = new MicEngine({
      onSocketState: (st) => setSocketState(st),
      onLevel: (lvl) => setLevel(lvl),
      onStats: (k) => setKbps(k),
      onSocketClosed: (reason) => {
        if (phaseRef.current !== 'idle') {
          const err = reason === 'manual' ? null : reason === 'hidden' ? 'hidden' : 'timeout';
          stopSession(reason !== 'manual', err);
        }
      },
    });
    engineRef.current = engine;

    try {
      await engine.prepare(prefsRef.current);
    } catch (err) {
      engine.close(false);
      engineRef.current = null;
      const name = err instanceof DOMException ? err.name : '';
      const code = name === 'NotAllowedError' || name === 'PermissionDeniedError' ? 'permission' : 'mic';
      setErrorCode(code);
      linkHub.sendRaw({ t: 'mic', err: code });
      pushStatus('idle', code, mutedRef.current);
      return;
    }

    setPhase('starting');
    pushStatus('starting', '', mutedRef.current);
    linkHub.sendRaw({ t: 'mic', a: 'start' });

    if (startTimeoutRef.current !== null) clearTimeout(startTimeoutRef.current);
    startTimeoutRef.current = setTimeout(() => {
      startTimeoutRef.current = null;
      if (phaseRef.current === 'starting') {
        stopSession(true, 'timeout');
      }
    }, 15_000);
  }, [online, locked, pcHasMic, micCap.supported, pushStatus, stopSession]);

  // Push status when online / muted / phase changes.
  useEffect(() => {
    pushStatus(phase, errorCode ?? '', muted);
  }, [online, pcHasMic, phase, muted, errorCode, pushStatus]);

  // Clean up on unmount and page hide (iOS stops mic capture in the background).
  useEffect(() => {
    const onHidden = () => {
      if (phaseRef.current !== 'idle') {
        stopSession(true, 'hidden');
      } else {
        engineRef.current?.close(false);
        engineRef.current = null;
      }
    };
    const onVis = () => {
      if (document.visibilityState === 'hidden') onHidden();
    };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', onHidden);
    return () => {
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', onHidden);
      if (phaseRef.current !== 'idle') {
        linkHub.sendRaw({ t: 'mic', a: 'stop' });
      }
      if (startTimeoutRef.current !== null) clearTimeout(startTimeoutRef.current);
      engineRef.current?.close(true);
      engineRef.current = null;
      wakeLockRef.current.release();
    };
  }, [stopSession]);

  // Handle incoming shell `mic` messages.
  useEffect(() => {
    if (!lastMicEvent || lastMicEvent.seq <= handledSeqRef.current) return;
    handledSeqRef.current = lastMicEvent.seq;
    const msg = lastMicEvent.msg;

    if (msg.err) {
      stopSession(false, msg.err);
      return;
    }
    if (msg.a === 'stop') {
      stopSession(false, null);
      return;
    }
    if (msg.a === 'request') {
      if (phaseRef.current === 'idle') {
        void startSession();
      }
      return;
    }
    if (msg.state === 'ready' && msg.token) {
      if (startTimeoutRef.current !== null) {
        clearTimeout(startTimeoutRef.current);
        startTimeoutRef.current = null;
      }
      setPhase('live');
      void wakeLockRef.current.acquire();
      void engineRef.current?.startStream(msg.token, mutedRef.current).catch(() => {
        linkHub.sendRaw({ t: 'mic', err: 'mic' });
        stopSession(true, 'mic');
      });
      return;
    }
    if (msg.state === 'live') {
      setPhase('live');
      return;
    }
    if (msg.state === 'stopped') {
      const reason = msg.reason && msg.reason !== 'stopped' ? msg.reason : null;
      stopSession(false, reason);
    }
  }, [lastMicEvent, startSession, stopSession]);

  const handleMuteChange = (next: boolean) => {
    setMuted(next);
    engineRef.current?.setMuted(next);
  };

  const updatePref = (patch: Partial<MicAudioPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      saveMicPrefs(next);
      void engineRef.current?.applyProcessing(next);
      return next;
    });
  };

  const live = phase === 'live';
  const busy = phase === 'starting';
  const canStart = online && !locked && pcHasMic && micCap.supported;

  const shapeColor = live && !muted
    ? 'var(--m3-primary-container)'
    : 'var(--m3-surface-container-highest)';
  const iconFg = live && !muted
    ? 'var(--m3-on-primary-container)'
    : 'var(--m3-on-surface)';
  const headline = live ? t('micLive') : busy ? t('micStarting') : t('micIdle');
  const detail = live
    ? socketState === 'reconnecting'
      ? t('micReconnecting')
      : muted
        ? `${t('homeMuted')} · ${t('micLiveStats', { kbps })}`
        : t('micLiveStats', { kbps })
    : t('micSubtitle');

  return (
    <main class="page-scroll page-scroll-standalone" data-testid="mic-setup">
      <div class="top-bar">
        <button type="button" class="icon-btn icon-btn-pane" aria-label={t('back')} onClick={onBack}>
          <Icon name="arrow_back" size={22} />
        </button>
        <div class="top-bar-title-wrap">
          <h1 class="type-xwide top-bar-title">{t('micTitle')}</h1>
          <span class="type-live top-bar-sub">{t('micSubtitle')}</span>
        </div>
      </div>

      {!micCap.supported && (
        <div class="error-banner" role="alert">
          <Icon name="info" size={20} />
          <span>{micCap.reason === 'audioWorklet' ? t('micErrNoWorklet') : t('micErrNoApi')}</span>
        </div>
      )}

      {locked && <Hint text={t('toolsLockedHint')} />}

      {online && !locked && !pcHasMic && <Hint text={t('micDisabled')} />}

      {errorCode && (
        <div class="error-banner" role="alert" data-testid="mic-error">
          <Icon name="info" size={20} />
          <span>{t(micErrorKey(errorCode))}</span>
        </div>
      )}

      {errorCode === 'permission' && <Hint text={t('micPermWhere')} />}

      {/* Hero status + level meter card */}
      <Card tone="pane">
        <div class="volume-card-body">
          <div class="mic-hero-row">
            <StateShape active={live && !muted} size={68} color={shapeColor} fg={iconFg} on="clover4">
              <Icon name={muted ? 'mic_off' : live ? 'mic_fill1' : 'mic'} size={30} />
            </StateShape>
            <div class="mic-hero-text">
              <span class="type-wide" style={{ fontSize: '22px' }}>
                {headline}
              </span>
              <span class="type-live" style={{ fontSize: '14px', color: 'var(--m3-on-surface-variant)' }}>
                {detail}
              </span>
            </div>
          </div>

          {live && (
            <div
              class="mic-meter"
              role="meter"
              aria-label={t('micTitle')}
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={Math.round((muted ? 0 : level) * 100)}
            >
              <div
                class="mic-meter-fill"
                style={{ width: `${Math.round(Math.max(0, Math.min(1, muted ? 0 : level)) * 100)}%` }}
              />
            </div>
          )}

          {live || busy ? (
            <FilledPill
              text={busy ? t('micStarting') : t('micStop')}
              icon="close"
              tone="error"
              onClick={() => stopSession(true, null)}
              class="pill-full"
            />
          ) : (
            <FilledPill
              text={t('micStart')}
              icon="play_arrow_fill1"
              disabled={!canStart}
              onClick={() => void startSession()}
              class="pill-full"
            />
          )}
        </div>
      </Card>

      <RowGroup>
        <SwitchRow
          title={t('micMute')}
          summary={t('micMuteBody')}
          icon="mic_off"
          checked={muted}
          onChange={handleMuteChange}
        />
      </RowGroup>

      <GroupHeader text={t('micProcessing')} />
      <RowGroup>
        <SwitchRow
          title={t('micEchoCancel')}
          summary={t('micEchoCancelBody')}
          icon="graphic_eq"
          checked={prefs.echoCancellation}
          onChange={(echoCancellation) => updatePref({ echoCancellation })}
        />
        <SwitchRow
          title={t('micNoiseSuppress')}
          summary={t('micNoiseSuppressBody')}
          icon="tune"
          checked={prefs.noiseSuppression}
          onChange={(noiseSuppression) => updatePref({ noiseSuppression })}
        />
        <SwitchRow
          title={t('micAutoGain')}
          summary={t('micAutoGainBody')}
          icon="volume_up"
          checked={prefs.autoGainControl}
          onChange={(autoGainControl) => updatePref({ autoGainControl })}
        />
      </RowGroup>

      <Hint text={t('mediaBgStopNote')} />
    </main>
  );
}
