import { useEffect, useState } from 'preact/hooks';
import { t } from '../i18n';
import { linkHub } from '../link/hub';
import { hasCap, isLockedSig, isOnlineSig, perfSig } from '../link/topics';
import { Caption, Card, Hint } from '../ui/Design';
import { Icon } from '../ui/Icon';

const MAX_SAMPLES = 60;

interface PerfHistory {
  cpu: number[];
  gpu: number[];
  ram: number[];
  cpuTemp: number[];
  gpuTemp: number[];
}

function pushSample(arr: number[], value: number | undefined): number[] {
  if (typeof value !== 'number' || !Number.isFinite(value)) return arr;
  const next = arr.length >= MAX_SAMPLES ? arr.slice(arr.length - MAX_SAMPLES + 1) : arr.slice();
  next.push(value);
  return next;
}

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

export function formatBytes(bytes: number | undefined): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes < 0) return '—';
  if (bytes < GIB) return `${Math.round(bytes / MIB)} MiB`;
  return `${(bytes / GIB).toFixed(1)} GiB`;
}

function formatRate(bps: number | undefined): string {
  if (typeof bps !== 'number' || !Number.isFinite(bps)) return '0 B/s';
  if (bps >= 1024 * 1024) return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
  if (bps >= 1024) return `${(bps / 1024).toFixed(0)} KB/s`;
  return `${Math.round(bps)} B/s`;
}

