import { describe, expect, it } from 'vitest';
import { MAX_FILE_SIZE } from '../../src/link/fileUpload';
import {
  UploadQueueController,
  type FileDest,
  type UploadFileLike,
} from '../../src/link/uploadQueue';

function makeFile(name: string, size: number, type = 'application/octet-stream'): UploadFileLike {
  return { name, size, type };
}

describe('UploadQueueController', () => {
  it('refuses a file over 64 MiB without freezing and continues to upload a following good file', async () => {
    const uploaded: { name: string; purpose: string; target?: string }[] = [];
    const snapshots: string[][] = [];

    const ctrl = new UploadQueueController<UploadFileLike>({
      getDest: () => 'downloads',
      getWallTarget: () => 'both',
      upload: async ({ name, purpose, target, onProgress }) => {
        onProgress(0.5);
        uploaded.push({ name, purpose, target });
      },
      mapError: (code) => `err:${String(code)}`,
      getLabels: () => ({ cancelled: 'cancelled', interrupted: 'interrupted' }),
      onChange: (items) => snapshots.push(items.map((i) => `${i.file.name}:${i.status}`)),
    });

    await ctrl.enqueue([
      makeFile('huge.bin', MAX_FILE_SIZE + 1),
      makeFile('good.txt', 128, 'text/plain'),
    ]);

    const items = ctrl.getItems();
    expect(items).toHaveLength(2);
    expect(items[0]?.status).toBe('error');
    expect(items[0]?.error).toBe('err:too_large');
    expect(items[1]?.status).toBe('done');
    expect(items[1]?.progress).toBe(1);
    expect(uploaded).toEqual([{ name: 'good.txt', purpose: 'share', target: 'downloads' }]);
    expect(snapshots.length).toBeGreaterThan(0);
  });

  it('refuses an empty file and continues to upload a following good file', async () => {
    const uploaded: string[] = [];

    const ctrl = new UploadQueueController<UploadFileLike>({
      getDest: () => 'shelf',
      getWallTarget: () => 'both',
      upload: async ({ name }) => {
        uploaded.push(name);
      },
      mapError: (code) => `err:${String(code)}`,
      getLabels: () => ({ cancelled: 'cancelled', interrupted: 'interrupted' }),
    });

    await ctrl.enqueue([
      makeFile('empty.txt', 0, 'text/plain'),
      makeFile('note.txt', 42, 'text/plain'),
    ]);

    const items = ctrl.getItems();
    expect(items[0]?.status).toBe('error');
    expect(items[0]?.error).toBe('err:bad_arg');
    expect(items[1]?.status).toBe('done');
    expect(uploaded).toEqual(['note.txt']);
  });

  it.each<FileDest>(['ai', 'clip', 'wallpaper'])(
    'refuses a non-image sent to %s and continues to upload a following image',
    async (dest) => {
      const uploaded: { name: string; purpose: string; target?: string }[] = [];

      const ctrl = new UploadQueueController<UploadFileLike>({
        getDest: () => dest,
        getWallTarget: () => 'desktop',
        upload: async ({ name, purpose, target }) => {
          uploaded.push({ name, purpose, target });
        },
        mapError: (code) => `err:${String(code)}`,
        getLabels: () => ({ cancelled: 'cancelled', interrupted: 'interrupted' }),
      });

      await ctrl.enqueue([
        makeFile('doc.pdf', 1024, 'application/pdf'),
        makeFile('photo.png', 2048, 'image/png'),
      ]);

      const items = ctrl.getItems();
      expect(items[0]?.status).toBe('error');
      expect(items[0]?.error).toBe('err:image_only');
      expect(items[1]?.status).toBe('done');

      const expectedPurpose = dest === 'wallpaper' ? 'wallpaper' : dest === 'clip' ? 'clip' : 'share';
      const expectedTarget = dest === 'wallpaper' ? 'desktop' : dest === 'clip' ? undefined : 'ai';
      expect(uploaded).toEqual([
        { name: 'photo.png', purpose: expectedPurpose, target: expectedTarget },
      ]);
    },
  );
});
