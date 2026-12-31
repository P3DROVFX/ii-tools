import { useEffect, useState } from 'preact/hooks';
import { t } from '../i18n';
import { linkHub } from '../link/hub';
import { hasCap, isLockedSig } from '../link/topics';
import { BottomSheet, FilledPill } from '../ui/Design';
import { Icon } from '../ui/Icon';

export function UnlockSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorCode, setErrorCode] = useState<string | null>(null);

  const supported = hasCap('unlock');
  const locked = isLockedSig.value;

  // Close the sheet automatically if the PC is unlocked by other means.
  useEffect(() => {
    if (open && !locked) {
      onClose();
    }
  }, [open, locked, onClose]);

  // Never keep a typed password in component state when the sheet closes.
  useEffect(() => {
    if (!open) {
      setPassword('');
      setShowPassword(false);
      setErrorCode(null);
      setBusy(false);
    }
  }, [open]);

  const submit = async (ev: Event) => {
    ev.preventDefault();
    if (!supported || busy) return;
    const pw = password;
    // Clear the input immediately before awaiting the PC response.
    setPassword('');
    if (!pw) return;

    setBusy(true);
    setErrorCode(null);
    try {
      await linkHub.runCmd('unlock', pw, 12_000);
      onClose();
    } catch (err) {
      setErrorCode(typeof err === 'string' ? err : 'error');
    } finally {
      setBusy(false);
    }
  };

  const errorText = errorCode ? mapUnlockError(errorCode) : null;

  return (
    <BottomSheet open={open} title={t('unlockTitle')} onClose={onClose}>
      {!supported ? (
        <p class="type-live" style={{ margin: 0, color: 'var(--m3-on-surface-variant)' }}>
          {t('unlockDisabledInfo')}
        </p>
      ) : (
        <form onSubmit={(ev) => void submit(ev)} style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
          <p class="hint" style={{ margin: 0 }}>
            {t('unlockSubtitle')}
          </p>

          <label class={`text-field ${errorText ? 'is-error' : ''}`}>
            <input
              type={showPassword ? 'text' : 'password'}
              name="password"
              autocomplete="current-password"
              autocapitalize="none"
              autocorrect="off"
              spellcheck={false}
              value={password}
              disabled={busy}
              aria-label={t('unlockPasswordLabel')}
              placeholder={t('unlockPasswordPlaceholder')}
              onInput={(ev) => {
                setPassword((ev.currentTarget as HTMLInputElement).value);
                if (errorCode) setErrorCode(null);
              }}
            />
            <button
              type="button"
              class="icon-btn"
              aria-label={showPassword ? t('unlockHidePassword') : t('unlockShowPassword')}
              onClick={() => setShowPassword((v) => !v)}
              disabled={busy}
            >
              <Icon name={showPassword ? 'visibility_off' : 'visibility'} size={20} />
            </button>
          </label>

          {errorText && (
            <div class="error-banner" role="alert" data-testid="unlock-error">
              <Icon name="lock_fill1" size={18} />
              <span>{errorText}</span>
            </div>
          )}

          <FilledPill
            type="submit"
            text={busy ? t('unlockChecking') : t('unlockSubmit')}
            icon="lock_open_right"
            disabled={busy || password.length === 0}
            class="pill-full"
          />
        </form>
      )}
    </BottomSheet>
  );
}

function mapUnlockError(code: string): string {
  switch (code) {
    case 'wrong_password':
      return t('unlockErrWrong');
    case 'busy':
      return t('unlockErrBusy');
    case 'timeout':
      return t('unlockErrTimeout');
    case 'disabled':
      return t('unlockErrDisabled');
    case 'unavailable':
      return t('unlockErrUnavailable');
    case 'offline':
      return t('unlockErrOffline');
    default:
      return t('unlockErrGeneric');
  }
}
