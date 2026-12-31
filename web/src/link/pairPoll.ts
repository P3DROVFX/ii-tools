import type { PairPollState } from './types';

export const PAIR_DEADLINE_MS = 150_000;
export const PAIR_MIN_BACKOFF_MS = 1_000;
export const PAIR_MAX_BACKOFF_MS = 5_000;

export type PairLoopResult =
  | { status: 'approved' }
  | { status: 'refused' }
  | { status: 'expired' }
  | { status: 'cancelled' };

export interface PairPollEnv {
  isVisible: () => boolean;
  addVisibilityListener: (fn: () => void) => void;
  removeVisibilityListener: (fn: () => void) => void;
}

export interface PollPairOptions {
  poll: (signal: AbortSignal) => Promise<PairPollState>;
  signal: AbortSignal;
  deadlineMs?: number;
  minBackoffMs?: number;
  maxBackoffMs?: number;
  now?: () => number;
  env?: PairPollEnv;
}

const defaultEnv: PairPollEnv = {
  isVisible: () => (typeof document === 'undefined' ? true : document.visibilityState === 'visible'),
  addVisibilityListener: (fn) => {
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', fn);
  },
  removeVisibilityListener: (fn) => {
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', fn);
  },
};

function waitUntilVisible(signal: AbortSignal, env: PairPollEnv, maxWaitMs: number): Promise<void> {
  if (signal.aborted || env.isVisible() || maxWaitMs <= 0) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      env.removeVisibilityListener(onVis);
      resolve();
    };
    const onVis = () => {
      if (env.isVisible()) done();
    };
    const timer = setTimeout(done, maxWaitMs);
    signal.addEventListener('abort', done, { once: true });
    env.addVisibilityListener(onVis);
  });
}

function waitBackoff(ms: number, signal: AbortSignal, env: PairPollEnv): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise<void>((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', done);
      env.removeVisibilityListener(onVis);
      resolve();
    };
    // Wake up early if hidden so the loop pauses cleanly until visible again.
    const onVis = () => {
      if (!env.isVisible()) done();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
    env.addVisibilityListener(onVis);
  });
}

/**
 * Long-polls for pairing approval while surviving screen-off and transient network errors:
 * - pauses while hidden and polls immediately on returning to foreground;
 * - retries network errors with 1 s to 5 s backoff;
 * - stops only on approved, refused, expired, cancel, or 150 s after issue.
 */
export async function pollUntilPaired(opts: PollPairOptions): Promise<PairLoopResult> {
  const now = opts.now ?? (() => Date.now());
  const env = opts.env ?? defaultEnv;
  const deadline = now() + (opts.deadlineMs ?? PAIR_DEADLINE_MS);
  const minBackoff = opts.minBackoffMs ?? PAIR_MIN_BACKOFF_MS;
  const maxBackoff = opts.maxBackoffMs ?? PAIR_MAX_BACKOFF_MS;

  let backoff = minBackoff;

  while (!opts.signal.aborted) {
    const remaining = deadline - now();
    if (remaining <= 0) return { status: 'expired' };

    if (!env.isVisible()) {
      await waitUntilVisible(opts.signal, env, remaining);
      if (opts.signal.aborted) return { status: 'cancelled' };
      if (now() >= deadline) return { status: 'expired' };
      backoff = minBackoff;
      continue;
    }

    const attemptAc = new AbortController();
    const abortAttempt = () => attemptAc.abort();
    const onVis = () => {
      if (!env.isVisible()) attemptAc.abort();
    };
    const deadlineTimer = setTimeout(abortAttempt, remaining);
    opts.signal.addEventListener('abort', abortAttempt, { once: true });
    env.addVisibilityListener(onVis);

    try {
      const state = await opts.poll(attemptAc.signal);
      if (state === 'approved' || state === 'refused' || state === 'expired') {
        return { status: state };
      }
      backoff = minBackoff;
    } catch {
      if (opts.signal.aborted) return { status: 'cancelled' };
      if (now() >= deadline) return { status: 'expired' };
      if (!env.isVisible()) {
        // Screen turned off mid-poll: pause and poll immediately when visible again.
        continue;
      }
      const waitMs = Math.min(backoff, Math.max(0, deadline - now()));
      await waitBackoff(waitMs, opts.signal, env);
      backoff = Math.min(maxBackoff, backoff * 2);
    } finally {
      clearTimeout(deadlineTimer);
      opts.signal.removeEventListener('abort', abortAttempt);
      env.removeVisibilityListener(onVis);
    }
  }

  return { status: 'cancelled' };
}
