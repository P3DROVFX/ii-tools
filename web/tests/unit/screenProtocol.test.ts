import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildKeyPacket,
  buildTextPacket,
  buildTouchPacket,
  computePictureRect,
  DecodeQueuePolicy,
  GOT_INTERVAL_MS,
  GotTracker,
  IDR_MIN_INTERVAL_MS,
  mapClientToPicture,
  PACKET_KIND_DELTA,
  PACKET_KIND_H264_CONFIG,
  PACKET_KIND_KEY,
  parseMediaPacket,
  parseSpsToCodec,
  ScreenTouchController,
  TOUCH_MOVE_INTERVAL_MS,
} from '../../src/screen/protocol';

describe('screen binary packets', () => {
  it('parses [u8 kind][u64 pts BE][payload] and rejects short buffers', () => {
    expect(parseMediaPacket(new Uint8Array(8))).toBeNull();

    const buf = new Uint8Array(12);
    const view = new DataView(buf.buffer);
    view.setUint8(0, PACKET_KIND_KEY);
    // pts = 0x00000001_0000002A = 4294967338 µs
    view.setUint32(1, 1, false);
    view.setUint32(5, 42, false);
    buf.set([0xde, 0xad, 0xbe], 9);

    const parsed = parseMediaPacket(buf.buffer);
    expect(parsed).not.toBeNull();
    expect(parsed!.kind).toBe(PACKET_KIND_KEY);
    expect(parsed!.ptsUs).toBe(4294967338);
    expect(Array.from(parsed!.payload)).toEqual([0xde, 0xad, 0xbe]);
  });

  it('builds big-endian touch, text, and named key packets matching screen.rs', () => {
    const touch = buildTouchPacket([
      { id: 0, x: 0, y: 1 },
      { id: 3, x: 0.5, y: 0.25 },
    ]);
    expect(touch[0]).toBe(1);
    expect(touch[1]).toBe(2);
    const tv = new DataView(touch.buffer);
    expect(tv.getUint8(2)).toBe(0);
    expect(tv.getUint16(3, false)).toBe(0);
    expect(tv.getUint16(5, false)).toBe(65535);
    expect(tv.getUint8(7)).toBe(3);
    expect(tv.getUint16(8, false)).toBe(32768);
    expect(tv.getUint16(10, false)).toBe(16384);

    const text = buildTextPacket('olá');
    expect(text[0]).toBe(2);
    const txtView = new DataView(text.buffer);
    expect(txtView.getUint16(1, false)).toBe(4); // UTF-8 byte length
    expect(new TextDecoder().decode(text.subarray(3))).toBe('olá');

    const key = buildKeyPacket('Return', ['ctrl', 'shift']);
    expect(key[0]).toBe(3);
    expect(key[1]).toBe(6);
    expect(new TextDecoder().decode(key.subarray(2, 8))).toBe('Return');
    expect(key[8]).toBe(1 | 2);
  });
});

describe('parseSpsToCodec', () => {
  it('extracts avc1.PPCCLL from 4-byte and 3-byte Annex-B SPS NAL units', () => {
    const sps4 = new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x67, 0x64, 0x00, 0x28, 0xac]);
    expect(parseSpsToCodec(sps4)).toBe('avc1.640028');

    const withAudAndSps3 = new Uint8Array([
      0x00, 0x00, 0x01, 0x09, 0xf0,
      0x00, 0x00, 0x01, 0x27, 0x42, 0xe0, 0x1f, 0x99,
    ]);
    expect(parseSpsToCodec(withAudAndSps3)).toBe('avc1.42e01f');

    const ppsOnly = new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x68, 0xce, 0x3c, 0x80]);
    expect(parseSpsToCodec(ppsOnly)).toBeNull();
  });
});

describe('letterbox mapping', () => {
  it('computes picture rect and maps touches excluding letterbox and pillarbox bars', () => {
    // 16:9 video (1920x1080) inside 400x400 square -> 400x225 centered vertically (y = 87.5)
    const pic = computePictureRect(400, 400, 1920, 1080);
    expect(pic.x).toBe(0);
    expect(pic.width).toBe(400);
    expect(pic.height).toBeCloseTo(225, 3);
    expect(pic.y).toBeCloseTo(87.5, 3);

    const rect = { left: 10, top: 20, width: 400, height: 400 };
    // Inside top letterbox bar
    const barTouch = mapClientToPicture(210, 50, rect, 1920, 1080);
    expect(barTouch.inside).toBe(false);

    // Center of picture
    const center = mapClientToPicture(210, 220, rect, 1920, 1080);
    expect(center.inside).toBe(true);
    expect(center.x).toBeCloseTo(0.5, 4);
    expect(center.y).toBeCloseTo(0.5, 4);

    // Top-left corner of picture
    const tl = mapClientToPicture(10, 20 + 87.5, rect, 1920, 1080);
    expect(tl.inside).toBe(true);
    expect(tl.x).toBeCloseTo(0, 4);
    expect(tl.y).toBeCloseTo(0, 4);
  });
});

