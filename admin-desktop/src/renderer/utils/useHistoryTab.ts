import { useCallback } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { SetStateAction } from 'react';

// Store tabs in the route so Back/Forward also restores a screen's selected tab.
export function useHistoryTab<T extends string>(fallback: T, tabs: readonly T[], key = 'tab') {
  const [params, setParams] = useSearchParams();
  const requested = params.get(key) as T;
  const active = tabs.includes(requested) ? requested : fallback;
  const setActive = useCallback((value: SetStateAction<T>) => {
    const nextValue = typeof value === 'function' ? value(active) : value;
    if (nextValue === active || !tabs.includes(nextValue)) return;
    setParams(previous => {
      const next = new URLSearchParams(previous);
      next.set(key, nextValue);
      return next;
    });
  }, [active, key, setParams, tabs]);
  return [active, setActive] as const;
}
