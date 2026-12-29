import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { t, type I18nKey } from '../i18n';
import { canDecodeScreen, canScreenAudio } from '../link/capabilities';
import { linkHub } from '../link/hub';
import { KBD_SENTINEL, KeyboardInputTranslator, type KbdMod } from '../link/keyboard';
import { MediaSocket, type MediaSocketState } from '../link/mediaSocket';
import {
  canScreenExtend,
  canScreenMirror,
  hasCap,
  isLockedSig,
  isOnlineSig,
  screenAudioOnSig,
  screenEventSig,
  screenMonitorsSig,
  screenWindowsSig,
  screenWorkspacesSig,
} from '../link/topics';
import { ScreenWakeLock } from '../link/wakeLock';
import {
  loadScreenPrefs,
  saveScreenPrefs,
  type ScreenFps,
  type ScreenMode,
  type ScreenOrient,
  type ScreenPrefs,
  type ScreenRes,
  type ScreenScale,
  type ScreenSide,
} from '../screen/prefs';
import {
  buildKeyPacket,
  buildTextPacket,
  GotTracker,
  mapClientToPicture,
  PACKET_KIND_OPUS_DATA,
  PACKET_KIND_OPUS_HEAD,
  parseMediaPacket,
  ScreenTouchController,
} from '../screen/protocol';
import { ScreenAudioPlayer } from '../screen/screenAudio';
import { ScreenVideoRenderer } from '../screen/screenDecoder';
import {
  BottomSheet,
  Caption,
  Card,
  FilledPill,
  GroupHeader,
  Hint,
  RowGroup,
  SwitchRow,
  TonalPill,
  ToolRow,
} from '../ui/Design';
import { Icon } from '../ui/Icon';

const BITRATE_CHOICES = [4, 8, 12, 16, 24, 32] as const;
const FPS_CHOICES: readonly ScreenFps[] = [30, 60, 90, 120];
const RES_CHOICES: readonly { value: ScreenRes; label: string }[] = [
  { value: 1, label: '100%' },
  { value: 0.75, label: '75%' },
  { value: 0.5, label: '50%' },
];
const SCALE_CHOICES: readonly ScreenScale[] = [1, 1.25, 1.5, 2];
const SIDE_CHOICES: readonly ScreenSide[] = ['left', 'right', 'above', 'below'];
const MOD_KEYS: readonly { id: KbdMod; label: string }[] = [
  { id: 'ctrl', label: 'Ctrl' },
  { id: 'alt', label: 'Alt' },
  { id: 'super', label: 'Super' },
  { id: 'shift', label: 'Shift' },
];
const EXTRA_KEYS: readonly { key: string; label: string }[] = [
  { key: 'Escape', label: 'Esc' },
  { key: 'Tab', label: 'Tab' },
  { key: 'Left', label: '←' },
  { key: 'Down', label: '↓' },
  { key: 'Up', label: '↑' },
  { key: 'Right', label: '→' },
  { key: 'Delete', label: 'Del' },
];

type SessionPhase = 'idle' | 'starting' | 'live';

interface ActiveSessionInfo {
  mode: ScreenMode;
  token: string;
  width: number;
  height: number;
  output: string;
  screens: number;
  orient: ScreenOrient;
}

function screenErrorKey(code: string): I18nKey {
  switch (code) {
    case 'disabled':
      return 'screenErrDisabled';
    case 'wireless':
      return 'screenErrWireless';
    case 'busy':
      return 'screenErrBusy';
    case 'encoder':
    case 'encoder_exit':
      return 'screenErrEncoder';
    case 'timeout':
      return 'screenErrTimeout';
    case 'output':
      return 'screenErrOutput';
    case 'bind':
      return 'screenErrBind';
    case 'adb':
    case 'usb':
    case 'unauthorized':
      return 'screenErrUsb';
    case 'decoder':
      return 'screenErrDecoder';
    case 'hidden':
      return 'screenErrHidden';
    case 'locked':
      return 'toolsLockedHint';
    case 'offline':
      return 'offlineBody';
    default:
      return 'screenErrGeneric';
  }
}

function getDevicePixelSize(): { w: number; h: number } {
  const dpr = typeof window !== 'undefined' ? Math.max(1, window.devicePixelRatio || 1) : 1;
  const sw = typeof window !== 'undefined' ? window.screen?.width || window.innerWidth : 1280;
  const sh = typeof window !== 'undefined' ? window.screen?.height || window.innerHeight : 720;
  const w = Math.max(320, Math.round(sw * dpr)) & ~1;
  const h = Math.max(320, Math.round(sh * dpr)) & ~1;
  return { w, h };
}

