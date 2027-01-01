/**
 * The stations floor (0.33.0). Four views of the same PCs: Grid (a card per PC: code, state, the
 * timer in large figures, the bill line and the badges), List, Compact and Detailed (see
 * StationViews). Selection is the same everywhere: click, Ctrl+click (add/remove), Shift+click
 * (range), a checkbox per PC, a checkbox for the whole group, and a click on a zone title selects
 * the zone. Double-click or Enter runs the primary action, right-click opens the action menu.
 * Rubber-band selection lives in the page (it needs the scrolling canvas).
 */
import { memo, useMemo, useRef, useState, type DragEvent } from 'react';
import { Banknote, Bell, Hourglass, Play, Plus } from 'lucide-react';
import type { StationSummary } from '@likapcs/shared';
import { useFormat } from '../../lib/format';
import { useI18n } from '../../i18n';
import { useNow } from '../sessions/SessionPanel';
import { mapOrder } from '../../lib/map-selection';
import {
  describeStation,
  pcNameShown,
  shortLineParts,
  type BoardView,
} from '../../lib/station-board';
import {
  BadgePills,
  StateTag,
  modifiersOf,
  usePcEvents,
  type SelectModifiers,
  type TileHandlers,
} from './StationBits';
import { PcCheck, StationCompact, StationDetailed, StationList, timerText } from './StationViews';

export { modifiersOf, type SelectModifiers } from './StationBits';

export interface PcItemProps {
  station: StationSummary;
  fetchedAt: number;
  selected: boolean;
  handlers: TileHandlers;
}

/** Below this icon size the grid card becomes one line (the slider can make the PCs very small). */
const LINE_BELOW = 88;

export type QuickAction = 'start' | 'extend' | 'pay';

/** Drag & drop state of one tile (managing it here keeps StationTile free of page state). */
export interface TileDrag {
  /** PC being dragged (null: nothing is being dragged). */
  fromId: string | null;
  /** PC currently hovered as a drop target (null: none). */
  overId: string | null;
  transferFrom: string | null;
  onStart: (id: string) => void;
  onEnd: () => void;
  onOver: (id: string) => void;
  onLeave: (id: string) => void;
  onDrop: (id: string) => void;
}

