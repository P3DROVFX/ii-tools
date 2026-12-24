import { MAX_FILE_SIZE, type FilePurpose } from './fileUpload';

export type FileDest = 'downloads' | 'shelf' | 'ai' | 'clip' | 'wallpaper';
export type WallTarget = 'desktop' | 'lock' | 'both';
export type UploadItemStatus = 'queued' | 'uploading' | 'done' | 'error' | 'cancelled' | 'interrupted';

export interface UploadFileLike {
  readonly name: string;
  readonly size: number;
  readonly type: string;
}

export interface QueuedFile<F extends UploadFileLike = File> {
  uid: number;
  file: F;
  isImage: boolean;
  status: UploadItemStatus;
  progress: number;
  error?: string;
}

export type RefusalCode = 'bad_arg' | 'too_large' | 'image_only';

export interface UploadQueueLabels {
  cancelled: string;
  interrupted: string;
}

export interface UploadQueueOptions<F extends UploadFileLike = File> {
  getDest: () => FileDest;
  getWallTarget: () => WallTarget;
  upload: (opts: {
    file: F;
    name: string;
    purpose: FilePurpose;
    target?: string;
    signal: AbortSignal;
    onProgress: (fraction: number) => void;
  }) => Promise<void>;
  mapError: (code: unknown) => string;
  getLabels: () => UploadQueueLabels;
  maxFileSize?: number;
  onChange?: (items: QueuedFile<F>[]) => void;
}

export function isImageFile(file: UploadFileLike): boolean {
  if (file.type.startsWith('image/')) return true;
  return /\.(png|jpe?g|webp|gif|heic|heif|avif|bmp)$/i.test(file.name);
}

export function validateQueuedFile(
  item: Pick<QueuedFile<UploadFileLike>, 'file' | 'isImage'>,
  dest: FileDest,
  maxFileSize = MAX_FILE_SIZE,
): RefusalCode | null {
  if (item.file.size <= 0) return 'bad_arg';
  if (item.file.size > maxFileSize) return 'too_large';
  if ((dest === 'ai' || dest === 'clip' || dest === 'wallpaper') && !item.isImage) {
    return 'image_only';
  }
  return null;
}

export function destToUploadParams(
  dest: FileDest,
  wallTarget: WallTarget,
): { purpose: FilePurpose; target?: string } {
  const purpose: FilePurpose =
    dest === 'wallpaper' ? 'wallpaper' : dest === 'clip' ? 'clip' : 'share';
  const target =
    dest === 'wallpaper' ? wallTarget : dest === 'clip' ? undefined : dest;
  return { purpose, target };
}

/**
 * Pure sequential upload queue with synchronous state updates so refusing an item
 * never leaves a stale `'queued'` entry for `pump()` to re-read.
 */
export class UploadQueueController<F extends UploadFileLike = File> {
  private readonly opts: UploadQueueOptions<F>;
  private readonly maxFileSize: number;
  private items: QueuedFile<F>[] = [];
  private nextUid = 1;
  private running = false;
  private pumpPromise: Promise<void> | null = null;
  private activeAbort: AbortController | null = null;
  private activeUid: number | null = null;

  constructor(opts: UploadQueueOptions<F>) {
    this.opts = opts;
    this.maxFileSize = opts.maxFileSize ?? MAX_FILE_SIZE;
  }

  getItems(): QueuedFile<F>[] {
    return this.items;
  }

  /** Single synchronous mutation point: updates internal state first, then notifies listener. */
  private commit(updater: (prev: QueuedFile<F>[]) => QueuedFile<F>[]): void {
    const next = updater(this.items);
    this.items = next;
    this.opts.onChange?.(next);
  }

  private patchItem(uid: number, patch: Partial<QueuedFile<F>>): void {
    this.commit((prev) => prev.map((item) => (item.uid === uid ? { ...item, ...patch } : item)));
  }

  enqueue(files: readonly F[]): Promise<void> {
    if (files.length === 0) return this.pumpPromise ?? Promise.resolve();
    const added: QueuedFile<F>[] = files.map((file) => ({
      uid: this.nextUid++,
      file,
      isImage: isImageFile(file),
      status: 'queued',
      progress: 0,
    }));
    this.commit((prev) => [...prev, ...added]);
    return this.pump();
  }

  cancel(uid: number): void {
    const { cancelled } = this.opts.getLabels();
    this.patchItem(uid, { status: 'cancelled', error: cancelled });
    if (this.activeUid === uid) {
      this.activeAbort?.abort();
    }
  }

  retry(uid: number): Promise<void> {
    this.commit((prev) =>
      prev.map((item) =>
        item.uid === uid
          ? { ...item, status: 'queued' as const, progress: 0, error: undefined }
          : item,
      ),
    );
    return this.pump();
  }

  interruptActive(): void {
    const uid = this.activeUid;
    if (uid !== null) {
      const { interrupted } = this.opts.getLabels();
      this.patchItem(uid, { status: 'interrupted', error: interrupted });
    }
    this.activeAbort?.abort();
  }

  pump(): Promise<void> {
    if (this.running) return this.pumpPromise ?? Promise.resolve();
    this.running = true;
    this.pumpPromise = this.runLoop().finally(() => {
      this.running = false;
      this.pumpPromise = null;
    });
    return this.pumpPromise;
  }

  private async runLoop(): Promise<void> {
    while (true) {
      const next = this.items.find((item) => item.status === 'queued');
      if (!next) break;

      const currentDest = this.opts.getDest();
      const refusal = validateQueuedFile(next, currentDest, this.maxFileSize);
      if (refusal !== null) {
        this.patchItem(next.uid, { status: 'error', error: this.opts.mapError(refusal) });
        continue;
      }

      const { purpose, target } = destToUploadParams(currentDest, this.opts.getWallTarget());
      const ctrl = new AbortController();
      this.activeAbort = ctrl;
      this.activeUid = next.uid;
      this.patchItem(next.uid, { status: 'uploading', progress: 0, error: undefined });

      try {
        await this.opts.upload({
          file: next.file,
          name: next.file.name || 'file',
          purpose,
          target,
          signal: ctrl.signal,
          onProgress: (fraction) => this.patchItem(next.uid, { progress: fraction }),
        });
        this.patchItem(next.uid, { status: 'done', progress: 1 });
      } catch (err) {
        if (err === 'cancelled') {
          const { cancelled } = this.opts.getLabels();
          this.commit((prev) =>
            prev.map((item) =>
              item.uid === next.uid && item.status === 'uploading'
                ? { ...item, status: 'cancelled' as const, error: cancelled }
                : item,
            ),
          );
        } else {
          this.patchItem(next.uid, { status: 'error', error: this.opts.mapError(err) });
        }
      } finally {
        this.activeAbort = null;
        this.activeUid = null;
      }
    }
  }
}
