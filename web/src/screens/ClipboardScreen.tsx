import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { t } from '../i18n';
import { linkHub } from '../link/hub';
import {
  clipHistoryChangedSeqSig,
  clipHistoryErrSig,
  clipHistorySig,
  clipThumbsSig,
  hasCap,
  isLockedSig,
  isOnlineSig,
} from '../link/topics';
import type { ClipHistoryEntry } from '../link/types';
import { Caption, Card, DashedPill, FilledPill, GroupHeader, Hint, TonalPill } from '../ui/Design';
import { Icon } from '../ui/Icon';

const PAGE_SIZE = 50;

export default function ClipboardScreen({ onBack }: { onBack: () => void }) {
  const online = isOnlineSig.value;
  const locked = isLockedSig.value;
  const hasClip = hasCap('clip');
  const hasHistory = hasCap('clipHistory');
  const history = clipHistorySig.value;
  const historyErr = clipHistoryErrSig.value;
  const changedSeq = clipHistoryChangedSeqSig.value;
  const thumbs = clipThumbsSig.value;

  const [textInput, setTextInput] = useState('');
  const [sending, setSending] = useState(false);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [fallbackCopy, setFallbackCopy] = useState<{ id: string; text: string } | null>(null);
  const requestedThumbsRef = useRef(new Set<string>());

  const flashStatus = useCallback((msg: string) => {
    setStatusMsg(msg);
    setTimeout(() => {
      setStatusMsg((cur) => (cur === msg ? null : cur));
    }, 2500);
  }, []);

  const fetchPage = useCallback((offset: number) => {
    linkHub.sendRaw({ t: 'get', what: 'clipHistory', offset, limit: PAGE_SIZE });
  }, []);

  // Subscribe to clipHistory only while visible and unlocked.
  useEffect(() => {
    if (!online || locked || !hasHistory) return;
    const syncSub = () => {
      const visible = typeof document === 'undefined' || document.visibilityState === 'visible';
      linkHub.subscribe('clipHistory', visible);
      if (visible) fetchPage(0);
    };
    const onHide = () => linkHub.subscribe('clipHistory', false);
    syncSub();
    document.addEventListener('visibilitychange', syncSub);
    window.addEventListener('pagehide', onHide);
    return () => {
      document.removeEventListener('visibilitychange', syncSub);
      window.removeEventListener('pagehide', onHide);
      linkHub.subscribe('clipHistory', false);
    };
  }, [online, locked, hasHistory, fetchPage]);

  useEffect(() => {
    if (changedSeq > 0 && online && !locked && hasHistory) {
      fetchPage(0);
    }
  }, [changedSeq, online, locked, hasHistory, fetchPage]);

  // Request thumbnails on demand (up to 24 per request) for image entries lacking one.
  useEffect(() => {
    if (!online || locked || !hasHistory) return;
    const missing = history.entries
      .filter((e) => e.image && !thumbs[e.id] && !requestedThumbsRef.current.has(e.id))
      .slice(0, 24)
      .map((e) => e.id);
    if (missing.length === 0) return;
    for (const id of missing) requestedThumbsRef.current.add(id);
    linkHub.sendRaw({ t: 'get', what: 'clipThumbs', ids: missing });
  }, [history.entries, thumbs, online, locked, hasHistory]);

  const sendTextToPc = async (text: string) => {
    if (!text.trim() || sending || !online || locked) return;
    setSending(true);
    try {
      await linkHub.runCmd('clip', { text });
      setTextInput('');
      flashStatus(t('clipSentToPc'));
    } catch {
      flashStatus(t('actionFailed'));
    } finally {
      setSending(false);
    }
  };

  // Explicit tap only: never reads the iPhone clipboard automatically.
  const pasteIphoneToPc = async () => {
    if (!online || locked || sending) return;
    if (typeof navigator === 'undefined' || !navigator.clipboard?.readText) {
      flashStatus(t('clipReadUnavailable'));
      return;
    }
    setSending(true);
    try {
      const clipText = await navigator.clipboard.readText();
      if (!clipText) {
        flashStatus(t('clipEmpty'));
      } else {
        await linkHub.runCmd('clip', { text: clipText });
        flashStatus(t('clipSentToPc'));
      }
    } catch {
      flashStatus(t('clipReadDenied'));
    } finally {
      setSending(false);
    }
  };

  const copyToPc = async (entry: ClipHistoryEntry) => {
    if (!online || locked) return;
    try {
      await linkHub.runCmd('clipCopyPc', entry.id);
      flashStatus(t('clipCopiedPc'));
    } catch {
      flashStatus(t('actionFailed'));
    }
  };

  /**
   * iOS Safari only permits clipboard writes initiated synchronously inside a user tap.
   * Start `ClipboardItem` with a Promise synchronously; if Safari rejects or the API is
   * absent, show a visible fallback "Copy" button holding the fetched text.
   */
  const copyToIphone = (entry: ClipHistoryEntry) => {
    if (!online || locked) return;
    setFallbackCopy(null);

    const pullPromise = linkHub.pullClip(entry.id);

    if (
      !entry.image &&
      typeof navigator !== 'undefined' &&
      typeof ClipboardItem !== 'undefined' &&
      typeof navigator.clipboard?.write === 'function'
    ) {
      let pulledText = '';
      const blobPromise = pullPromise.then((msg) => {
        pulledText = msg.text ?? entry.text;
        return new Blob([pulledText], { type: 'text/plain' });
      });
      void navigator.clipboard
        .write([new ClipboardItem({ 'text/plain': blobPromise })])
        .then(() => {
          flashStatus(t('clipCopiedPhone'));
        })
        .catch(() => {
          if (pulledText) {
            setFallbackCopy({ id: entry.id, text: pulledText });
          } else {
            void pullPromise
              .then((msg) => {
                if (msg.text) setFallbackCopy({ id: entry.id, text: msg.text });
                else flashStatus(t('actionFailed'));
              })
              .catch(() => flashStatus(t('actionFailed')));
          }
        });
      return;
    }

    // Fallback path: fetch first, then expose a synchronous tap-to-copy button.
    void pullPromise
      .then((msg) => {
        if (msg.text) {
          setFallbackCopy({ id: entry.id, text: msg.text });
        } else {
          flashStatus(t('clipImageUnsupported'));
        }
      })
      .catch(() => flashStatus(t('actionFailed')));
  };

  const confirmFallbackCopy = async () => {
    if (!fallbackCopy) return;
    try {
      await navigator.clipboard.writeText(fallbackCopy.text);
      setFallbackCopy(null);
      flashStatus(t('clipCopiedPhone'));
    } catch {
      flashStatus(t('actionFailed'));
    }
  };

  return (
    <main class="page-scroll">
      <div class="top-bar">
        <button type="button" class="icon-btn icon-btn-pane" aria-label={t('back')} onClick={onBack}>
          <Icon name="arrow_back" size={22} />
        </button>
        <div class="top-bar-title-wrap">
          <h1 class="type-xwide top-bar-title">{t('clipTitle')}</h1>
        </div>
      </div>

      {!online ? (
        <Hint text={t('offlineBody')} />
      ) : locked ? (
        <Hint text={t('toolsLockedHint')} />
      ) : !hasClip && !hasHistory ? (
        <Hint text={t('clipDisabled')} />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }} data-testid="clip-content">
          {statusMsg && (
            <div class="status-banner" role="status">
              <Icon name="check" size={18} />
              <span>{statusMsg}</span>
            </div>
          )}

          {fallbackCopy && (
            <Card tone="tertiary-container">
              <div class="volume-card-body">
                <Caption text={t('clipReadyToCopy')} />
                <p class="clip-preview-text">{fallbackCopy.text}</p>
                <div style={{ display: 'flex', gap: '8px' }}>
                  <FilledPill
                    text={t('clipCopyNow')}
                    icon="content_copy"
                    onClick={() => void confirmFallbackCopy()}
                    class="pill-full"
                  />
                  <DashedPill text={t('close')} onClick={() => setFallbackCopy(null)} />
                </div>
              </div>
            </Card>
          )}

          {hasClip && (
            <Card tone="pane">
              <div class="volume-card-body">
                <Caption text={t('clipSendSection')} />
                <textarea
                  class="text-area"
                  rows={3}
                  value={textInput}
                  placeholder={t('clipPlaceholder')}
                  aria-label={t('clipPlaceholder')}
                  onInput={(ev) => setTextInput(ev.currentTarget.value)}
                  data-testid="clip-text-input"
                />
                <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
                  <FilledPill
                    text={t('clipSendText')}
                    icon="send"
                    disabled={sending || !textInput.trim()}
                    onClick={() => void sendTextToPc(textInput)}
                    class="pill-full"
                  />
                  <TonalPill
                    text={t('clipPasteFromPhone')}
                    icon="content_paste"
                    disabled={sending}
                    onClick={() => void pasteIphoneToPc()}
                    class="pill-full"
                  />
                </div>
              </div>
            </Card>
          )}

          {hasHistory && (
            <>
              <GroupHeader text={t('clipHistoryTitle')} />
              {historyErr === 'locked' ? (
                <Hint text={t('toolsLockedHint')} />
              ) : history.entries.length === 0 ? (
                <Hint text={t('clipHistoryEmpty')} />
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
                  {history.entries.map((entry) => {
                    const thumb = thumbs[entry.id];
                    return (
                      <Card key={entry.id} tone="pane" radius="row" data-testid={`clip-entry-${entry.id}`}>
                        <div class="clip-entry-body">
                          <div class="clip-entry-top">
                            {entry.image && thumb ? (
                              <img class="clip-thumb" src={thumb} alt="" />
                            ) : entry.image ? (
                              <span class="clip-thumb clip-thumb-placeholder">
                                <Icon name="image" size={22} />
                              </span>
                            ) : null}
                            <div class="clip-entry-text-wrap">
                              {entry.pinned && <Caption text={t('clipPinned')} />}
                              <span class="clip-entry-text">
                                {entry.image ? entry.text || t('clipImage') : entry.text}
                              </span>
                            </div>
                          </div>
                          <div class="clip-entry-actions">
                            <TonalPill
                              text={t('clipCopyToPc')}
                              icon="computer"
                              onClick={() => void copyToPc(entry)}
                            />
                            {!entry.image && (
                              <TonalPill
                                text={t('clipCopyToPhone')}
                                icon="content_copy"
                                onClick={() => copyToIphone(entry)}
                              />
                            )}
                          </div>
                        </div>
                      </Card>
                    );
                  })}

                  {history.entries.length < history.total && (
                    <DashedPill
                      text={t('clipLoadMore')}
                      icon="expand_more"
                      onClick={() => fetchPage(history.entries.length)}
                      class="pill-full"
                    />
                  )}
                </div>
              )}
            </>
          )}
        </div>
      )}
    </main>
  );
}
