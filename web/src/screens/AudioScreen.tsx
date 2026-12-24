import { t } from '../i18n';
import { linkHub } from '../link/hub';
import { audioSig, hasCap, isLockedSig, isOnlineSig } from '../link/topics';
import type { AudioNode, EasyEffectsState } from '../link/types';
import {
  BigSlider,
  Caption,
  Card,
  DashedPill,
  FilledPill,
  GroupHeader,
  Hint,
  Ornament,
  RowGroup,
  ShapeBox,
  StateShape,
  SwitchRow,
  ToolRow,
} from '../ui/Design';
import { Icon } from '../ui/Icon';
import { useOptimistic } from '../ui/useOptimistic';
import { useSlider } from '../ui/useSlider';

export function AudioScreen({ onBack }: { onBack: () => void }) {
  const online = isOnlineSig.value;
  const locked = isLockedSig.value;
  const audio = audioSig.value;

  const outDevice = audio?.outputs.find((d) => d.id === audio.out) ?? audio?.outputs[0] ?? null;
  const micDevice = audio?.inputs.find((d) => d.id === audio.in) ?? audio?.inputs[0] ?? null;

  const subtitle = locked
    ? ''
    : [
        outDevice?.name,
        audio?.ee ? (audio.ee.on ? t('audioEeOn', { preset: audio.ee.preset }) : t('audioEeOff')) : null,
      ]
        .filter(Boolean)
        .join(' · ');

  return (
    <main class="page-scroll">
      <div class="top-bar">
        <button type="button" class="icon-btn icon-btn-pane" aria-label={t('back')} onClick={onBack}>
          <Icon name="arrow_back" size={22} />
        </button>
        <div class="top-bar-title-wrap">
          <h1 class="type-xwide top-bar-title">{t('audioTitle')}</h1>
          {subtitle && <span class="type-live top-bar-sub">{subtitle}</span>}
        </div>
      </div>

      {!online ? (
        <Hint text={t('offlineBody')} />
      ) : locked ? (
        <Hint text={t('toolsLockedHint')} />
      ) : !hasCap('audio') ? (
        <Hint text={t('audioDisabled')} />
      ) : !audio ? null : (
        <>
          {outDevice && <OutputHero key={outDevice.id} node={outDevice} />}

          <GroupHeader text={t('audioOutputs')} />
          <DeviceList devices={audio.outputs} selected={audio.out} icon="speaker" />

          {micDevice && <MicCard key={micDevice.id} node={micDevice} />}

          <GroupHeader text={t('audioInputs')} />
          <DeviceList devices={audio.inputs} selected={audio.in} icon="mic" />

          <GroupHeader text={t('audioApps')} />
          {audio.apps.length === 0 ? (
            <Hint text={t('audioNoApps')} />
          ) : (
            audio.apps.map((app) => <AppVolumeCard key={app.id} node={app} />)
          )}

          {audio.ee && <EasyEffectsCard ee={audio.ee} />}
        </>
      )}
    </main>
  );
}

