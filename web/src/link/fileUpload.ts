export const MAX_FILE_SIZE = 64 * 1024 * 1024; // Matches files.rs MAX_SIZE (64 MiB).
export const CHUNK_SIZE = 64 * 1024; // 64 KiB binary frames.
export const MAX_BUFFERED_BYTES = 1024 * 1024; // 1 MiB backpressure watermark.

export type FilePurpose = 'share' | 'clip' | 'wallpaper';

export interface FileUploadHeader {
  name: string;
  size: number;
  purpose: FilePurpose;
  target?: string;
}

export interface FileUploadTransport {
  isOnline(): boolean;
  getBufferedAmount(): number;
  startFile(header: FileUploadHeader): {
    ok: boolean;
    waitResult: Promise<void>;
    touch?: () => void;
    cancelWait: () => void;
  };
  sendChunk(chunk: ArrayBuffer): boolean;
  abortFile?: () => void;
}

export interface FileUploadOptions {
  blob: Blob;
  name: string;
  purpose: FilePurpose;
  target?: string;
  transport: FileUploadTransport;
  signal?: AbortSignal;
  onProgress?: (fraction: number) => void;
  chunkSize?: number;
  maxBufferedBytes?: number;
  maxFileSize?: number;
  pollIntervalMs?: number;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Streams one file over the WebSocket as a `file` JSON header followed by 64 KiB binary
 * chunks read via Blob.slice, pausing while `bufferedAmount` exceeds 1 MiB.
 */
export async function uploadFileBlob(opts: FileUploadOptions): Promise<void> {
  const chunkSize = opts.chunkSize ?? CHUNK_SIZE;
  const maxBuffered = opts.maxBufferedBytes ?? MAX_BUFFERED_BYTES;
  const maxFileSize = opts.maxFileSize ?? MAX_FILE_SIZE;
  const pollMs = opts.pollIntervalMs ?? 12;
  const sleep = opts.sleep ?? defaultSleep;

  const size = opts.blob.size;
  if (size <= 0) throw 'bad_arg';
  if (size > maxFileSize) throw 'too_large';
  if (opts.signal?.aborted) throw 'cancelled';
  if (!opts.transport.isOnline()) throw 'offline';

  const started = opts.transport.startFile({
    name: opts.name,
    size,
    purpose: opts.purpose,
    target: opts.target,
  });
  if (!started.ok) {
    started.cancelWait();
    throw 'offline';
  }

  let serverErr: unknown = null;
  let serverDone = false;
  const resultPromise = started.waitResult.then(
    () => {
      serverDone = true;
    },
    (err) => {
      serverErr = err ?? 'error';
      serverDone = true;
    },
  );

  let offset = 0;
  try {
    while (offset < size) {
      if (opts.signal?.aborted) {
        started.cancelWait();
        throw 'cancelled';
      }
      if (serverErr !== null) throw serverErr;
      if (!opts.transport.isOnline()) {
        started.cancelWait();
        throw 'offline';
      }

      while (opts.transport.getBufferedAmount() > maxBuffered) {
        if (opts.signal?.aborted) {
          started.cancelWait();
          throw 'cancelled';
        }
        if (serverErr !== null) throw serverErr;
        if (!opts.transport.isOnline()) {
          started.cancelWait();
          throw 'offline';
        }
        await sleep(pollMs);
      }

      const end = Math.min(size, offset + chunkSize);
      const buf = await opts.blob.slice(offset, end).arrayBuffer();

      if (opts.signal?.aborted) {
        started.cancelWait();
        throw 'cancelled';
      }
      if (serverErr !== null) throw serverErr;
      if (!opts.transport.sendChunk(buf)) {
        started.cancelWait();
        throw 'offline';
      }

      started.touch?.();
      offset = end;
      opts.onProgress?.(offset / size);
    }

    // Restart inactivity timeout once more after the final chunk while waiting for PC ok/err.
    started.touch?.();

    if (!serverDone) {
      if (opts.signal) {
        await new Promise<void>((resolve, reject) => {
          const onAbort = () => {
            started.cancelWait();
            reject('cancelled');
          };
          if (opts.signal!.aborted) {
            onAbort();
            return;
          }
          opts.signal!.addEventListener('abort', onAbort, { once: true });
          void resultPromise.finally(() => {
            opts.signal!.removeEventListener('abort', onAbort);
            resolve();
          });
        });
      } else {
        await resultPromise;
      }
    }

    if (serverErr !== null) throw serverErr;
  } catch (err) {
    started.cancelWait();
    if (err === 'cancelled' && offset < size && !serverDone && opts.transport.isOnline()) {
      opts.transport.abortFile?.();
    }
    throw err;
  }
}
