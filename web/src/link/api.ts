import type { PairPollState, PairRequestResult, SessionInfo } from './types';

export const SESSION_TIMEOUT_MS = 8_000;
export const START_PAIR_TIMEOUT_MS = 10_000;
export const LOGOUT_TIMEOUT_MS = 8_000;
export const POLL_PAIR_TIMEOUT_MS = 35_000;

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string) {
    super(code);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

/**
 * Combines a per-request timeout with an optional caller AbortSignal.
 * Avoids AbortSignal.any for Safari < 17.4 compatibility.
 */
function withTimeout(timeoutMs: number, external?: AbortSignal): { signal: AbortSignal; cleanup: () => void } {
  const ac = new AbortController();
  if (external?.aborted) {
    ac.abort(external.reason);
    return { signal: ac.signal, cleanup: () => {} };
  }

  const onExternalAbort = () => ac.abort(external?.reason);
  const timer = setTimeout(() => {
    ac.abort(new Error('timeout'));
  }, timeoutMs);

  external?.addEventListener('abort', onExternalAbort, { once: true });

  return {
    signal: ac.signal,
    cleanup: () => {
      clearTimeout(timer);
      external?.removeEventListener('abort', onExternalAbort);
    },
  };
}

async function parseErrorCode(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { err?: unknown };
    if (typeof body.err === 'string' && body.err.length > 0) return body.err;
  } catch {
    // Non-JSON error body.
  }
  return `http_${res.status}`;
}

export async function getSession(signal?: AbortSignal): Promise<SessionInfo | null> {
  const { signal: combined, cleanup } = withTimeout(SESSION_TIMEOUT_MS, signal);
  try {
    const res = await fetch('/web/v1/session', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: combined,
    });
    if (res.status === 401) return null;
    if (!res.ok) throw new ApiError(res.status, await parseErrorCode(res));
    return (await res.json()) as SessionInfo;
  } finally {
    cleanup();
  }
}

export async function startPair(name: string, model: string, signal?: AbortSignal): Promise<PairRequestResult> {
  const { signal: combined, cleanup } = withTimeout(START_PAIR_TIMEOUT_MS, signal);
  try {
    const res = await fetch('/web/v1/pair', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, model }),
      signal: combined,
    });
    if (!res.ok) throw new ApiError(res.status, await parseErrorCode(res));
    return (await res.json()) as PairRequestResult;
  } finally {
    cleanup();
  }
}

export async function pollPair(signal?: AbortSignal): Promise<PairPollState> {
  const { signal: combined, cleanup } = withTimeout(POLL_PAIR_TIMEOUT_MS, signal);
  try {
    const res = await fetch('/web/v1/pair', {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: combined,
    });
    if (!res.ok) throw new ApiError(res.status, await parseErrorCode(res));
    const body = (await res.json()) as { state?: PairPollState };
    return body.state ?? 'expired';
  } finally {
    cleanup();
  }
}

export async function logout(signal?: AbortSignal): Promise<void> {
  const { signal: combined, cleanup } = withTimeout(LOGOUT_TIMEOUT_MS, signal);
  try {
    const res = await fetch('/web/v1/logout', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      signal: combined,
    });
    if (!res.ok && res.status !== 204 && res.status !== 401) {
      throw new ApiError(res.status, await parseErrorCode(res));
    }
  } finally {
    cleanup();
  }
}
