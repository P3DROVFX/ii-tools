import { signal } from '@preact/signals';
import { getSession, logout } from './api';
import { getBrowserMediaCaps } from './capabilities';
import { uploadFileBlob, type FilePurpose } from './fileUpload';
import { LinkLifecycle, type LifecycleEnv } from './lifecycle';
import { releaseAllSliders } from './slider';
import { LinkSocket, type WebSocketFactory } from './socket';
import {
  clearAllTopics,
  dynamicIconsSig,
  getKnownHaveHashes,
  handleIncomingFile,
  handleIncomingMessage,
  sessionSig,
  socketReasonSig,
  socketStatusSig,
} from './topics';
import type { ClipMsg, SessionInfo } from './types';
import { applyTheme } from '../ui/theme';

export const LAST_SESSION_KEY = 'ii.session.last.v1';
export const FORGET_PENDING_KEY = 'ii.session.forgetPending.v1';

export const revokedNoticeSig = signal(false);
export const bootDoneSig = signal(false);

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export interface LinkHubDeps {
  storage?: StorageLike | null;
  getSession?: () => Promise<SessionInfo | null>;
  logout?: () => Promise<void>;
  createSocket?: WebSocketFactory;
  env?: LifecycleEnv;
  minDelayMs?: number;
  maxDelayMs?: number;
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null;
  } catch {
    return null;
  }
}

function readLastSession(storage: StorageLike | null): SessionInfo | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(LAST_SESSION_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SessionInfo> | null;
    if (
      parsed &&
      typeof parsed.id === 'string' &&
      parsed.id.length > 0 &&
      typeof parsed.name === 'string' &&
      typeof parsed.host === 'string'
    ) {
      return { id: parsed.id, name: parsed.name, host: parsed.host };
    }
  } catch {
    // Ignore corrupt or inaccessible storage.
  }
  return null;
}

function writeLastSession(storage: StorageLike | null, info: SessionInfo): void {
  if (!storage) return;
  try {
    // Store only non-secret session metadata so offline boot can show Home.
    storage.setItem(
      LAST_SESSION_KEY,
      JSON.stringify({ id: info.id, name: info.name, host: info.host }),
    );
  } catch {
    // Ignore quota/private-mode storage errors.
  }
}

function clearLastSession(storage: StorageLike | null): void {
  if (!storage) return;
  try {
    storage.removeItem(LAST_SESSION_KEY);
  } catch {
    // Ignore storage errors.
  }
}

function isForgetPending(storage: StorageLike | null): boolean {
  if (!storage) return false;
  try {
    return storage.getItem(FORGET_PENDING_KEY) === '1';
  } catch {
    return false;
  }
}

function setForgetPending(storage: StorageLike | null, pending: boolean): void {
  if (!storage) return;
  try {
    if (pending) storage.setItem(FORGET_PENDING_KEY, '1');
    else storage.removeItem(FORGET_PENDING_KEY);
  } catch {
    // Ignore storage errors.
  }
}

