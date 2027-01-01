import { describe, expect, it } from 'vitest';
import type { StationSummary } from '@likapcs/shared';
import { patchStationsList } from './stations-cache';

const station = (id: string, archived: boolean, name = id): StationSummary =>
  ({ id, archived: archived ? ({} as StationSummary['archived']) : null, name }) as StationSummary;

const list = (...entries: StationSummary[]): StationSummary[] => [...entries];

describe('patchStationsList', () => {
  it('replaces an existing PC in place', () => {
    const before = list(station('a', false), station('b', false), station('c', false));
    const next = patchStationsList(before, station('b', false, 'PC-B2'), {
      includeArchived: false,
    });
    expect(next.stale).toBe(false);
    expect(next.list.map((s) => s.name)).toEqual(['a', 'PC-B2', 'c']);
  });

  it('drops a freshly archived PC from the live board', () => {
    const before = list(station('a', false), station('b', false));
    const next = patchStationsList(before, station('b', true), { includeArchived: false });
    expect(next.stale).toBe(false);
    expect(next.list.map((s) => s.id)).toEqual(['a']);
  });

  it('keeps and updates a freshly archived PC in the archived-inclusive list', () => {
    const before = list(station('a', true, 'old-a'));
    const next = patchStationsList(before, station('a', true, 'A-updated'), {
      includeArchived: true,
    });
    expect(next.stale).toBe(false);
    expect(next.list[0]?.name).toBe('A-updated');
  });

  it('flags an unseen PC on the live board as stale instead of mis-inserting it', () => {
    const before = list(station('a', false));
    const next = patchStationsList(before, station('new-pc', false), { includeArchived: false });
    expect(next).toEqual({ list: before, stale: true });
  });

  it('appends an unseen PC to the archived-inclusive list', () => {
    const before = list(station('a', true));
    const next = patchStationsList(before, station('b', false), { includeArchived: true });
    expect(next.stale).toBe(false);
    expect(next.list.map((s) => s.id)).toEqual(['a', 'b']);
  });

  it('appends a freshly archived unseen PC to the archived-inclusive list', () => {
    const before = list(station('a', false));
    const next = patchStationsList(before, station('b', true), { includeArchived: true });
    expect(next.stale).toBe(false);
    expect(next.list.map((s) => s.id)).toEqual(['a', 'b']);
  });

  it('leaves the live board alone when the archived PC was already absent', () => {
    const before = list(station('a', false));
    const next = patchStationsList(before, station('b', true), { includeArchived: false });
    expect(next).toEqual({ list: before, stale: false });
  });
});