/** The grid card: the PC code and name, the state, the timer in large figures, the bill line and badges. */
export const StationTile = memo(function StationTile({
  station,
  fetchedAt,
  selected,
  size,
  handlers,
  quick,
  drag,
}: PcItemProps & {
  size: number;
  quick?: (stationId: string, action: QuickAction) => void;
  drag?: TileDrag;
}) {
  const { t } = useI18n();
  const fmt = useFormat();
  const now = useNow();
  const view = describeStation(station, fetchedAt, now);
  const events = usePcEvents(handlers);
  const stateLabel = t(`board.state.${view.state}`);
  const width = Math.round(Math.min(240, Math.max(150, size * 1.6)));

  if (size < LINE_BELOW) {
    const text = view.timerSeconds !== null ? timerText(view) : stateLabel;
    return (
      <div
        className="pcg pcg--line"
        data-pc
        data-id={station.id}
        data-state={view.state}
        data-selected={selected || undefined}
        aria-selected={selected}
        aria-label={`${station.code} — ${stateLabel}`}
        {...events}
      >
        <span className="pcg__pip" data-status={view.state} aria-hidden />
        <span className="pcg__code">{station.code}</span>
        <span className="pcg__line-text num">{text}</span>
      </div>
    );
  }

  const line = shortLineParts(
    view,
    { state: stateLabel, awaiting: t('board.state.awaiting') },
    fmt.money,
  );
  // The state tag already says Offline / Free: the timer and the line only repeat it, so they show
  // only when there is a time or a bill to show.
  const hasTime = view.timerSeconds !== null;
  const timer = hasTime ? timerText(view) : null;
  const lineText = line.join(' • ');
  const hasFoot = view.badges.length > 0 || !!station.pendingRequest || view.dueCents > 0;
  const live = !!station.activeSession;
  const anyTransfer = !!drag && (!!drag.fromId || !!drag.transferFrom);
  const droppable =
    !!drag &&
    anyTransfer &&
    !station.archived &&
    station.isEnabled &&
    !!station.device?.online &&
    !live &&
    drag.fromId !== station.id &&
    drag.transferFrom !== station.id;
  const dragProps: Record<string, unknown> = drag
    ? {
        draggable: live && !station.archived,
        onDragStart: (e: DragEvent<HTMLDivElement>) => {
          if (!live) return;
          e.dataTransfer.setData('text/plain', station.id);
          e.dataTransfer.effectAllowed = 'move';
          drag.onStart(station.id);
        },
        onDragEnd: () => drag.onEnd(),
        onDragOver: (e: DragEvent<HTMLDivElement>) => {
          if (!droppable) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          drag.onOver(station.id);
        },
        onDragLeave: () => drag.onLeave(station.id),
        onDrop: (e: DragEvent<HTMLDivElement>) => {
          e.preventDefault();
          if (droppable) drag.onDrop(station.id);
        },
      }
    : {};
  const quickStart =
    quick &&
    !live &&
    !station.archived &&
    station.isEnabled &&
    station.status !== 'offline' &&
    station.status !== 'maintenance';
  const quickExtend = quick && live;
  const quickPay = quick && live && view.dueCents > 0;

  return (
    <div
      className="pcg"
      data-pc
      data-id={station.id}
      data-state={view.state}
      data-selected={selected || undefined}
      data-archived={station.archived ? 'true' : undefined}
      data-drag-source={drag?.fromId === station.id || undefined}
      data-drop-ok={droppable || undefined}
      data-drop-over={drag?.overId === station.id || undefined}
      aria-selected={selected}
      aria-label={`${station.code} — ${stateLabel}`}
      style={{ width }}
      {...events}
      {...dragProps}
    >
      {quick && (quickStart || quickExtend || quickPay) && (
        <div className="pcg__quick" role="group" aria-label={t('map.quickActions')}>
          {quickStart && (
            <button
              type="button"
              className="pcg__quick-btn"
              data-action="start"
              title={t('map.start')}
              aria-label={t('map.start')}
              onClick={(e) => {
                e.stopPropagation();
                quick(station.id, 'start');
              }}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              <Play size={13} />
            </button>
          )}
          {quickExtend && (
            <button
              type="button"
              className="pcg__quick-btn"
              data-action="extend"
              title={t('map.addTime')}
              aria-label={t('map.addTime')}
              onClick={(e) => {
                e.stopPropagation();
                quick(station.id, 'extend');
              }}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              <Plus size={13} />
            </button>
          )}
          {quickPay && (
            <button
              type="button"
              className="pcg__quick-btn"
              data-action="pay"
              title={t('map.pay')}
              aria-label={t('map.pay')}
              onClick={(e) => {
                e.stopPropagation();
                quick(station.id, 'pay');
              }}
              onDoubleClick={(e) => e.stopPropagation()}
            >
              <Banknote size={13} />
            </button>
          )}
        </div>
      )}
      <div className="pcg__head">
        <div className="pcg__title">
          {station.group && (
            <span
              aria-hidden
              className="pcg__group-dot"
              style={{ background: station.group.color }}
              title={station.group.name}
            />
          )}
          <span className="pcg__code">{station.code}</span>
          {pcNameShown(station, view) && (
            <span className="pcg__name">{pcNameShown(station, view)}</span>
          )}
        </div>
        <PcCheck
          checked={selected}
          label={t('board.checkOne', { code: station.code })}
          handlers={handlers}
        />
      </div>
      <StateTag state={view.state} />
      {timer && (
        <div
          className="pcg__timer num"
          data-kind={view.timerSeconds !== null ? 'timer' : undefined}
        >
          {timer}
        </div>
      )}
      {lineText && lineText !== stateLabel && <div className="pcg__line">{lineText}</div>}
      {hasFoot && (
        <div className="pcg__foot">
          <BadgePills badges={view.badges} compact />
          {station.pendingRequest && (
            <span
              className="pcg__flag"
              data-testid="tile-request"
              title={station.pendingRequest.customerName}
            >
              <Bell size={11} />
              {t('requests.tile')}
            </span>
          )}
          {/* 0.36.0: everything the PC still owes — unpaid time (also while the session runs)
              and the products on its bill; it used to show only the time of an ended session. */}
          {view.dueCents > 0 && (
            <span
              className="pcg__flag"
              data-kind="awaiting"
              data-testid={view.awaitingCount > 0 ? 'tile-awaiting' : 'tile-due'}
              title={t('board.dueNow')}
            >
              <Hourglass size={11} />
              {fmt.money(view.dueCents)}
            </span>
          )}
        </div>
      )}
      {view.fraction !== null && (
        <div className="pcg__bar" aria-hidden>
          <span style={{ width: `${view.fraction * 100}%` }} />
        </div>
      )}
    </div>
  );
});

