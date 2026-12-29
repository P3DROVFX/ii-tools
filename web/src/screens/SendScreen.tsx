import { useCallback, useEffect, useRef, useState } from 'preact/hooks';
import { t } from '../i18n';
import { linkHub } from '../link/hub';
import { hasCap, isLockedSig, isOnlineSig, supportsShareTarget } from '../link/topics';
import {
  UploadQueueController,
  type FileDest,
  type QueuedFile,
  type WallTarget,
} from '../link/uploadQueue';
import { Caption, Card, DashedPill, FilledPill, GroupHeader, Hint, TonalPill, WavyProgress } from '../ui/Design';
import { Icon } from '../ui/Icon';

const URL_RE = /https?:\/\/\S+/i;

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KiB`;
  return `${bytes} B`;
}

export default function SendScreen({ onBack }: { onBack: () => void }) {
  const online = isOnlineSig.value;
  const locked = isLockedSig.value;
  const hasShare = hasCap('share');
  const hasWallpaper = hasCap('wallpaper');
  const hasClip = hasCap('clip');

  const [text, setText] = useState('');
  const [textBusy, setTextBusy] = useState(false);
  const [textNote, setTextNote] = useState<string | null>(null);

  const [dest, setDest] = useState<FileDest>(() =>
    hasShare ? 'downloads' : hasWallpaper ? 'wallpaper' : 'clip',
  );
  const [wallTarget, setWallTarget] = useState<WallTarget>('both');
  const [queue, setQueue] = useState<QueuedFile[]>([]);

  const queueRef = useRef<QueuedFile[]>(queue);
  const destRef = useRef<FileDest>(dest);
  destRef.current = dest;
  const wallTargetRef = useRef<WallTarget>(wallTarget);
  wallTargetRef.current = wallTarget;

  const matchedUrl = text.match(URL_RE)?.[0] ?? null;

  const syncQueue = useCallback((next: QueuedFile[]) => {
    queueRef.current = next;
    setQueue(next);
  }, []);

  const mapError = useCallback((code: unknown): string => {
    const str = typeof code === 'string' ? code : 'error';
    if (str === 'too_large') return t('sendErrTooLarge');
    if (str === 'image_only') return t('sendErrImageOnly');
    if (str === 'disabled') return t('sendErrDisabled');
    if (str === 'locked') return t('statusLocked');
    if (str === 'busy') return t('sendErrBusy');
    if (str === 'bad_arg') return t('sendErrBadFile');
    if (str === 'offline') return t('sendErrInterrupted');
    return t('sendErrFailed');
  }, []);

  const controllerRef = useRef<UploadQueueController<File> | null>(null);
  if (!controllerRef.current) {
    controllerRef.current = new UploadQueueController<File>({
      getDest: () => destRef.current,
      getWallTarget: () => wallTargetRef.current,
      upload: ({ file, name, purpose, target, signal, onProgress }) =>
        linkHub.uploadFile({ blob: file, name, purpose, target, signal, onProgress }),
      mapError,
      getLabels: () => ({
        cancelled: t('sendCancelled'),
        interrupted: t('sendErrInterrupted'),
      }),
      onChange: syncQueue,
    });
  }

  // Leaving the app or losing the socket interrupts any active upload cleanly.
  useEffect(() => {
    const interrupt = () => {
      controllerRef.current?.interruptActive();
    };
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') interrupt();
    };
    const unsubRelease = linkHub.onReleaseInputs(interrupt);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', interrupt);
    return () => {
      unsubRelease();
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', interrupt);
      interrupt();
    };
  }, []);

  const sendText = async (to: 'browser' | 'note' | 'reminder' | 'task' | 'ai' | 'clip') => {
    if (!online || locked || textBusy) return;
    const payload = to === 'browser' ? matchedUrl ?? '' : text.trim();
    if (!payload) return;
    setTextBusy(true);
    setTextNote(null);
    try {
      if (to === 'clip') {
        await linkHub.runCmd('clip', { text: payload });
      } else {
        await linkHub.runCmd('share', { to, text: payload });
      }
      setText('');
      setTextNote(t('sendDone'));
    } catch (err) {
      setTextNote(mapError(err));
    } finally {
      setTextBusy(false);
    }
  };

  const onFilesPicked = (ev: Event) => {
    const input = ev.currentTarget as HTMLInputElement;
    const list = input.files;
    if (!list || list.length === 0) return;
    const files: File[] = [];
    for (let i = 0; i < list.length; i++) {
      const file = list[i];
      if (file) files.push(file);
    }
    input.value = '';
    void controllerRef.current?.enqueue(files);
  };

  const cancelItem = (uid: number) => {
    controllerRef.current?.cancel(uid);
  };

  const retryItem = (uid: number) => {
    void controllerRef.current?.retry(uid);
  };

  const destChoices: { id: FileDest; label: string; icon: string }[] = [
    ...(hasShare && supportsShareTarget('downloads')
      ? [{ id: 'downloads' as const, label: t('sendDownloads'), icon: 'download' }]
      : []),
    ...(hasShare && supportsShareTarget('shelf')
      ? [{ id: 'shelf' as const, label: t('sendShelf'), icon: 'inventory_2' }]
      : []),
    ...(hasShare && supportsShareTarget('ai')
      ? [{ id: 'ai' as const, label: t('sendAi'), icon: 'smart_toy' }]
      : []),
    ...(hasClip && supportsShareTarget('clip')
      ? [{ id: 'clip' as const, label: t('sendClip'), icon: 'content_paste' }]
      : []),
    ...(hasWallpaper ? [{ id: 'wallpaper' as const, label: t('sendWallpaper'), icon: 'wallpaper' }] : []),
  ];

  return (
    <main class="page-scroll">
      <div class="top-bar">
        <button type="button" class="icon-btn icon-btn-pane" aria-label={t('back')} onClick={onBack}>
          <Icon name="arrow_back" size={22} />
        </button>
        <div class="top-bar-title-wrap">
          <h1 class="type-xwide top-bar-title">{t('sendTitle')}</h1>
        </div>
      </div>

      {!online ? (
        <Hint text={t('offlineBody')} />
      ) : locked ? (
        <Hint text={t('toolsLockedHint')} />
      ) : !hasShare && !hasWallpaper ? (
        <Hint text={t('sendDisabled')} />
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }} data-testid="send-content">
          {hasShare && (
            <>
              <GroupHeader text={t('sendTextSection')} />
              <Card tone="pane">
                <div class="volume-card-body">
                  <textarea
                    class="text-area"
                    rows={3}
                    value={text}
                    placeholder={t('sendTextPlaceholder')}
                    aria-label={t('sendTextPlaceholder')}
                    onInput={(ev) => setText(ev.currentTarget.value)}
                    data-testid="send-text-input"
                  />
                  <div class="chips-wrap">
                    {matchedUrl && supportsShareTarget('browser') && (
                      <FilledPill
                        text={t('sendBrowser')}
                        icon="open_in_browser"
                        disabled={textBusy}
                        onClick={() => void sendText('browser')}
                      />
                    )}
                    {supportsShareTarget('note') && (
                      <TonalPill
                        text={t('sendNote')}
                        icon="sticky_note_2"
                        disabled={textBusy || !text.trim()}
                        onClick={() => void sendText('note')}
                      />
                    )}
                    {supportsShareTarget('reminder') && (
                      <TonalPill
                        text={t('sendReminder')}
                        icon="alarm"
                        disabled={textBusy || !text.trim()}
                        onClick={() => void sendText('reminder')}
                      />
                    )}
                    {supportsShareTarget('task') && (
                      <TonalPill
                        text={t('sendTask')}
                        icon="task_alt"
                        disabled={textBusy || !text.trim()}
                        onClick={() => void sendText('task')}
                      />
                    )}
                    {supportsShareTarget('ai') && (
                      <TonalPill
                        text={t('sendAi')}
                        icon="smart_toy"
                        disabled={textBusy || !text.trim()}
                        onClick={() => void sendText('ai')}
                      />
                    )}
                    {hasClip && supportsShareTarget('clip') && (
                      <TonalPill
                        text={t('sendClip')}
                        icon="content_paste"
                        disabled={textBusy || !text.trim()}
                        onClick={() => void sendText('clip')}
                      />
                    )}
                  </div>
                  {textNote && (
                    <span class="type-live" style={{ fontSize: '13px' }}>
                      {textNote}
                    </span>
                  )}
                </div>
              </Card>
            </>
          )}

          <GroupHeader text={t('sendFilesSection')} />
          <Card tone="pane">
            <div class="volume-card-body">
              <Caption text={t('sendDestination')} />
              <div class="chips-wrap">
                {destChoices.map((c) => (
                  <button
                    key={c.id}
                    type="button"
                    class={`tab-pill ${dest === c.id ? 'is-active' : ''}`}
                    aria-pressed={dest === c.id}
                    onClick={() => setDest(c.id)}
                  >
                    <Icon name={c.icon} size={16} />
                    <span>{c.label}</span>
                  </button>
                ))}
              </div>

              {dest === 'wallpaper' && hasWallpaper && (
                <div class="chips-wrap">
                  {(['desktop', 'lock', 'both'] as const).map((wt) => (
                    <button
                      key={wt}
                      type="button"
                      class={`kbd-chip ${wallTarget === wt ? 'is-active' : ''}`}
                      aria-pressed={wallTarget === wt}
                      onClick={() => setWallTarget(wt)}
                    >
                      {wt === 'desktop'
                        ? t('sendWallDesktop')
                        : wt === 'lock'
                          ? t('sendWallLock')
                          : t('sendWallBoth')}
                    </button>
                  ))}
                </div>
              )}

              <label class="pill pill-filled pill-primary pill-full file-pick-label">
                <Icon name="upload_file" size={20} />
                <span>{t('sendPickFiles')}</span>
                <input
                  type="file"
                  multiple
                  accept={dest === 'wallpaper' || dest === 'ai' || dest === 'clip' ? 'image/*' : undefined}
                  onChange={onFilesPicked}
                  class="sr-only-input"
                  data-testid="send-file-input"
                />
              </label>

              <p class="hint" style={{ margin: 0 }}>
                {t('sendLeaveWarning')}
              </p>
            </div>
          </Card>

          {queue.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {queue.map((item) => (
                <Card
                  key={item.uid}
                  tone={item.status === 'error' || item.status === 'interrupted' ? 'error-container' : 'pane'}
                  radius="row"
                >
                  <div class="volume-card-body">
                    <div class="display-header-row">
                      <div style={{ minWidth: 0 }}>
                        <div class="type-title" style={{ fontSize: '15px', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {item.file.name}
                        </div>
                        <div class="hint" style={{ margin: 0 }}>
                          {formatSize(item.file.size)} ·{' '}
                          {item.status === 'done'
                            ? t('sendDone')
                            : item.status === 'uploading'
                              ? `${Math.round(item.progress * 100)}%`
                              : item.status === 'queued'
                                ? t('sendQueued')
                                : item.error || t('sendErrFailed')}
                        </div>
                      </div>
                      {item.status === 'uploading' || item.status === 'queued' ? (
                        <DashedPill text={t('cancel')} onClick={() => cancelItem(item.uid)} />
                      ) : item.status === 'error' || item.status === 'cancelled' || item.status === 'interrupted' ? (
                        <TonalPill text={t('retry')} icon="refresh" onClick={() => retryItem(item.uid)} />
                      ) : (
                        <Icon name="check" size={20} />
                      )}
                    </div>
                    {item.status === 'uploading' && (
                      <WavyProgress fraction={item.progress} playing={true} />
                    )}
                  </div>
                </Card>
              ))}
            </div>
          )}
        </div>
      )}
    </main>
  );
}
