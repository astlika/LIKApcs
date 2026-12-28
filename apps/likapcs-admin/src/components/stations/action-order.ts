import type { StationAction, StationActionId } from './useStationActions';

/** Keep the cashier's daily actions visible before less frequent controls. */
const PRIORITY: readonly StationActionId[] = ['start', 'end', 'extend', 'pay', 'add-items'];
export function orderQuickActions(actions: StationAction[]): StationAction[] {
  return actions
    .map((action, index) => ({ action, index }))
    .sort((a, b) => {
      const rank = (id: StationActionId) => {
        const position = PRIORITY.indexOf(id);
        return position < 0 ? PRIORITY.length : position;
      };
      return rank(a.action.id) - rank(b.action.id) || a.index - b.index;
    })
    .map(({ action }) => action);
}