export default function ScreenScreen({ onBack }: { onBack: () => void }) {
  const online = isOnlineSig.value;
  const locked = isLockedSig.value;
  const pcCanMirror = canScreenMirror();
  const pcCanExtend = canScreenExtend();
  const pcHasScreen = (pcCanMirror || pcCanExtend) && hasCap('screenWifi');
  const pcHasTools = hasCap('screenTools');
  const pcHasAudio = hasCap('screenAudio');
  const monitors = screenMonitorsSig.value;
  const workspaces = screenWorkspacesSig.value;
  const windows = screenWindowsSig.value;
  const pcAudioOn = screenAudioOnSig.value;
  const lastScreenEvent = screenEventSig.value;

  const decodeCap = canDecodeScreen();
  const audioCap = canScreenAudio();

  const [prefs, setPrefs] = useState<ScreenPrefs>(() => loadScreenPrefs());
  const [phase, setPhase] = useState<SessionPhase>('idle');

  useEffect(() => {
    if (prefs.mode === 'extend' && !pcCanExtend && pcCanMirror) {
      setPrefs((prev) => ({ ...prev, mode: 'mirror' }));
    } else if (prefs.mode === 'mirror' && !pcCanMirror && pcCanExtend) {
      setPrefs((prev) => ({ ...prev, mode: 'extend' }));
    }
  }, [prefs.mode, pcCanMirror, pcCanExtend]);
  const [active, setActive] = useState<ActiveSessionInfo | null>(null);
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [socketState, setSocketState] = useState<MediaSocketState>('closed');
  const [firstFrame, setFirstFrame] = useState(false);
  const [rttMs, setRttMs] = useState<number | null>(null);
  const [shownFps, setShownFps] = useState<number>(0);
  const [pcKbps, setPcKbps] = useState<number>(0);
  const [barOpen, setBarOpen] = useState(true);
  const [kbdOpen, setKbdOpen] = useState(false);
  const [activeMods, setActiveMods] = useState<KbdMod[]>([]);
  const [toolsSheetOpen, setToolsSheetOpen] = useState(false);
  const [qualitySheetOpen, setQualitySheetOpen] = useState(false);
  const [audioWanted, setAudioWanted] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const viewerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const mediaSockRef = useRef<MediaSocket | null>(null);
  const rendererRef = useRef<ScreenVideoRenderer | null>(null);
  const audioPlayerRef = useRef<ScreenAudioPlayer | null>(null);
  const gotTrackerRef = useRef<GotTracker | null>(null);
  const touchCtrlRef = useRef<ScreenTouchController | null>(null);
  const wakeLockRef = useRef<ScreenWakeLock>(new ScreenWakeLock());
  const pingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const barTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const startTimeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pingSentRef = useRef<Map<number, number>>(new Map());
  const pingSeqRef = useRef(0);
  const handledSeqRef = useRef<number>(lastScreenEvent?.seq ?? 0);
  const activeRef = useRef<ActiveSessionInfo | null>(null);
  activeRef.current = active;
  const phaseRef = useRef<SessionPhase>(phase);
  phaseRef.current = phase;
  const kbdRef = useRef<KeyboardInputTranslator | null>(null);

  if (!kbdRef.current) {
    kbdRef.current = new KeyboardInputTranslator((ev) => {
      const sock = mediaSockRef.current;
      if (!sock) return;
      if ('text' in ev) {
        sock.sendBinary(buildTextPacket(ev.text));
      } else {
        sock.sendBinary(buildKeyPacket(ev.key, ev.mods));
      }
    });
  }

  const updatePrefs = useCallback((patch: Partial<ScreenPrefs>) => {
    setPrefs((prev) => {
      const next = { ...prev, ...patch };
      saveScreenPrefs(next);
      return next;
    });
  }, []);

  const resetBarAutoHide = useCallback(() => {
    if (barTimerRef.current !== null) clearTimeout(barTimerRef.current);
    barTimerRef.current = setTimeout(() => {
      barTimerRef.current = null;
      setBarOpen(false);
    }, 4_000);
  }, []);

  const teardownStream = useCallback((tellPc: boolean, err?: string | null) => {
    if (startTimeoutRef.current !== null) {
      clearTimeout(startTimeoutRef.current);
      startTimeoutRef.current = null;
    }
    if (pingTimerRef.current !== null) {
      clearInterval(pingTimerRef.current);
      pingTimerRef.current = null;
    }
    if (barTimerRef.current !== null) {
      clearTimeout(barTimerRef.current);
      barTimerRef.current = null;
    }
    touchCtrlRef.current?.releaseAll();
    touchCtrlRef.current = null;
    kbdRef.current?.reset();
    inputRef.current?.blur();
    setKbdOpen(false);
    setActiveMods([]);
    setToolsSheetOpen(false);
    setQualitySheetOpen(false);

    gotTrackerRef.current?.reset();
    gotTrackerRef.current = null;
    pingSentRef.current.clear();

    if (audioPlayerRef.current) {
      audioPlayerRef.current.stop();
      audioPlayerRef.current = null;
    }
    setAudioWanted(false);

    if (rendererRef.current) {
      rendererRef.current.close();
      rendererRef.current = null;
    }
    if (mediaSockRef.current) {
      mediaSockRef.current.close('manual');
      mediaSockRef.current = null;
    }

    wakeLockRef.current.release();
    if (tellPc) {
      linkHub.sendRaw({ t: 'screen', a: 'stop' });
    }
    setActive(null);
    setPhase('idle');
    setSocketState('closed');
    setFirstFrame(false);
    setRttMs(null);
    setShownFps(0);
    setPcKbps(0);
    if (err !== undefined) setErrorCode(err);
  }, []);

  // Request monitor list on open when online & unlocked.
  useEffect(() => {
    if (online && !locked && pcHasScreen) {
      linkHub.sendRaw({ t: 'screen', a: 'monitors' });
    }
  }, [online, locked, pcHasScreen]);

  // Clean up on unmount or page hide (iOS stops video/decoders in the background).
  useEffect(() => {
    const onHidden = () => {
      if (phaseRef.current !== 'idle') {
        teardownStream(true, 'hidden');
      }
    };
    const onVis = () => {
      if (document.visibilityState === 'hidden') onHidden();
    };
    const unsubRelease = linkHub.onReleaseInputs(() => {
      touchCtrlRef.current?.releaseAll();
      kbdRef.current?.reset();
    });
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('pagehide', onHidden);
    return () => {
      unsubRelease();
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('pagehide', onHidden);
      if (phaseRef.current !== 'idle') {
        teardownStream(true, null);
      }
    };
  }, [teardownStream]);

  // React to incoming shell `screen` events.
  useEffect(() => {
    if (!lastScreenEvent || lastScreenEvent.seq <= handledSeqRef.current) return;
    handledSeqRef.current = lastScreenEvent.seq;
    const msg = lastScreenEvent.msg;

    if (msg.err) {
      teardownStream(false, msg.err);
      return;
    }
    if (msg.state === 'starting') {
      if (phaseRef.current !== 'live') setPhase('starting');
      return;
    }
    if (msg.state === 'ready' && msg.token) {
      if (startTimeoutRef.current !== null) {
        clearTimeout(startTimeoutRef.current);
        startTimeoutRef.current = null;
      }
      setErrorCode(null);
      setActive({
        mode: msg.mode === 'extend' ? 'extend' : 'mirror',
        token: msg.token,
        width: msg.w && msg.w > 0 ? msg.w : 1920,
        height: msg.h && msg.h > 0 ? msg.h : 1080,
        output: msg.output ?? '',
        screens: msg.screens ?? 1,
        orient: msg.orient === 'portrait' ? 'portrait' : 'landscape',
      });
      setPhase('live');
      setBarOpen(true);
      resetBarAutoHide();
      return;
    }
    if (msg.state === 'size') {
      setActive((prev) =>
        prev
          ? {
              ...prev,
              width: msg.w && msg.w > 0 ? msg.w : prev.width,
              height: msg.h && msg.h > 0 ? msg.h : prev.height,
              output: msg.output ?? prev.output,
              orient: msg.orient === 'portrait' ? 'portrait' : msg.orient === 'landscape' ? 'landscape' : prev.orient,
            }
          : prev,
      );
      if (msg.w && msg.h) {
        rendererRef.current?.resize(msg.w, msg.h);
      }
      return;
    }
    if (msg.state === 'stopped') {
      const reason = msg.reason && msg.reason !== 'stopped' ? msg.reason : null;
      teardownStream(false, reason);
    }
  }, [lastScreenEvent, resetBarAutoHide, teardownStream]);

  // Connect media WebSocket & decoder once we enter the live viewer and the canvas mounts.
  const activeToken = active?.token ?? null;
  useEffect(() => {
    if (phase !== 'live' || !activeToken) return;
    const canvas = canvasRef.current;
    const session = activeRef.current;
    if (!canvas || !session) return;

    void wakeLockRef.current.acquire();

    const renderer = new ScreenVideoRenderer(canvas, session.width, session.height, {
      onFirstFrame: (w, h) => {
        setFirstFrame(true);
        setActive((prev) => (prev && (prev.width !== w || prev.height !== h) ? { ...prev, width: w, height: h } : prev));
      },
      onRequestIdr: () => {
        mediaSockRef.current?.sendText({ t: 'idr', force: true });
      },
      onFatalError: (reason) => {
        teardownStream(true, reason);
      },
      onFps: (fps) => {
        setShownFps(fps);
      },
    });
    rendererRef.current = renderer;

    const got = new GotTracker((bytes) => {
      mediaSockRef.current?.sendText({ t: 'got', bytes });
    });
    gotTrackerRef.current = got;

    const touchCtrl = new ScreenTouchController((packet) => {
      mediaSockRef.current?.sendBinary(packet);
    });
    touchCtrlRef.current = touchCtrl;

    const sock = new MediaSocket({
      kind: 'screen',
      token: activeToken,
      onState: (st) => {
        setSocketState(st);
      },
      onOpen: (isReconnect) => {
        got.reset();
        if (isReconnect) {
          renderer.reset();
          sock.sendText({ t: 'idr', force: true });
        }
      },
      onText: (msg) => {
        if (msg.t === 'pong' && typeof msg.id === 'number') {
          const sentAt = pingSentRef.current.get(msg.id);
          if (sentAt !== undefined) {
            pingSentRef.current.delete(msg.id);
            setRttMs(Math.max(0, Math.round(performance.now() - sentAt)));
          }
        } else if (msg.t === 'stats') {
          if (typeof msg.kbps === 'number') setPcKbps(Math.round(msg.kbps));
        }
      },
      onBinary: (buf) => {
        got.onBinaryBytes(buf.byteLength);
        const pkt = parseMediaPacket(buf);
        if (!pkt) return;
        if (pkt.kind === PACKET_KIND_OPUS_HEAD) {
          audioPlayerRef.current?.onConfig(pkt.payload);
        } else if (pkt.kind === PACKET_KIND_OPUS_DATA) {
          audioPlayerRef.current?.onPacket(pkt.ptsUs, pkt.payload);
        } else {
          renderer.feed(pkt.kind, pkt.ptsUs, pkt.payload);
        }
      },
      onClose: (reason) => {
        if (phaseRef.current !== 'idle') {
          const err = reason === 'manual' ? null : reason === 'hidden' ? 'hidden' : 'timeout';
          teardownStream(reason !== 'manual', err);
        }
      },
    });
    mediaSockRef.current = sock;
    sock.connect();

    pingTimerRef.current = setInterval(() => {
      if (sock.getState() !== 'open') return;
      const id = ++pingSeqRef.current;
      pingSentRef.current.set(id, performance.now());
      if (pingSentRef.current.size > 10) {
        const oldest = pingSentRef.current.keys().next().value;
        if (oldest !== undefined) pingSentRef.current.delete(oldest);
      }
      sock.sendText({ t: 'ping', id });
    }, 1000);

    return () => {
      if (pingTimerRef.current !== null) {
        clearInterval(pingTimerRef.current);
        pingTimerRef.current = null;
      }
      touchCtrl.releaseAll();
      got.reset();
      renderer.close();
      sock.close('manual');
      wakeLockRef.current.release();
    };
  }, [phase, activeToken, teardownStream]);

  // Stop local audio player if the PC reports audio turned off.
  useEffect(() => {
    if (!pcAudioOn && !audioWanted && audioPlayerRef.current) {
      audioPlayerRef.current.stop();
      audioPlayerRef.current = null;
    }
  }, [pcAudioOn, audioWanted]);

  const startSession = () => {
    if (!online || locked || !pcHasScreen || !decodeCap.supported) return;
    setErrorCode(null);
    setPhase('starting');
    const { w, h } = getDevicePixelSize();
    const startMsg: Record<string, unknown> = {
      t: 'screen',
      a: 'start',
      mode: prefs.mode,
      orient: prefs.orient,
      w,
      h,
      res: prefs.res,
      fps: prefs.fps,
      scale: prefs.scale,
      side: prefs.side,
      bitrate: prefs.bitrate,
      transport: 'wifi',
      adaptive: prefs.adaptive,
    };
    if (prefs.mode === 'mirror' && prefs.output) {
      startMsg.output = prefs.output;
    }
    linkHub.sendRaw(startMsg);
    if (startTimeoutRef.current !== null) clearTimeout(startTimeoutRef.current);
    startTimeoutRef.current = setTimeout(() => {
      startTimeoutRef.current = null;
      if (phaseRef.current === 'starting') {
        teardownStream(true, 'timeout');
      }
    }, 15_000);
  };

  const toggleSound = async () => {
    if (!pcHasAudio || !audioCap.supported) return;
    const nextOn = !(audioWanted || pcAudioOn);
    if (nextOn) {
      setAudioWanted(true);
      try {
        const player = new ScreenAudioPlayer();
        await player.start();
        // The session may have ended while the sound was opening.
        if (phaseRef.current !== 'live') {
          player.stop();
          return;
        }
        audioPlayerRef.current = player;
        linkHub.sendRaw({ t: 'screen', a: 'audio', on: true });
      } catch {
        setAudioWanted(false);
        audioPlayerRef.current?.stop();
        audioPlayerRef.current = null;
      }
    } else {
      setAudioWanted(false);
      audioPlayerRef.current?.stop();
      audioPlayerRef.current = null;
      linkHub.sendRaw({ t: 'screen', a: 'audio', on: false });
    }
    resetBarAutoHide();
  };

  const toggleKeyboard = () => {
    const el = inputRef.current;
    if (!el) return;
    if (kbdOpen) {
      el.blur();
      setKbdOpen(false);
    } else {
      el.value = KBD_SENTINEL;
      el.focus();
      try {
        el.setSelectionRange(el.value.length, el.value.length);
      } catch {
        // Ignore selection errors.
      }
      setKbdOpen(true);
    }
    resetBarAutoHide();
  };

  const applyLiveQuality = (bitrateMbps: number, adaptive: boolean) => {
    updatePrefs({ bitrate: bitrateMbps, adaptive });
    mediaSockRef.current?.sendText({
      t: 'quality',
      bitrate: bitrateMbps * 1_000_000,
      adaptive,
    });
  };

  const handleViewerPointerDown = (ev: PointerEvent) => {
    const el = viewerRef.current;
    const session = activeRef.current;
    if (!el || !session) return;
    ev.preventDefault();
    const mapped = mapClientToPicture(ev.clientX, ev.clientY, el.getBoundingClientRect(), session.width, session.height);
    if (!mapped.inside) return;
    try {
      (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
    } catch {
      // Synthetic pointer events in tests may not have an active pointer id.
    }
    touchCtrlRef.current?.pointerDown(ev.pointerId, mapped.x, mapped.y);
  };

  const handleViewerPointerMove = (ev: PointerEvent) => {
    const el = viewerRef.current;
    const session = activeRef.current;
    if (!el || !session) return;
    ev.preventDefault();
    const mapped = mapClientToPicture(ev.clientX, ev.clientY, el.getBoundingClientRect(), session.width, session.height);
    touchCtrlRef.current?.pointerMove(ev.pointerId, mapped.x, mapped.y);
  };

  const handleViewerPointerUp = (ev: PointerEvent) => {
    ev.preventDefault();
    touchCtrlRef.current?.pointerUp(ev.pointerId);
  };

  const handleViewerPointerCancel = (ev: PointerEvent) => {
    ev.preventDefault();
    touchCtrlRef.current?.pointerCancel(ev.pointerId);
  };

  const resetField = (el: HTMLInputElement | null) => {
    if (!el) return;
    el.value = KBD_SENTINEL;
    try {
      el.setSelectionRange(el.value.length, el.value.length);
    } catch {
      // Ignore selection errors.
    }
  };

  // Full-screen live viewer
  if (phase === 'live' && active) {
    const soundActive = audioWanted || pcAudioOn;
    return (
      <div class="screen-viewer" data-testid="screen-viewer">
        <div
          ref={viewerRef}
          class="screen-canvas-stage"
          onPointerDown={handleViewerPointerDown}
          onPointerMove={handleViewerPointerMove}
          onPointerUp={handleViewerPointerUp}
          onPointerCancel={handleViewerPointerCancel}
        >
          <canvas ref={canvasRef} class="screen-canvas" />
          {(!firstFrame || socketState === 'reconnecting') && (
            <div class="screen-overlay-status">
              <span class="type-title">
                {socketState === 'reconnecting' ? t('screenReconnecting') : t('screenWaitingFrame')}
              </span>
            </div>
          )}
        </div>

        {/* Hidden input for iOS software keyboard */}
        <input
          ref={inputRef}
          type="text"
          class="pad-hidden-input"
          aria-label={t('touchpadKeyboard')}
          autoCapitalize="none"
          autoCorrect="off"
          autoComplete="off"
          spellcheck={false}
          defaultValue={KBD_SENTINEL}
          onCompositionStart={() => kbdRef.current?.compositionStart()}
          onCompositionEnd={(ev) => {
            kbdRef.current?.compositionEnd(ev.data);
            resetField(ev.currentTarget);
          }}
          onBeforeInput={(ev) => {
            const handled = kbdRef.current?.beforeInput({
              inputType: ev.inputType,
              data: ev.data,
            });
            if (handled) {
              ev.preventDefault();
              resetField(ev.currentTarget);
            }
          }}
          onInput={(ev) => {
            const ie = ev as unknown as InputEvent;
            const res = kbdRef.current?.input({
              inputType: ie.inputType,
              data: ie.data,
              value: ev.currentTarget.value,
              isComposing: ie.isComposing,
            });
            if (res?.resetValue !== null) {
              resetField(ev.currentTarget);
            }
          }}
          onBlur={() => setKbdOpen(false)}
        />

        {/* Keyboard modifier bar when keyboard is open */}
        {kbdOpen && (
          <div class="screen-kbd-bar">
            {MOD_KEYS.map((m) => {
              const on = activeMods.includes(m.id);
              return (
                <button
                  key={m.id}
                  type="button"
                  class={`kbd-chip ${on ? 'is-on' : ''}`}
                  onPointerDown={(ev) => ev.preventDefault()}
                  onClick={() => setActiveMods(kbdRef.current?.toggleMod(m.id) ?? [])}
                >
                  {m.label}
                </button>
              );
            })}
            {EXTRA_KEYS.map((k) => (
              <button
                key={k.key}
                type="button"
                class="kbd-chip"
                onPointerDown={(ev) => ev.preventDefault()}
                onClick={() => {
                  kbdRef.current?.sendNamedKey(k.key);
                  setActiveMods(kbdRef.current?.getMods() ?? []);
                }}
              >
                {k.label}
              </button>
            ))}
          </div>
        )}

        {/* Auto-hiding floating toolbar */}
        {barOpen ? (
          <div
            class="screen-float-bar"
            onPointerDown={() => resetBarAutoHide()}
            role="toolbar"
            aria-label={t('screenTitle')}
          >
            <button
              type="button"
              class="screen-bar-btn is-exit"
              aria-label={t('screenExit')}
              onClick={() => teardownStream(true, null)}
            >
              <Icon name="close" size={20} />
            </button>

            <button
              type="button"
              class={`screen-bar-btn ${kbdOpen ? 'is-on' : ''}`}
              aria-label={t('touchpadKeyboard')}
              onClick={toggleKeyboard}
            >
              <Icon name={kbdOpen ? 'keyboard_hide' : 'keyboard'} size={20} />
            </button>

            {active.mode === 'mirror' && active.screens > 1 && (
              <button
                type="button"
                class="screen-bar-btn"
                aria-label={t('screenSwitchOutput')}
                onClick={() => {
                  linkHub.sendRaw({ t: 'screen', a: 'switch', output: 'next' });
                  resetBarAutoHide();
                }}
              >
                <Icon name="devices" size={20} />
              </button>
            )}

            {pcHasTools && (
              <>
                <button
                  type="button"
                  class="screen-bar-btn"
                  aria-label={t('screenWorkspacesWindows')}
                  onClick={() => {
                    setToolsSheetOpen(true);
                    resetBarAutoHide();
                  }}
                >
                  <Icon name="dashboard" size={20} />
                </button>
                <button
                  type="button"
                  class="screen-bar-btn"
                  aria-label={t('screenLauncher')}
                  onClick={() => {
                    linkHub.sendRaw({ t: 'screen', a: 'launcher' });
                    resetBarAutoHide();
                  }}
                >
                  <Icon name="widgets" size={20} />
                </button>
              </>
            )}

            {pcHasAudio && (
              <button
                type="button"
                class={`screen-bar-btn ${soundActive ? 'is-on' : ''}`}
                disabled={!audioCap.supported}
                title={audioCap.supported ? t('screenSound') : t('screenAudioNeedsIos')}
                aria-label={audioCap.supported ? t('screenSound') : t('screenAudioNeedsIos')}
                onClick={() => void toggleSound()}
              >
                <Icon name={soundActive ? 'volume_up' : 'volume_off'} size={20} />
              </button>
            )}

            {active.mode === 'extend' && (
              <button
                type="button"
                class="screen-bar-btn"
                aria-label={t('screenOrientation')}
                onClick={() => {
                  const nextOrient: ScreenOrient = active.orient === 'landscape' ? 'portrait' : 'landscape';
                  updatePrefs({ orient: nextOrient });
                  linkHub.sendRaw({ t: 'screen', a: 'orient', to: nextOrient });
                  resetBarAutoHide();
                }}
              >
                <Icon name="screen_lock_portrait" size={20} />
              </button>
            )}

            <button
              type="button"
              class="screen-bar-btn"
              aria-label={t('screenQuality')}
              onClick={() => {
                setQualitySheetOpen(true);
                resetBarAutoHide();
              }}
            >
              <Icon name="tune" size={20} />
            </button>

            {rttMs !== null && (
              <span class="screen-bar-stat type-digits">{rttMs}ms</span>
            )}
          </div>
        ) : (
          <button
            type="button"
            class="screen-bar-handle"
            aria-label={t('screenShowBar')}
            onClick={() => {
              setBarOpen(true);
              resetBarAutoHide();
            }}
          >
            <Icon name="tune" size={18} />
          </button>
        )}

        {/* Workspaces & Windows sheet */}
        <BottomSheet
          open={toolsSheetOpen}
          title={t('screenWorkspacesWindows')}
          onClose={() => setToolsSheetOpen(false)}
        >
          {workspaces.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <Caption text={t('homeWorkspaces')} />
              <div class="chips-wrap">
                {workspaces.map((ws) => (
                  <button
                    key={ws.id}
                    type="button"
                    class={`pill ${ws.active ? 'pill-filled pill-primary' : 'pill-tonal'}`}
                    onClick={() => {
                      linkHub.sendRaw({ t: 'screen', a: 'workspace', to: ws.id });
                      setToolsSheetOpen(false);
                    }}
                  >
                    <span>{ws.name || ws.id}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {windows.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              <Caption text={t('screenWindows')} />
              <RowGroup>
                {windows.map((w) => (
                  <ToolRow
                    key={w.addr}
                    title={w.title || w.cls}
                    summary={w.cls}
                    active={w.active}
                    onClick={() => {
                      linkHub.sendRaw({ t: 'screen', a: 'focusWindow', addr: w.addr });
                      setToolsSheetOpen(false);
                    }}
                  />
                ))}
              </RowGroup>
            </div>
          )}
        </BottomSheet>

        {/* Quality & stats sheet */}
        <BottomSheet
          open={qualitySheetOpen}
          title={t('screenQuality')}
          onClose={() => setQualitySheetOpen(false)}
        >
          <div class="status-banner">
            <span class="type-title">
              {t('screenLiveStats', {
                fps: shownFps,
                kbps: pcKbps,
                rtt: rttMs ?? 0,
              })}
            </span>
          </div>
          {pcHasAudio && !audioCap.supported && (
            <Hint text={t('screenAudioNeedsIos')} />
          )}
          <Caption text={t('screenBitrate')} />
          <div class="chips-wrap">
            {BITRATE_CHOICES.map((mbps) => (
              <button
                key={mbps}
                type="button"
                class={`pill ${prefs.bitrate === mbps ? 'pill-filled pill-primary' : 'pill-tonal'}`}
                onClick={() => applyLiveQuality(mbps, prefs.adaptive)}
              >
                <span>{mbps} Mbps</span>
              </button>
            ))}
          </div>
          <RowGroup>
            <SwitchRow
              title={t('screenAdaptive')}
              summary={t('screenAdaptiveBody')}
              icon="tune"
              checked={prefs.adaptive}
              onChange={(next) => applyLiveQuality(prefs.bitrate, next)}
            />
          </RowGroup>
        </BottomSheet>
      </div>
    );
  }

  // Setup page
  const canStart = online && !locked && pcHasScreen && decodeCap.supported && phase === 'idle';

  return (
    <main class="page-scroll page-scroll-standalone" data-testid="screen-setup">
      <div class="top-bar">
        <button type="button" class="icon-btn icon-btn-pane" aria-label={t('back')} onClick={onBack}>
          <Icon name="arrow_back" size={22} />
        </button>
        <div class="top-bar-title-wrap">
          <h1 class="type-xwide top-bar-title">{t('screenTitle')}</h1>
          <span class="type-live top-bar-sub">{t('screenSubtitle')}</span>
        </div>
      </div>

      {!decodeCap.supported && (
        <div class="error-banner" role="alert">
          <Icon name="info" size={20} />
          <span>{t('screenErrNoWebCodecs')}</span>
        </div>
      )}

      {locked && <Hint text={t('toolsLockedHint')} />}

      {online && !locked && !pcHasScreen && (
        <Hint text={t('screenDisabled')} />
      )}

      {errorCode && (
        <div class="error-banner" role="alert" data-testid="screen-error">
          <Icon name="info" size={20} />
          <span>{t(screenErrorKey(errorCode))}</span>
        </div>
      )}

      {/* Mode card */}
      <Card tone="primary-container">
        <div class="volume-card-body">
          <Caption text={t('screenMode')} />
          <div class="media-tabs mode-tabs">
            {(['mirror', 'extend'] as const)
              .filter((m) => (m === 'mirror' ? pcCanMirror : pcCanExtend))
              .map((m) => (
                <button
                  key={m}
                  type="button"
                  class={`media-tab ${prefs.mode === m ? 'is-active' : ''}`}
                  aria-pressed={prefs.mode === m}
                  onClick={() => updatePrefs({ mode: m })}
                >
                  <Icon name={m === 'mirror' ? 'screen_share' : 'desktop_windows'} size={18} />
                  <span class="type-title">{m === 'mirror' ? t('screenMirror') : t('screenExtend')}</span>
                </button>
              ))}
          </div>
          <p class="hint" style={{ margin: 0, color: 'inherit', opacity: 0.85 }}>
            {prefs.mode === 'mirror' ? t('screenMirrorBody') : t('screenExtendBody')}
          </p>
          <FilledPill
            text={phase === 'starting' ? t('screenStarting') : t('screenStart')}
            icon="play_arrow_fill1"
            disabled={!canStart}
            onClick={startSession}
            class="pill-full"
          />
          {phase === 'starting' && (
            <TonalPill
              text={t('cancel')}
              icon="close"
              onClick={() => teardownStream(true, null)}
              class="pill-full"
            />
          )}
        </div>
      </Card>

      {/* Mirror output choice */}
      {prefs.mode === 'mirror' && monitors.length > 0 && (
        <>
          <GroupHeader text={t('screenOutput')} />
          <RowGroup>
            <ToolRow
              title={t('screenFocusedOutput')}
              icon="desktop_windows"
              active={prefs.output === ''}
              trailing={prefs.output === '' ? <Icon name="check" size={20} /> : undefined}
              onClick={() => updatePrefs({ output: '' })}
            />
            {monitors.map((mon) => {
              const selected = prefs.output === mon.name;
              return (
                <ToolRow
                  key={mon.name}
                  title={mon.label || mon.name}
                  summary={`${mon.w}×${mon.h}${mon.focused ? ` · ${t('screenFocusedBadge')}` : ''}`}
                  icon="desktop_windows"
                  active={selected}
                  trailing={selected ? <Icon name="check" size={20} /> : undefined}
                  onClick={() => updatePrefs({ output: mon.name })}
                />
              );
            })}
          </RowGroup>
        </>
      )}

      {/* Quality & bitrate */}
      <GroupHeader text={t('screenQuality')} />
      <Card tone="pane">
        <div class="volume-card-body">
          <Caption text={t('screenBitrate')} />
          <div class="chips-wrap">
            {BITRATE_CHOICES.map((mbps) => (
              <button
                key={mbps}
                type="button"
                class={`pill ${prefs.bitrate === mbps ? 'pill-filled pill-primary' : 'pill-tonal'}`}
                onClick={() => updatePrefs({ bitrate: mbps })}
              >
                <span>{mbps} Mbps</span>
              </button>
            ))}
          </div>
        </div>
      </Card>
      <RowGroup>
        <SwitchRow
          title={t('screenAdaptive')}
          summary={t('screenAdaptiveBody')}
          icon="tune"
          checked={prefs.adaptive}
          onChange={(adaptive) => updatePrefs({ adaptive })}
        />
      </RowGroup>

      {/* Extend-only display layout options */}
      {prefs.mode === 'extend' && (
        <>
          <GroupHeader text={t('screenExtendOptions')} />
          <Card tone="pane">
            <div class="volume-card-body">
              <Caption text={t('screenFps')} />
              <div class="chips-wrap">
                {FPS_CHOICES.map((fps) => (
                  <button
                    key={fps}
                    type="button"
                    class={`pill ${prefs.fps === fps ? 'pill-filled pill-primary' : 'pill-tonal'}`}
                    onClick={() => updatePrefs({ fps })}
                  >
                    <span>{fps} fps</span>
                  </button>
                ))}
              </div>

              <Caption text={t('screenResolution')} />
              <div class="chips-wrap">
                {RES_CHOICES.map((r) => (
                  <button
                    key={r.value}
                    type="button"
                    class={`pill ${prefs.res === r.value ? 'pill-filled pill-primary' : 'pill-tonal'}`}
                    onClick={() => updatePrefs({ res: r.value })}
                  >
                    <span>{r.label}</span>
                  </button>
                ))}
              </div>

              <Caption text={t('screenScale')} />
              <div class="chips-wrap">
                {SCALE_CHOICES.map((sc) => (
                  <button
                    key={sc}
                    type="button"
                    class={`pill ${prefs.scale === sc ? 'pill-filled pill-primary' : 'pill-tonal'}`}
                    onClick={() => updatePrefs({ scale: sc })}
                  >
                    <span>{sc}×</span>
                  </button>
                ))}
              </div>

              <Caption text={t('screenSide')} />
              <div class="chips-wrap">
                {SIDE_CHOICES.map((side) => (
                  <button
                    key={side}
                    type="button"
                    class={`pill ${prefs.side === side ? 'pill-filled pill-primary' : 'pill-tonal'}`}
                    onClick={() => updatePrefs({ side })}
                  >
                    <span>
                      {side === 'left'
                        ? t('screenSideLeft')
                        : side === 'right'
                          ? t('screenSideRight')
                          : side === 'above'
                            ? t('screenSideAbove')
                            : t('screenSideBelow')}
                    </span>
                  </button>
                ))}
              </div>

              <Caption text={t('screenOrientation')} />
              <div class="chips-wrap">
                {(['landscape', 'portrait'] as const).map((o) => (
                  <button
                    key={o}
                    type="button"
                    class={`pill ${prefs.orient === o ? 'pill-filled pill-primary' : 'pill-tonal'}`}
                    onClick={() => updatePrefs({ orient: o })}
                  >
                    <span>{o === 'landscape' ? t('screenLandscape') : t('screenPortrait')}</span>
                  </button>
                ))}
              </div>
            </div>
          </Card>
        </>
      )}

      {pcHasAudio && !audioCap.supported && (
        <Hint text={t('screenAudioNeedsIos')} />
      )}
    </main>
  );
}