describe('DecodeQueuePolicy', () => {
  it('prepends kind 0 config to the first key frame, drops leading deltas, and handles intra refresh', () => {
    const policy = new DecodeQueuePolicy();
    const cfg = new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x67, 0x42, 0xe0, 0x1f]);
    const key = new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x65, 0x88]);
    const delta = new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x41, 0x9a]);

    expect(policy.onPacket(PACKET_KIND_H264_CONFIG, 0, cfg, 0, 100)).toEqual({
      action: 'config',
      codec: 'avc1.42e01f',
    });

    // Delta before first key frame is dropped and requests IDR (throttled to 500 ms).
    expect(policy.onPacket(PACKET_KIND_DELTA, 1000, delta, 0, 100)).toEqual({
      action: 'drop',
      requestIdr: true,
    });
    expect(policy.onPacket(PACKET_KIND_DELTA, 2000, delta, 0, 300)).toEqual({
      action: 'drop',
      requestIdr: false,
    });
    expect(policy.onPacket(PACKET_KIND_DELTA, 3000, delta, 0, 100 + IDR_MIN_INTERVAL_MS)).toEqual({
      action: 'drop',
      requestIdr: true,
    });

    // First key frame gets config prepended.
    const d1 = policy.onPacket(PACKET_KIND_KEY, 4000, key, 0, 700);
    expect(d1.action).toBe('decode');
    if (d1.action === 'decode') {
      expect(d1.key).toBe(true);
      expect(d1.data.byteLength).toBe(cfg.byteLength + key.byteLength);
    }

    // Subsequent deltas decode normally (intra refresh has a single key frame per encoder start).
    const d2 = policy.onPacket(PACKET_KIND_DELTA, 5000, delta, 2, 720);
    expect(d2).toEqual({ action: 'decode', key: false, data: delta, ptsUs: 5000 });

    // Queue past 3 drops deltas until the next key frame.
    const d3 = policy.onPacket(PACKET_KIND_DELTA, 6000, delta, 4, 1500);
    expect(d3).toEqual({ action: 'drop', requestIdr: true });
    const d4 = policy.onPacket(PACKET_KIND_DELTA, 7000, delta, 0, 1600);
    expect(d4).toEqual({ action: 'drop', requestIdr: false });

    const d5 = policy.onPacket(PACKET_KIND_KEY, 8000, key, 0, 1700);
    expect(d5.action).toBe('decode');
  });

  it('turns fatal after 5 decoder errors in 30 s', () => {
    const policy = new DecodeQueuePolicy();
    expect(policy.onDecoderError(1_000).fatal).toBe(false);
    expect(policy.onDecoderError(2_000).fatal).toBe(false);
    expect(policy.onDecoderError(3_000).fatal).toBe(false);
    expect(policy.onDecoderError(4_000).fatal).toBe(false);
    expect(policy.onDecoderError(5_000).fatal).toBe(true);
  });
});

describe('GotTracker', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('throttles got updates to at most every 50 ms and flushes final total when idle', () => {
    vi.useFakeTimers();
    let clock = 1000;
    const sent: number[] = [];
    const got = new GotTracker((bytes) => sent.push(bytes), () => clock);

    got.onBinaryBytes(1000);
    expect(sent).toEqual([1000]);

    clock = 1010;
    got.onBinaryBytes(500);
    clock = 1020;
    got.onBinaryBytes(700);
    expect(sent).toEqual([1000]);

    clock = 1050;
    vi.advanceTimersByTime(GOT_INTERVAL_MS);
    expect(sent).toEqual([1000, 2200]);

    got.reset();
    expect(got.getTotalBytes()).toBe(0);
  });
});

describe('ScreenTouchController', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('emits set changes immediately, throttles moves to 8 ms, and lifts all on releaseAll', () => {
    vi.useFakeTimers();
    let clock = 100;
    const packets: Uint8Array[] = [];
    const ctrl = new ScreenTouchController((p) => packets.push(p), () => clock);

    ctrl.pointerDown(10, 0.2, 0.3);
    expect(packets).toHaveLength(1);
    expect(packets[0]![1]).toBe(1);

    clock = 102;
    ctrl.pointerMove(10, 0.3, 0.4);
    clock = 104;
    ctrl.pointerMove(10, 0.4, 0.5);
    expect(packets).toHaveLength(1);

    clock = 108;
    vi.advanceTimersByTime(TOUCH_MOVE_INTERVAL_MS);
    expect(packets).toHaveLength(2);

    ctrl.releaseAll();
    expect(packets).toHaveLength(3);
    expect(packets[2]![1]).toBe(0);
  });
});
