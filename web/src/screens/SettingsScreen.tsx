import { useState } from 'preact/hooks';
import { langPrefSig, setLangPref, t, type LangPref } from '../i18n';
import { linkHub } from '../link/hub';
import { helloSig, isOnlineSig, sessionSig, socketStatusSig } from '../link/topics';
import { BottomSheet, DashedPill, FilledPill, GroupHeader, Hint, RowGroup, ToolRow } from '../ui/Design';
import { Icon } from '../ui/Icon';

export const APP_VERSION = '0.1.0';

export function SettingsScreen({
  updateReady,
  onApplyUpdate,
  onShowInstall,
}: {
  updateReady: boolean;
  onApplyUpdate: () => void;
  onShowInstall?: () => void;
}) {
  const session = sessionSig.value;
  const hello = helloSig.value;
  const online = isOnlineSig.value;
  const status = socketStatusSig.value;
  const langPref = langPrefSig.value;

  const [confirmForget, setConfirmForget] = useState(false);
  const [forgetting, setForgetting] = useState(false);
  const [offlineForgetNote, setOfflineForgetNote] = useState(false);

  const doForget = async () => {
    setForgetting(true);
    const remoteOk = await linkHub.forgetPc();
    setForgetting(false);
    setConfirmForget(false);
    if (!remoteOk) setOfflineForgetNote(true);
  };

  const connLabel = online
    ? t('statusOnline')
    : status === 'connecting'
      ? t('statusConnecting')
      : t('statusOffline');

  const langs: { value: LangPref; label: string }[] = [
    { value: 'auto', label: t('settingsLangAuto') },
    { value: 'en', label: t('settingsLangEn') },
    { value: 'pt', label: t('settingsLangPt') },
  ];

  return (
    <main class="page-scroll">
      <div class="top-bar">
        <div class="top-bar-title-wrap">
          <h1 class="type-xwide top-bar-title">{t('settingsTitle')}</h1>
        </div>
      </div>

      {session && (
        <>
          <GroupHeader text={t('settingsPcSection')} />
          <RowGroup>
            <ToolRow
              title={hello?.name || session.host}
              summary={`${t('settingsDevice')}: ${session.name} · ${t('settingsConnection')}: ${connLabel}`}
              icon="computer"
              tint={online ? 'primary' : 'secondary'}
            />
            <ToolRow
              title={t('settingsForget')}
              summary={t('settingsForgetSummary')}
              icon="link_off"
              tint="error"
              onClick={() => setConfirmForget(true)}
              trailing={<Icon name="chevron_right" size={20} />}
            />
          </RowGroup>
        </>
      )}

      {offlineForgetNote && <Hint text={t('settingsForgetOfflineNote')} />}

      <GroupHeader text={t('settingsPrefsSection')} />
      <RowGroup>
        {langs.map((item) => {
          const active = langPref === item.value;
          return (
            <ToolRow
              key={item.value}
              title={item.label}
              icon="public"
              active={active}
              trailing={active ? <Icon name="check" size={20} /> : undefined}
              onClick={() => setLangPref(item.value)}
            />
          );
        })}
      </RowGroup>

      <GroupHeader text={t('settingsAboutSection')} />
      <RowGroup>
        {onShowInstall && (
          <ToolRow
            title={t('settingsInstall')}
            summary={t('settingsInstallSummary')}
            icon="add_to_home_screen"
            onClick={onShowInstall}
            trailing={<Icon name="chevron_right" size={20} />}
          />
        )}
        <ToolRow title={t('settingsVersion')} summary={APP_VERSION} icon="info" tint="secondary" />
        {updateReady && (
          <ToolRow
            title={t('settingsUpdateReady')}
            summary={t('settingsUpdateSummary')}
            icon="system_update"
            tint="tertiary"
            onClick={onApplyUpdate}
            trailing={<Icon name="refresh" size={20} />}
          />
        )}
      </RowGroup>

      <BottomSheet
        open={confirmForget}
        title={t('settingsForgetConfirmTitle')}
        onClose={() => !forgetting && setConfirmForget(false)}
      >
        <p class="hint" style={{ margin: 0 }}>
          {t('settingsForgetConfirmBody')}
        </p>
        <div style={{ display: 'flex', gap: '8px' }}>
          <DashedPill
            text={t('cancel')}
            onClick={() => setConfirmForget(false)}
            disabled={forgetting}
            class="pill-full"
          />
          <FilledPill
            text={t('settingsForget')}
            tone="error"
            onClick={() => void doForget()}
            disabled={forgetting}
            class="pill-full"
          />
        </div>
      </BottomSheet>
    </main>
  );
}
