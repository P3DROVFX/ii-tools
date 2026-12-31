import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  avcCToAnnexBSpsPps,
  buildCameraPacket,
  CAMERA_BUFFER_LIMIT_BYTES,
  CAMERA_PACKET_KEY,
  computeCameraRotation,
  extractAnnexBSpsPps,
  normalizeRotation,
  shouldDropCameraFrame,
} from '../../src/camera/cameraHelpers';
import { MediaSocket, type MediaSocketEnv } from '../../src/link/mediaSocket';
import type { WebSocketLike } from '../../src/link/socket';
import {
  computeLevel,
  floatToS16Le,
  MIC_CHUNK_BYTES,
  MIC_CHUNK_SAMPLES,
  PcmChunker,
} from '../../src/mic/pcmResampler';

describe('camera helpers', () => {
  it('builds [u8 kind][u64 pts BE][payload] and checks 512 KiB buffer drop threshold', () => {
    const pkt = buildCameraPacket(CAMERA_PACKET_KEY, 1_500_000, new Uint8Array([1, 2, 3]));
    expect(pkt.byteLength).toBe(12);
    const view = new DataView(pkt.buffer);
    expect(view.getUint8(0)).toBe(CAMERA_PACKET_KEY);
    expect(view.getUint32(1, false)).toBe(0);
    expect(view.getUint32(5, false)).toBe(1_500_000);
    expect(Array.from(pkt.subarray(9))).toEqual([1, 2, 3]);

    expect(shouldDropCameraFrame(CAMERA_BUFFER_LIMIT_BYTES)).toBe(false);
    expect(shouldDropCameraFrame(CAMERA_BUFFER_LIMIT_BYTES + 1)).toBe(true);
  });

  it('extracts Annex-B SPS/PPS from key frames and avcC records', () => {
    const keyFrame = new Uint8Array([
      0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0x00, 0x1f,
      0x00, 0x00, 0x01, 0x68, 0xce, 0x3c,
      0x00, 0x00, 0x00, 0x01, 0x65, 0x88, 0x84,
    ]);
    const cfg = extractAnnexBSpsPps(keyFrame);
    expect(cfg).not.toBeNull();
    expect(Array.from(cfg!)).toEqual([
      0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0x00, 0x1f,
      0x00, 0x00, 0x00, 0x01, 0x68, 0xce, 0x3c,
    ]);

    const avcC = new Uint8Array([
      0x01, 0x42, 0x00, 0x1f, 0xff,
      0xe1, 0x00, 0x04, 0x67, 0x42, 0x00, 0x1f,
      0x01, 0x00, 0x03, 0x68, 0xce, 0x3c,
    ]);
    const fromAvcC = avcCToAnnexBSpsPps(avcC);
    expect(Array.from(fromAvcC!)).toEqual(Array.from(cfg!));
  });

  it('normalizes and computes camera rotation cleanly', () => {
    expect(normalizeRotation(-90)).toBe(270);
    expect(normalizeRotation(450)).toBe(90);
    expect(normalizeRotation(180)).toBe(180);
    expect(computeCameraRotation(90, 'user', true)).toBe(0);
    expect(computeCameraRotation(0, 'environment', false)).toBe(90);
    expect(computeCameraRotation(90, 'environment', false)).toBe(180);
    expect(computeCameraRotation(90, 'user', false)).toBe(0);
  });
});

