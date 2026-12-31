import { t } from '../i18n';
import { detectPlatform } from '../platform';
import { Card, DashedPill, Ornament, RowGroup, ToolRow } from '../ui/Design';

export function InstallScreen({ onContinue, reopened }: { onContinue: () => void; reopened?: boolean }) {
  const android = detectPlatform() === 'android';
  return (
    <main class="page-scroll page-scroll-standalone">
      <Card tone="primary-container">
        <Ornament shape="cookie12" size={260} top={-80} right={-70} opacity={0.14} />
        <div class="volume-card-body">
          <h1 class="type-xwide" style={{ margin: 0, fontSize: '30px' }}>
            {t('installTitle')}
          </h1>
          <p class="type-live" style={{ margin: 0, fontSize: '15px', opacity: 0.9 }}>
            {t(android ? 'installSubtitleAndroid' : 'installSubtitle')}
          </p>
        </div>
      </Card>

      {android ? (
        <RowGroup>
          <ToolRow title={`1. ${t('installAndroid1Title')}`} summary={t('installAndroid1Body')} icon="more_vert" tint="primary" />
          <ToolRow title={`2. ${t('installAndroid2Title')}`} summary={t('installAndroid2Body')} icon="add_to_home_screen" tint="primary" />
          <ToolRow title={`3. ${t('installAndroid3Title')}`} summary={t('installAndroid3Body')} icon="touch_app" tint="tertiary" />
        </RowGroup>
      ) : (
        <RowGroup>
          <ToolRow title={`1. ${t('installStep1Title')}`} summary={t('installStep1Body')} icon="more_horiz" tint="primary" />
          <ToolRow title={`2. ${t('installStep2Title')}`} summary={t('installStep2Body')} icon="ios_share" tint="primary" />
          <ToolRow title={`3. ${t('installStep3Title')}`} summary={t('installStep3Body')} icon="add_to_home_screen" tint="primary" />
          <ToolRow title={`4. ${t('installStep4Title')}`} summary={t('installStep4Body')} icon="check" tint="primary" />
          <ToolRow title={`5. ${t('installStep5Title')}`} summary={t('installStep5Body')} icon="touch_app" tint="tertiary" />
        </RowGroup>
      )}

      <div style={{ marginTop: '8px' }}>
        <DashedPill text={t(reopened ? 'back' : 'installUseHere')} onClick={onContinue} class="pill-full" />
      </div>
    </main>
  );
}
