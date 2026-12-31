import { describe, expect, it } from 'vitest';
import {
  CHUNK_SIZE,
  MAX_BUFFERED_BYTES,
  MAX_FILE_SIZE,
  uploadFileBlob,
  type FileUploadHeader,
  type FileUploadTransport,
} from '../../src/link/fileUpload';

describe('uploadFileBlob', () => {
  it('chunks into 64 KiB slices and pauses while bufferedAmount exceeds 1 MiB', async () => {
    const totalSize = CHUNK_SIZE * 2 + 1234;
    const data = new Uint8Array(totalSize);
    for (let i = 0; i < totalSize; i++) data[i] = i & 0xff;
    const blob = new Blob([data]);

    const sentHeaders: FileUploadHeader[] = [];
    const sentChunks: number[] = [];
    const progressEvents: number[] = [];
    let touchCount = 0;
    let buffered = 0;
    let sleepCount = 0;
    let resolveServer!: () => void;

    const transport: FileUploadTransport = {
      isOnline: () => true,
      getBufferedAmount: () => buffered,
      startFile: (header) => {
        sentHeaders.push(header);
        const waitResult = new Promise<void>((r) => {
          resolveServer = r;
        });
        return {
          ok: true,
          waitResult,
          touch: () => {
            touchCount++;
          },
          cancelWait: () => {},
        };
      },
      sendChunk: (chunk) => {
        sentChunks.push(chunk.byteLength);
        // Simulate buffer filling above 1 MiB after the first chunk.
        if (sentChunks.length === 1) buffered = MAX_BUFFERED_BYTES + 1;
        return true;
      },
    };

    const uploadPromise = uploadFileBlob({
      blob,
      name: 'photo.jpg',
      purpose: 'share',
      target: 'downloads',
      transport,
      onProgress: (p) => progressEvents.push(p),
      sleep: async () => {
        sleepCount++;
        // Drain buffer on second backpressure wait.
        if (sleepCount >= 2) buffered = 0;
      },
    });

    // Wait a microtask turn so all chunks finish, then resolve PC ok reply.
    await new Promise((r) => setTimeout(r, 10));
    resolveServer();
    await uploadPromise;

    expect(sentHeaders).toEqual([
      { name: 'photo.jpg', size: totalSize, purpose: 'share', target: 'downloads' },
    ]);
    expect(sentChunks).toEqual([CHUNK_SIZE, CHUNK_SIZE, 1234]);
    // 3 chunks sent + 1 final touch after the last chunk.
    expect(touchCount).toBe(4);
    expect(sleepCount).toBe(2);
    expect(progressEvents[progressEvents.length - 1]).toBe(1);
  });

  it('rejects files over the 64 MiB files.rs limit before sending a header', async () => {
    let started = false;
    const fakeBlob = {
      size: MAX_FILE_SIZE + 1,
      slice: () => new Blob([]),
    } as unknown as Blob;

    const transport: FileUploadTransport = {
      isOnline: () => true,
      getBufferedAmount: () => 0,
      startFile: () => {
        started = true;
        return { ok: true, waitResult: Promise.resolve(), cancelWait: () => {} };
      },
      sendChunk: () => true,
    };

    await expect(
      uploadFileBlob({
        blob: fakeBlob,
        name: 'huge.bin',
        purpose: 'share',
        transport,
      }),
    ).rejects.toBe('too_large');
    expect(started).toBe(false);
  });

  it('aborts cleanly when cancelled mid-transfer and notifies PC to drop the unfinished file', async () => {
    const blob = new Blob([new Uint8Array(CHUNK_SIZE * 3)]);
    const ctrl = new AbortController();
    let cancelledWait = false;
    let abortCalls = 0;

    const transport: FileUploadTransport = {
      isOnline: () => true,
      getBufferedAmount: () => 0,
      startFile: () => ({
        ok: true,
        waitResult: new Promise<void>(() => {}),
        cancelWait: () => {
          cancelledWait = true;
        },
      }),
      sendChunk: () => {
        ctrl.abort();
        return true;
      },
      abortFile: () => {
        abortCalls++;
      },
    };

    await expect(
      uploadFileBlob({
        blob,
        name: 'doc.pdf',
        purpose: 'share',
        transport,
        signal: ctrl.signal,
      }),
    ).rejects.toBe('cancelled');
    expect(cancelledWait).toBe(true);
    expect(abortCalls).toBe(1);
  });

  it('does not call abortFile when cancelled before sending header or after file is complete', async () => {
    let abortCalls = 0;
    const preAborted = new AbortController();
    preAborted.abort();

    const transport: FileUploadTransport = {
      isOnline: () => true,
      getBufferedAmount: () => 0,
      startFile: () => ({
        ok: true,
        waitResult: new Promise<void>(() => {}),
        cancelWait: () => {},
      }),
      sendChunk: () => true,
      abortFile: () => {
        abortCalls++;
      },
    };

    await expect(
      uploadFileBlob({
        blob: new Blob([new Uint8Array(100)]),
        name: 'a.bin',
        purpose: 'share',
        transport,
        signal: preAborted.signal,
      }),
    ).rejects.toBe('cancelled');
    expect(abortCalls).toBe(0);

    // Abort while waiting for server ok after all bytes are already sent.
    const postCtrl = new AbortController();
    const uploadPromise = uploadFileBlob({
      blob: new Blob([new Uint8Array(100)]),
      name: 'b.bin',
      purpose: 'share',
      transport,
      signal: postCtrl.signal,
      onProgress: (p) => {
        if (p >= 1) postCtrl.abort();
      },
    });
    await expect(uploadPromise).rejects.toBe('cancelled');
    expect(abortCalls).toBe(0);
  });
});
