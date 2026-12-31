import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CLOSE_REPLACED,
  CLOSE_REVOKED,
  LinkSocket,
  type WebSocketLike,
} from '../../src/link/socket';
import type { ReceivedFile, SocketStatus } from '../../src/link/types';

class FakeWebSocket implements WebSocketLike {
  readyState = 0;
  binaryType: BinaryType = 'blob';
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  sent: string[] = [];
  closedWith: { code?: number; reason?: string } | null = null;

  send(data: string | ArrayBufferLike | Blob | ArrayBufferView): void {
    this.sent.push(String(data));
  }

  close(code?: number, reason?: string): void {
    this.readyState = 3;
    this.closedWith = { code, reason };
  }

  triggerOpen(): void {
    this.readyState = 1;
    this.onopen?.({} as Event);
  }

  triggerText(obj: unknown): void {
    this.onmessage?.({ data: JSON.stringify(obj) } as MessageEvent);
  }

  triggerBinary(bytes: Uint8Array): void {
    this.onmessage?.({ data: bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) } as MessageEvent);
  }

  triggerClose(code = 1006, reason = ''): void {
    this.readyState = 3;
    this.onclose?.({ code, reason } as CloseEvent);
  }
}

describe('LinkSocket', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('never opens two concurrent sockets', () => {
    const created: FakeWebSocket[] = [];
    const sock = new LinkSocket({
      createSocket: () => {
        const ws = new FakeWebSocket();
        created.push(ws);
        return ws;
      },
    });

    expect(sock.connect()).toBe(true);
    expect(sock.connect()).toBe(false);
    expect(created).toHaveLength(1);

    created[0]!.triggerOpen();
    expect(sock.connect()).toBe(false);
    expect(created).toHaveLength(1);
  });

  it('never queues commands while offline', async () => {
    const created: FakeWebSocket[] = [];
    const sock = new LinkSocket({
      createSocket: () => {
        const ws = new FakeWebSocket();
        created.push(ws);
        return ws;
      },
    });

    expect(sock.sendCmd('workspace', 2)).toBe(false);
    await expect(sock.runCmd('lock')).rejects.toBe('offline');

    sock.connect();
    created[0]!.triggerOpen();
    expect(created[0]!.sent).toHaveLength(0);
  });

  it('resolves ok and rejects err by request id', async () => {
    let ws!: FakeWebSocket;
    const sock = new LinkSocket({
      createSocket: () => {
        ws = new FakeWebSocket();
        return ws;
      },
    });

    sock.connect();
    ws.triggerOpen();

    const p1 = sock.runCmd('workspace', 3);
    const p2 = sock.runCmd('unlock', 'bad');

    const m1 = JSON.parse(ws.sent[0]!);
    const m2 = JSON.parse(ws.sent[1]!);
    expect(m1.id).not.toBe(m2.id);

    ws.triggerText({ t: 'err', id: m2.id, code: 'wrong_password' });
    ws.triggerText({ t: 'ok', id: m1.id });

    await expect(p1).resolves.toBeUndefined();
    await expect(p2).rejects.toBe('wrong_password');
  });

  it('times out pending commands after 8 s', async () => {
    vi.useFakeTimers();
    let ws!: FakeWebSocket;
    const sock = new LinkSocket({
      timeoutMs: 8_000,
      createSocket: () => {
        ws = new FakeWebSocket();
        return ws;
      },
    });

    sock.connect();
    ws.triggerOpen();

    const req = sock.runCmd('lock');
    vi.advanceTimersByTime(8_000);
    await expect(req).rejects.toBe('timeout');
  });

  it('assembles binary frames into a Blob after a file header', async () => {
    let ws!: FakeWebSocket;
    const files: ReceivedFile[] = [];
    const sock = new LinkSocket({
      createSocket: () => {
        ws = new FakeWebSocket();
        return ws;
      },
      onFile: (f) => files.push(f),
    });

    sock.connect();
    ws.triggerOpen();

    ws.triggerText({ t: 'file', id: 1, name: 'cover.png', size: 6, purpose: 'pcMediaArt' });
    ws.triggerBinary(new Uint8Array([1, 2, 3]));
    expect(files).toHaveLength(0);
    ws.triggerBinary(new Uint8Array([4, 5, 6]));

    expect(files).toHaveLength(1);
    expect(files[0]!.header.purpose).toBe('pcMediaArt');
    const bytes = new Uint8Array(await files[0]!.blob.arrayBuffer());
    expect(Array.from(bytes)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('handles close codes 4001 (replaced) and 4003 (revoked)', () => {
    const statuses: [SocketStatus, string | undefined][] = [];
    let replaced = 0;
    let revoked = 0;
    const sockets: FakeWebSocket[] = [];

    const sock = new LinkSocket({
      createSocket: () => {
        const ws = new FakeWebSocket();
        sockets.push(ws);
        return ws;
      },
      onStatus: (s, r) => statuses.push([s, r]),
      onReplaced: () => {
        replaced += 1;
      },
      onRevoked: () => {
        revoked += 1;
      },
    });

    sock.connect();
    sockets[0]!.triggerOpen();
    sockets[0]!.triggerClose(CLOSE_REPLACED, 'replaced');
    expect(replaced).toBe(1);
    expect(sock.getStatus()).toBe('offline');

    sock.connect();
    sockets[1]!.triggerOpen();
    sockets[1]!.triggerClose(CLOSE_REVOKED, 'revoked');
    expect(revoked).toBe(1);
    expect(sock.getStatus()).toBe('locked-out');
    expect(statuses.at(-1)).toEqual(['locked-out', 'revoked']);
  });

  it('closes if hello does not arrive within 10 s after connect', () => {
    vi.useFakeTimers();
    let ws!: FakeWebSocket;
    const statuses: [SocketStatus, string | undefined][] = [];

    const sock = new LinkSocket({
      createSocket: () => {
        ws = new FakeWebSocket();
        return ws;
      },
      onStatus: (s, r) => statuses.push([s, r]),
    });

    sock.connect();
    ws.triggerOpen();
    vi.advanceTimersByTime(9_999);
    expect(sock.getStatus()).toBe('online');

    vi.advanceTimersByTime(1);
    expect(sock.getStatus()).toBe('offline');
    expect(statuses.at(-1)).toEqual(['offline', 'connect_timeout']);
    expect(ws.closedWith?.reason).toBe('connect_timeout');
  });

  it('pings every 25 s only while visible and closes after 60 s with no incoming traffic', () => {
    vi.useFakeTimers();
    let ws!: FakeWebSocket;
    let visible = true;
    const statuses: [SocketStatus, string | undefined][] = [];

    const sock = new LinkSocket({
      isVisible: () => visible,
      createSocket: () => {
        ws = new FakeWebSocket();
        return ws;
      },
      onStatus: (s, r) => statuses.push([s, r]),
    });

    sock.connect();
    ws.triggerOpen();
    ws.triggerText({ t: 'hello', v: 1, name: 'pc', caps: [], actions: [] });

    // Ping sent at 25 s while visible.
    vi.advanceTimersByTime(25_000);
    expect(ws.sent).toHaveLength(1);
    const ping1 = JSON.parse(ws.sent[0]!);
    expect(ping1.t).toBe('ping');
    expect(typeof ping1.id).toBe('number');

    // Pong resets the 60 s idle timer.
    ws.triggerText({ t: 'pong', id: ping1.id });
    vi.advanceTimersByTime(50_000);
    expect(sock.getStatus()).toBe('online');

    // Hidden: no more pings sent, and 10 s more (60 s since pong) triggers idle_timeout.
    visible = false;
    const sentBefore = ws.sent.length;
    vi.advanceTimersByTime(10_000);
    expect(ws.sent.length).toBe(sentBefore);
    expect(sock.getStatus()).toBe('offline');
    expect(statuses.at(-1)).toEqual(['offline', 'idle_timeout']);
  });

  it('supports per-command timeout override (e.g. 12 s for unlock)', async () => {
    vi.useFakeTimers();
    let ws!: FakeWebSocket;
    const sock = new LinkSocket({
      timeoutMs: 8_000,
      createSocket: () => {
        ws = new FakeWebSocket();
        return ws;
      },
    });

    sock.connect();
    ws.triggerOpen();
    ws.triggerText({ t: 'hello', v: 1, name: 'pc', caps: [], actions: [] });

    const req = sock.runCmd('unlock', 'secret', 12_000);
    vi.advanceTimersByTime(11_999);
    // Still pending past the default 8 s timeout.
    let settled = false;
    void req.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    await Promise.resolve();
    expect(settled).toBe(false);

    vi.advanceTimersByTime(1);
    await expect(req).rejects.toBe('timeout');
  });

  it('restarts outbound file timeout on progress (touch) and times out only after 120 s idle', async () => {
    vi.useFakeTimers();
    let ws!: FakeWebSocket;
    const sock = new LinkSocket({
      createSocket: () => {
        ws = new FakeWebSocket();
        return ws;
      },
    });

    sock.connect();
    ws.triggerOpen();
    ws.triggerText({ t: 'hello', v: 1, name: 'pc', caps: [], actions: [] });

    const started = sock.startOutboundFile({ name: 'big.bin', size: 1024, purpose: 'share' }, 120_000);
    expect(started.ok).toBe(true);

    let rejected = false;
    void started.waitResult.catch(() => {
      rejected = true;
    });

    // Advance 80 s, touch (progress), advance another 80 s (total 160 s > 120 s): still alive.
    // The PC keeps answering pings, or the socket's own idle timeout would end it first.
    const alive = (ms: number) => {
      for (let left = ms; left > 0; left -= 20_000) {
        vi.advanceTimersByTime(20_000);
        ws.triggerText({ t: 'pong' });
      }
    };
    alive(80_000);
    started.touch();
    alive(80_000);
    await Promise.resolve();
    expect(rejected).toBe(false);

    // 40 s more without progress reaches 120 s idle and times out.
    alive(40_000);
    await expect(started.waitResult).rejects.toBe('timeout');
  });

  it('abortOutboundFile sends an empty file header and silently ignores its bad_arg err reply', () => {
    let ws!: FakeWebSocket;
    const receivedMsgs: unknown[] = [];
    const sock = new LinkSocket({
      createSocket: () => {
        ws = new FakeWebSocket();
        return ws;
      },
      onMessage: (m) => receivedMsgs.push(m),
    });

    sock.connect();
    ws.triggerOpen();
    ws.triggerText({ t: 'hello', v: 1, name: 'pc', caps: [], actions: [] });
    receivedMsgs.length = 0;

    expect(sock.abortOutboundFile()).toBe(true);
    expect(ws.sent).toHaveLength(1);
    const sent = JSON.parse(ws.sent[0]!);
    expect(sent).toMatchObject({ t: 'file', name: '', size: 0, purpose: 'share' });
    expect(typeof sent.id).toBe('number');

    ws.triggerText({ t: 'err', id: sent.id, code: 'bad_arg' });
    expect(receivedMsgs).toHaveLength(0);
  });
});
