import { afterEach, describe, expect, it, vi } from 'vitest';
import { pollUntilPaired, type PairPollEnv } from '../../src/link/pairPoll';
import type { PairPollState } from '../../src/link/types';

function createFakeVis(initial = true) {
  let visible = initial;
  const listeners = new Set<() => void>();
  const env: PairPollEnv = {
    isVisible: () => visible,
    addVisibilityListener: (fn) => listeners.add(fn),
    removeVisibilityListener: (fn) => listeners.delete(fn),
  };
  return {
    env,
    setVisible(v: boolean) {
      visible = v;
      for (const fn of listeners) fn();
    },
  };
}

describe('pollUntilPaired', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('pauses when hidden (aborting in-flight poll) and polls again immediately on visible', async () => {
    vi.useFakeTimers();
    const vis = createFakeVis(true);
    const ac = new AbortController();
    let calls = 0;

    const promise = pollUntilPaired({
      signal: ac.signal,
      env: vis.env,
      poll: (sig) => {
        calls += 1;
        if (calls === 1) {
          return new Promise<PairPollState>((_resolve, reject) => {
            sig.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
          });
        }
        return Promise.resolve('approved');
      },
    });

    // First poll is in-flight.
    expect(calls).toBe(1);

    // Screen turns off -> aborts poll and pauses without starting another.
    vis.setVisible(false);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(calls).toBe(1);

    // Screen turns back on -> polls again immediately and resolves approved.
    vis.setVisible(true);
    const res = await promise;
    expect(res).toEqual({ status: 'approved' });
    expect(calls).toBe(2);
  });

  it('retries network errors with 1 s to 5 s backoff and succeeds when PC answers approved', async () => {
    vi.useFakeTimers();
    const vis = createFakeVis(true);
    const ac = new AbortController();
    const callTimes: number[] = [];
    let now = 0;
    const advance = async (ms: number) => {
      now += ms;
      await vi.advanceTimersByTimeAsync(ms);
    };

    const promise = pollUntilPaired({
      signal: ac.signal,
      env: vis.env,
      now: () => now,
      poll: async () => {
        callTimes.push(now);
        if (callTimes.length <= 4) throw new Error('network_error');
        return 'approved';
      },
    });

    // Initial call at t = 0.
    await Promise.resolve();
    expect(callTimes).toEqual([0]);

    // Backoff: 1 s, 2 s, 4 s, 5 s (clamped).
    await advance(1_000);
    expect(callTimes).toEqual([0, 1_000]);

    await advance(2_000);
    expect(callTimes).toEqual([0, 1_000, 3_000]);

    await advance(4_000);
    expect(callTimes).toEqual([0, 1_000, 3_000, 7_000]);

    await advance(5_000);
    const res = await promise;
    expect(res).toEqual({ status: 'approved' });
    expect(callTimes).toEqual([0, 1_000, 3_000, 7_000, 12_000]);
  });

  it('stops on refused, cancel, and 150 s deadline', async () => {
    vi.useFakeTimers();
    const vis = createFakeVis(true);

    // Refused
    const ac1 = new AbortController();
    const r1 = await pollUntilPaired({
      signal: ac1.signal,
      env: vis.env,
      poll: async () => 'refused',
    });
    expect(r1).toEqual({ status: 'refused' });

    // Cancelled
    const ac2 = new AbortController();
    const p2 = pollUntilPaired({
      signal: ac2.signal,
      env: vis.env,
      poll: (sig) =>
        new Promise((_res, rej) => {
          sig.addEventListener('abort', () => rej(new Error('aborted')), { once: true });
        }),
    });
    ac2.abort();
    expect(await p2).toEqual({ status: 'cancelled' });

    // 150 s deadline expires even across repeated errors
    let now = 0;
    const ac3 = new AbortController();
    const p3 = pollUntilPaired({
      signal: ac3.signal,
      env: vis.env,
      now: () => now,
      poll: async () => {
        throw new Error('offline');
      },
    });
    for (let i = 0; i < 40; i += 1) {
      now += 5_000;
      await vi.advanceTimersByTimeAsync(5_000);
    }
    expect(await p3).toEqual({ status: 'expired' });
  });
});