export function createLinkHub(deps: LinkHubDeps = {}) {
  const storage = deps.storage !== undefined ? deps.storage : defaultStorage();
  const fetchSession = deps.getSession ?? (() => getSession());
  const doLogout = deps.logout ?? (() => logout());

  const requestedIcons = new Set<string>();
  let iconBatchTimer: ReturnType<typeof setTimeout> | null = null;
  const pendingIconBatch = new Set<string>();
  const releaseListeners = new Set<() => void>();
  const clipWaiters: ((msg: ClipMsg) => void)[] = [];

  const fireReleaseInputs = () => {
    releaseAllSliders();
    for (const fn of releaseListeners) {
      try {
        fn();
      } catch {
        // Never let one release listener block others.
      }
    }
  };

  const socket = new LinkSocket({
    createSocket: deps.createSocket,
    isVisible: deps.env?.isVisible,
    onStatus: (status, reason) => {
      socketStatusSig.value = status;
      socketReasonSig.value = reason ?? '';
      if (status !== 'online') {
        fireReleaseInputs();
      }
      lifecycle.handleSocketStatus(status, reason);
    },
    onMessage: (msg) => {
      handleIncomingMessage(msg, (theme) => applyTheme(theme));
      if (msg.t === 'clip') {
        const oldest = clipWaiters.shift();
        if (oldest) oldest(msg);
      }
    },
    onFile: (file) => {
      handleIncomingFile(file);
    },
    onRevoked: () => {
      clearLastSession(storage);
      revokedNoticeSig.value = true;
      sessionSig.value = null;
      clearAllTopics();
    },
  });

  const lifecycle = new LinkLifecycle({
    socket,
    checkSession: fetchSession,
    onSession: (info) => {
      sessionSig.value = info;
      if (info) {
        writeLastSession(storage, info);
      } else {
        clearLastSession(storage);
        clearAllTopics();
      }
    },
    onReleaseInputs: () => {
      fireReleaseInputs();
    },
    onOnline: () => {
      requestedIcons.clear();
      const have = getKnownHaveHashes();
      const capsMsg: Record<string, unknown> = {
        t: 'caps',
        caps: ['pcMedia', 'pcLyrics', 'pcQueue', 'look', 'pcLive', 'clip', ...getBrowserMediaCaps()],
      };
      if (Object.keys(have).length > 0) capsMsg.have = have;
      socket.sendRaw(capsMsg);
    },
    env: deps.env,
    minDelayMs: deps.minDelayMs,
    maxDelayMs: deps.maxDelayMs,
  });

  return {
    async boot(): Promise<void> {
      lifecycle.start();
      try {
        if (isForgetPending(storage)) {
          clearLastSession(storage);
          sessionSig.value = null;
          clearAllTopics();
          try {
            await doLogout();
            setForgetPending(storage, false);
          } catch {
            // PC still unreachable; keep forgetPending and never open the socket.
          }
          return;
        }

        const info = await fetchSession();
        if (info) {
          writeLastSession(storage, info);
          sessionSig.value = info;
          revokedNoticeSig.value = false;
          lifecycle.activate();
        } else {
          // Explicit 401 clears any cached record and shows Pair.
          clearLastSession(storage);
          sessionSig.value = null;
          clearAllTopics();
        }
      } catch {
        // Network error: if we have a cached session, show offline Home and retry with backoff.
        const cached = readLastSession(storage);
        if (cached) {
          sessionSig.value = cached;
          revokedNoticeSig.value = false;
          lifecycle.activateOffline();
        } else {
          sessionSig.value = null;
        }
      } finally {
        bootDoneSig.value = true;
      }
    },

    clearForgetPending(): void {
      setForgetPending(storage, false);
    },

    onPaired(info: SessionInfo): void {
      setForgetPending(storage, false);
      writeLastSession(storage, info);
      revokedNoticeSig.value = false;
      sessionSig.value = info;
      lifecycle.activate();
    },

    retry(): Promise<void> {
      return lifecycle.retryNow();
    },

    sendCmd(action: string, arg?: unknown): boolean {
      return socket.sendCmd(action, arg);
    },

    runCmd(action: string, arg?: unknown, timeoutMs?: number): Promise<void> {
      return socket.runCmd(action, arg, timeoutMs);
    },

    sendRaw(msg: Record<string, unknown>): boolean {
      return socket.sendRaw(msg);
    },

    getBufferedAmount(): number {
      return socket.getBufferedAmount();
    },

    subscribe(what: 'perf' | 'display' | 'focus' | 'voice' | 'clipHistory', on: boolean): boolean {
      if (on) return socket.sendRaw({ t: 'sub', what, on: true });
      return socket.sendRaw({ t: 'unsub', what });
    },

    /** Registers a callback invoked on page hide, visibility hidden, disconnect, or logout. */
    onReleaseInputs(fn: () => void): () => void {
      releaseListeners.add(fn);
      return () => releaseListeners.delete(fn);
    },

    /** Pulls a cliphist entry from the PC and resolves with the incoming `clip` payload in FIFO order. */
    pullClip(clipId: string, timeoutMs = 8_000): Promise<ClipMsg> {
      return new Promise<ClipMsg>((resolve, reject) => {
        let settled = false;
        const cleanup = () => {
          clearTimeout(timer);
          const idx = clipWaiters.indexOf(onClip);
          if (idx >= 0) clipWaiters.splice(idx, 1);
        };
        const onClip = (msg: ClipMsg) => {
          if (settled) return;
          settled = true;
          cleanup();
          resolve(msg);
        };
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanup();
          reject('timeout');
        }, timeoutMs);

        clipWaiters.push(onClip);
        void socket.runCmd('clipPull', clipId, timeoutMs).catch((err) => {
          if (settled) return;
          settled = true;
          cleanup();
          reject(err);
        });
      });
    },

    /** Streams a file to the PC with 64 KiB chunks and 1 MiB backpressure. */
    uploadFile(opts: {
      blob: Blob;
      name: string;
      purpose: FilePurpose;
      target?: string;
      signal?: AbortSignal;
      onProgress?: (fraction: number) => void;
    }): Promise<void> {
      return uploadFileBlob({
        ...opts,
        transport: {
          isOnline: () => socket.getStatus() === 'online',
          getBufferedAmount: () => socket.getBufferedAmount(),
          startFile: (header) => socket.startOutboundFile(header),
          sendChunk: (chunk) => socket.sendBinary(chunk),
          abortFile: () => {
            socket.abortOutboundFile();
          },
        },
      });
    },

    /** Requests a Material Symbol outline from the PC helper once, batched. */
    wantIcon(name: string): void {
      if (!name || dynamicIconsSig.value[name] || requestedIcons.has(name)) return;
      if (socketStatusSig.value !== 'online') return;
      requestedIcons.add(name);
      pendingIconBatch.add(name);
      if (iconBatchTimer === null) {
        iconBatchTimer = setTimeout(() => {
          iconBatchTimer = null;
          if (pendingIconBatch.size === 0) return;
          const names = Array.from(pendingIconBatch).slice(0, 64);
          for (const n of names) pendingIconBatch.delete(n);
          socket.sendRaw({ t: 'icons', names });
        }, 24);
      }
    },

    /** Ends the session on the PC (if reachable) and wipes local state. Returns true if PC confirmed. */
    async forgetPc(): Promise<boolean> {
      setForgetPending(storage, true);
      clearLastSession(storage);
      lifecycle.deactivate();
      sessionSig.value = null;
      clearAllTopics();
      try {
        await doLogout();
        setForgetPending(storage, false);
        return true;
      } catch {
        return false;
      }
    },

    stop(): void {
      if (iconBatchTimer !== null) {
        clearTimeout(iconBatchTimer);
        iconBatchTimer = null;
      }
      lifecycle.stop();
    },
  };
}

export const linkHub = createLinkHub();