export function StationMap({
  stations,
  fetchedAt,
  selectedIds,
  size,
  groupByZone,
  view,
  onSelect,
  onSelectGroup,
  onPrimary,
  onMenu,
  onHover,
  onQuick,
  onTransfer,
  transferFrom,
}: {
  stations: StationSummary[];
  fetchedAt: number;
  selectedIds: ReadonlySet<string>;
  size: number;
  groupByZone: boolean;
  view: BoardView;
  onSelect: (id: string, mods: SelectModifiers) => void;
  /** Selects (or, with Ctrl / the group checkbox, adds or removes) a whole list of PCs. */
  onSelectGroup: (ids: string[], mods: SelectModifiers) => void;
  onPrimary: (id: string) => void;
  onMenu: (id: string, x: number, y: number) => void;
  onHover?: (id: string, rect: DOMRect | null) => void;
  /** One-click action straight from a tile (start / add time / pay). */
  onQuick?: (id: string, action: QuickAction) => void;
  /** Called when a PC with a running session is dropped on a free PC. */
  onTransfer?: (fromId: string, toId: string) => void;
  /** A transfer armed from the command palette (or a drag in progress tracks itself). */
  transferFrom?: string | null;
}) {
  const { t } = useI18n();
  const [dragFrom, setDragFrom] = useState<string | null>(null);
  const [dropOver, setDropOver] = useState<string | null>(null);
  const drag: TileDrag | undefined = useMemo(
    () =>
      onTransfer
        ? {
            fromId: dragFrom,
            overId: dropOver,
            transferFrom: transferFrom ?? null,
            onStart: (id: string) => setDragFrom(id),
            onEnd: () => {
              setDragFrom(null);
              setDropOver(null);
            },
            onOver: (id: string) => setDropOver((prev) => (prev === id ? prev : id)),
            onLeave: (id: string) => setDropOver((prev) => (prev === id ? null : prev)),
            onDrop: (id: string) => {
              const from = dragFrom;
              setDragFrom(null);
              setDropOver(null);
              if (from && from !== id) onTransfer(from, id);
            },
          }
        : undefined,
    [onTransfer, dragFrom, dropOver, transferFrom],
  );
  const groups = useMemo(() => mapOrder(stations, groupByZone), [stations, groupByZone]);
  const itemsCache = useRef(
    new Map<
      string,
      {
        group: (typeof groups)[number];
        items: {
          station: StationSummary;
          fetchedAt: number;
          selected: boolean;
          handlers: TileHandlers;
          quick: typeof onQuick;
          drag: TileDrag | undefined;
        }[];
      }
    >(),
  );
  const itemsForGroup = (key: string, g: (typeof groups)[number]) => {
    const cached = itemsCache.current.get(key);
    const first = cached?.items[0];
    // Rebuild a group's tiles only when its PCs change (new mapOrder), the selection flips, or
    // the fetch/drag/quick inputs change.
    if (
      cached &&
      cached.group === g &&
      cached.items.every((item) => selectedIds.has(item.station.id) === item.selected) &&
      (!first || (first.fetchedAt === fetchedAt && first.drag === drag && first.quick === onQuick))
    ) {
      return cached.items;
    }
    const items = g.items.map((s) => ({
      station: s,
      fetchedAt,
      selected: selectedIds.has(s.id),
      handlers: handlersFor(s.id),
      quick: onQuick,
      drag,
    }));
    itemsCache.current.set(key, { group: g, items });
    return items;
  };

  const handlersFor = useMemo(() => {
    const cache = new Map<string, TileHandlers>();
    return (id: string): TileHandlers => {
      const cached = cache.get(id);
      if (cached) return cached;
      const created: TileHandlers = {
        onSelect: (mods) => onSelect(id, mods),
        onPrimary: () => onPrimary(id),
        onMenu: (x, y) => onMenu(id, x, y),
        onHover: onHover ? (rect) => onHover(id, rect) : undefined,
      };
      cache.set(id, created);
      return created;
    };
  }, [onSelect, onPrimary, onMenu, onHover]);

  return (
    <div className="pc-map" data-view={view}>
      {groups.map((g) => {
        const ids = g.items.map((s) => s.id);
        const picked = ids.filter((id) => selectedIds.has(id)).length;
        const allPicked = ids.length > 0 && picked === ids.length;
        const toggleGroup = (mods: SelectModifiers) => {
          // The group checkbox: all selected -> clear this group; otherwise add the rest of it.
          onSelectGroup(ids, { ...mods, toggle: true, range: false, keep: false });
        };
        const items = itemsForGroup(g.key, g);
        return (
          <section key={g.key} className="pc-map__zone">
            {groupByZone && groups.length > 1 && (
              <header className="pc-map__zone-head">
                <button
                  type="button"
                  className="pc-map__zone-title"
                  title={t('board.groupSelect')}
                  onClick={(e) => onSelectGroup(ids, modifiersOf(e))}
                >
                  {g.color && (
                    <span
                      aria-hidden
                      className="pc-map__zone-dot"
                      style={{ background: g.color }}
                    />
                  )}
                  <span>{g.name ?? t('stations.groupNone')}</span>
                  <span className="pc-map__zone-count num" data-on={picked > 0 || undefined}>
                    {picked > 0 ? `${picked}/${ids.length}` : ids.length}
                  </span>
                </button>
              </header>
            )}
            {view === 'grid' && (
              <div className="pc-map__grid">
                {items.map((item) => (
                  <StationTile key={item.station.id} {...item} size={size} />
                ))}
              </div>
            )}
            {view === 'list' && (
              <StationList
                items={items}
                allSelected={allPicked}
                someSelected={picked > 0}
                onToggleAll={toggleGroup}
              />
            )}
            {view === 'compact' && <StationCompact items={items} />}
            {view === 'detailed' && <StationDetailed items={items} />}
          </section>
        );
      })}
    </div>
  );
}
