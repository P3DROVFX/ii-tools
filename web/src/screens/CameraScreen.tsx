import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { CameraEngine, type CameraTrackCapabilities } from '../camera/cameraEngine';
import type { CameraLens, CameraQuality } from '../camera/cameraHelpers';
import { t, type I18nKey } from '../i18n';
import { canWebcam } from '../link/capabilities';
import { linkHub } from '../link/hub';
import type { MediaSocketState } from '../link/mediaSocket';
import { cameraEventSig, hasCap, isLockedSig, isOnlineSig } from '../link/topics';
import { ScreenWakeLock } from '../link/wakeLock';
import {
  BigSlider,
  Caption,
  Card,
  FilledPill,
  GroupHeader,
  Hint,
  RowGroup,
  SwitchRow,
  TonalPill,
} from '../ui/Design';
import { Icon } from '../ui/Icon';

type CameraPhase = 'idle' | 'starting' | 'live';

function cameraErrorKey(code: string): I18nKey {
  switch (code) {
    case 'permission':
      return 'cameraErrPermission';
    case 'camera':
      return 'cameraErrCamera';
    case 'encoder':
      return 'cameraErrEncoder';
    case 'disabled':
      return 'cameraDisabled';
    case 'deps':
      return 'cameraErrDeps';
    case 'device':
      return 'cameraErrDevice';
    case 'busy':
      return 'cameraErrBusy';
    case 'decoder':
      return 'cameraErrDecoder';
    case 'timeout':
      return 'cameraErrTimeout';
    case 'hidden':
      return 'cameraErrHidden';
    case 'offline':
      return 'offlineBody';
    default:
      return 'cameraErrGeneric';
  }
}