export default function PerfScreen({ onBack }: { onBack: () => void }) {
  const online = isOnlineSig.value;
  const locked = isLockedSig.value;
  const supported = hasCap('perf');
  const perf = perfSig.value;

  const [history, setHistory] = useState<PerfHistory>({
    cpu: [],
    gpu: [],
    ram: [],
    cpuTemp: [],
    gpuTemp: [],
  });

  // Subscribe only while this screen is visible; unsubscribe on exit and page hide.
  useEffect(() => {
    if (!online || locked || !supported) return;
    const syncSub = () => {
      const visible = typeof document === 'undefined' || document.visibilityState === 'visible';
      linkHub.subscribe('perf', visible);
    };
    const onHide = () => linkHub.subscribe('perf', false);
    syncSub();
    document.addEventListener('visibilitychange', syncSub);
    window.addEventListener('pagehide', onHide);
    return () => {
      document.removeEventListener('visibilitychange', syncSub);
      window.removeEventListener('pagehide', onHide);
      linkHub.subscribe('perf', false);
    };
  }, [online, locked, supported]);

  useEffect(() => {
    if (!perf) return;
    const ramPct =
      perf.ram && perf.ram.total > 0 ? Math.max(0, Math.min(100, (perf.ram.used / perf.ram.total) * 100)) : undefined;
    setHistory((prev) => ({
      cpu: pushSample(prev.cpu, perf.cpu?.usage),
      gpu: pushSample(prev.gpu, perf.gpu?.usage),
      ram: pushSample(prev.ram, ramPct),
      cpuTemp: pushSample(prev.cpuTemp, perf.cpu?.temp),
      gpuTemp: pushSample(prev.gpuTemp, perf.gpu?.temp),
    }));
  }, [perf]);

  const ramPct =
    perf?.ram && perf.ram.total > 0 ? Math.round((perf.ram.used / perf.ram.total) * 100) : null;

  return (
    <main class="page-scroll">
      <div class="top-bar">
        <button type="button" class="icon-btn icon-btn-pane" aria-label={t('back')} onClick={onBack}>
          <Icon name="arrow_back" size={22} />
        </button>
        <div class="top-bar-title-wrap">
          <h1 class="type-xwide top-bar-title">{t('perfTitle')}</h1>
          {perf?.game?.running && perf.game.name && (
            <span class="type-live top-bar-sub">{perf.game.name}</span>
          )}
        </div>
      </div>

      {!online ? (
        <Hint text={t('offlineBody')} />
      ) : locked ? (
        <Hint text={t('toolsLockedHint')} />
      ) : !supported ? (
        <Hint text={t('perfDisabled')} />
      ) : !perf ? (
        <Hint text={t('perfWaiting')} />
      ) : (
        <div class="dashboard-grid" data-testid="perf-grid">
          {perf.fps?.active && typeof perf.fps.fps === 'number' && (
            <Card tone="primary-container" class="grid-span-full">
              <div class="perf-card-body">
                <div class="perf-card-head">
                  <Caption text={t('perfFps')} />
                  <span class="type-digits perf-big-num">{Math.round(perf.fps.fps)}</span>
                </div>
                <div class="perf-meta-row">
                  {typeof perf.fps.frametime === 'number' && (
                    <span>{perf.fps.frametime.toFixed(1)} ms</span>
                  )}
                  {typeof perf.fps.low1 === 'number' && (
                    <span>1% {Math.round(perf.fps.low1)}</span>
                  )}
                  {typeof perf.fps.avg === 'number' && (
                    <span>avg {Math.round(perf.fps.avg)}</span>
                  )}
                </div>
              </div>
            </Card>
          )}

          {perf.cpu && (
            <Card tone="pane">
              <div class="perf-card-body">
                <div class="perf-card-head">
                  <div style={{ minWidth: 0 }}>
                    <Caption text={t('perfCpu')} />
                    {perf.cpu.name && <div class="perf-sub">{perf.cpu.name}</div>}
                  </div>
                  <span class="type-digits perf-big-num" data-testid="perf-cpu-pct">
                    {typeof perf.cpu.usage === 'number' ? `${Math.round(perf.cpu.usage)}%` : '—'}
                  </span>
                </div>
                <Sparkline samples={history.cpu} max={100} label={t('perfCpu')} />
                <div class="perf-meta-row">
                  {typeof perf.cpu.temp === 'number' && <span>{Math.round(perf.cpu.temp)} °C</span>}
                  {typeof perf.cpu.clock === 'number' && <span>{Math.round(perf.cpu.clock)} MHz</span>}
                  {typeof perf.cpu.power === 'number' && <span>{perf.cpu.power.toFixed(1)} W</span>}
                </div>
              </div>
            </Card>
          )}

          {perf.ram && (
            <Card tone="pane">
              <div class="perf-card-body">
                <div class="perf-card-head">
                  <div>
                    <Caption text={t('perfMemory')} />
                    <div class="perf-sub">
                      {formatBytes(perf.ram.used)} / {formatBytes(perf.ram.total)}
                    </div>
                  </div>
                  <span class="type-digits perf-big-num" data-testid="perf-ram-pct">
                    {ramPct !== null ? `${ramPct}%` : '—'}
                  </span>
                </div>
                <Sparkline samples={history.ram} max={100} label={t('perfMemory')} tone="secondary" />
                {typeof perf.ram.swapTotal === 'number' && perf.ram.swapTotal > 0 && (
                  <div class="perf-meta-row">
                    <span>
                      {t('perfSwap')}: {formatBytes(perf.ram.swapUsed)} / {formatBytes(perf.ram.swapTotal)}
                    </span>
                  </div>
                )}
              </div>
            </Card>
          )}

          {perf.gpu && (
            <Card tone="pane">
              <div class="perf-card-body">
                <div class="perf-card-head">
                  <div style={{ minWidth: 0 }}>
                    <Caption text={t('perfGpu')} />
                    {perf.gpu.name && <div class="perf-sub">{perf.gpu.name}</div>}
                  </div>
                  <span class="type-digits perf-big-num" data-testid="perf-gpu-pct">
                    {typeof perf.gpu.usage === 'number' ? `${Math.round(perf.gpu.usage)}%` : '—'}
                  </span>
                </div>
                <Sparkline samples={history.gpu} max={100} label={t('perfGpu')} tone="tertiary" />
                <div class="perf-meta-row">
                  {typeof perf.gpu.temp === 'number' && <span>{Math.round(perf.gpu.temp)} °C</span>}
                  {typeof perf.gpu.vramTotal === 'number' && perf.gpu.vramTotal > 0 && (
                    <span>
                      VRAM {formatBytes(perf.gpu.vramUsed)} / {formatBytes(perf.gpu.vramTotal)}
                    </span>
                  )}
                  {typeof perf.gpu.power === 'number' && <span>{perf.gpu.power.toFixed(0)} W</span>}
                </div>
              </div>
            </Card>
          )}

          {(history.cpuTemp.length > 0 || history.gpuTemp.length > 0) && (
            <Card tone="pane">
              <div class="perf-card-body">
                <div class="perf-card-head">
                  <Caption text={t('perfTemps')} />
                  <span class="type-digits perf-big-num">
                    {typeof perf.cpu?.temp === 'number'
                      ? `${Math.round(perf.cpu.temp)}°`
                      : typeof perf.gpu?.temp === 'number'
                        ? `${Math.round(perf.gpu.temp)}°`
                        : '—'}
                  </span>
                </div>
                <Sparkline
                  samples={history.cpuTemp.length > 0 ? history.cpuTemp : history.gpuTemp}
                  max={105}
                  label={t('perfTemps')}
                  tone="error"
                />
                <div class="perf-meta-row">
                  {typeof perf.cpu?.temp === 'number' && <span>CPU {Math.round(perf.cpu.temp)} °C</span>}
                  {typeof perf.gpu?.temp === 'number' && <span>GPU {Math.round(perf.gpu.temp)} °C</span>}
                </div>
              </div>
            </Card>
          )}

          {perf.net && (
            <Card tone="pane" class="grid-span-full">
              <div class="perf-card-body">
                <div class="perf-card-head">
                  <Caption text={t('perfNetwork')} />
                  <span class="type-title" style={{ fontSize: '14px' }}>
                    {perf.net.online === false ? t('statusOffline') : perf.net.target || t('statusOnline')}
                  </span>
                </div>
                <div class="perf-meta-row">
                  <span>↓ {formatRate(perf.net.down)}</span>
                  <span>↑ {formatRate(perf.net.up)}</span>
                  {typeof perf.net.ping === 'number' && <span>{Math.round(perf.net.ping)} ms</span>}
                  {typeof perf.net.loss === 'number' && perf.net.loss > 0 && (
                    <span>{perf.net.loss.toFixed(1)}% loss</span>
                  )}
                </div>
              </div>
            </Card>
          )}
        </div>
      )}
    </main>
  );
}

