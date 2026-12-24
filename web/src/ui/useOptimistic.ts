import { useCallback, useEffect, useRef, useState } from 'preact/hooks';

/**
 * Holds an optimistic local override until the server value changes or `timeoutMs` elapses.
 */
export function useOptimistic<T>(serverValue: T, timeoutMs = 3_000) {
  const [pending, setPending] = useState<T | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clear = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setPending(null);
  }, []);

  useEffect(() => {
    clear();
  }, [serverValue, clear]);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    };
  }, []);

  const set = useCallback(
    (next: T) => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      setPending(next);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        setPending(null);
      }, timeoutMs);
    },
    [timeoutMs],
  );

  return {
    value: pending !== null ? pending : serverValue,
    pending,
    set,
    clear,
  };
}