function OutputHero({ node }: { node: AudioNode }) {
  const slider = useSlider(node.vol, (vol) => linkHub.sendCmd('volume', { id: node.id, vol }));
  const pct = Math.round(slider.value * 100);

  return (
    <Card tone="primary-container">
      <Ornament shape="cookie6" size={300} top={-110} right={-110} opacity={0.09} />
      <div class="volume-card-body">
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <ShapeBox
            shape="cookie12"
            size={48}
            color="var(--m3-on-primary-container)"
            fg="var(--m3-primary-container)"
          >
            <Icon name="speaker_fill1" size={22} />
          </ShapeBox>
          <div style={{ flex: 1, minWidth: 0 }}>
            <Caption text={t('audioPlayingOn')} />
            <div class="type-wide" style={{ fontSize: '20px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              {node.name}
            </div>
          </div>
          <button
            type="button"
            class={`icon-btn ${node.mute ? 'icon-btn-error' : ''}`}
            style={
              node.mute
                ? undefined
                : { background: 'color-mix(in srgb, var(--m3-on-primary-container) 16%, transparent)' }
            }
            aria-label={t('audioMute')}
            aria-pressed={node.mute}
            onClick={() => linkHub.sendCmd('mute', { id: node.id, mute: !node.mute })}
          >
            <Icon name={node.mute ? 'volume_off' : 'volume_up'} size={22} />
          </button>
        </div>

        <div class="volume-digits">
          <span class="type-digits" style={{ fontSize: '120px' }}>
            {pct}
          </span>
          <span class="type-digits-soft" style={{ fontSize: '36px' }}>
            %
          </span>
        </div>

        <BigSlider
          value={slider.value}
          onDrag={slider.onDrag}
          onEnd={slider.onEnd}
          label={t('audioVolume')}
          height={64}
          tone="on-primary-container"
          disabled={node.mute}
        />
      </div>
    </Card>
  );
}

function MicCard({ node }: { node: AudioNode }) {
  const slider = useSlider(node.vol, (vol) => linkHub.sendCmd('volume', { id: node.id, vol }));
  const pct = Math.round(slider.value * 100);

  return (
    <Card tone="pane">
      <div class="volume-card-body">
        <SwitchRow
          title={t('audioMic')}
          summary={`${node.name} · ${pct}%`}
          icon={node.mute ? 'mic_off' : 'mic_fill1'}
          checked={!node.mute}
          onChange={(on) => linkHub.sendCmd('mute', { id: node.id, mute: !on })}
        />
        <BigSlider
          value={slider.value}
          onDrag={slider.onDrag}
          onEnd={slider.onEnd}
          label={t('audioMic')}
          height={32}
          disabled={node.mute}
        />
      </div>
    </Card>
  );
}

function AppVolumeCard({ node }: { node: AudioNode }) {
  const slider = useSlider(node.vol, (vol) => linkHub.sendCmd('volume', { id: node.id, vol }));
  const pct = Math.round(slider.value * 100);

  return (
    <Card tone="pane" radius="row">
      <div class="volume-card-body" style={{ padding: '14px 16px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <button
            type="button"
            class={`icon-btn ${node.mute ? 'icon-btn-error' : 'icon-btn-field'}`}
            aria-label={`${t('audioMute')} ${node.name}`}
            aria-pressed={node.mute}
            onClick={() => linkHub.sendCmd('mute', { id: node.id, mute: !node.mute })}
          >
            <Icon name={node.mute ? 'volume_off' : 'volume_up'} size={20} />
          </button>
          <span class="type-title" style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {node.name}
          </span>
          <span class="type-digits-soft" style={{ fontSize: '18px', color: 'var(--m3-on-surface-variant)' }}>
            {node.mute ? t('homeMuted') : `${pct}%`}
          </span>
        </div>
        <BigSlider
          value={slider.value}
          onDrag={slider.onDrag}
          onEnd={slider.onEnd}
          label={node.name}
          height={24}
          disabled={node.mute}
        />
      </div>
    </Card>
  );
}

function DeviceList({ devices, selected, icon }: { devices: AudioNode[]; selected: number; icon: string }) {
  const devOpt = useOptimistic(selected);
  const current = devOpt.value;

  return (
    <RowGroup>
      {devices.map((dev) => {
        const on = dev.id === current;
        return (
          <ToolRow
            key={dev.id}
            title={dev.name}
            summary={on ? `${Math.round(dev.vol * 100)}%` : undefined}
            icon={icon}
            active={on}
            trailing={on ? <Icon name="check" size={20} /> : undefined}
            onClick={() => {
              if (on) return;
              devOpt.set(dev.id);
              linkHub.sendCmd('default', dev.id);
            }}
          />
        );
      })}
    </RowGroup>
  );
}

function EasyEffectsCard({ ee }: { ee: EasyEffectsState }) {
  const presetOpt = useOptimistic(ee.preset);
  const current = presetOpt.value;

  return (
    <Card tone="tertiary-container">
      <div class="volume-card-body">
        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
          <StateShape
            active={ee.on}
            size={48}
            on="flower"
            color="var(--m3-tertiary)"
            fg="var(--m3-on-tertiary)"
          >
            <Icon name="graphic_eq" size={22} />
          </StateShape>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div class="type-title" style={{ fontSize: '17px' }}>
              {t('audioEasyEffects')}
            </div>
            <div class="type-live" style={{ fontSize: '13px', opacity: 0.9 }}>
              {ee.on ? t('audioEeOn', { preset: current }) : t('audioEeOff')}
            </div>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={ee.on}
            aria-label={t('audioEasyEffects')}
            class={`m3-switch ${ee.on ? 'is-on' : ''}`}
            onClick={() => linkHub.sendCmd('eeBypass', ee.on)}
          >
            <span class="m3-switch-thumb" />
          </button>
        </div>

        {ee.presets.length > 0 && (
          <div class="chips-wrap">
            {ee.presets.map((name) => {
              const on = name === current;
              return on ? (
                <FilledPill key={name} text={name} icon="check" tone="tertiary" />
              ) : (
                <DashedPill
                  key={name}
                  text={name}
                  onClick={() => {
                    presetOpt.set(name);
                    linkHub.sendCmd('eePreset', name);
                  }}
                />
              );
            })}
          </div>
        )}
      </div>
    </Card>
  );
}
