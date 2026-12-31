import { useEffect, useRef, useState } from 'preact/hooks';
import { detectPlatform } from '../platform';
import { t } from '../i18n';
import { ApiError, getSession, pollPair, startPair } from '../link/api';
import { linkHub, revokedNoticeSig } from '../link/hub';
import { pollUntilPaired } from '../link/pairPoll';
import { Caption, Card, DashedPill, FilledPill, Ornament } from '../ui/Design';
import { Icon } from '../ui/Icon';

const MODELS = { iphone: 'iPhone', ipad: 'iPad', android: 'Android', desktop: 'Web' } as const;

type PairPhase = 'idle' | 'requesting' | 'waiting';

export function PairScreen({ onShowInstall }: { onShowInstall?: () => void }) {
  const defaultModel: string = MODELS[detectPlatform()];
  const [name, setName] = useState(defaultModel);
  const [phase, setPhase] = useState<PairPhase>('idle');
  const [code, setCode] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    return () => abortRef.current?.abort();
  }, []);

  const cancelPairing = () => {
    abortRef.current?.abort();
    abortRef.current = null;
    setPhase('idle');
    setCode('');
  };

  const beginPair = async (ev?: Event) => {
    ev?.preventDefault();
    if (phase !== 'idle') return;
    setErrorMsg(null);
    setPhase('requesting');
    // Starting a fresh pairing clears any pending offline forget flag.
    linkHub.clearForgetPending();

    const ac = new AbortController();
    abortRef.current = ac;

    try {
      const deviceName = name.trim() || defaultModel;
      const req = await startPair(deviceName, defaultModel, ac.signal);
      setCode(req.code);
      setPhase('waiting');

      const result = await pollUntilPaired({
        poll: (sig) => pollPair(sig),
        signal: ac.signal,
      });

      if (result.status === 'cancelled') return;

      if (result.status === 'approved') {
        const info = await getSession(ac.signal);
        if (info) {
          linkHub.onPaired(info);
          return;
        }
        setErrorMsg(t('pairErrExpired'));
        setPhase('idle');
        return;
      }

      if (result.status === 'refused') {
        setErrorMsg(t('pairErrRefused'));
        setPhase('idle');
        return;
      }

      setErrorMsg(t('pairErrExpired'));
      setPhase('idle');
    } catch (err) {
      if (ac.signal.aborted) return;
      if (err instanceof ApiError) {
        if (err.code === 'not_pairing') setErrorMsg(t('pairErrNotPairing'));
        else if (err.code === 'busy') setErrorMsg(t('pairErrBusy'));
        else setErrorMsg(t('pairErrNetwork'));
      } else {
        setErrorMsg(t('pairErrNetwork'));
      }
      setPhase('idle');
    }
  };

  return (
    <main class="page-scroll page-scroll-standalone">
      <div class="top-bar">
        <div class="top-bar-title-wrap">
          <h1 class="type-xwide top-bar-title">{t('appName')}</h1>
        </div>
      </div>

      {revokedNoticeSig.value && (
        <div class="error-banner" role="alert">
          <Icon name="link_off" size={20} />
          <span>{t('pairRevokedBanner')}</span>
        </div>
      )}

      <Card tone="primary-container">
        <Ornament shape="flower" size={260} top={-80} right={-70} opacity={0.14} />
        <div class="volume-card-body">
          <h2 class="type-xwide" style={{ margin: 0, fontSize: '28px' }}>
            {t('pairTitle')}
          </h2>
          <p class="type-live" style={{ margin: 0, fontSize: '15px', opacity: 0.9 }}>
            {t('pairSubtitle')}
          </p>
        </div>
      </Card>

      {phase === 'waiting' ? (
        <Card tone="pane">
          <div class="volume-card-body" style={{ alignItems: 'center', textAlign: 'center' }}>
            <Caption text={t('pairCodeCaption')} />
            <div class="type-digits pair-code" data-testid="pair-code">
              {code}
            </div>
            <p class="hint" style={{ textAlign: 'center' }}>
              {t('pairWaiting')}
            </p>
            <DashedPill text={t('cancel')} onClick={cancelPairing} class="pill-full" />
          </div>
        </Card>
      ) : (
        <Card tone="pane">
          <form class="volume-card-body" onSubmit={(ev) => void beginPair(ev)}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: '6px' }}>
              <Caption text={t('pairDeviceLabel')} />
              <span class="text-field">
                <input
                  type="text"
                  value={name}
                  placeholder={t('pairDevicePlaceholder')}
                  maxlength={40}
                  autocomplete="off"
                  autocorrect="off"
                  spellcheck={false}
                  disabled={phase === 'requesting'}
                  onInput={(ev) => setName((ev.currentTarget as HTMLInputElement).value)}
                />
              </span>
            </label>

            {errorMsg && (
              <div class="error-banner" role="alert">
                <Icon name="link_off" size={18} />
                <span>{errorMsg}</span>
              </div>
            )}

            <FilledPill
              type="submit"
              text={phase === 'requesting' ? t('pairRequesting') : t('pairAction')}
              icon="devices"
              disabled={phase === 'requesting'}
              class="pill-full"
            />
          </form>
        </Card>
      )}

      {onShowInstall && phase !== 'waiting' && (
        <DashedPill text={t('settingsInstall')} onClick={onShowInstall} class="pill-full" />
      )}
    </main>
  );
}
