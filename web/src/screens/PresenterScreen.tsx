import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { t } from '../i18n';
import { linkHub } from '../link/hub';
import { hasCap, isLockedSig, isOnlineSig, presentAspectSig, presentErrSig } from '../link/topics';
import { formatDuration } from '../link/timers';
import { Card, FilledPill, Hint, TonalPill } from '../ui/Design';
import { Icon } from '../ui/Icon';

export default function PresenterScreen({ onBack }: { onBack: () => void }) {
  const online = isOnlineSig.value;
  const locked = isLockedSig.value;
  const supported = hasCap('present');
  const aspect = presentAspectSig.value ?? 16 / 9;
  const problem = presentErrSig.value;
  const ready = online && !locked && supported && problem === null;

  const padRef = useRef<HTMLDivElement | null>(null);
  const startedRef = useRef(false);
  const laserActiveRef = useRef(false);
  const pendingLaserRef = useRef<[number, number] | null>(null);
  const rafRef = useRef<number | null>(null);

  const [spot, setSpot] = useState<[number, number] | null>(null);
  const [since, setSince] = useState(() => Date.now());
  const [now, setNow] = useState(() => Date.now());

  // Local talk timer (no PC round trips).
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  const stopLaser = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    pendingLaserRef.current = null;
    setSpot(null);
    if (laserActiveRef.current) {
      laserActiveRef.current = false;
      linkHub.sendRaw({ t: 'present', laser: null });
    }
  }, []);

  const stopPresenter = useCallback(() => {
    stopLaser();
    if (startedRef.current) {
      startedRef.current = false;
      linkHub.sendRaw({ t: 'present', a: 'stop' });
    }
  }, [stopLaser]);

  const startPresenter = useCallback(() => {
    if (!online || locked || !supported) return;
    presentErrSig.value = null;
    linkHub.sendRaw({ t: 'present', a: 'start' });
    startedRef.current = true;
  }, [online, locked, supported]);

  useEffect(() => {
    if (!online || locked || !supported) {
      stopPresenter();
      return;
    }
    startPresenter();
    const unsubRelease = linkHub.onReleaseInputs(() => {
      stopLaser();
    });
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') {
        stopPresenter();
      } else {
        startPresenter();
      }
    };
    const onPageHide = () => stopPresenter();

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', onPageHide);
    return () => {
      unsubRelease();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', onPageHide);
      stopPresenter();
    };
  }, [online, locked, supported, startPresenter, stopPresenter, stopLaser]);

  const pressKey = (key: 'Left' | 'Right' | 'F5' | 'Escape' | 'b') => {
    if (!ready) return;
    linkHub.sendRaw({ t: 'present', key });
  };

  const readNorm = (ev: PointerEvent): [number, number] => {
    const el = padRef.current;
    if (!el) return [0.5, 0.5];
    const rect = el.getBoundingClientRect();
    const x = Math.max(0, Math.min(1, (ev.clientX - rect.left) / Math.max(1, rect.width)));
    const y = Math.max(0, Math.min(1, (ev.clientY - rect.top) / Math.max(1, rect.height)));
    return [Number(x.toFixed(4)), Number(y.toFixed(4))];
  };

  const queueLaser = (pt: [number, number]) => {
    laserActiveRef.current = true;
    pendingLaserRef.current = pt;
    setSpot(pt);
    if (rafRef.current === null) {
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        const latest = pendingLaserRef.current;
        pendingLaserRef.current = null;
        if (latest && laserActiveRef.current) {
          linkHub.sendRaw({ t: 'present', laser: latest });
        }
      });
    }
  };

  const elapsedMs = Math.max(0, now - since);

  return (
    <main class="page-scroll">
      <div class="top-bar">
        <button type="button" class="icon-btn icon-btn-pane" aria-label={t('back')} onClick={onBack}>
          <Icon name="arrow_back" size={22} />
        </button>
        <div class="top-bar-title-wrap">
          <h1 class="type-xwide top-bar-title">{t('presenterTitle')}</h1>
        </div>
      </div>

      {!online ? (
        <Hint text={t('offlineBody')} />
      ) : locked ? (
        <Hint text={t('toolsLockedHint')} />
      ) : !supported || problem === 'disabled' ? (
        <Hint text={t('presenterDisabled')} />
      ) : problem === 'keyboard' ? (
        <Hint text={t('presenterNoKeyboard')} />
      ) : (
        <div class="presenter-stack">
          <Card tone="pane" radius="row">
            <div class="presenter-timer-row">
              <div class="presenter-timer-readout">
                <Icon name="timer" size={22} />
                <span class="type-digits presenter-timer-digits" data-testid="presenter-timer">
                  {formatDuration(elapsedMs)}
                </span>
              </div>
              <TonalPill
                text={t('timersReset')}
                icon="restart_alt"
                onClick={() => {
                  const ts = Date.now();
                  setSince(ts);
                  setNow(ts);
                }}
              />
            </div>
          </Card>

          <div
            ref={padRef}
            class={`laser-pad ${spot ? 'is-active' : ''}`}
            style={{ aspectRatio: String(aspect) }}
            data-testid="presenter-laser-pad"
            onPointerDown={(ev) => {
              if (!ready) return;
              ev.preventDefault();
              try {
                (ev.currentTarget as HTMLElement).setPointerCapture(ev.pointerId);
              } catch {
                // Ignore synthetic capture error.
              }
              queueLaser(readNorm(ev));
            }}
            onPointerMove={(ev) => {
              if (!laserActiveRef.current || !ready) return;
              ev.preventDefault();
              queueLaser(readNorm(ev));
            }}
            onPointerUp={(ev) => {
              ev.preventDefault();
              stopLaser();
            }}
            onPointerCancel={(ev) => {
              ev.preventDefault();
              stopLaser();
            }}
            onContextMenu={(ev) => ev.preventDefault()}
          >
            {spot ? (
              <span
                class="laser-dot"
                style={{ left: `${spot[0] * 100}%`, top: `${spot[1] * 100}%` }}
                aria-hidden="true"
              />
            ) : (
              <div class="laser-placeholder">
                <Icon name="stylus_laser_pointer" size={28} />
                <span class="hint" style={{ margin: 0, textAlign: 'center' }}>
                  {t('presenterLaserHint')}
                </span>
              </div>
            )}
          </div>

          <div class="presenter-actions-row">
            <TonalPill text={t('presenterStart')} icon="slideshow" onClick={() => pressKey('F5')} disabled={!ready} class="pill-full" />
            <TonalPill text={t('presenterBlack')} icon="visibility_off" onClick={() => pressKey('b')} disabled={!ready} class="pill-full" />
            <TonalPill text={t('presenterEnd')} icon="cancel_presentation" onClick={() => pressKey('Escape')} disabled={!ready} class="pill-full" />
          </div>

          <div class="presenter-nav-stack">
            <FilledPill
              text={t('presenterNext')}
              icon="chevron_right"
              onClick={() => pressKey('Right')}
              disabled={!ready}
              class="pill-full presenter-next-btn"
            />
            <TonalPill
              text={t('presenterPrevious')}
              icon="chevron_left"
              onClick={() => pressKey('Left')}
              disabled={!ready}
              class="pill-full presenter-prev-btn"
            />
          </div>
        </div>
      )}
    </main>
  );
}
