/**
 * 0.44.2 — a `useState` whose value survives a reload of the app. The value is seeded from
 * localStorage on mount and written back on every change.
 *
 * The Admin runs on the main PC as the till terminal, so per-installation storage is the natural
 * home for its view preferences (the layout aside, which also syncs to the account — see
 * useBoardView). Navigating between pages remounts them, which used to drop every plain
 * `useState` preference.
 */
import { useCallback, useState } from 'react';
import { storage, type Key } from './storage';

export function usePersistentState<T>(
  key: Key,
  initial: T,
  parse: (raw: string) => T,
  serialize: (value: T) => string,
): [T, (next: T | ((prev: T) => T)) => void] {
  const [value, setValue] = useState<T>(() => {
    const raw = storage.get(key);
    if (raw === null || raw === '') return initial;
    try {
      return parse(raw);
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (next: T | ((prev: T) => T)) => {
      setValue((prev) => {
        const resolved = typeof next === 'function' ? (next as (p: T) => T)(prev) : next;
        storage.set(key, serialize(resolved));
        return resolved;
      });
    },
    [key, serialize],
  );
  return [value, set];
}
