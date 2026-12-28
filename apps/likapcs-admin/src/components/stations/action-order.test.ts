import { describe, expect, it } from 'vitest';
import { orderQuickActions } from './action-order';
import type { StationAction, StationActionId } from './useStationActions';
const action = (id: StationActionId) => ({ id }) as StationAction;
describe('quick station actions', () => {
  it('puts day-to-day actions first without losing or reordering the others', () => {
    const input = ['pause', 'offer', 'pay', 'add-items', 'end', 'extend'] as const;
    expect(orderQuickActions(input.map(action)).map((a) => a.id)).toEqual([
      'end',
      'extend',
      'pay',
      'add-items',
      'pause',
      'offer',
    ]);
    expect(input[0]).toBe('pause');
  });
});
