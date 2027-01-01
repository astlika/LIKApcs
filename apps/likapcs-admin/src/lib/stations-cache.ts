import type { StationSummary } from '@likapcs/shared';

/**
 * What applying one `station.changed` payload did to a cached stations list.
 *
 * The events arrive on every session transition, so the admin app patches the two
 * `['stations', false | true]` cache entries in place instead of invalidating the board
 * (a full refetch of every PC) each time. Insert/replace/remove all keep the rest of the
 * list untouched; when the cache cannot absorb the change (a PC this cache has never seen,
 * on the live board whose order follows the server's sort), it reports `stale` so the
 * caller falls back to a refetch.
 */
export interface StationsPatch {
  /** The next list — the same reference when nothing had to change. */
  list: StationSummary[];
  /** True when a refetch is needed: the list could not place the incoming PC. */
  stale: boolean;
}

export function patchStationsList(
  list: StationSummary[],
  station: StationSummary,
  opts: { includeArchived: boolean },
): StationsPatch {
  const index = list.findIndex((s) => s.id === station.id);

  if (station.archived) {
    // PC left the floor: the live board drops it; the archived view keeps it, updated.
    if (opts.includeArchived) {
      return index === -1
        ? { list: [...list, station], stale: false }
        : { list: list.map((s) => (s.id === station.id ? station : s)), stale: false };
    }
    return index === -1
      ? { list, stale: false }
      : { list: list.filter((s) => s.id !== station.id), stale: false };
  }

  if (index !== -1) {
    return { list: list.map((s) => (s.id === station.id ? station : s)), stale: false };
  }
  if (opts.includeArchived) {
    // The archived-inclusive list holds everything, so an unseen PC can be appended.
    return { list: [...list, station], stale: false };
  }
  // Unseen PC on the live board: inserting it anywhere would break the server's
  // sort (sort_order, number). Ask for a refetch instead of mis-ordering the board.
  return { list, stale: true };
}
