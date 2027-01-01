/**
 * One heartbeat for every countdown on screen.
 *
 * Before, each component that needed `now` ran its own `setInterval` + `setState`, so a stations
 * board with 30 PCs ticked up to 30 timers a second. This module keeps a single interval, started
 * when the first subscriber mounts and stopped when the last unmounts; subscribers share one
 * snapshot via `useSyncExternalStore`.
 */
import { useSyncExternalStore } from 'react';

const TICK_MS = 1000;

const listeners = new Set<() => void>();
let interval: ReturnType<typeof setInterval> | null = null;
let snapshot = Date.now();

function start() {
  if (interval !== null) return;
  interval = setInterval(() => {
    snapshot = Date.now();
    for (const listener of listeners) listener();
  }, TICK_MS);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  start();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && interval !== null) {
      clearInterval(interval);
      interval = null;
    }
  };
}

function getSnapshot(): number {
  return snapshot;
}

/** The current time, shared; re-renders the caller once a second. */
export function useNowShared(): number {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
