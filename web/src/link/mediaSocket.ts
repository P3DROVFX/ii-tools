import type { WebSocketFactory, WebSocketLike } from './socket';

export type MediaSocketKind = 'screen' | 'camera' | 'mic';
export type MediaSocketState = 'connecting' | 'open' | 'reconnecting' | 'closed';

export const MEDIA_GRACE_MS: Record<MediaSocketKind, number> = {
  screen: 10_000,
  camera: 20_000,
  mic: 20_000,
};

const WS_OPEN = 1;
const RECONNECT_DELAYS_MS = [250, 500, 1000, 1500, 2000];

export interface MediaSocketEnv {
  isVisible: () => boolean;
  addListener: (target: 'document' | 'window', event: string, fn: () => void) => void;
  removeListener: (target: 'document' | 'window', event: string, fn: () => void) => void;
  now: () => number;
}

export interface MediaSocketOptions {
  kind: MediaSocketKind;
  token: string;
  url?: string;
  graceMs?: number;
  createSocket?: WebSocketFactory;
  env?: MediaSocketEnv;
  onState?: (state: MediaSocketState, reason?: string) => void;
  onOpen?: (isReconnect: boolean) => void;
  onText?: (msg: Record<string, unknown>) => void;
  onBinary?: (data: ArrayBuffer) => void;
  onClose?: (reason: string) => void;
}

