/**
 * Controls a slider bound to a PC value:
 * - displays the local value immediately while dragging;
 * - sends at most ~20 updates/s (default 50 ms), or once on release when `sendOnReleaseOnly` is set;
 * - always sends the final value on release;
 * - ignores server echoes while held and during the post-release guard, applying the latest
 *   received server value once the guard expires.
 */
export interface SliderControllerOptions {
  initial: number;
  onSend: (value: number) => void;
  onChange?: (value: number) => void;
  throttleMs?: number;
  echoIgnoreMs?: number;
  sendOnReleaseOnly?: boolean;
  now?: () => number;
}

const activeControllers = new Set<SliderController>();

export function releaseAllSliders(): void {
  for (const ctrl of activeControllers) {
    ctrl.cancel();
  }
}

export class SliderController {
  private readonly onSend: (value: number) => void;
  private readonly onChange?: (value: number) => void;
  private readonly throttleMs: number;
  private readonly echoIgnoreMs: number;
  private readonly sendOnReleaseOnly: boolean;
  private readonly now: () => number;

  private value: number;
  private held = false;
  private lastSentAt = -Infinity;
  private lastSentValue: number;
  private ignoreUntil = -Infinity;
  private pendingServerValue: number | null = null;
  private trailingTimer: ReturnType<typeof setTimeout> | null = null;
  private guardTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(opts: SliderControllerOptions) {
    this.value = clamp01(opts.initial);
    this.lastSentValue = this.value;
    this.onSend = opts.onSend;
    this.onChange = opts.onChange;
    this.throttleMs = opts.throttleMs ?? 50;
    this.echoIgnoreMs = opts.echoIgnoreMs ?? 300;
    this.sendOnReleaseOnly = opts.sendOnReleaseOnly ?? false;
    this.now = opts.now ?? (() => Date.now());
  }

  getValue(): number {
    return this.value;
  }

  isHeld(): boolean {
    return this.held;
  }

  /** Server pushed a new value; deferred while held or inside the post-release guard. */
  receiveServer(serverValue: number): number {
    const v = clamp01(serverValue);
    if (this.held || this.now() < this.ignoreUntil) {
      this.pendingServerValue = v;
      return this.value;
    }
    this.pendingServerValue = null;
    this.clearGuardTimer();
    this.value = v;
    this.lastSentValue = v;
    this.onChange?.(this.value);
    return this.value;
  }

  /** Ends any post-release guard immediately when authoritative server state arrives (e.g. new pcMedia). */
  acceptServerNow(serverValue: number): number {
    const v = clamp01(serverValue);
    if (this.held) {
      this.pendingServerValue = v;
      return this.value;
    }
    this.ignoreUntil = -Infinity;
    this.pendingServerValue = null;
    this.clearGuardTimer();
    this.value = v;
    this.lastSentValue = v;
    this.onChange?.(this.value);
    return this.value;
  }

  /** User started or moved the slider. */
  drag(next: number): number {
    const v = clamp01(next);
    this.held = true;
    this.clearGuardTimer();
    activeControllers.add(this);
    this.value = v;
    this.onChange?.(v);

    if (this.sendOnReleaseOnly) {
      return this.value;
    }

    const t = this.now();
    const elapsed = t - this.lastSentAt;
    if (elapsed >= this.throttleMs) {
      this.clearTrailing();
      this.flush(t);
    } else if (this.trailingTimer === null) {
      this.trailingTimer = setTimeout(() => {
        this.trailingTimer = null;
        if (this.held && this.value !== this.lastSentValue) {
          this.flush(this.now());
        }
      }, this.throttleMs - elapsed);
    }
    return this.value;
  }

  /** User released the slider: always sends the last value and starts the post-release guard. */
  end(finalValue?: number): number {
    if (finalValue !== undefined) {
      this.value = clamp01(finalValue);
      this.onChange?.(this.value);
    }
    this.clearTrailing();
    const t = this.now();
    this.held = false;
    activeControllers.delete(this);
    this.ignoreUntil = t + this.echoIgnoreMs;
    this.scheduleGuardEnd();
    this.flush(t);
    return this.value;
  }

  /** Releases drag without sending an extra trailing command (e.g. pagehide). */
  cancel(): void {
    this.clearTrailing();
    this.held = false;
    activeControllers.delete(this);
    if (this.now() >= this.ignoreUntil) {
      this.applyPendingServer();
    }
  }

  dispose(): void {
    this.clearTrailing();
    this.clearGuardTimer();
    this.held = false;
    this.pendingServerValue = null;
    activeControllers.delete(this);
  }

  private flush(t: number): void {
    this.lastSentAt = t;
    this.lastSentValue = this.value;
    this.onSend(this.value);
  }

  private scheduleGuardEnd(): void {
    this.clearGuardTimer();
    if (this.echoIgnoreMs <= 0) {
      this.applyPendingServer();
      return;
    }
    this.guardTimer = setTimeout(() => {
      this.guardTimer = null;
      this.applyPendingServer();
    }, this.echoIgnoreMs);
  }

  private applyPendingServer(): void {
    if (this.held || this.pendingServerValue === null) return;
    const v = this.pendingServerValue;
    this.pendingServerValue = null;
    this.value = v;
    this.lastSentValue = v;
    this.onChange?.(this.value);
  }

  private clearTrailing(): void {
    if (this.trailingTimer !== null) {
      clearTimeout(this.trailingTimer);
      this.trailingTimer = null;
    }
  }

  private clearGuardTimer(): void {
    if (this.guardTimer !== null) {
      clearTimeout(this.guardTimer);
      this.guardTimer = null;
    }
  }
}

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0;
  return Math.max(0, Math.min(1, v));
}