export default function CameraScreen({ onBack }: { onBack: () => void }) {
  const online = isOnlineSig.value;
  const locked = isLockedSig.value;
  const pcHasCamera = hasCap('camera');
  const camCap = canWebcam();
  const lastCamEvent = cameraEventSig.value;

  const [phase, setPhase] = useState<CameraPhase>('idle');
  const [lens, setLens] = useState<CameraLens>('front');
  const [quality, setQuality] = useState<CameraQuality>('720p');
  const [mirror, setMirror] = useState(false);
  const [torch, setTorch] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [trackCaps, setTrackCaps] = useState<CameraTrackCapabilities | null>(null);
  const [previewReady, setPreviewReady] = useState(false);
  const [socketState, setSocketState] = useState<MediaSocketState>('closed');
  const [stats, setStats] = useState({ kbps: 0, fps: 0 });
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [pcDevice, setPcDevice] = useState('');

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const engineRef = useRef<CameraEngine | null>(null);
  const wakeLockRef = useRef<ScreenWakeLock>(new ScreenWakeLock());
  const startTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handledSeqRef = useRef<number>(lastCamEvent?.seq ?? 0);
  const phaseRef = useRef<CameraPhase>(phase);
  phaseRef.current = phase;
  const lensRef = useRef(lens);
  lensRef.current = lens;
  const qualityRef = useRef(quality);
  qualityRef.current = quality;
  const mirrorRef = useRef(mirror);
  mirrorRef.current = mirror;
  const torchRef = useRef(torch);
  torchRef.current = torch;
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const capsRef = useRef(trackCaps);
  capsRef.current = trackCaps;

  const pushStatus = useCallback((stPhase: CameraPhase, err: string) => {
    if (!isOnlineSig.value || !hasCap('camera')) return;
    const dims = engineRef.current?.getDimensions() ?? { w: 1280, h: 720, rot: 0 };
    const caps = capsRef.current;
    linkHub.sendRaw({
      t: 'camera',
      status: {
        state: stPhase,
        error: err,
        lens: lensRef.current,
        lenses: ['front', 'main'],
        aspect: '16:9',
        quality: qualityRef.current,
        w: dims.w,
        h: dims.h,
        fps: 30,
        zoom: zoomRef.current,
        zoomMin: caps?.zoomMin ?? 1,
        zoomMax: caps?.zoomMax ?? 1,
        torch: torchRef.current,
        hasTorch: caps?.hasTorch ?? false,
        stabilize: false,
        mirror: mirrorRef.current,
        rotation: dims.rot,
      },
    });
  }, []);

  const stopSession = useCallback(
    (tellPc: boolean, err?: string | null) => {
      if (startTimeoutRef.current !== null) {
        clearTimeout(startTimeoutRef.current);
        startTimeoutRef.current = null;
      }
      engineRef.current?.stopStream(true);
      wakeLockRef.current.release();
      if (tellPc) {
        linkHub.sendRaw({ t: 'camera', a: 'stop' });
      }
      setPhase('idle');
      setSocketState('closed');
      setPcDevice('');
      setStats({ kbps: 0, fps: 0 });
      if (err !== undefined) setErrorCode(err);
      pushStatus('idle', err ?? '');
    },
    [pushStatus],
  );

  const openCameraPreview = useCallback(
    async (nextLens: CameraLens, nextQuality: CameraQuality, nextMirror: boolean): Promise<boolean> => {
      if (!camCap.supported || !videoRef.current) return false;
      if (!engineRef.current) {
        engineRef.current = new CameraEngine({
          onCaps: (c) => setTrackCaps(c),
          onSocketState: (st) => setSocketState(st),
          onStats: (kbps, fps) => setStats({ kbps, fps }),
          onError: (code) => stopSession(true, code),
          onSocketClosed: (reason) => {
            if (phaseRef.current !== 'idle') {
              const err = reason === 'manual' ? null : reason === 'hidden' ? 'hidden' : 'timeout';
              stopSession(reason !== 'manual', err);
            }
          },
        });
      }
      try {
        const caps = await engineRef.current.openPreview(videoRef.current, nextLens, nextQuality, nextMirror);
        setTrackCaps(caps);
        setTorch(false);
        setZoom(Math.max(caps.zoomMin, Math.min(caps.zoomMax, 1)));
        setPreviewReady(true);
        setErrorCode(null);
        return true;
      } catch (err) {
        setPreviewReady(false);
        const name = err instanceof DOMException ? err.name : '';
        if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
          setErrorCode('permission');
        } else {
          setErrorCode('camera');
        }
        return false;
      }
    },
    [camCap.supported, stopSession],
  );

  const startSession = useCallback(async () => {
    if (!online || locked || !pcHasCamera || !camCap.supported) return;
    if (phaseRef.current !== 'idle') return;
    setErrorCode(null);
    if (!previewReady) {
      const ok = await openCameraPreview(lensRef.current, qualityRef.current, mirrorRef.current);
      if (!ok) return;
    }
    const dims = engineRef.current?.getDimensions() ?? { w: 1280, h: 720, rot: 0 };
    setPhase('starting');
    pushStatus('starting', '');
    linkHub.sendRaw({ t: 'camera', a: 'start', w: dims.w, h: dims.h, fps: 30 });
    if (startTimeoutRef.current !== null) clearTimeout(startTimeoutRef.current);
    startTimeoutRef.current = setTimeout(() => {
      startTimeoutRef.current = null;
      if (phaseRef.current === 'starting') {
        stopSession(true, 'timeout');
      }
    }, 15_000);
  }, [online, locked, pcHasCamera, camCap.supported, previewReady, openCameraPreview, pushStatus, stopSession]);

  // Report initial status on mount / online change.
  useEffect(() => {
    pushStatus(phase, errorCode ?? '');
  }, [online, pcHasCamera, lens, quality, mirror, torch, zoom, trackCaps, phase, errorCode, pushStatus]);

  // Clean up on unmount and page hide (iOS stops camera in the background).
  useEffect(() => {
    const onHidden = () => {
      const wasActive = phaseRef.current !== 'idle';
      if (wasActive) {
        stopSession(true, 'hidden');
      }
      engineRef.current?.close();
      engineRef.current = null;
      setPreviewReady(false);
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
        linkHub.sendRaw({ t: 'camera', a: 'stop' });
      }
      if (startTimeoutRef.current !== null) clearTimeout(startTimeoutRef.current);
      engineRef.current?.close();
      engineRef.current = null;
      wakeLockRef.current.release();
    };
  }, [stopSession]);

  // Handle PC `camera` control messages (`ready`, `live`, `stopped`, `err`, `set`, `stop`, `request`).
  useEffect(() => {
    if (!lastCamEvent || lastCamEvent.seq <= handledSeqRef.current) return;
    handledSeqRef.current = lastCamEvent.seq;
    const msg = lastCamEvent.msg;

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
    if (msg.a === 'set') {
      let reopen = false;
      let nextLens = lensRef.current;
      let nextQuality = qualityRef.current;
      let nextMirror = mirrorRef.current;
      if (msg.lens === 'front' || msg.lens === 'main') {
        if (msg.lens !== nextLens) {
          nextLens = msg.lens;
          setLens(msg.lens);
          reopen = true;
        }
      }
      if (msg.quality === '720p' || msg.quality === '1080p') {
        if (msg.quality !== nextQuality) {
          nextQuality = msg.quality;
          setQuality(msg.quality);
          reopen = true;
        }
      }
      if (typeof msg.mirror === 'boolean') {
        nextMirror = msg.mirror;
        setMirror(msg.mirror);
        engineRef.current?.setMirror(msg.mirror);
      }
      if (typeof msg.torch === 'boolean' && capsRef.current?.hasTorch) {
        setTorch(msg.torch);
        void engineRef.current?.applyTorch(msg.torch);
      }
      if (typeof msg.zoom === 'number' && capsRef.current && capsRef.current.zoomMax > capsRef.current.zoomMin) {
        const clamped = Math.max(capsRef.current.zoomMin, Math.min(capsRef.current.zoomMax, msg.zoom));
        setZoom(clamped);
        void engineRef.current?.applyZoom(clamped);
      }
      if (reopen && previewReady) {
        void openCameraPreview(nextLens, nextQuality, nextMirror);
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
      void engineRef.current?.startStream(msg.token).catch(() => {
        stopSession(true, 'encoder');
      });
      return;
    }
    if (msg.state === 'live') {
      setPhase('live');
      if (msg.device) setPcDevice(msg.device);
      return;
    }
    if (msg.state === 'stopped') {
      const reason = msg.reason && msg.reason !== 'stopped' ? msg.reason : null;
      stopSession(false, reason);
    }
  }, [lastCamEvent, openCameraPreview, previewReady, startSession, stopSession]);

  const handleLensChange = async (nextLens: CameraLens) => {
    if (nextLens === lens) return;
    setLens(nextLens);
    if (previewReady || phase === 'live') {
      await openCameraPreview(nextLens, quality, mirror);
    }
  };

  const handleQualityChange = async (nextQuality: CameraQuality) => {
    if (nextQuality === quality) return;
    setQuality(nextQuality);
    if (previewReady || phase === 'live') {
      await openCameraPreview(lens, nextQuality, mirror);
    }
  };

  const handleMirrorChange = (next: boolean) => {
    setMirror(next);
    engineRef.current?.setMirror(next);
  };

  const handleTorchChange = (next: boolean) => {
    setTorch(next);
    void engineRef.current?.applyTorch(next);
  };

  const hasZoom = trackCaps !== null && trackCaps.zoomMax > trackCaps.zoomMin + 0.01;
  const zoomRatio = hasZoom
    ? (zoom - trackCaps.zoomMin) / Math.max(0.01, trackCaps.zoomMax - trackCaps.zoomMin)
    : 0;

  const canStart = online && !locked && pcHasCamera && camCap.supported;

  return (
    <main class="page-scroll page-scroll-standalone" data-testid="camera-setup">
      <div class="top-bar">
        <button type="button" class="icon-btn icon-btn-pane" aria-label={t('back')} onClick={onBack}>
          <Icon name="arrow_back" size={22} />
        </button>
        <div class="top-bar-title-wrap">
          <h1 class="type-xwide top-bar-title">{t('cameraTitle')}</h1>
          <span class="type-live top-bar-sub">
            {phase === 'live'
              ? socketState === 'reconnecting'
                ? t('cameraReconnecting')
                : t('cameraLiveStats', { kbps: stats.kbps, fps: stats.fps })
              : t('cameraSubtitle')}
          </span>
        </div>
      </div>

      {!camCap.supported && (
        <div class="error-banner" role="alert">
          <Icon name="info" size={20} />
          <span>
            {camCap.reason === 'videoEncoder' ? t('cameraErrNoEncoder') : t('cameraErrNoApi')}
          </span>
        </div>
      )}

      {locked && <Hint text={t('toolsLockedHint')} />}

      {online && !locked && !pcHasCamera && <Hint text={t('cameraDisabled')} />}

      {errorCode && (
        <div class="error-banner" role="alert" data-testid="camera-error">
          <Icon name="info" size={20} />
          <span>{t(cameraErrorKey(errorCode))}</span>
        </div>
      )}

      {errorCode === 'permission' && <Hint text={t('cameraPermWhere')} />}

      {/* Live preview card */}
      <Card tone="pane">
        <div class="camera-preview-wrap">
          <video
            ref={videoRef}
            class={`camera-preview-video ${lens === 'front' || mirror ? 'is-mirrored' : ''}`}
            playsInline
            muted
            autoPlay
          />
          {!previewReady && (
            <div class="camera-preview-placeholder">
              <Icon name="videocam" size={40} />
              <span class="type-title">{t('cameraPreviewIdle')}</span>
            </div>
          )}
          {phase === 'live' && (
            <div class="camera-live-badge">
              <span class="status-dot" />
              <span class="type-title">
                {pcDevice ? `${t('cameraLive')} · ${pcDevice}` : t('cameraLive')}
              </span>
            </div>
          )}
        </div>
        <div class="volume-card-body">
          <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
            {phase === 'idle' ? (
              <>
                <FilledPill
                  text={t('cameraStart')}
                  icon="videocam"
                  disabled={!canStart}
                  onClick={() => void startSession()}
                  class="pill-full"
                />
                {!previewReady && camCap.supported && (
                  <TonalPill
                    text={t('cameraPreview')}
                    icon="visibility"
                    onClick={() => void openCameraPreview(lens, quality, mirror)}
                  />
                )}
              </>
            ) : (
              <FilledPill
                text={phase === 'starting' ? t('cameraStarting') : t('cameraStop')}
                icon="close"
                tone="error"
                onClick={() => stopSession(true, null)}
                class="pill-full"
              />
            )}
          </div>
        </div>
      </Card>

      {/* Camera controls */}
      <GroupHeader text={t('cameraControls')} />
      <Card tone="pane">
        <div class="volume-card-body">
          <Caption text={t('cameraLens')} />
          <div class="chips-wrap">
            {(['front', 'main'] as const).map((l) => (
              <button
                key={l}
                type="button"
                class={`pill ${lens === l ? 'pill-filled pill-primary' : 'pill-tonal'}`}
                onClick={() => void handleLensChange(l)}
              >
                <span>{l === 'front' ? t('cameraLensFront') : t('cameraLensBack')}</span>
              </button>
            ))}
          </div>

          <Caption text={t('cameraQuality')} />
          <div class="chips-wrap">
            {(['720p', '1080p'] as const).map((q) => (
              <button
                key={q}
                type="button"
                class={`pill ${quality === q ? 'pill-filled pill-primary' : 'pill-tonal'}`}
                onClick={() => void handleQualityChange(q)}
              >
                <span>{q} · 30 fps</span>
              </button>
            ))}
          </div>

          {hasZoom && trackCaps && (
            <>
              <div class="display-header-row">
                <Caption text={t('cameraZoom')} />
                <span class="type-digits" style={{ fontSize: '20px' }}>
                  {zoom.toFixed(1)}×
                </span>
              </div>
              <BigSlider
                value={zoomRatio}
                label={t('cameraZoom')}
                valueText={`${zoom.toFixed(1)}×`}
                onDrag={(v) => {
                  const next = trackCaps.zoomMin + v * (trackCaps.zoomMax - trackCaps.zoomMin);
                  setZoom(next);
                  void engineRef.current?.applyZoom(next);
                }}
                onEnd={(v) => {
                  const next = trackCaps.zoomMin + v * (trackCaps.zoomMax - trackCaps.zoomMin);
                  setZoom(next);
                  void engineRef.current?.applyZoom(next);
                }}
              />
            </>
          )}
        </div>
      </Card>

      <RowGroup>
        <SwitchRow
          title={t('cameraMirror')}
          summary={t('cameraMirrorBody')}
          icon="screen_share"
          checked={mirror}
          onChange={handleMirrorChange}
        />
        {trackCaps?.hasTorch && (
          <SwitchRow
            title={t('cameraTorch')}
            summary={t('cameraTorchBody')}
            icon="brightness_6"
            checked={torch}
            onChange={handleTorchChange}
          />
        )}
      </RowGroup>

      <Hint text={t('mediaBgStopNote')} />
    </main>
  );
}
