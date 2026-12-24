import { DecodeQueuePolicy } from './protocol';

export interface ScreenVideoCallbacks {
  onFirstFrame?: (width: number, height: number) => void;
  onRequestIdr?: () => void;
  onFatalError?: (reason: string) => void;
  onFps?: (fps: number) => void;
}

/**
 * Decodes Annex-B H.264 frames onto a `<canvas>` using a dedicated Web Worker +
 * OffscreenCanvas when available, or falls back to main-thread `VideoDecoder`.
 */
export class ScreenVideoRenderer {
  private readonly callbacks: ScreenVideoCallbacks;
  private worker: Worker | null = null;

  // Main-thread fallback state
  private canvas: HTMLCanvasElement | null = null;
  private ctx: CanvasRenderingContext2D | null = null;
  private policy: DecodeQueuePolicy | null = null;
  private decoder: VideoDecoder | null = null;
  private configuredCodec: string | null = null;
  private firstFrameSent = false;
  private latestFrame: VideoFrame | null = null;
  private rafId = 0;
  private framesThisSecond = 0;
  private fpsTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  constructor(canvas: HTMLCanvasElement, width: number, height: number, callbacks: ScreenVideoCallbacks) {
    this.callbacks = callbacks;

    const canUseWorker =
      typeof Worker !== 'undefined' &&
      typeof OffscreenCanvas !== 'undefined' &&
      typeof canvas.transferControlToOffscreen === 'function';

    if (canUseWorker) {
      try {
        const offscreen = canvas.transferControlToOffscreen();
        const worker = new Worker(new URL('./screenDecoder.worker.ts', import.meta.url), {
          type: 'module',
        });
        worker.onmessage = (ev: MessageEvent) => {
          const msg = ev.data as
            | { type: 'firstFrame'; width: number; height: number }
            | { type: 'idr'; force: true }
            | { type: 'fatal'; reason: string }
            | { type: 'stats'; fps: number };
          if (msg.type === 'firstFrame') {
            this.callbacks.onFirstFrame?.(msg.width, msg.height);
          } else if (msg.type === 'idr') {
            this.callbacks.onRequestIdr?.();
          } else if (msg.type === 'fatal') {
            this.callbacks.onFatalError?.(msg.reason);
          } else if (msg.type === 'stats') {
            this.callbacks.onFps?.(msg.fps);
          }
        };
        worker.onerror = () => {
          this.callbacks.onFatalError?.('decoder');
        };
        worker.postMessage(
          { type: 'init', canvas: offscreen, width: Math.max(1, width), height: Math.max(1, height) },
          [offscreen],
        );
        this.worker = worker;
        return;
      } catch {
        // Fall through to main-thread decoder if worker creation or offscreen transfer fails.
      }
    }

    this.canvas = canvas;
    this.canvas.width = Math.max(1, width);
    this.canvas.height = Math.max(1, height);
    this.ctx = canvas.getContext('2d', { alpha: false });
    this.policy = new DecodeQueuePolicy();
    this.fpsTimer = setInterval(() => {
      this.callbacks.onFps?.(this.framesThisSecond);
      this.framesThisSecond = 0;
    }, 1000);
  }

  feed(kind: number, ptsUs: number, payload: Uint8Array): void {
    if (this.closed) return;
    if (this.worker) {
      const copy = payload.slice().buffer;
      this.worker.postMessage({ type: 'packet', kind, ptsUs, data: copy }, [copy]);
      return;
    }

    const policy = this.policy;
    if (!policy) return;
    const queueSize = this.decoder ? this.decoder.decodeQueueSize : 0;
    const decision = policy.onPacket(kind, ptsUs, payload, queueSize, performance.now());

    if (decision.action === 'config') {
      if (decision.codec) this.ensureMainDecoder(decision.codec);
      return;
    }
    if (decision.action === 'drop') {
      if (decision.requestIdr) this.callbacks.onRequestIdr?.();
      return;
    }
    const codec = this.configuredCodec ?? 'avc1.42e01f';
    if (!this.ensureMainDecoder(codec) || !this.decoder || this.decoder.state !== 'configured') {
      return;
    }
    try {
      const chunk = new EncodedVideoChunk({
        type: decision.key ? 'key' : 'delta',
        timestamp: decision.ptsUs,
        data: decision.data,
      });
      this.decoder.decode(chunk);
    } catch {
      this.handleMainError();
    }
  }

  resize(width: number, height: number): void {
    if (this.closed || width <= 0 || height <= 0) return;
    if (this.worker) {
      this.worker.postMessage({ type: 'resize', width, height });
    } else if (this.canvas) {
      this.canvas.width = width;
      this.canvas.height = height;
    }
  }

  reset(): void {
    if (this.closed) return;
    if (this.worker) {
      this.worker.postMessage({ type: 'reset' });
    } else {
      this.destroyMainDecoder();
      this.policy?.resetForReconnect();
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.worker) {
      try {
        this.worker.postMessage({ type: 'close' });
      } catch {
        // Ignore postMessage failure on shutdown.
      }
      this.worker.terminate();
      this.worker = null;
    }
    if (this.fpsTimer !== null) {
      clearInterval(this.fpsTimer);
      this.fpsTimer = null;
    }
    if (this.rafId) {
      cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
    if (this.latestFrame) {
      this.latestFrame.close();
      this.latestFrame = null;
    }
    this.destroyMainDecoder();
    this.ctx = null;
    this.canvas = null;
  }

  private ensureMainDecoder(codec: string): boolean {
    if (this.decoder && this.decoder.state === 'configured' && this.configuredCodec === codec) {
      return true;
    }
    this.destroyMainDecoder();
    try {
      const dec = new VideoDecoder({
        output: (frame) => this.onMainFrame(frame),
        error: () => this.handleMainError(),
      });
      dec.configure({ codec, optimizeForLatency: true });
      this.decoder = dec;
      this.configuredCodec = codec;
      return true;
    } catch {
      this.handleMainError();
      return false;
    }
  }

  private onMainFrame(frame: VideoFrame): void {
    this.framesThisSecond += 1;
    if (this.latestFrame) this.latestFrame.close();
    this.latestFrame = frame;
    if (!this.rafId) {
      this.rafId = requestAnimationFrame(() => {
        this.rafId = 0;
        const f = this.latestFrame;
        this.latestFrame = null;
        if (!f) return;
        try {
          if (this.canvas && this.ctx) {
            const w = f.displayWidth || f.codedWidth;
            const h = f.displayHeight || f.codedHeight;
            if (w > 0 && h > 0 && (this.canvas.width !== w || this.canvas.height !== h)) {
              this.canvas.width = w;
              this.canvas.height = h;
            }
            this.ctx.drawImage(f, 0, 0, this.canvas.width, this.canvas.height);
            if (!this.firstFrameSent) {
              this.firstFrameSent = true;
              this.callbacks.onFirstFrame?.(w, h);
            }
          }
        } finally {
          f.close();
        }
      });
    }
  }

  private destroyMainDecoder(): void {
    if (this.decoder) {
      try {
        if (this.decoder.state !== 'closed') this.decoder.close();
      } catch {
        // Ignore cleanup errors.
      }
      this.decoder = null;
    }
    this.configuredCodec = null;
  }

  private handleMainError(): void {
    if (this.closed || !this.policy) return;
    this.destroyMainDecoder();
    const res = this.policy.onDecoderError(performance.now());
    if (res.fatal) {
      this.callbacks.onFatalError?.('decoder');
      return;
    }
    if (res.requestIdr) {
      this.callbacks.onRequestIdr?.();
    }
  }
}
