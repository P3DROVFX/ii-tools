import { afterEach, describe, expect, it, vi } from 'vitest';
import { LinkLifecycle, type LifecycleEnv } from '../../src/link/lifecycle';
import { LinkSocket, type WebSocketLike } from '../../src/link/socket';
import type { SessionInfo } from '../../src/link/types';

class MockSocket implements WebSocketLike {
  readyState = 0;
  binaryType: BinaryType = 'arraybuffer';
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  closed = false;

  send(): void {}
  close(): void {
    this.closed = true;
    this.readyState = 3;
  }
  open(): void {
    this.readyState = 1;
    this.onopen?.({} as Event);
  }
  drop(): void {
    this.readyState = 3;
    this.onclose?.({ code: 1006, reason: 'dropped' } as CloseEvent);
  }
  replace(): void {
    this.readyState = 3;
    this.onclose?.({ code: 4001, reason: 'replaced' } as CloseEvent);
  }
}

function createFakeEnv(initialVisible = true) {
  let visible = initialVisible;
  const listeners = new Map<string, Set<() => void>>();

  const env: LifecycleEnv = {
    isVisible: () => visible,
    addListener: (target, event, fn) => {
      const key = `${target}:${event}`;
      if (!listeners.has(key)) listeners.set(key, new Set());
      listeners.get(key)!.add(fn);
    },
    removeListener: (target, event, fn) => {
      listeners.get(`${target}:${event}`)?.delete(fn);
    },
    random: () => 0.5, // Deterministic jitter multiplier = 1.0
  };

  return {
    env,
    setVisible(v: boolean) {
      visible = v;
      for (const fn of listeners.get('document:visibilitychange') ?? []) fn();
    },
    emit(target: 'document' | 'window', event: string) {
      for (const fn of listeners.get(`${target}:${event}`) ?? []) fn();
    },
  };
}

describe('LinkLifecycle', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('connects only while visible, releases inputs and closes on hidden, and revalidates session on visible', async () => {
    const fake = createFakeEnv(false);
    const sockets: MockSocket[] = [];
    let releases = 0;
    let sessionChecks = 0;
    const validSession: SessionInfo = { id: 's1', name: 'iPhone', host: 'pc' };

    let lifecycle!: LinkLifecycle;
    const linkSocket = new LinkSocket({
      createSocket: () => {
        const s = new MockSocket();
        sockets.push(s);
        return s;
      },
      onStatus: (status, reason) => lifecycle.handleSocketStatus(status, reason),
    });

    lifecycle = new LinkLifecycle({
      socket: linkSocket,
      checkSession: async () => {
        sessionChecks += 1;
        return validSession;
      },
      onSession: () => {},
      onReleaseInputs: () => {
        releases += 1;
      },
      env: fake.env,
    });

    lifecycle.start();
    lifecycle.activate();
    // Hidden initially: must not open a socket yet.
    expect(sockets).toHaveLength(0);

    // Becoming visible checks session and opens one socket.
    fake.setVisible(true);
    await Promise.resolve();
    expect(sessionChecks).toBe(1);
    expect(sockets).toHaveLength(1);
    sockets[0]!.open();

    // Duplicate pageshow while already online must not open a second socket.
    fake.emit('window', 'pageshow');
    await Promise.resolve();
    expect(sockets).toHaveLength(1);

    // Hiding releases inputs and closes the socket.
    fake.setVisible(false);
    expect(releases).toBe(1);
    expect(sockets[0]!.closed).toBe(true);

    // Returning via pageshow checks session and reconnects cleanly.
    fake.setVisible(true);
    await Promise.resolve();
    expect(sessionChecks).toBe(2);
    expect(sockets).toHaveLength(2);
    lifecycle.stop();
  });

  it('backs off from 500 ms up to 15 s only while visible', async () => {
    vi.useFakeTimers();
    const fake = createFakeEnv(true);
    const sockets: MockSocket[] = [];
    const validSession: SessionInfo = { id: 's1', name: 'iPhone', host: 'pc' };

    let lifecycle!: LinkLifecycle;
    const linkSocket = new LinkSocket({
      createSocket: () => {
        const s = new MockSocket();
        sockets.push(s);
        return s;
      },
      onStatus: (status, reason) => lifecycle.handleSocketStatus(status, reason),
    });

    lifecycle = new LinkLifecycle({
      socket: linkSocket,
      checkSession: async () => validSession,
      onSession: () => {},
      env: fake.env,
    });

    lifecycle.start();
    lifecycle.activate();
    expect(sockets).toHaveLength(1);

    // Drop triggers 500 ms backoff.
    sockets[0]!.drop();
    await vi.advanceTimersByTimeAsync(499);
    expect(sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(2);

    // Second drop triggers 1000 ms backoff.
    sockets[1]!.drop();
    await vi.advanceTimersByTimeAsync(999);
    expect(sockets).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets).toHaveLength(3);

    // Hiding cancels backoff completely.
    sockets[2]!.drop();
    fake.setVisible(false);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(sockets).toHaveLength(3);

    lifecycle.stop();
  });

  it('keeps replaced state while visible, then clears it and reconnects after returning from hidden', async () => {
    vi.useFakeTimers();
    const fake = createFakeEnv(true);
    const sockets: MockSocket[] = [];
    const reasons: (string | undefined)[] = [];
    const validSession: SessionInfo = { id: 's1', name: 'iPhone', host: 'pc' };

    let lifecycle!: LinkLifecycle;
    const linkSocket = new LinkSocket({
      createSocket: () => {
        const s = new MockSocket();
        sockets.push(s);
        return s;
      },
      onStatus: (status, reason) => {
        reasons.push(reason);
        lifecycle.handleSocketStatus(status, reason);
      },
    });

    lifecycle = new LinkLifecycle({
      socket: linkSocket,
      checkSession: async () => validSession,
      onSession: () => {},
      env: fake.env,
    });

    lifecycle.start();
    lifecycle.activate();
    expect(sockets).toHaveLength(1);
    sockets[0]!.open();

    // Newer tab replaces this connection (4001): stay offline with 'replaced' while visible.
    sockets[0]!.replace();
    expect(reasons.at(-1)).toBe('replaced');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(sockets).toHaveLength(1);

    // Going hidden must not overwrite the replaced reason, and returning to foreground reconnects.
    fake.setVisible(false);
    expect(reasons.at(-1)).toBe('replaced');

    fake.setVisible(true);
    await Promise.resolve();
    expect(sockets).toHaveLength(2);
    lifecycle.stop();
  });
});
