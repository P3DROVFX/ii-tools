import { LinkSocket } from './socket';
import type { SessionInfo, SocketStatus } from './types';

export interface LifecycleEnv {
  isVisible: () => boolean;
  addListener: (target: 'document' | 'window', event: string, fn: () => void) => void;
  removeListener: (target: 'document' | 'window', event: string, fn: () => void) => void;
  random: () => number;
}

export interface LifecycleOptions {
  socket: LinkSocket;
  checkSession: () => Promise<SessionInfo | null>;
  onSession: (session: SessionInfo | null) => void;
  onReleaseInputs?: () => void;
  onOnline?: () => void;
  env?: LifecycleEnv;
  minDelayMs?: number;
  maxDelayMs?: number;
}

const defaultEnv: LifecycleEnv = {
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
  random: () => Math.random(),
};

/**
 * Owns connection lifecycle on iOS/WebKit:
 * - connects only while the page is visible;
 * - on visibility hidden or pagehide, releases held inputs and closes the socket;
 * - on visibility visible or pageshow, validates session then connects;
 * - backs off from 0.5 s to 15 s with jitter, only while visible;
 * - guarantees at most one socket and one in-flight session check.
 */
export class LinkLifecycle {
  private readonly socket: LinkSocket;
  private readonly checkSession: () => Promise<SessionInfo | null>;
  private readonly onSession: (session: SessionInfo | null) => void;
  private readonly onReleaseInputs?: () => void;
  private readonly onOnline?: () => void;
  private readonly env: LifecycleEnv;
  private readonly minDelayMs: number;
  private readonly maxDelayMs: number;

  private started = false;
  private enabled = false;
  private checking = false;
  private attempt = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private replaced = false;

  private readonly onVisibility = (): void => {
    if (!this.env.isVisible()) {
      this.suspend();
    } else {
      void this.resume();
    }
  };

  private readonly onPageHide = (): void => {
    this.suspend();
  };

  private readonly onPageShow = (): void => {
    if (this.env.isVisible()) {
      void this.resume();
    }
  };

  private readonly onOnlineNet = (): void => {
    if (this.env.isVisible() && this.enabled && !this.replaced) {
      this.attempt = 0;
      void this.resume();
    }
  };

  constructor(opts: LifecycleOptions) {
    this.socket = opts.socket;
    this.checkSession = opts.checkSession;
    this.onSession = opts.onSession;
    this.onReleaseInputs = opts.onReleaseInputs;
    this.onOnline = opts.onOnline;
    this.env = opts.env ?? defaultEnv;
    this.minDelayMs = opts.minDelayMs ?? 500;
    this.maxDelayMs = opts.maxDelayMs ?? 15_000;
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.env.addListener('document', 'visibilitychange', this.onVisibility);
    this.env.addListener('window', 'pagehide', this.onPageHide);
    this.env.addListener('window', 'pageshow', this.onPageShow);
    this.env.addListener('window', 'online', this.onOnlineNet);
  }

  stop(): void {
    if (!this.started) return;
    this.started = false;
    this.enabled = false;
    this.clearRetry();
    this.env.removeListener('document', 'visibilitychange', this.onVisibility);
    this.env.removeListener('window', 'pagehide', this.onPageHide);
    this.env.removeListener('window', 'pageshow', this.onPageShow);
    this.env.removeListener('window', 'online', this.onOnlineNet);
    this.onReleaseInputs?.();
    this.socket.disconnect('stopped');
  }

  /** Enables auto-connection (called after pairing or valid session check). */
  activate(): void {
    this.enabled = true;
    this.replaced = false;
    this.attempt = 0;
    if (this.env.isVisible()) {
      this.openSocketIfNeeded();
    }
  }

  /** Enables auto-retry when booted offline with a cached session record. */
  activateOffline(): void {
    this.enabled = true;
    this.replaced = false;
    this.attempt = 0;
    if (this.env.isVisible()) {
      this.scheduleRetry();
    }
  }

  /** Disables connection (called on logout or revocation). */
  deactivate(): void {
    this.enabled = false;
    this.replaced = false;
    this.clearRetry();
    this.onReleaseInputs?.();
    this.socket.disconnect('deactivated');
  }

  /** Called by the socket status listener so backoff schedules cleanly. */
  handleSocketStatus(status: SocketStatus, reason?: string): void {
    if (status === 'online') {
      this.attempt = 0;
      this.replaced = false;
      this.clearRetry();
      this.onOnline?.();
      return;
    }
    if (status === 'locked-out') {
      this.enabled = false;
      this.replaced = false;
      this.clearRetry();
      this.onSession(null);
      return;
    }
    if (status === 'offline') {
      if (reason === 'replaced') {
        this.replaced = true;
        this.clearRetry();
        return;
      }
      if (this.enabled && this.env.isVisible() && reason !== 'hidden' && reason !== 'deactivated' && reason !== 'stopped') {
        this.scheduleRetry();
      }
    }
  }

  /** User tapped Retry: reset backoff, clear replaced flag, check session and connect. */
  async retryNow(): Promise<void> {
    this.replaced = false;
    this.attempt = 0;
    this.clearRetry();
    await this.resume(true);
  }

  private suspend(): void {
    // Returning to the foreground after being hidden should reconnect even if replaced earlier.
    this.replaced = false;
    this.clearRetry();
    this.onReleaseInputs?.();
    if (this.socket.getStatus() !== 'offline') {
      this.socket.disconnect('hidden');
    }
  }

  private async resume(force = false): Promise<void> {
    if (!this.enabled && !force) return;
    if (!this.env.isVisible()) return;
    if (this.replaced && !force) return;
    if (this.checking) return;

    const current = this.socket.getStatus();
    if (current === 'online' || current === 'connecting') return;

    this.checking = true;
    try {
      const info = await this.checkSession();
      this.onSession(info);
      if (!info) {
        this.enabled = false;
        this.clearRetry();
        return;
      }
      this.enabled = true;
      if (this.env.isVisible()) {
        this.openSocketIfNeeded();
      }
    } catch {
      if (this.enabled && this.env.isVisible()) {
        this.scheduleRetry();
      }
    } finally {
      this.checking = false;
    }
  }

  private openSocketIfNeeded(): void {
    if (!this.env.isVisible() || !this.enabled) return;
    const status = this.socket.getStatus();
    if (status === 'online' || status === 'connecting') return;
    this.socket.connect();
  }

  private scheduleRetry(): void {
    if (this.retryTimer !== null || !this.env.isVisible() || !this.enabled) return;
    const base = Math.min(this.maxDelayMs, this.minDelayMs * 2 ** this.attempt);
    // Jitter in [0.75, 1.25] clamped to maxDelayMs so reconnects spread out.
    const jittered = Math.min(this.maxDelayMs, Math.round(base * (0.75 + this.env.random() * 0.5)));
    this.attempt = Math.min(this.attempt + 1, 10);

    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      if (!this.env.isVisible() || !this.enabled) return;
      void this.resume();
    }, jittered);
  }

  private clearRetry(): void {
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }
}
