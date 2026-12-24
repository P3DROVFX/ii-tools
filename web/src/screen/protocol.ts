import type { KbdMod } from '../link/keyboard';

export const PACKET_KIND_H264_CONFIG = 0;
export const PACKET_KIND_DELTA = 1;
export const PACKET_KIND_KEY = 2;
export const PACKET_KIND_OPUS_HEAD = 8;
export const PACKET_KIND_OPUS_DATA = 9;

export const MAX_DECODE_QUEUE = 3;
export const IDR_MIN_INTERVAL_MS = 500;
export const MAX_DECODER_ERRORS = 5;
export const DECODER_ERROR_WINDOW_MS = 30_000;
export const GOT_INTERVAL_MS = 50;
export const TOUCH_MOVE_INTERVAL_MS = 8;

const textEncoder = new TextEncoder();

export interface ParsedMediaPacket {
  kind: number;
  ptsUs: number;
  payload: Uint8Array;
}

/**
 * Parses a binary media frame `[u8 kind][u64 pts µs BE][payload]` from `/web/v1/screen`.
 * Returns null if the buffer is shorter than the 9-byte header.
 */
export function parseMediaPacket(buf: ArrayBuffer | Uint8Array): ParsedMediaPacket | null {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (bytes.byteLength < 9) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const kind = view.getUint8(0);
  const hi = view.getUint32(1, false);
  const lo = view.getUint32(5, false);
  const ptsUs = hi * 4294967296 + lo;
  const payload = bytes.subarray(9);
  return { kind, ptsUs, payload };
}

export interface TouchFinger {
  id: number;
  /** Normalized 0..1 within the video picture rectangle. */
  x: number;
  /** Normalized 0..1 within the video picture rectangle. */
  y: number;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}

/**
 * Builds a binary touch frame `[1][n] n × [u8 id][u16 x BE][u16 y BE]` matching `screen.rs parse_input_msg`.
 */
export function buildTouchPacket(fingers: readonly TouchFinger[]): Uint8Array {
  const count = Math.min(255, fingers.length);
  const out = new Uint8Array(2 + count * 5);
  const view = new DataView(out.buffer);
  out[0] = 1;
  out[1] = count;
  for (let i = 0; i < count; i++) {
    const f = fingers[i]!;
    const off = 2 + i * 5;
    out[off] = f.id & 0xff;
    view.setUint16(off + 1, Math.round(clamp01(f.x) * 65535), false);
    view.setUint16(off + 3, Math.round(clamp01(f.y) * 65535), false);
  }
  return out;
}

/**
 * Builds a binary text frame `[2][u16 n BE][utf-8]` matching `screen.rs parse_input_msg`.
 */
export function buildTextPacket(text: string): Uint8Array {
  const encoded = textEncoder.encode(text);
  const len = Math.min(65535, encoded.byteLength);
  const out = new Uint8Array(3 + len);
  const view = new DataView(out.buffer);
  out[0] = 2;
  view.setUint16(1, len, false);
  out.set(encoded.subarray(0, len), 3);
  return out;
}

const MOD_BITS: Record<KbdMod, number> = {
  shift: 1,
  ctrl: 2,
  alt: 4,
  super: 8,
};

/**
 * Builds a binary named key frame `[3][u8 n][name][u8 mods]` matching `screen.rs parse_input_msg`.
 */
export function buildKeyPacket(key: string, mods: readonly KbdMod[] = []): Uint8Array {
  const encoded = textEncoder.encode(key);
  const len = Math.min(255, encoded.byteLength);
  let mask = 0;
  for (const m of mods) {
    mask |= MOD_BITS[m] ?? 0;
  }
  const out = new Uint8Array(3 + len);
  out[0] = 3;
  out[1] = len;
  out.set(encoded.subarray(0, len), 2);
  out[2 + len] = mask & 0xff;
  return out;
}

function hex2(b: number): string {
  return (b & 0xff).toString(16).padStart(2, '0');
}

/**
 * Extracts the WebCodecs AVC codec string (`avc1.PPCCLL`) from an Annex-B H.264 stream
 * containing an SPS NAL unit (type 7). Returns null if no valid SPS is present.
 */
export function parseSpsToCodec(annexB: Uint8Array): string | null {
  const len = annexB.byteLength;
  let i = 0;
  while (i < len - 4) {
    let scLen = 0;
    if (annexB[i] === 0 && annexB[i + 1] === 0 && annexB[i + 2] === 1) {
      scLen = 3;
    } else if (
      i < len - 5 &&
      annexB[i] === 0 &&
      annexB[i + 1] === 0 &&
      annexB[i + 2] === 0 &&
      annexB[i + 3] === 1
    ) {
      scLen = 4;
    }

    if (scLen > 0) {
      const nalStart = i + scLen;
      if (nalStart + 3 < len) {
        const nalType = annexB[nalStart]! & 0x1f;
        if (nalType === 7) {
          const profileIdc = annexB[nalStart + 1]!;
          const constraintFlags = annexB[nalStart + 2]!;
          const levelIdc = annexB[nalStart + 3]!;
          return `avc1.${hex2(profileIdc)}${hex2(constraintFlags)}${hex2(levelIdc)}`;
        }
      }
      i = nalStart + 1;
    } else {
      i += 1;
    }
  }
  return null;
}

