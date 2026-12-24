export type PadButton = 'left' | 'right' | 'middle';

export type PadOutEvent =
  | { t: 'pad'; f: [number, number, number][]; ts: number }
  | { t: 'pad'; btn: PadButton; down: boolean };

export interface TouchPointInput {
  /** Raw DOM pointerId; mapped internally to a stable 0..4 slot id. */
  id: number;
  x: number; // normalized 0..1
  y: number; // normalized 0..1
}

export interface TouchpadStreamerOptions {
  onEmit: (ev: PadOutEvent) => void;
  /** Outbound WebSocket buffer bytes; moves are held while > BACKLOG_BYTES (2048). */
  getBufferedAmount?: () => number;
  /** Single monotonic clock in ms (defaults to performance.now). */
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (handle: ReturnType<typeof setTimeout>) => void;
}

export const MOVE_INTERVAL_MS = 8;
export const COORD_SCALE = 100_000;
export const BACKLOG_BYTES = 2_048;
export const MAX_FINGERS = 5;

interface ActiveFinger {
  slot: number; // stable 0..4 id sent over the wire
  x: number;
  y: number;
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function round5(v: number): number {
  return Math.round(clamp01(v) * COORD_SCALE) / COORD_SCALE;
}

function defaultNow(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}

/**
 * Raw multitouch touchpad streamer mirroring Android's Touchpad.kt.
 * Streams every finger directly to the PC helper so libinput handles taps, tap-drag,
 * right-click, scrolling and multitouch gestures with the user's own settings.
 * - Finger set changes (down/up/cancel) and final `[]` send immediately.
 * - Pure moves coalesce (newest wins) to at most one frame per 8 ms and hold while
 *   `bufferedAmount > 2048`.
 * - Up to 5 simultaneous fingers mapped to stable small ids 0..4.
 * - `ts` is monotonic integer ms derived from a single clock.
 */
export class TouchpadStreamer {
  private readonly onEmit: (ev: PadOutEvent) => void;
  private readonly getBufferedAmount: () => number;
  private readonly nowFn: () => number;
  private readonly setTimerFn: (fn: () => void, ms: number) => ReturnType<typeof setTimeout>;
  private readonly clearTimerFn: (handle: ReturnType<typeof setTimeout>) => void;

  private pointers = new Map<number, ActiveFinger>();
  private usedSlots: boolean[] = Array.from({ length: MAX_FINGERS }, () => false);
  private heldButtons = new Set<PadButton>();

  private lastSentAt = -Infinity;
  private lastTs = 0;
  private pendingMove = false;
  private flushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(opts: TouchpadStreamerOptions) {
    this.onEmit = opts.onEmit;
    this.getBufferedAmount = opts.getBufferedAmount ?? (() => 0);
    this.nowFn = opts.now ?? defaultNow;
    this.setTimerFn = opts.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
    this.clearTimerFn = opts.clearTimer ?? ((h) => clearTimeout(h));
  }

  getActiveCount(): number {
    return this.pointers.size;
  }

  pointerDown(pt: TouchPointInput): void {
    const existing = this.pointers.get(pt.id);
    if (existing) {
      this.pointerMove(pt);
      return;
    }

    const slot = this.allocSlot();
    if (slot === -1) return; // Cap at 5 simultaneous fingers.

    this.pointers.set(pt.id, { slot, x: clamp01(pt.x), y: clamp01(pt.y) });
    this.cancelPendingFlush();
    this.lastSentAt = this.nowFn();
    this.emitCurrentFingers();
  }

  pointerMove(pt: TouchPointInput): void {
    const finger = this.pointers.get(pt.id);
    if (!finger) return;
    finger.x = clamp01(pt.x);
    finger.y = clamp01(pt.y);

    const now = this.nowFn();
    const elapsed = now - this.lastSentAt;
    if (elapsed >= MOVE_INTERVAL_MS && this.getBufferedAmount() <= BACKLOG_BYTES) {
      this.cancelPendingFlush();
      this.lastSentAt = now;
      this.emitCurrentFingers();
    } else {
      this.pendingMove = true;
      if (this.flushTimer === null) {
        const delay = Math.max(1, Math.ceil(MOVE_INTERVAL_MS - elapsed));
        this.flushTimer = this.setTimerFn(() => this.flushPendingMove(), delay);
      }
    }
  }

  pointerUp(rawId: number): void {
    this.liftFinger(rawId);
  }

  /** Cancelling a single pointer lifts only that finger. */
  pointerCancel(rawId: number): void {
    this.liftFinger(rawId);
  }

  /** Explicit bottom mouse button press/release; releases are never dropped. */
  setButton(btn: PadButton, down: boolean): void {
    if (down) {
      if (this.heldButtons.has(btn)) return;
      this.heldButtons.add(btn);
      this.onEmit({ t: 'pad', btn, down: true });
    } else {
      this.heldButtons.delete(btn);
      this.onEmit({ t: 'pad', btn, down: false });
    }
  }

  /** Releases every active finger and every held mouse button immediately. */
  releaseAll(): void {
    this.cancelPendingFlush();
    const hadFingers = this.pointers.size > 0;
    this.pointers.clear();
    for (let i = 0; i < MAX_FINGERS; i++) this.usedSlots[i] = false;
    this.lastSentAt = -Infinity;

    if (hadFingers) {
      this.onEmit({ t: 'pad', f: [], ts: this.nextTs() });
    }
    for (const btn of Array.from(this.heldButtons)) {
      this.heldButtons.delete(btn);
      this.onEmit({ t: 'pad', btn, down: false });
    }
  }

  private liftFinger(rawId: number): void {
    const finger = this.pointers.get(rawId);
    if (!finger) return;
    this.pointers.delete(rawId);
    this.usedSlots[finger.slot] = false;

    this.cancelPendingFlush();
    this.lastSentAt = this.nowFn();
    this.emitCurrentFingers();
  }

  private flushPendingMove(): void {
    this.flushTimer = null;
    if (!this.pendingMove || this.pointers.size === 0) {
      this.pendingMove = false;
      return;
    }
    if (this.getBufferedAmount() > BACKLOG_BYTES) {
      this.flushTimer = this.setTimerFn(() => this.flushPendingMove(), MOVE_INTERVAL_MS);
      return;
    }
    this.pendingMove = false;
    this.lastSentAt = this.nowFn();
    this.emitCurrentFingers();
  }

  private cancelPendingFlush(): void {
    this.pendingMove = false;
    if (this.flushTimer !== null) {
      this.clearTimerFn(this.flushTimer);
      this.flushTimer = null;
    }
  }

  private allocSlot(): number {
    for (let i = 0; i < MAX_FINGERS; i++) {
      if (!this.usedSlots[i]) {
        this.usedSlots[i] = true;
        return i;
      }
    }
    return -1;
  }

  private nextTs(): number {
    const raw = Math.max(0, Math.round(this.nowFn()));
    if (raw < this.lastTs) return this.lastTs;
    this.lastTs = raw;
    return raw;
  }

  private emitCurrentFingers(): void {
    const fingers = Array.from(this.pointers.values()).sort((a, b) => a.slot - b.slot);
    const f: [number, number, number][] = fingers.map((p) => [p.slot, round5(p.x), round5(p.y)]);
    this.onEmit({ t: 'pad', f, ts: this.nextTs() });
  }
}
