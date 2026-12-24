import { useEffect, useState } from 'preact/hooks';
import { t } from '../i18n';
import { linkHub } from '../link/hub';
import {
  activeStateSig,
  displaySig,
  hasCap,
  helloSig,
  isLockedSig,
  isOnlineSig,
  modesSig,
  presetsSig,
  workspacesSig,
} from '../link/topics';
import type { DisplayMsg, ShellAction } from '../link/types';
import {
  BigSlider,
  BottomSheet,
  Caption,
  Card,
  DashedPill,
  FilledPill,
  GroupHeader,
  Hint,
  RowGroup,
  StateShape,
  SwitchRow,
  ToolRow,
} from '../ui/Design';
import { Icon } from '../ui/Icon';
import type { ShapeKind } from '../ui/shapes';
import { useOptimistic } from '../ui/useOptimistic';
import { useSlider } from '../ui/useSlider';

const ACTION_SHAPES: ShapeKind[] = ['sunny', 'cookie9', 'cookie7', 'clover4', 'softBurst', 'flower'];

export function RemoteScreen({ onBack, onOpenUnlock }: { onBack: () => void; onOpenUnlock: () => void }) {
  const online = isOnlineSig.value;
  const locked = isLockedSig.value;
  const hello = helloSig.value;
  const active = activeStateSig.value;
  const workspaces = workspacesSig.value;
  const modes = modesSig.value;
  const presets = presetsSig.value;
  const display = displaySig.value;
  const canDisplay = online && !locked && hasCap('display');

  useEffect(() => {
    if (!canDisplay) return;
    const syncSub = () => {
      const visible = typeof document === 'undefined' || document.visibilityState === 'visible';
      linkHub.subscribe('display', visible);
    };
    const onHide = () => linkHub.subscribe('display', false);
    syncSub();
    document.addEventListener('visibilitychange', syncSub);
    window.addEventListener('pagehide', onHide);
    return () => {
      document.removeEventListener('visibilitychange', syncSub);
      window.removeEventListener('pagehide', onHide);
      linkHub.subscribe('display', false);
    };
  }, [canDisplay]);

  const [notes, setNotes] = useState<Record<string, string>>({});
  const wsOpt = useOptimistic(workspaces?.active ?? 0);
  const modeOpt = useOptimistic(modes?.active ?? '');
  const presetOpt = useOptimistic(presets?.active ?? '', 15_000);
  const [powerAsk, setPowerAsk] = useState<'reboot' | 'poweroff' | null>(null);
  const [powerSent, setPowerSent] = useState<'reboot' | 'poweroff' | null>(null);

  const runAction = async (action: ShellAction) => {
    if (!online) return;
    if (action.id === 'lock' && locked) {
      onOpenUnlock();
      return;
    }
    try {
      await linkHub.runCmd(action.id);
    } catch {
      setNotes((prev) => ({ ...prev, [action.id]: t('actionFailed') }));
      setTimeout(() => {
        setNotes((prev) => {
          const copy = { ...prev };
          delete copy[action.id];
          return copy;
        });
      }, 1800);
    }
  };

  const confirmPower = async (kind: 'reboot' | 'poweroff') => {
    setPowerAsk(null);
    try {
      await linkHub.runCmd('power', kind);
      setPowerSent(kind);
    } catch {
      setPowerSent(null);
    }
  };

  const actions = hello?.actions ?? [];
  const lockAction = actions.find((a) => a.id === 'lock');
  const restActions = actions.filter((a) => a.id !== 'lock');
  const beside = lockAction ? restActions.slice(0, 2) : [];
  const below = restActions.slice(beside.length);

  const wsList = workspaces?.list ?? [];
  const winMap = new Map(wsList.map((w) => [w.id, w.windows]));
  const wsIds = Array.from(
    new Set([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, ...wsList.map((w) => w.id).filter((id) => id > 10)]),
  ).sort((a, b) => a - b);
  const currentWs = wsOpt.value;

  return (
    <main class="page-scroll">
      <div class="top-bar">
        <button type="button" class="icon-btn icon-btn-pane" aria-label={t('back')} onClick={onBack}>
          <Icon name="arrow_back" size={22} />
        </button>
        <div class="top-bar-title-wrap">
          <h1 class="type-xwide top-bar-title">{t('remoteTitle')}</h1>
          {!locked && workspaces?.active ? (
            <span class="type-live top-bar-sub">{t('homeWorkspace', { n: workspaces.active })}</span>
          ) : null}
        </div>
      </div>

      {!online ? (
        <Hint text={t('offlineBody')} />
      ) : !hasCap('remote') ? (
        <Hint text={t('remoteDisabled')} />
      ) : (
        <>
          {actions.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
              {lockAction && (
                <div class="bento-top">
                  <ActionTile
                    action={lockAction}
                    on={active.includes(lockAction.id)}
                    note={notes[lockAction.id]}
                    shape={ACTION_SHAPES[0]!}
                    variant="tall"
                    disabled={false}
                    onTap={() => void runAction(lockAction)}
                  />
                  {beside.length > 0 && (
                    <div class="bento-side">
                      {beside.map((act, idx) => (
                        <ActionTile
                          key={act.id}
                          action={act}
                          on={active.includes(act.id)}
                          note={notes[act.id]}
                          shape={ACTION_SHAPES[(idx + 1) % ACTION_SHAPES.length]!}
                          variant="square"
                          disabled={locked && act.id !== 'lockAod'}
                          onTap={() => void runAction(act)}
                        />
                      ))}
                    </div>
                  )}
                </div>
              )}
              {below.map((act, idx) => (
                <ActionTile
                  key={act.id}
                  action={act}
                  on={active.includes(act.id)}
                  note={notes[act.id]}
                  shape={ACTION_SHAPES[(idx + 3) % ACTION_SHAPES.length]!}
                  variant="wide"
                  disabled={locked && act.id !== 'lockAod'}
                  onTap={() => void runAction(act)}
                />
              ))}
            </div>
          )}

          {!locked && hasCap('display') && display && (
            <>
              <GroupHeader text={t('remoteDisplay')} />
              <DisplayControls display={display} />
            </>
          )}

          {!locked && hasCap('workspaces') && workspaces && (
            <>
              <GroupHeader text={t('remoteWorkspaces')} />
              <div class="ws-grid">
                {wsIds.map((id) => {
                  const count = winMap.get(id) ?? 0;
                  const on = id === currentWs;
                  return (
                    <button
                      key={id}
                      type="button"
                      class={`ws-cell ${on ? 'is-active' : count > 0 ? 'has-windows' : ''}`}
                      aria-pressed={on}
                      aria-label={t('homeWorkspace', { n: id })}
                      onClick={() => {
                        if (on) return;
                        wsOpt.set(id);
                        linkHub.sendCmd('workspace', id);
                      }}
                    >
                      <span class={count > 0 || on ? 'type-digits' : 'type-digits-soft'} style={{ fontSize: '30px' }}>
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
            </>
          )}

          {!locked && hasCap('modes') && modes && (
            <>
              <GroupHeader text={t('remoteModes')} />
              {modes.list.length === 0 ? (
                <Hint text={t('remoteModesOff')} />
              ) : (
                <div class="modes-grid">
                  {modes.list.map((mode) => {
                    const on = mode.id === modeOpt.value;
                    return (
                      <button
                        key={mode.id}
                        type="button"
                        role="switch"
                        aria-checked={on}
                        class={`mode-btn ${on ? 'is-on' : ''}`}
                        onClick={() => {
                          modeOpt.set(on ? '' : mode.id);
                          linkHub.sendCmd('mode', mode.id);
                        }}
                      >
                        <StateShape
                          active={on}
                          size={44}
                          color={on ? 'var(--m3-primary)' : 'var(--m3-surface-container-highest)'}
                          fg={on ? 'var(--m3-on-primary)' : 'var(--m3-on-surface)'}
                        >
                          <Icon name={mode.icon || 'tune'} size={22} />
                        </StateShape>
                        <span class="type-title" style={{ fontSize: '15px' }}>
                          {mode.name}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </>
          )}

          {!locked && hasCap('presets') && presets && presets.list.length > 0 && (
            <>
              <GroupHeader text={t('remotePresets')} />
              <RowGroup>
                {presets.list.map((name) => {
                  const isActive = name === presets.active;
                  const isApplying = name === presetOpt.pending;
                  return (
                    <ToolRow
                      key={name}
                      title={name}
                      summary={isApplying ? t('remotePresetApplying') : undefined}
                      icon="palette"
                      active={isActive}
                      trailing={isActive ? <Icon name="check" size={20} /> : undefined}
                      onClick={() => {
                        if (isActive) return;
                        presetOpt.set(name);
                        linkHub.sendCmd('preset', name);
                      }}
                    />
                  );
                })}
              </RowGroup>
            </>
          )}

          {!locked && hasCap('power') && (
            <>
              <GroupHeader text={t('remotePower')} />
              <div class="bento-top">
                {(['reboot', 'poweroff'] as const).map((kind) => {
                  const off = kind === 'poweroff';
                  const label =
                    powerSent === kind
                      ? off
                        ? t('remotePowerOffSent')
                        : t('remoteRebootSent')
                      : off
                        ? t('remotePowerOff')
                        : t('remoteReboot');
                  return (
                    <Card
                      key={kind}
                      tone="pane"
                      disabled={powerSent !== null}
                      onClick={() => setPowerAsk(kind)}
                    >
                      <div class="action-tile-body">
                        <StateShape
                          active={false}
                          size={56}
                          off={off ? 'cookie9' : 'cookie7'}
                          color={off ? 'var(--m3-error)' : 'var(--m3-secondary-container)'}
                          fg={off ? 'var(--m3-on-error)' : 'var(--m3-on-secondary-container)'}
                        >
                          <Icon name={off ? 'power_settings_new' : 'restart_alt'} size={26} />
                        </StateShape>
                        <span class="type-title" style={{ fontSize: '17px' }}>
                          {label}
                        </span>
                      </div>
                    </Card>
                  );
                })}
              </div>
            </>
          )}
        </>
      )}

      <BottomSheet
        open={powerAsk !== null}
        title={powerAsk === 'poweroff' ? t('remotePowerOffAsk') : t('remoteRebootAsk')}
        onClose={() => setPowerAsk(null)}
      >
        <p class="hint" style={{ margin: 0 }}>
          {t('remotePowerBody')}
        </p>
        <div style={{ display: 'flex', gap: '8px' }}>
          <DashedPill text={t('cancel')} onClick={() => setPowerAsk(null)} class="pill-full" />
          <FilledPill
            text={powerAsk === 'poweroff' ? t('remotePowerOff') : t('remoteReboot')}
            tone={powerAsk === 'poweroff' ? 'error' : 'primary'}
            onClick={() => powerAsk && void confirmPower(powerAsk)}
            class="pill-full"
          />
        </div>
      </BottomSheet>
    </main>
  );
}

function ActionTile({
  action,
  on,
  note,
  shape,
  variant,
  disabled,
  onTap,
}: {
  action: ShellAction;
  on: boolean;
  note?: string;
  shape: ShapeKind;
  variant: 'tall' | 'square' | 'wide';
  disabled: boolean;
  onTap: () => void;
}) {
  const tone = note ? 'error-container' : on ? 'primary-container' : 'pane';
  const shapeColor = on ? 'var(--m3-primary)' : 'var(--m3-surface-container-highest)';
  const shapeFg = on ? 'var(--m3-on-primary)' : 'var(--m3-on-surface)';
  const label = note ?? action.name;

  if (variant === 'wide') {
    return (
      <Card tone={tone} disabled={disabled} onClick={onTap}>
        <div class="action-tile-wide">
          <StateShape active={on} size={60} color={shapeColor} fg={shapeFg} on={shape}>
            <Icon name={action.icon || 'bolt'} size={28} />
          </StateShape>
          <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
            <span class="type-wide" style={{ fontSize: '20px' }}>
              {label}
            </span>
            <span class="type-live" style={{ fontSize: '13px', opacity: 0.85 }}>
              {on ? t('statusOn') : t('statusOff')}
            </span>
          </div>
        </div>
      </Card>
    );
  }

  return (
    <Card tone={tone} disabled={disabled} onClick={onTap}>
      <div class={`action-tile-body ${variant === 'tall' ? 'action-tile-tall' : ''}`}>
        <StateShape
          active={on}
          size={variant === 'tall' ? 88 : 56}
          color={shapeColor}
          fg={shapeFg}
          on={shape}
        >
          <Icon name={action.icon || 'bolt'} size={variant === 'tall' ? 38 : 26} />
        </StateShape>
        <div>
          <div class={variant === 'tall' ? 'type-xwide' : 'type-title'} style={{ fontSize: variant === 'tall' ? '24px' : '17px' }}>
            {label}
          </div>
          {variant === 'tall' && (
            <div class="type-live" style={{ fontSize: '13px', opacity: 0.85 }}>
              {on ? t('statusOn') : t('remoteTapToToggle')}
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}

const NIGHT_MIN_K = 1200;
const NIGHT_MAX_K = 6500;

function DisplayControls({ display }: { display: DisplayMsg }) {
  const floor = Math.max(0.01, Math.min(0.95, display.floor || 0.01));
  const hasBrightness = display.brightness >= 0;

  const brightSlider = useSlider(hasBrightness ? display.brightness : 0.5, (v) => {
    const clamped = Math.max(floor, Math.min(1, v));
    linkHub.sendCmd('brightness', clamped);
  });

  const tempFrac = Math.max(0, Math.min(1, (display.temp - NIGHT_MIN_K) / (NIGHT_MAX_K - NIGHT_MIN_K)));
  const tempSlider = useSlider(tempFrac, (v) => {
    const kelvin = Math.round(NIGHT_MIN_K + v * (NIGHT_MAX_K - NIGHT_MIN_K));
    linkHub.sendCmd('nightTemp', kelvin);
  });

  const nightOpt = useOptimistic(display.night);
  const brightPct = Math.round(brightSlider.value * 100);
  const tempK = Math.round(NIGHT_MIN_K + tempSlider.value * (NIGHT_MAX_K - NIGHT_MIN_K));

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '10px' }}>
      {hasBrightness && (
        <Card tone="pane">
          <div class="volume-card-body">
            <div class="display-header-row">
              <Caption text={display.monitor ? `${t('remoteBrightness')} · ${display.monitor}` : t('remoteBrightness')} />
              <span class="type-digits" style={{ fontSize: '24px' }} data-testid="remote-brightness-pct">
                {brightPct}%
              </span>
            </div>
            <BigSlider
              value={brightSlider.value}
              onDrag={brightSlider.onDrag}
              onEnd={brightSlider.onEnd}
              label={t('remoteBrightness')}
              icon="brightness_6"
            />
          </div>
        </Card>
      )}

      <RowGroup>
        <SwitchRow
          title={t('remoteNightLight')}
          summary={nightOpt.value ? `${tempK} K` : display.auto ? t('remoteNightAuto') : t('statusOff')}
          icon="nightlight"
          checked={nightOpt.value}
          onChange={(next) => {
            nightOpt.set(next);
            linkHub.sendCmd('night', next);
          }}
        />
      </RowGroup>

      {nightOpt.value && (
        <Card tone="pane">
          <div class="volume-card-body">
            <div class="display-header-row">
              <Caption text={t('remoteNightTemp')} />
              <span class="type-digits" style={{ fontSize: '24px' }} data-testid="remote-night-temp">
                {tempK} K
              </span>
            </div>
            <BigSlider
              value={tempSlider.value}
              onDrag={tempSlider.onDrag}
              onEnd={tempSlider.onEnd}
              label={t('remoteNightTemp')}
              valueText={`${tempK} K`}
              icon="thermostat"
            />
          </div>
        </Card>
      )}
    </div>
  );
}