describe('PCM resampler and chunker', () => {
  it('converts float32 samples to clamped s16le and computes level', () => {
    const pcm = floatToS16Le(new Float32Array([-2, -1, 0, 1, 2]));
    const view = new DataView(pcm.buffer);
    expect(view.getInt16(0, true)).toBe(-32768);
    expect(view.getInt16(2, true)).toBe(-32768);
    expect(view.getInt16(4, true)).toBe(0);
    expect(view.getInt16(6, true)).toBe(32767);
    expect(view.getInt16(8, true)).toBe(32767);

    expect(computeLevel(new Float32Array(128))).toBe(0);
    expect(computeLevel(new Float32Array(128).fill(0.5))).toBe(1);
  });

  it('emits 20 ms (1920-byte) chunks at 48 kHz and resamples 44.1 kHz smoothly', () => {
    const pass = new PcmChunker(48_000);
    const block = new Float32Array(MIC_CHUNK_SAMPLES).fill(0.25);
    const out = pass.push(block);
    expect(out).toHaveLength(1);
    expect(out[0]!.pcm.byteLength).toBe(MIC_CHUNK_BYTES);
    expect(out[0]!.level).toBeGreaterThan(0.5);

    pass.setMuted(true);
    const mutedOut = pass.push(block);
    expect(mutedOut).toHaveLength(1);
    expect(mutedOut[0]!.level).toBe(0);
    expect(mutedOut[0]!.pcm.every((b) => b === 0)).toBe(true);

    // 44.1 kHz -> 48 kHz: 1 second (44100 samples) yields ~50 chunks of 20 ms
    const resampler = new PcmChunker(44_100);
    let chunks = 0;
    const step = 128;
    for (let off = 0; off < 44_100; off += step) {
      const len = Math.min(step, 44_100 - off);
      const buf = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        buf[i] = Math.sin((2 * Math.PI * 440 * (off + i)) / 44_100) * 0.5;
      }
      const produced = resampler.push(buf);
      for (const c of produced) {
        expect(c.pcm.byteLength).toBe(MIC_CHUNK_BYTES);
        chunks += 1;
      }
    }
    expect(chunks).toBeGreaterThanOrEqual(49);
    expect(chunks).toBeLessThanOrEqual(50);
  });
});

describe('MediaSocket', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('sends hello with token, reconnects within grace window, and closes on hide', () => {
    vi.useFakeTimers();
    let clock = 1000;
    let visible = true;
    const listeners = new Map<string, Set<() => void>>();
    const env: MediaSocketEnv = {
      isVisible: () => visible,
      addListener: (_t, ev, fn) => {
        if (!listeners.has(ev)) listeners.set(ev, new Set());
        listeners.get(ev)!.add(fn);
      },
      removeListener: (_t, ev, fn) => {
        listeners.get(ev)?.delete(fn);
      },
      now: () => clock,
    };

    type FakeWs = { -readonly [K in keyof WebSocketLike]: WebSocketLike[K] };
    const created: { ws: FakeWs; sent: unknown[] }[] = [];
    const createSocket = () => {
      const sent: unknown[] = [];
      const ws: FakeWs = {
        readyState: 0,
        bufferedAmount: 0,
        binaryType: 'blob',
        onopen: null,
        onmessage: null,
        onerror: null,
        onclose: null,
        send: (d) => sent.push(d),
        close: () => {
          ws.readyState = 3;
        },
      };
      created.push({ ws, sent });
      return ws;
    };

    let closeReason = '';
    const sock = new MediaSocket({
      kind: 'screen',
      token: 'tok-123',
      createSocket,
      env,
      onClose: (r) => {
        closeReason = r;
      },
    });
    sock.connect();
    expect(created).toHaveLength(1);
    created[0]!.ws.readyState = 1;
    created[0]!.ws.onopen?.(new Event('open'));
    expect(created[0]!.sent).toEqual([JSON.stringify({ t: 'hello', token: 'tok-123' })]);

    // Unexpected drop schedules reconnect with same token within 10 s grace.
    created[0]!.ws.readyState = 3;
    created[0]!.ws.onclose?.({ code: 1006, reason: '' } as CloseEvent);
    clock += 300;
    vi.advanceTimersByTime(300);
    expect(created).toHaveLength(2);

    created[1]!.ws.readyState = 1;
    created[1]!.ws.onopen?.(new Event('open'));
    expect(created[1]!.sent).toEqual([JSON.stringify({ t: 'hello', token: 'tok-123' })]);

    // Hiding the page closes immediately with reason 'hidden'.
    visible = false;
    for (const fn of listeners.get('visibilitychange') ?? []) fn();
    expect(closeReason).toBe('hidden');
  });
});
