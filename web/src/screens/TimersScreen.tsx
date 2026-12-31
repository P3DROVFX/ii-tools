import { useEffect, useState } from 'preact/hooks';
import { t } from '../i18n';
import { linkHub } from '../link/hub';
import {
  computeElapsedMs,
  computeLiveProgress,
  computeRemainingMs,
  formatDuration,
  formatPresetSeconds,
  formatStopwatch,
} from '../link/timers';
import { hasCap, isLockedSig, isOnlineSig, pcLiveSig, timersSig } from '../link/topics';
import type { PcLiveItem } from '../link/types';
import {
  Caption,
  Card,
  DashedPill,
  FilledPill,
  GroupHeader,
  Hint,
  TonalPill,
  WavyProgress,
} from '../ui/Design';
import { Icon } from '../ui/Icon';

const DEFAULT_PRESETS = [60, 300, 600, 900, 1500];

export default function TimersScreen({ onBack }: { onBack: () => void }) {
  const online = isOnlineSig.value;
  const locked = isLockedSig.value;
  const supported = hasCap('focus');
  const items = pcLiveSig.value;
  const cfg = timersSig.value;

  const [now, setNow] = useState(() => Date.now());
  const [customMin, setCustomMin] = useState('5');
  const [customLabel, setCustomLabel] = useState('');

  // Fetch saved presets and pomodoro durations once when the screen opens online.
  useEffect(() => {
    if (!online || locked || !supported) return;
    linkHub.sendRaw({ t: 'get', what: 'timers' });
  }, [online, locked, supported]);

  const alarm = items.find((i) => i.id === 'alarm' || i.kind === 'alarm') ?? null;
  const pomodoro = items.find((i) => i.id === 'pomodoro') ?? null;
  const stopwatch = items.find((i) => i.id === 'stopwatch' || i.kind === 'stopwatch') ?? null;
  const countdowns = items.filter((i) => i.kind === 'timer' && i.id !== 'pomodoro');

  const swRunning = Boolean(stopwatch && !stopwatch.paused);
  const anyTicking =
    online &&
    !locked &&
    (swRunning ||
      Boolean(pomodoro && !pomodoro.paused) ||
      countdowns.some((c) => !c.paused));

  useEffect(() => {
    if (!anyTicking) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), swRunning ? 200 : 1000);
    return () => clearInterval(id);
  }, [anyTicking, swRunning]);

  const runFocus = (arg: Record<string, unknown>) => {
    if (!online || locked) return;
    void linkHub.runCmd('focus', arg).catch(() => {});
  };

  const presets = cfg?.presets && cfg.presets.length > 0 ? cfg.presets : DEFAULT_PRESETS;

  const startCustomTimer = (ev: Event) => {
    ev.preventDefault();
    const mins = Number(customMin);
    if (!Number.isFinite(mins) || mins <= 0) return;
    const seconds = Math.max(1, Math.min(604_800, Math.round(mins * 60)));
    const arg: Record<string, unknown> = { a: 'timerStart', seconds };
    if (customLabel.trim()) arg.label = customLabel.trim();
    runFocus(arg);
    setCustomLabel('');
  };

  return (
    <main class="page-scroll">
      <div class="top-bar">
        <button type="button" class="icon-btn icon-btn-pane" aria-label={t('back')} onClick={onBack}>
          <Icon name="arrow_back" size={22} />
        </button>
        <div class="top-bar-title-wrap">
          <h1 class="type-xwide top-bar-title">{t('timersTitle')}</h1>
        </div>
      </div>

      {!online ? (
        <Hint text={t('offlineBody')} />
      ) : locked ? (
        <Hint text={t('toolsLockedHint')} />
      ) : !supported ? (
        <Hint text={t('timersDisabled')} />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }} data-testid="timers-content">
          {alarm && (
            <Card tone="error-container">
              <div class="volume-card-body">
                <Caption text={t('timersAlarm')} />
                <div class="type-xwide" style={{ fontSize: '24px' }}>
                  {alarm.title}
                </div>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <TonalPill
                    text={t('timersSnooze')}
                    icon="snooze"
                    onClick={() => runFocus({ a: 'alarm', op: 'snooze' })}
                    class="pill-full"
                  />
                  <FilledPill
                    text={t('timersStop')}
                    tone="error"
                    icon="alarm_off"
                    onClick={() => runFocus({ a: 'alarm', op: 'stop' })}
                    class="pill-full"
                  />
                </div>
              </div>
            </Card>
          )}

          {/* Pomodoro */}
          {pomodoro ? (
            <PomodoroCard item={pomodoro} now={now} onOp={(op) => runFocus({ a: 'pomodoro', op })} />
          ) : (
            <Card tone="pane">
              <div class="volume-card-body">
                <div class="display-header-row">
                  <div>
                    <Caption text={t('timersPomodoro')} />
                    <div class="type-title" style={{ fontSize: '16px', marginTop: '2px' }}>
                      {cfg?.pomodoro
                        ? `${Math.round(cfg.pomodoro.focus / 60)}m / ${Math.round(cfg.pomodoro.breakTime / 60)}m`
                        : '25m / 5m'}
                    </div>
                  </div>
                  <FilledPill
                    text={t('timersStart')}
                    icon="play_arrow_fill1"
                    onClick={() => runFocus({ a: 'pomodoro', op: 'start' })}
                  />
                </div>
              </div>
            </Card>
          )}

          {/* Active Countdowns */}
          {countdowns.length > 0 && (
            <>
              <GroupHeader text={t('timersActive')} />
              {countdowns.map((item) => (
                <CountdownCard
                  key={item.id}
                  item={item}
                  now={now}
                  onOp={(op, extra) => runFocus({ a: 'timer', id: item.id, op, ...extra })}
                />
              ))}
            </>
          )}

          {/* Stopwatch */}
          <GroupHeader text={t('timersStopwatch')} />
          {stopwatch ? (
            <Card tone="pane">
              <div class="volume-card-body">
                <span class="type-digits" style={{ fontSize: '46px' }} data-testid="stopwatch-time">
                  {formatStopwatch(computeElapsedMs(stopwatch, now))}
                </span>
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <FilledPill
                    text={stopwatch.paused ? t('timersResume') : t('timersPause')}
                    icon={stopwatch.paused ? 'play_arrow_fill1' : 'pause_fill1'}
                    onClick={() => runFocus({ a: 'stopwatch', op: stopwatch.paused ? 'resume' : 'pause' })}
                  />
                  {!stopwatch.paused && (
                    <TonalPill
                      text={t('timersLap')}
                      icon="flag"
                      onClick={() => runFocus({ a: 'stopwatch', op: 'lap' })}
                    />
                  )}
                  <DashedPill
                    text={t('timersReset')}
                    icon="restart_alt"
                    onClick={() => runFocus({ a: 'stopwatch', op: 'reset' })}
                  />
                </div>
                {stopwatch.laps && stopwatch.laps.length > 0 && (
                  <div class="laps-list">
                    {stopwatch.laps.map((lapMs, idx) => (
                      <div key={idx} class="lap-row">
                        <span class="hint" style={{ margin: 0 }}>
                          #{idx + 1}
                        </span>
                        <span class="type-digits" style={{ fontSize: '18px' }}>
                          {formatStopwatch(lapMs)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </Card>
          ) : (
            <Card tone="pane">
              <div class="volume-card-body">
                <div class="display-header-row">
                  <span class="type-title" style={{ fontSize: '16px' }}>
                    {t('timersStopwatch')}
                  </span>
                  <TonalPill
                    text={t('timersStart')}
                    icon="play_arrow_fill1"
                    onClick={() => runFocus({ a: 'stopwatch', op: 'start' })}
                  />
                </div>
              </div>
            </Card>
          )}

          {/* Quick start timers */}
          <GroupHeader text={t('timersNew')} />
          <Card tone="pane">
            <div class="volume-card-body">
              <div class="chips-wrap">
                {presets.map((sec) => (
                  <TonalPill
                    key={sec}
                    text={formatPresetSeconds(sec)}
                    icon="timer"
                    onClick={() => runFocus({ a: 'timerStart', seconds: sec })}
                  />
                ))}
              </div>
              <form class="timer-custom-form" onSubmit={startCustomTimer}>
                <div class="text-field" style={{ width: '96px' }}>
                  <input
                    type="number"
                    min="1"
                    max="999"
                    value={customMin}
                    onInput={(ev) => setCustomMin(ev.currentTarget.value)}
                    aria-label={t('timersMinutes')}
                  />
                </div>
                <div class="text-field" style={{ flex: 1 }}>
                  <input
                    type="text"
                    value={customLabel}
                    placeholder={t('timersLabelPlaceholder')}
                    onInput={(ev) => setCustomLabel(ev.currentTarget.value)}
                    aria-label={t('timersLabelPlaceholder')}
                  />
                </div>
                <FilledPill type="submit" text={t('timersStart')} icon="play_arrow_fill1" />
              </form>
            </div>
          </Card>
        </div>
      )}
    </main>
  );
}

function PomodoroCard({
  item,
  now,
  onOp,
}: {
  item: PcLiveItem;
  now: number;
  onOp: (op: string) => void;
}) {
  const rem = computeRemainingMs(item, now);
  const progress = computeLiveProgress(item, now) ?? 0;
  const phaseLabel =
    item.phase === 'break'
      ? t('timersPhaseBreak')
      : item.phase === 'longBreak'
        ? t('timersPhaseLongBreak')
        : t('timersPhaseFocus');

  return (
    <Card tone="primary-container">
      <div class="volume-card-body">
        <div class="display-header-row">
          <Caption text={`${t('timersPomodoro')} · ${phaseLabel}`} />
          {typeof item.cycle === 'number' && typeof item.cycles === 'number' && item.cycles > 0 && (
            <span class="type-title" style={{ fontSize: '13px' }}>
              {item.cycle + 1}/{item.cycles}
            </span>
          )}
        </div>
        <span class="type-digits" style={{ fontSize: '52px' }} data-testid="pomodoro-time">
          {formatDuration(rem, true)}
        </span>
        <WavyProgress fraction={progress} playing={!item.paused} />
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <FilledPill
            text={item.paused ? t('timersResume') : t('timersPause')}
            icon={item.paused ? 'play_arrow_fill1' : 'pause_fill1'}
            onClick={() => onOp(item.paused ? 'resume' : 'pause')}
          />
          <TonalPill text={t('timersSkip')} icon="skip_next_fill1" onClick={() => onOp('skip')} />
          <DashedPill text={t('timersReset')} icon="restart_alt" onClick={() => onOp('reset')} />
        </div>
      </div>
    </Card>
  );
}

function CountdownCard({
  item,
  now,
  onOp,
}: {
  item: PcLiveItem;
  now: number;
  onOp: (op: string, extra?: Record<string, unknown>) => void;
}) {
  const rem = computeRemainingMs(item, now);
  const progress = computeLiveProgress(item, now) ?? 0;

  return (
    <Card tone="pane">
      <div class="volume-card-body">
        <div class="display-header-row">
          <span class="type-wide" style={{ fontSize: '18px' }}>
            {item.title}
          </span>
          <span class="type-digits" style={{ fontSize: '34px' }} data-testid={`timer-${item.id}`}>
            {formatDuration(rem, true)}
          </span>
        </div>
        <WavyProgress fraction={progress} playing={!item.paused} />
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          <FilledPill
            text={item.paused ? t('timersResume') : t('timersPause')}
            icon={item.paused ? 'play_arrow_fill1' : 'pause_fill1'}
            onClick={() => onOp(item.paused ? 'resume' : 'pause')}
          />
          <TonalPill text="+1m" onClick={() => onOp('extend', { seconds: 60 })} />
          <DashedPill text={t('timersRemove')} icon="delete" onClick={() => onOp('remove')} />
        </div>
      </div>
    </Card>
  );
}