function defaultMediaUrl(kind: MediaSocketKind): string {
  if (typeof location === 'undefined') return `ws://127.0.0.1:47211/web/v1/${kind}`;
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${location.host}/web/v1/${kind}`;
}

function defaultEnv(): MediaSocketEnv {
  return {
    isVisible: () => (typeof document === 'undefined' ? true : document.visibilityState === 'visible'),
    addListener: (target, event, fn) => {
      if (target === 'document' && typeof document !== 'undefined') {
        document.addEventListener(event, fn);
      } else if (target === 'window' && typeof window !== 'undefined') {
        window.addEventListener(event, fn);
      }
    },
    removeListener: (target, event, fn) => {
      if (target === 'document' && typeof document !== 'undefined') {
        document.removeEventListener(event, fn);
      } else if (target === 'window' && typeof window !== 'undefined') {
        window.removeEventListener(event, fn);
      }
    },
    now: () => Date.now(),
  };
}

/**
 * Dedicated media WebSocket (`/web/v1/<kind>`) for screen, camera, and microphone streams.
 * Authenticates with `{"t":"hello","token"}`, reconnects with the same token within the
 * server's grace window, and closes immediately when the page is hidden.
 */
export class MediaSocket {
  private readonly kind: MediaSocketKind;
  private readonly token: string;
  private readonly url: string;
  private readonly graceMs: number;
  private readonly createSocket: WebSocketFactory;
  private readonly env: MediaSocketEnv;
  private readonly opts: MediaSocketOptions;

  private ws: WebSocketLike | null = null;
  private state: MediaSocketState = 'closed';
  private closed = false;
  private openedOnce = false;
  private droppedAt: number | null = null;
  private attempt = 0;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private listenersBound = false;

  private readonly onVisibilityChange = () => {
    if (!this.env.isVisible()) {
      this.close('hidden');
    }
  };

  private readonly onPageHide = () => {
    this.close('hidden');
  };

  constructor(opts: MediaSocketOptions) {
    this.opts = opts;
    this.kind = opts.kind;
    this.token = opts.token;
    this.url = opts.url ?? defaultMediaUrl(opts.kind);
    this.graceMs = opts.graceMs ?? MEDIA_GRACE_MS[opts.kind];
    this.createSocket = opts.createSocket ?? ((u) => new WebSocket(u));
    this.env = opts.env ?? defaultEnv();
  }

  getState(): MediaSocketState {
    return this.state;
  }

  getKind(): MediaSocketKind {
    return this.kind;
  }

  getBufferedAmount(): number {
    return this.ws?.bufferedAmount ?? 0;
  }

  connect(): void {
    if (this.closed) return;
    if (!this.env.isVisible()) {
      this.close('hidden');
      return;
    }
    this.bindLifecycle();
    this.openSocket(false);
  }

  sendText(obj: Record<string, unknown>): boolean {
    if (this.closed || !this.ws || this.ws.readyState !== WS_OPEN) return false;
    try {
      this.ws.send(JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  }

  sendBinary(data: Uint8Array | ArrayBuffer): boolean {
    if (this.closed || !this.ws || this.ws.readyState !== WS_OPEN) return false;
    try {
      this.ws.send(data);
      return true;
    } catch {
      return false;
    }
  }

  /** Closes the media socket cleanly, optionally sending `{"t":"bye"}` first. */
  close(reason = 'manual', sendBye = false): void {
    if (this.closed) return;
    this.closed = true;
    this.clearReconnectTimer();
    this.unbindLifecycle();

    const sock = this.ws;
    this.ws = null;
    if (sock) {
      if (sendBye && sock.readyState === WS_OPEN) {
        try {
          sock.send(JSON.stringify({ t: 'bye' }));
        } catch {
          // Ignore send errors while tearing down.
        }
      }
      sock.onopen = null;
      sock.onmessage = null;
      sock.onerror = null;
      sock.onclose = null;
      try {
        sock.close(1000, reason);
      } catch {
        // Ignore already-closed errors.
      }
    }

    this.setState('closed', reason);
    this.opts.onClose?.(reason);
  }

  private setState(next: MediaSocketState, reason?: string): void {
    if (this.state === next && reason === undefined) return;
    this.state = next;
    this.opts.onState?.(next, reason);
  }

  private bindLifecycle(): void {
    if (this.listenersBound) return;
    this.listenersBound = true;
    this.env.addListener('document', 'visibilitychange', this.onVisibilityChange);
    this.env.addListener('window', 'pagehide', this.onPageHide);
  }

  private unbindLifecycle(): void {
    if (!this.listenersBound) return;
    this.listenersBound = false;
    this.env.removeListener('document', 'visibilitychange', this.onVisibilityChange);
    this.env.removeListener('window', 'pagehide', this.onPageHide);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private openSocket(isReconnect: boolean): void {
    if (this.closed || this.ws !== null) return;
    this.setState(isReconnect ? 'reconnecting' : 'connecting');

    let sock: WebSocketLike;
    try {
      sock = this.createSocket(this.url);
    } catch {
      this.handleDrop('connect_failed');
      return;
    }
    sock.binaryType = 'arraybuffer';
    this.ws = sock;

    sock.onopen = () => {
      if (this.ws !== sock || this.closed) return;
      const reconnected = this.openedOnce;
      this.openedOnce = true;
      this.droppedAt = null;
      this.attempt = 0;
      try {
        sock.send(JSON.stringify({ t: 'hello', token: this.token }));
      } catch {
        this.handleDrop('hello_failed');
        return;
      }
      this.setState('open');
      this.opts.onOpen?.(reconnected);
    };

    sock.onmessage = (ev: MessageEvent) => {
      if (this.ws !== sock || this.closed) return;
      const data = ev.data;
      if (typeof data === 'string') {
        try {
          const parsed = JSON.parse(data) as Record<string, unknown>;
          if (parsed && typeof parsed === 'object') {
            this.opts.onText?.(parsed);
          }
        } catch {
          // Ignore malformed text frames.
        }
      } else if (data instanceof ArrayBuffer) {
        this.opts.onBinary?.(data);
      } else if (typeof Blob !== 'undefined' && data instanceof Blob) {
        void data.arrayBuffer().then((buf) => {
          if (this.ws === sock && !this.closed) {
            this.opts.onBinary?.(buf);
          }
        });
      }
    };

    sock.onerror = () => {
      // Browser fires onclose immediately after onerror.
    };

    sock.onclose = (ev: CloseEvent) => {
      if (this.ws !== sock) return;
      this.ws = null;
      if (this.closed) return;
      // Normal closure from server or revoked/policy error does not reconnect.
      if (ev.code === 1000 || ev.code === 4003 || ev.code === 1008) {
        this.close(ev.reason || 'closed');
        return;
      }
      this.handleDrop(ev.reason || 'closed');
    };
  }

  private handleDrop(reason: string): void {
    if (this.closed) return;
    if (!this.env.isVisible()) {
      this.close('hidden');
      return;
    }
    const now = this.env.now();
    if (this.droppedAt === null) {
      this.droppedAt = now;
    }
    const elapsed = now - this.droppedAt;
    const remaining = this.graceMs - elapsed;
    if (remaining <= 0) {
      this.close(reason === 'closed' ? 'timeout' : reason);
      return;
    }

    const baseDelay = RECONNECT_DELAYS_MS[Math.min(this.attempt, RECONNECT_DELAYS_MS.length - 1)] ?? 2000;
    const delay = Math.min(baseDelay, remaining);
    this.attempt += 1;
    this.setState('reconnecting', reason);
    this.clearReconnectTimer();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.closed) return;
      if (this.droppedAt !== null && this.env.now() - this.droppedAt >= this.graceMs) {
        this.close('timeout');
        return;
      }
      this.openSocket(true);
    }, delay);
  }
}