/** Prepends Annex-B config (SPS/PPS) to a key frame payload. */
export function concatAnnexB(config: Uint8Array, frame: Uint8Array): Uint8Array {
  const out = new Uint8Array(config.byteLength + frame.byteLength);
  out.set(config, 0);
  out.set(frame, config.byteLength);
  return out;
}

export interface Rect2D {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Computes the aspect-fitted picture rectangle inside a container (excluding letterbox/pillarbox bars).
 */
export function computePictureRect(
  containerW: number,
  containerH: number,
  videoW: number,
  videoH: number,
): Rect2D {
  if (containerW <= 0 || containerH <= 0 || videoW <= 0 || videoH <= 0) {
    return { x: 0, y: 0, width: Math.max(0, containerW), height: Math.max(0, containerH) };
  }
  const containerAspect = containerW / containerH;
  const videoAspect = videoW / videoH;
  if (videoAspect > containerAspect) {
    const width = containerW;
    const height = containerW / videoAspect;
    return { x: 0, y: (containerH - height) / 2, width, height };
  }
  const height = containerH;
  const width = containerH * videoAspect;
  return { x: (containerW - width) / 2, y: 0, width, height };
}

export interface MappedTouchPoint {
  x: number;
  y: number;
  inside: boolean;
}

/**
 * Maps client coordinates within a container rect to normalized 0..1 coordinates over the
 * real aspect-fitted video picture rectangle (excluding letterbox bars).
 */
export function mapClientToPicture(
  clientX: number,
  clientY: number,
  containerRect: { left: number; top: number; width: number; height: number },
  videoW: number,
  videoH: number,
): MappedTouchPoint {
  const pic = computePictureRect(containerRect.width, containerRect.height, videoW, videoH);
  if (pic.width <= 0 || pic.height <= 0) {
    return { x: 0, y: 0, inside: false };
  }
  const relX = clientX - containerRect.left - pic.x;
  const relY = clientY - containerRect.top - pic.y;
  const inside = relX >= 0 && relX <= pic.width && relY >= 0 && relY <= pic.height;
  return {
    x: clamp01(relX / pic.width),
    y: clamp01(relY / pic.height),
    inside,
  };
}

export type QueueDecision =
  | { action: 'config'; codec: string | null }
  | { action: 'decode'; key: boolean; data: Uint8Array; ptsUs: number }
  | { action: 'drop'; requestIdr: boolean };

export interface DecoderErrorDecision {
  fatal: boolean;
  requestIdr: boolean;
}

/**
 * Pure decoder queue & recovery policy:
 * - Kind 0 stores SPS/PPS config to prepend to the next key frame.
 * - Decoding starts only at a key frame (kind 2).
 * - When decodeQueueSize > 3, delta frames are dropped until the next key frame, requesting
 *   an IDR at most once every 500 ms.
 * - Decoder errors reset waiting-for-key state and become fatal after 5 errors in 30 s.
 */
export class DecodeQueuePolicy {
  private lastConfig: Uint8Array | null = null;
  private pendingConfig: Uint8Array | null = null;
  private started = false;
  private waitingForKey = true;
  private lastIdrMs = -Infinity;
  private errorTimes: number[] = [];

  getLastConfig(): Uint8Array | null {
    return this.lastConfig;
  }

  isWaitingForKey(): boolean {
    return this.waitingForKey;
  }

  resetForReconnect(): void {
    this.waitingForKey = true;
    this.started = false;
    this.pendingConfig = this.lastConfig;
  }

  onPacket(
    kind: number,
    ptsUs: number,
    payload: Uint8Array,
    decodeQueueSize: number,
    nowMs: number,
  ): QueueDecision {
    if (kind === PACKET_KIND_H264_CONFIG) {
      const copy = new Uint8Array(payload);
      this.lastConfig = copy;
      this.pendingConfig = copy;
      return { action: 'config', codec: parseSpsToCodec(copy) };
    }

    const isKey = kind === PACKET_KIND_KEY;
    if (!this.started || this.waitingForKey) {
      if (!isKey) {
        return { action: 'drop', requestIdr: this.canRequestIdr(nowMs) };
      }
      this.started = true;
      this.waitingForKey = false;
      const data = this.prependPendingConfig(payload);
      return { action: 'decode', key: true, data, ptsUs };
    }

    if (!isKey && decodeQueueSize > MAX_DECODE_QUEUE) {
      this.waitingForKey = true;
      return { action: 'drop', requestIdr: this.canRequestIdr(nowMs) };
    }

    const data = isKey ? this.prependPendingConfig(payload) : payload;
    return { action: 'decode', key: isKey, data, ptsUs };
  }

  onDecoderError(nowMs: number): DecoderErrorDecision {
    const cutoff = nowMs - DECODER_ERROR_WINDOW_MS;
    this.errorTimes = this.errorTimes.filter((ts) => ts >= cutoff);
    this.errorTimes.push(nowMs);
    this.waitingForKey = true;
    this.started = false;
    this.pendingConfig = this.lastConfig;

    if (this.errorTimes.length >= MAX_DECODER_ERRORS) {
      return { fatal: true, requestIdr: false };
    }
    return { fatal: false, requestIdr: this.canRequestIdr(nowMs) };
  }

