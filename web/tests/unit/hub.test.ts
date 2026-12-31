import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createLinkHub,
  FORGET_PENDING_KEY,
  LAST_SESSION_KEY,
  type StorageLike,
} from '../../src/link/hub';
import type { LifecycleEnv } from '../../src/link/lifecycle';
import type { WebSocketLike } from '../../src/link/socket';
import { clearAllTopics, sessionSig } from '../../src/link/topics';
import type { SessionInfo } from '../../src/link/types';

class MemoryStorage implements StorageLike {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

class FakeSocket implements WebSocketLike {
  readyState = 0;
  binaryType: BinaryType = 'arraybuffer';
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  sent: string[] = [];
  send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
    this.sent.push(String(data));
  }
  close(): void {
    this.readyState = 3;
  }
  triggerOpen(): void {
    this.readyState = 1;
    this.onopen?.({} as Event);
  }
  triggerText(obj: unknown): void {
    this.onmessage?.({ data: JSON.stringify(obj) } as MessageEvent);
  }
}

function createFakeEnv(): LifecycleEnv {
  return {
    isVisible: () => true,
    addListener: () => {},
    removeListener: () => {},
    random: () => 0.5,
  };
}

describe('LinkHub offline session & forgetPending', () => {
  afterEach(() => {
    vi.useRealTimers();
    sessionSig.value = null;
    clearAllTopics();
  });

  it('uses cached session record on network error during boot and retries with backoff', async () => {
    vi.useFakeTimers();
    const storage = new MemoryStorage();
    const cached: SessionInfo = { id: 'w1', name: 'iPhone', host: 'fedora-ii' };
    storage.setItem(LAST_SESSION_KEY, JSON.stringify(cached));

    let calls = 0;
    const sockets: FakeSocket[] = [];
    const hub = createLinkHub({
      storage,
      env: createFakeEnv(),
      createSocket: () => {
        const s = new FakeSocket();
        sockets.push(s);
        return s;
      },
      getSession: async () => {
        calls += 1;
        if (calls === 1) throw new Error('network_down');
        return cached;
      },
      logout: async () => {},
    });

    await hub.boot();
    // Shows offline Home instead of Pair.
    expect(sessionSig.value).toEqual(cached);
    expect(sockets).toHaveLength(0);

    // Backoff fires after 500 ms, re-checks session, and connects socket.
    await vi.advanceTimersByTimeAsync(500);
    expect(calls).toBe(2);
    expect(sockets).toHaveLength(1);
    hub.stop();
  });

  it('clears cached session record on 401 and shows Pair when no record exists on network error', async () => {
    const storage = new MemoryStorage();
    storage.setItem(LAST_SESSION_KEY, JSON.stringify({ id: 'w1', name: 'iPhone', host: 'fedora-ii' }));

    const hub401 = createLinkHub({
      storage,
      env: createFakeEnv(),
      createSocket: () => new FakeSocket(),
      getSession: async () => null,
      logout: async () => {},
    });
    await hub401.boot();
    expect(sessionSig.value).toBeNull();
    expect(storage.getItem(LAST_SESSION_KEY)).toBeNull();
    hub401.stop();

    const hubNoRecord = createLinkHub({
      storage,
      env: createFakeEnv(),
      createSocket: () => new FakeSocket(),
      getSession: async () => {
        throw new Error('offline');
      },
      logout: async () => {},
    });
    await hubNoRecord.boot();
    expect(sessionSig.value).toBeNull();
    hubNoRecord.stop();
  });

  it('sets forgetPending when forgetting offline, logs out first on next boot, and never opens socket while pending', async () => {
    const storage = new MemoryStorage();
    const cached: SessionInfo = { id: 'w1', name: 'iPhone', host: 'fedora-ii' };
    storage.setItem(LAST_SESSION_KEY, JSON.stringify(cached));
    sessionSig.value = cached;

    let logoutShouldFail = true;
    let logoutCalls = 0;
    let sessionCalls = 0;
    const sockets: FakeSocket[] = [];

    const makeHub = () =>
      createLinkHub({
        storage,
        env: createFakeEnv(),
        createSocket: () => {
          const s = new FakeSocket();
          sockets.push(s);
          return s;
        },
        getSession: async () => {
          sessionCalls += 1;
          return cached;
        },
        logout: async () => {
          logoutCalls += 1;
          if (logoutShouldFail) throw new Error('offline');
        },
      });

    // 1. Forget while PC is unreachable.
    const hub1 = makeHub();
    const ok = await hub1.forgetPc();
    expect(ok).toBe(false);
    expect(storage.getItem(FORGET_PENDING_KEY)).toBe('1');
    expect(storage.getItem(LAST_SESSION_KEY)).toBeNull();
    expect(sessionSig.value).toBeNull();
    hub1.stop();

    // 2. Next launch while PC still unreachable: calls logout, keeps flag, never calls getSession or opens socket.
    const hub2 = makeHub();
    await hub2.boot();
    expect(logoutCalls).toBe(2);
    expect(sessionCalls).toBe(0);
    expect(sockets).toHaveLength(0);
    expect(storage.getItem(FORGET_PENDING_KEY)).toBe('1');
    expect(sessionSig.value).toBeNull();
    hub2.stop();

    // 3. Next launch when PC is reachable: logout succeeds and clears flag, still shows Pair (no auto-login).
    logoutShouldFail = false;
    const hub3 = makeHub();
    await hub3.boot();
    expect(logoutCalls).toBe(3);
    expect(sessionCalls).toBe(0);
    expect(sockets).toHaveLength(0);
    expect(storage.getItem(FORGET_PENDING_KEY)).toBeNull();
    expect(sessionSig.value).toBeNull();
    hub3.stop();

    // 4. Starting a new pairing clears forgetPending even if logout never ran.
    storage.setItem(FORGET_PENDING_KEY, '1');
    const hub4 = makeHub();
    hub4.clearForgetPending();
    expect(storage.getItem(FORGET_PENDING_KEY)).toBeNull();
    hub4.stop();
  });

  it('resolves concurrent pullClip requests in FIFO order, one clip per waiter', async () => {
    const storage = new MemoryStorage();
    const cached: SessionInfo = { id: 'w1', name: 'iPhone', host: 'fedora-ii' };
    let ws!: FakeSocket;

    const hub = createLinkHub({
      storage,
      env: createFakeEnv(),
      createSocket: () => {
        ws = new FakeSocket();
        return ws;
      },
      getSession: async () => cached,
      logout: async () => {},
    });

    await hub.boot();
    ws.triggerOpen();
    ws.triggerText({ t: 'hello', v: 1, name: 'fedora-ii', caps: ['clip', 'clipHistory'], actions: [] });

    const p1 = hub.pullClip('c1');
    const p2 = hub.pullClip('c2');

    // Acknowledge both clipPull commands.
    const cmds = ws.sent.map((s) => JSON.parse(s)).filter((m) => m.t === 'cmd' && m.a === 'clipPull');
    expect(cmds).toHaveLength(2);
    ws.triggerText({ t: 'ok', id: cmds[0].id });
    ws.triggerText({ t: 'ok', id: cmds[1].id });

    // Deliver two distinct clip responses in order.
    ws.triggerText({ t: 'clip', text: 'first-entry' });
    let secondResolved = false;
    void p2.then(() => {
      secondResolved = true;
    });
    await expect(p1).resolves.toEqual({ t: 'clip', text: 'first-entry' });
    await Promise.resolve();
    expect(secondResolved).toBe(false);

    ws.triggerText({ t: 'clip', text: 'second-entry' });
    await expect(p2).resolves.toEqual({ t: 'clip', text: 'second-entry' });
    hub.stop();
  });
});
