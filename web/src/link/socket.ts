import type { FileHeaderMsg, IncomingMsg, ReceivedFile, SocketStatus } from './types';

export const CLOSE_REPLACED = 4001;
export const CLOSE_REVOKED = 4003;
export const DEFAULT_CMD_TIMEOUT_MS = 8_000;
export const DEFAULT_CONNECT_TIMEOUT_MS = 10_000;
export const DEFAULT_PING_INTERVAL_MS = 25_000;
export const DEFAULT_IDLE_TIMEOUT_MS = 60_000;

export interface WebSocketLike {
  readonly readyState: number;
  readonly bufferedAmount?: number;
  binaryType: BinaryType;
  onopen: ((ev: Event) => void) | null;
  onmessage: ((ev: MessageEvent) => void) | null;
  onerror: ((ev: Event) => void) | null;
  onclose: ((ev: CloseEvent) => void) | null;
  send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

export interface LinkSocketOptions {
  url?: string;
  createSocket?: WebSocketFactory;
  timeoutMs?: number;
  connectTimeoutMs?: number;
  pingIntervalMs?: number;
  idleTimeoutMs?: number;
  isVisible?: () => boolean;
  onStatus?: (status: SocketStatus, reason?: string) => void;
  onMessage?: (msg: IncomingMsg) => void;
  onFile?: (file: ReceivedFile) => void;
  onReplaced?: () => void;
  onRevoked?: () => void;
}

interface PendingReq {
  resolve: () => void;
  reject: (err: string) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface IncomingFileState {
  header: FileHeaderMsg;
  chunks: Uint8Array[];
  received: number;
}

const WS_OPEN = 1;

function defaultWsUrl(): string {
  if (typeof location === 'undefined') return 'ws://127.0.0.1:47211/web/v1/events';
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/web/v1/events`;
}

export class LinkSocket {
  private readonly url: string;
  private readonly createSocket: WebSocketFactory;
  private readonly timeoutMs: number;
  private readonly connectTimeoutMs: number;
  private readonly pingIntervalMs: number;
  private readonly idleTimeoutMs: number;
  private readonly isVisible: () => boolean;
  private readonly opts: LinkSocketOptions;

  private ws: WebSocketLike | null = null;
  private status: SocketStatus = 'offline';
  private nextId = 1;
  private pending = new Map<number, PendingReq>();
  private ignoredErrIds = new Set<number>();
  private incomingFile: IncomingFileState | null = null;
  private helloReceived = false;
  private connectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(opts: LinkSocketOptions = {}) {
    this.opts = opts;
    this.url = opts.url ?? defaultWsUrl();
    this.createSocket = opts.createSocket ?? ((u) => new WebSocket(u));
    this.timeoutMs = opts.timeoutMs ?? DEFAULT_CMD_TIMEOUT_MS;
    this.connectTimeoutMs = opts.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS;
    this.pingIntervalMs = opts.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS;
    this.idleTimeoutMs = opts.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
    this.isVisible =
      opts.isVisible ?? (() => (typeof document === 'undefined' ? true : document.visibilityState === 'visible'));
  }

  getStatus(): SocketStatus {
    return this.status;
  }

  private setStatus(next: SocketStatus, reason?: string): void {
    if (this.status === next && reason === undefined) return;
    this.status = next;
    this.opts.onStatus?.(next, reason);
  }

  /** Opens a single WebSocket if none is active; never creates a second socket. */
  connect(): boolean {
    if (this.ws !== null) return false;
    this.helloReceived = false;
    this.setStatus('connecting');
    let sock: WebSocketLike;
    try {
      sock = this.createSocket(this.url);
    } catch {
      this.setStatus('offline', 'connect_failed');
      return false;
    }
    sock.binaryType = 'arraybuffer';
    this.ws = sock;

    // Close and let backoff retry if open + hello do not complete in time.
    this.connectTimer = setTimeout(() => {
      this.connectTimer = null;
      if (this.ws === sock && !this.helloReceived) {
        this.disconnect('connect_timeout');
      }
    }, this.connectTimeoutMs);

    sock.onopen = () => {
      if (this.ws !== sock) return;
      this.setStatus('online');
      this.startKeepalive();
    };

    sock.onmessage = (ev: MessageEvent) => {
      if (this.ws !== sock) return;
      this.resetIdleTimer();
      this.handleFrame(ev.data);
    };

    sock.onerror = () => {
      // Browser fires onclose right after onerror; state transitions happen there.
    };

    sock.onclose = (ev: CloseEvent) => {
      if (this.ws !== sock) return;
      this.clearTimers();
      this.ws = null;
      this.incomingFile = null;
      this.helloReceived = false;
      this.ignoredErrIds.clear();
      this.rejectAllPending(ev.code === CLOSE_REVOKED ? 'revoked' : 'offline');

      if (ev.code === CLOSE_REVOKED) {
        this.setStatus('locked-out', 'revoked');
        this.opts.onRevoked?.();
      } else if (ev.code === CLOSE_REPLACED) {
        this.setStatus('offline', 'replaced');
        this.opts.onReplaced?.();
      } else {
        this.setStatus('offline', ev.reason || 'closed');
      }
    };

    return true;
  }

  /** Closes the active socket immediately and cancels any in-flight requests. */
  disconnect(reason = 'manual'): void {
    this.clearTimers();
    const sock = this.ws;
    this.ws = null;
    this.incomingFile = null;
    this.helloReceived = false;
    this.ignoredErrIds.clear();
    this.rejectAllPending('offline');
    if (sock) {
      sock.onopen = null;
      sock.onmessage = null;
      sock.onerror = null;
      sock.onclose = null;
      try {
        sock.close(1000, reason);
      } catch {
        // Ignore close errors on already-closed sockets.
      }
    }
    if (this.status !== 'locked-out') {
      this.setStatus('offline', reason);
    }
  }

  /** Sends a raw protocol object if online. Never queues offline. */
  sendRaw(msg: Record<string, unknown>): boolean {
    if (this.status !== 'online' || !this.ws || this.ws.readyState !== WS_OPEN) {
      return false;
    }
    try {
      this.ws.send(JSON.stringify(msg));
      return true;
    } catch {
      return false;
    }
  }

  /** Sends a binary frame if online. Never queues offline. */
  sendBinary(data: ArrayBuffer | Uint8Array): boolean {
    if (this.status !== 'online' || !this.ws || this.ws.readyState !== WS_OPEN) {
      return false;
    }
    try {
      this.ws.send(data);
      return true;
    } catch {
      return false;
    }
  }

  /** Current WebSocket outbound buffer size in bytes for upload backpressure. */
  getBufferedAmount(): number {
    return this.ws?.bufferedAmount ?? 0;
  }

  /**
   * Starts an outbound file header and returns a handle awaiting the PC's ok/err reply.
   * The inactivity timeout (default 120 s) resets whenever `touch()` is called.
   */
  startOutboundFile(header: {
    name: string;
    size: number;
    purpose: string;
    target?: string;
  }, timeoutMs = 120_000): {
    ok: boolean;
    waitResult: Promise<void>;
    touch: () => void;
    cancelWait: () => void;
  } {
    if (this.status !== 'online' || !this.ws || this.ws.readyState !== WS_OPEN) {
      return { ok: false, waitResult: Promise.reject('offline'), touch: () => {}, cancelWait: () => {} };
    }
    const id = this.nextId++;
    const payload: Record<string, unknown> = {
      t: 'file',
      id,
      name: header.name,
      size: header.size,
      purpose: header.purpose,
    };
    if (header.target !== undefined) payload.target = header.target;

    let touch = () => {};
    let cancelWait = () => {};
    const waitResult = new Promise<void>((resolve, reject) => {
      const arm = () =>
        setTimeout(() => {
          this.pending.delete(id);
          reject('timeout');
        }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer: arm() });
      touch = () => {
        const req = this.pending.get(id);
        if (req) {
          clearTimeout(req.timer);
          req.timer = arm();
        }
      };
      cancelWait = () => {
        const req = this.pending.get(id);
        if (req) {
          clearTimeout(req.timer);
          this.pending.delete(id);
        }
      };
    });

    if (!this.sendRaw(payload)) {
      cancelWait();
      return { ok: false, waitResult: Promise.reject('offline'), touch: () => {}, cancelWait: () => {} };
    }

    return { ok: true, waitResult, touch, cancelWait };
  }

  /**
   * Tells files.rs to drop an unfinished outbound transfer by sending an empty file header.
   * Its expected `bad_arg` err reply is silently ignored.
   */
  abortOutboundFile(): boolean {
    if (this.status !== 'online' || !this.ws || this.ws.readyState !== WS_OPEN) {
      return false;
    }
    const id = this.nextId++;
    this.ignoredErrIds.add(id);
    if (!this.sendRaw({ t: 'file', id, name: '', size: 0, purpose: 'share' })) {
      this.ignoredErrIds.delete(id);
      return false;
    }
    return true;
  }

  /** Fire-and-forget command (e.g. throttled sliders). Never queues offline. */
  sendCmd(action: string, arg?: unknown): boolean {
    const payload: Record<string, unknown> = { t: 'cmd', a: action };
    if (arg !== undefined) payload.arg = arg;
    return this.sendRaw(payload);
  }

  /** Runs a command with an id and resolves on `ok` or rejects with the error code. */
  runCmd(action: string, arg?: unknown, timeoutMs = this.timeoutMs): Promise<void> {
    if (this.status !== 'online' || !this.ws || this.ws.readyState !== WS_OPEN) {
      return Promise.reject('offline');
    }
    const id = this.nextId++;
    const payload: Record<string, unknown> = { t: 'cmd', id, a: action };
    if (arg !== undefined) payload.arg = arg;

    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject('timeout');
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      if (!this.sendRaw(payload)) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject('offline');
      }
    });
  }

  private startKeepalive(): void {
    this.clearKeepalive();
    this.resetIdleTimer();
    this.pingTimer = setInterval(() => {
      if (this.status === 'online' && this.isVisible()) {
        this.sendRaw({ t: 'ping', id: this.nextId++ });
      }
    }, this.pingIntervalMs);
  }

  private resetIdleTimer(): void {
    if (this.idleTimer !== null) clearTimeout(this.idleTimer);
    if (this.status !== 'online') {
      this.idleTimer = null;
      return;
    }
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      if (this.status === 'online') {
        this.disconnect('idle_timeout');
      }
    }, this.idleTimeoutMs);
  }

  private clearKeepalive(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
    if (this.idleTimer !== null) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private clearTimers(): void {
    if (this.connectTimer !== null) {
      clearTimeout(this.connectTimer);
      this.connectTimer = null;
    }
    this.clearKeepalive();
  }

  private rejectAllPending(code: string): void {
    for (const req of this.pending.values()) {
      clearTimeout(req.timer);
      req.reject(code);
    }
    this.pending.clear();
  }

  private handleFrame(data: unknown): void {
    if (typeof data === 'string') {
      this.handleTextFrame(data);
      return;
    }
    if (data instanceof ArrayBuffer) {
      this.handleBinaryFrame(new Uint8Array(data));
      return;
    }
    if (ArrayBuffer.isView(data)) {
      this.handleBinaryFrame(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      return;
    }
    if (typeof Blob !== 'undefined' && data instanceof Blob) {
      void data.arrayBuffer().then((buf) => this.handleBinaryFrame(new Uint8Array(buf)));
    }
  }

  private handleTextFrame(raw: string): void {
    let parsed: IncomingMsg;
    try {
      parsed = JSON.parse(raw) as IncomingMsg;
    } catch {
      return;
    }
    if (!parsed || typeof parsed !== 'object' || typeof parsed.t !== 'string') return;

    if (parsed.t === 'hello') {
      this.helloReceived = true;
      if (this.connectTimer !== null) {
        clearTimeout(this.connectTimer);
        this.connectTimer = null;
      }
      this.opts.onMessage?.(parsed);
      return;
    }

    if (parsed.t === 'pong') {
      return;
    }

    if (parsed.t === 'ok') {
      this.ignoredErrIds.delete(parsed.id);
      const req = this.pending.get(parsed.id);
      if (req) {
        clearTimeout(req.timer);
        this.pending.delete(parsed.id);
        req.resolve();
      }
      return;
    }

    if (parsed.t === 'err') {
      if (typeof parsed.id === 'number') {
        if (this.ignoredErrIds.delete(parsed.id)) {
          return;
        }
        const req = this.pending.get(parsed.id);
        if (req) {
          clearTimeout(req.timer);
          this.pending.delete(parsed.id);
          req.reject(parsed.code || 'error');
        }
      }
      this.opts.onMessage?.(parsed);
      return;
    }

    if (parsed.t === 'file') {
      // A new file header drops any unfinished transfer per protocol.
      if (parsed.size === 0) {
        this.incomingFile = null;
        this.opts.onFile?.({ header: parsed, blob: new Blob([]) });
      } else if (parsed.size > 0) {
        this.incomingFile = { header: parsed, chunks: [], received: 0 };
      } else {
        this.incomingFile = null;
      }
      return;
    }

    if (parsed.t === 'unpaired') {
      this.clearTimers();
      this.setStatus('locked-out', 'revoked');
      this.opts.onRevoked?.();
      return;
    }

    this.opts.onMessage?.(parsed);
  }

  private handleBinaryFrame(chunk: Uint8Array): void {
    const file = this.incomingFile;
    if (!file) return;
    file.chunks.push(chunk);
    file.received += chunk.byteLength;

    if (file.received > file.header.size) {
      // Overflow invalidates the transfer.
      this.incomingFile = null;
      return;
    }
    if (file.received === file.header.size) {
      this.incomingFile = null;
      const mime = inferMime(file.header.name);
      const blob = new Blob(file.chunks as BlobPart[], { type: mime });
      this.opts.onFile?.({ header: file.header, blob });
    }
  }
}

function inferMime(name: string): string {
  const lower = name.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}