  private prependPendingConfig(frame: Uint8Array): Uint8Array {
    if (!this.pendingConfig) return frame;
    const cfg = this.pendingConfig;
    this.pendingConfig = null;
    return concatAnnexB(cfg, frame);
  }

  private canRequestIdr(nowMs: number): boolean {
    if (nowMs - this.lastIdrMs < IDR_MIN_INTERVAL_MS) return false;
    this.lastIdrMs = nowMs;
    return true;
  }
}

/**
 * Tracks total binary bytes received on the current screen WebSocket connection and emits
 * `{"t":"got","bytes":total}` at most every 50 ms, plus a final flush when the stream goes idle.
 */
export class GotTracker {
  private readonly onSend: (bytes: number) => void;
  private readonly now: () => number;
  private totalBytes = 0;
  private lastSentBytes = 0;
  private lastSentAt = -Infinity;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(onSend: (bytes: number) => void, now: () => number = () => performance.now()) {
    this.onSend = onSend;
    this.now = now;
  }

  getTotalBytes(): number {
    return this.totalBytes;
  }

  onBinaryBytes(byteLength: number): void {
    if (byteLength <= 0) return;
    this.totalBytes += byteLength;
    const t = this.now();
    const elapsed = t - this.lastSentAt;
    if (elapsed >= GOT_INTERVAL_MS) {
      this.flushNow(t);
    } else if (this.flushTimer === null) {
      const wait = Math.max(1, Math.ceil(GOT_INTERVAL_MS - elapsed));
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        if (this.totalBytes !== this.lastSentBytes) {
          this.flushNow(this.now());
        }
      }, wait);
    }
  }

  flush(): void {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.totalBytes !== this.lastSentBytes) {
      this.flushNow(this.now());
    }
  }

  reset(): void {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.totalBytes = 0;
    this.lastSentBytes = 0;
    this.lastSentAt = -Infinity;
  }

  private flushNow(t: number): void {
    if (this.flushTimer !== null) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    this.lastSentBytes = this.totalBytes;
    this.lastSentAt = t;
    this.onSend(this.totalBytes);
  }
}

/**
 * Coalesces multi-touch pointer events for the second screen:
 * - Finger set changes (down/up/cancel/releaseAll) emit immediately.
 * - Pure move updates emit at most once every 8 ms with the latest coordinates.
 */
export class ScreenTouchController {
  private readonly onEmit: (packet: Uint8Array) => void;
  private readonly now: () => number;
  private readonly slots = new Map<number, { slotId: number; x: number; y: number }>();
  private lastMoveAt = -Infinity;
  private moveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(onEmit: (packet: Uint8Array) => void, now: () => number = () => performance.now()) {
    this.onEmit = onEmit;
    this.now = now;
  }

  pointerDown(pointerId: number, x: number, y: number): void {
    const existing = this.slots.get(pointerId);
    const slotId = existing ? existing.slotId : this.allocSlot();
    this.slots.set(pointerId, { slotId, x: clamp01(x), y: clamp01(y) });
    this.emitNow();
  }

  pointerMove(pointerId: number, x: number, y: number): void {
    const entry = this.slots.get(pointerId);
    if (!entry) return;
    entry.x = clamp01(x);
    entry.y = clamp01(y);
    const t = this.now();
    const elapsed = t - this.lastMoveAt;
    if (elapsed >= TOUCH_MOVE_INTERVAL_MS) {
      this.emitNow(t);
    } else if (this.moveTimer === null) {
      const wait = Math.max(1, Math.ceil(TOUCH_MOVE_INTERVAL_MS - elapsed));
      this.moveTimer = setTimeout(() => {
        this.moveTimer = null;
        if (this.slots.size > 0) this.emitNow(this.now());
      }, wait);
    }
  }

  pointerUp(pointerId: number): void {
    if (!this.slots.delete(pointerId)) return;
    this.emitNow();
  }

  pointerCancel(pointerId: number): void {
    this.pointerUp(pointerId);
  }

  releaseAll(): void {
    this.clearTimer();
    if (this.slots.size === 0) return;
    this.slots.clear();
    this.onEmit(buildTouchPacket([]));
  }

  private allocSlot(): number {
    const used = new Set<number>();
    for (const s of this.slots.values()) used.add(s.slotId);
    for (let id = 0; id < 256; id++) {
      if (!used.has(id)) return id;
    }
    return 0;
  }

  private clearTimer(): void {
    if (this.moveTimer !== null) {
      clearTimeout(this.moveTimer);
      this.moveTimer = null;
    }
  }

  private emitNow(t = this.now()): void {
    this.clearTimer();
    this.lastMoveAt = t;
    const fingers: TouchFinger[] = [];
    for (const s of this.slots.values()) {
      fingers.push({ id: s.slotId, x: s.x, y: s.y });
    }
    this.onEmit(buildTouchPacket(fingers));
  }
}