function Sparkline({
  samples,
  max,
  label,
  tone = 'primary',
}: {
  samples: number[];
  max: number;
  label: string;
  tone?: 'primary' | 'secondary' | 'tertiary' | 'error';
}) {
  const w = 240;
  const h = 48;
  const colorVar =
    tone === 'secondary'
      ? 'var(--m3-secondary)'
      : tone === 'tertiary'
        ? 'var(--m3-tertiary)'
        : tone === 'error'
          ? 'var(--m3-error)'
          : 'var(--m3-primary)';

  const pts = samples.map((val, i) => {
    const x = samples.length <= 1 ? w : (i / (MAX_SAMPLES - 1)) * w;
    const clamped = Math.max(0, Math.min(max, val));
    const y = h - 3 - (clamped / max) * (h - 6);
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const linePath = pts.length > 0 ? `M ${pts.join(' L ')}` : '';
  const areaPath =
    pts.length > 1
      ? `${linePath} L ${((samples.length - 1) / (MAX_SAMPLES - 1)) * w},${h} L 0,${h} Z`
      : '';

  return (
    <svg
      class="perf-sparkline"
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      role="img"
      aria-label={label}
    >
      {areaPath && <path d={areaPath} fill={colorVar} opacity={0.16} />}
      {linePath && (
        <path d={linePath} fill="none" stroke={colorVar} strokeWidth={2.2} strokeLinecap="round" strokeLinejoin="round" />
      )}
    </svg>
  );
}
