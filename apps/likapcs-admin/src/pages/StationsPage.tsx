import { DebtReminder } from '../components/debts/DebtReminder';
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import { useSearchParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Archive,
  ArrowRightLeft,
  CalendarClock,
  Sparkles,
  ArchiveRestore,
  Check,
  ChevronDown,
  CircleHelp,
  Cpu,
  DownloadCloud,
  KeyRound,
  Link2,
  Lock,
  LockOpen,
  MessageSquare,
  Monitor,
  MonitorCheck,
  MoreHorizontal,
  OctagonX,
  Plus,
  Power,
  RotateCcw,
  ShieldOff,
  SlidersHorizontal,
  Trash2,
  Wifi,
  WifiOff,
  X,
  Zap,
} from 'lucide-react';
import {
  PERMISSIONS,
  isNewerVersion,
  type ClientUpdatePushResponse,
  type SessionMutationResponse,
  type StationWakeAllResponse,
  type StationCommandRequest,
  type StationCommandResponse,
  type StationDeviceSummary,
  type StationStatus,
  type StationSummary,
  type StationGroupSummary,
  type SystemInfoResponse,
} from '@likapcs/shared';
import { api, ApiError, fieldError } from '../lib/api';
import { SessionPanel, useNow } from '../components/sessions/SessionPanel';
import {
  StationMap,
  type QuickAction,
  type SelectModifiers,
} from '../components/stations/StationMap';
import { ActionsBar } from '../components/stations/ActionsBar';
import { LivePreviewCard, useLivePreview } from '../components/stations/LivePreview';
import {
  intersects,
  mapOrder,
  normalizeRect,
  rangeIds,
  toggleId,
  unionIds,
} from '../lib/map-selection';
import { ConnectPcDialog, FirewallCard } from '../components/stations/ConnectPcDialog';
import { QuickStartDialog, useStationActions } from '../components/stations/useStationActions';
import { billingModeKey, formatHms, projectSession } from '../lib/session-time';
import { AwaitingPaymentStrip } from '../components/sessions/AwaitingPayment';
import { InternetBar } from '../components/pos/InternetBar';
import { CardScanRemember } from '../components/memberships/Memberships';
import { PaySessionsDialog } from '../components/sessions/PaySessionsDialog';
import { CustomerBillDialog } from '../components/sessions/SessionCustomer';
import { SessionPaidDialog, type SessionPaid } from '../components/sessions/SessionPaidDialog';
import { BoardStatsBar, HoverInfo, ViewMenu } from '../components/stations/BoardHeader';
import { ReservationsDialog } from '../components/stations/ReservationsDialog';
import { openReservationCount } from '../lib/reservation-reminders';
import { BadgesDialog } from '../components/stations/BadgesDialog';
import { useBoardView } from '../components/stations/useBoardView';
import { usePersistentState } from '../lib/usePersistentState';
import { toIsoDate, type DashboardSummary, type ReservationSummary } from '@likapcs/shared';
import '../styles/stations-board.css';
import { useFormat } from '../lib/format';
import { useI18n } from '../i18n';
import { HardwareDetails, HardwareStrip } from '../components/stations/HardwareSpecs';
import { WakePanel } from '../components/stations/WakePanel';
import { StationLookDialog } from '../components/stations/StationLookDialog';
import { isWakeable } from '../components/stations/useStationActions';
import { useAuth } from '../state/auth';
import { useToast } from '../state/toast';
import {
  Alert,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Dialog,
  EmptyState,
  Field,
  Input,
  Kbd,
  Loading,
  Select,
  Switch,
  Textarea,
} from '../components/ui/primitives';

const STATUS_TONE: Record<
  StationStatus,
  'default' | 'accent' | 'success' | 'warning' | 'danger' | 'info' | 'purple'
> = {
  available: 'success',
  occupied: 'accent',
  paused: 'warning',
  locked: 'purple',
  maintenance: 'warning',
  offline: 'default',
  error: 'danger',
  updating: 'info',
  disabled: 'default',
};

interface ConnectionLogEntry {
  id: number;
  deviceId: string;
  occurredAt: string;
  event: string;
  details: Record<string, unknown>;
}

interface StationForm {
  number: string;
  name: string;
  groupId: string;
  notes: string;
  isEnabled: boolean;
}

const emptyForm = (nextNumber: number): StationForm => ({
  number: String(nextNumber),
  name: `PC ${String(nextNumber).padStart(2, '0')}`,
  groupId: '',
  notes: '',
  isEnabled: true,
});

export function StationsPage() {
  const { t, language } = useI18n();
  const { can } = useAuth();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [params, setParams] = useSearchParams();
  const canManage = can(PERMISSIONS.STATIONS_MANAGE);
  const canDevices = can(PERMISSIONS.DEVICES_MANAGE);
  const canPower = can(PERMISSIONS.STATIONS_POWER);

  // Archived PCs (0.17.0) leave the floor; the toggle asks the server for them as well.
  const [showArchived, setShowArchived] = usePersistentState<boolean>(
    'stationsShowArchived',
    false,
    (raw) => raw === '1',
    (v) => (v ? '1' : '0'),
  );
  // One clock for the whole page (the expiring-soon filter ticks with it).
  const now = useNow();
  const stations = useQuery({
    queryKey: ['stations', showArchived],
    queryFn: () => api<StationSummary[]>('/stations', { query: { includeArchived: showArchived } }),
    refetchInterval: 20_000,
  });
  const groups = useQuery({
    queryKey: ['station-groups'],
    queryFn: () => api<StationGroupSummary[]>('/station-groups'),
    refetchInterval: 60_000,
  });
  const groupList = useMemo(() => groups.data ?? [], [groups.data]);
  const [connectOpen, setConnectOpen] = useState(false);
  // 0.32.0: the board: layout (View ▼), the reservations and the badges of a PC.
  const [view, setView] = useBoardView();
  const [reservationsOpen, setReservationsOpen] = useState(false);
  const [badgesFor, setBadgesFor] = useState<string | null>(null);
  // 0.44.0 — move a session to another PC. Armed by drag & drop on a tile or by the command
  // palette (?move=<stationId>); while armed, the next free PC clicked/dropped is the target.
  const [transferSourceId, setTransferSourceId] = useState<string | null>(null);
  const [transferCandidate, setTransferCandidate] = useState<{
    from: string;
    to: string;
  } | null>(null);
  const fmt = useFormat();
  const canControl = can(PERMISSIONS.STATIONS_CONTROL);
  const canSettings = can(PERMISSIONS.SETTINGS_MANAGE);
  const reservations = useQuery({
    queryKey: ['reservations'],
    queryFn: () => api<{ items: ReservationSummary[] }>('/reservations'),
    enabled: can(PERMISSIONS.STATIONS_VIEW),
    refetchInterval: 15_000,
  });
  const openReservations = openReservationCount(reservations.data?.items ?? []);
  // 0.33.4: the booked customer arrived (from the reminder card or the reservations dialog). The
  // PCs of the booking that are free open in the start dialog (their starts use up the holds); the
  // ones the customer already sits at are marked as arrived straight away.
  const [arrival, setArrival] = useState<{
    reservation: ReservationSummary;
    targets: StationSummary[];
  } | null>(null);
  const dashboardDate = toIsoDate(new Date(), { timeZone: fmt.timeZone });
  const dashboard = useQuery({
    queryKey: ['dashboard', dashboardDate],
    queryFn: () => api<DashboardSummary>('/dashboard/summary', { query: { date: dashboardDate } }),
    enabled: can(PERMISSIONS.DASHBOARD_VIEW),
    refetchInterval: 30_000,
  });
  const pending = useQuery({
    queryKey: ['devices', 'pending'],
    queryFn: () => api<StationDeviceSummary[]>('/devices', { query: { status: 'pending' } }),
    enabled: canDevices,
    // Staff watch this list while installing a client PC: poll quickly while the dialog is open.
    refetchInterval: connectOpen ? 3_000 : 15_000,
  });
  const systemInfo = useQuery({
    queryKey: ['system-info'],
    queryFn: () => api<SystemInfoResponse>('/system/info'),
    staleTime: 60_000,
  });
  const outdatedOnline = useMemo(() => {
    const server = systemInfo.data?.serverVersion;
    if (!server) return 0;
    return (stations.data ?? []).filter(
      (s) => s.device?.online && s.device.appVersion && isNewerVersion(server, s.device.appVersion),
    ).length;
  }, [stations.data, systemInfo.data]);
  const pushUpdates = useMutation({
    mutationFn: () => api<ClientUpdatePushResponse>('/devices/update-outdated', { method: 'POST' }),
    onSuccess: (r) =>
      toast.success(t('stations.updateClientsDone', { sent: r.sent, n: r.outdated })),
    onError: (err) => toast.error(err instanceof ApiError ? err.message : t('common.errorGeneric')),
  });
  // Wake-on-LAN for every offline PC with a MAC on record (one server call, one toast).
  const wakeableCount = useMemo(
    () => (stations.data ?? []).filter((s) => s.isEnabled && isWakeable(s)).length,
    [stations.data],
  );
  const wakeAll = useMutation({
    mutationFn: () => api<StationWakeAllResponse>('/stations/wake-all', { method: 'POST' }),
    onSuccess: (r) => {
      // Only PCs that *should* have been wakeable are worth a warning: online ones and stations
      // without any paired device are simply not candidates.
      const skipped = r.skipped.filter((x) => x.reason === 'no_mac' || x.reason === 'send_failed');
      if (skipped.length === 0) toast.success(t('stations.wake.sentMany', { n: r.sent.length }));
      else
        toast.toast(
          'warning',
          t('stations.wake.sentManyPartial', {
            ok: r.sent.length,
            skipped: skipped.length,
            codes: skipped.map((x) => x.code).join(', '),
          }),
        );
    },
    onError: (err) => toast.error(err instanceof ApiError ? err.message : t('common.errorGeneric')),
  });

  const [confirmWakeAll, setConfirmWakeAll] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [detailId, setDetailId] = useState<string | null>(null);
  // Deep link "Approve" from the requests bell: the detail opens with the request pre-filled.
  const [approveRequestId, setApproveRequestId] = useState<string | null>(null);
  const [pendingOpen, setPendingOpen] = useState(false);
  // Selection: an ordered id list (several PCs via marquee / Ctrl+click / Shift+click) plus the
  // anchor — the PC last clicked, which single-PC flows and Shift ranges work from.
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [anchorId, setAnchorId] = useState<string | null>(null);
  const setSelectedId = useCallback((id: string | null) => {
    setSelectedIds(id ? [id] : []);
    setAnchorId(id);
  }, []);
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  // Hover preview: the PC under the mouse (after a short pause). Needs remote.view.
  const [hover, setHover] = useState<{ id: string; rect: DOMRect } | null>(null);
  const [previewArmed, setPreviewArmed] = useState(false);
  const canPreview = can(PERMISSIONS.REMOTE_VIEW);
  const preview = useLivePreview(hover?.id ?? null, canPreview && previewArmed);
  // The card is positioned once; a scroll moves the tile, so the card goes.
  useEffect(() => {
    if (!hover) return;
    const hide = () => setHover(null);
    window.addEventListener('scroll', hide, true);
    return () => window.removeEventListener('scroll', hide, true);
  }, [hover]);
  const [marquee, setMarquee] = useState<{
    left: number;
    top: number;
    width: number;
    height: number;
  } | null>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const drag = useRef<{
    startX: number;
    startY: number;
    additive: boolean;
    base: string[];
    moved: boolean;
    raf: number;
  } | null>(null);
  const [groupFilter, setGroupFilter] = usePersistentState<string>(
    'stationsGroupFilter',
    '',
    (raw) => raw,
    (v) => v,
  );
  const [statusFilter, setStatusFilter] = usePersistentState<StatusFilter | null>(
    'stationsStatusFilter',
    null,
    (raw) =>
      (['available', 'occupied', 'expiring', 'paused', 'maintenance', 'offline'] as const).includes(
        raw as StatusFilter,
      )
        ? (raw as StatusFilter)
        : null,
    (v) => v ?? '',
  );
  const [iconSize, setIconSize] = usePersistentState<number>(
    'mapIconSize',
    96,
    (raw) => {
      const n = Number(raw);
      return Number.isFinite(n) ? Math.min(150, Math.max(64, n)) : 96;
    },
    String,
  );
  const [groupByZone, setGroupByZone] = usePersistentState<boolean>(
    'mapGroupZones',
    true,
    (raw) => raw !== '0',
    (v) => (v ? '1' : '0'),
  );

  const list = useMemo(() => stations.data ?? [], [stations.data]);

  // Deep link from the command palette (?focus=<stationId>) or the requests bell (&request=<id>).
  useEffect(() => {
    const focus = params.get('focus');
    if (focus) {
      setSelectedId(focus);
      setDetailId(focus);
      setApproveRequestId(params.get('request'));
      params.delete('focus');
      params.delete('request');
      setParams(params, { replace: true });
    }
  }, [params, setParams, setSelectedId]);

  // Deep link from the command palette (?move=<stationId>): arm the PC→PC move for that PC.
  useEffect(() => {
    const move = params.get('move');
    if (!move) return;
    if (!stations.data) return; // wait for the station list
    params.delete('move');
    setParams(params, { replace: true });
    const source = list.find((s) => s.id === move);
    if (!source?.activeSession) {
      toast.toast('info', t('stations.move.missing'));
      return;
    }
    setTransferCandidate(null);
    setTransferSourceId(move);
    setSelectedId(move);
  }, [params, setParams, stations.data, list, setSelectedId, toast, t]);

  const arrive = useCallback(
    async (reservation: ReservationSummary) => {
      const waiting = reservation.stations.filter((s) => s.state === 'held');
      const pcs = waiting
        .map((s) => list.find((x) => x.id === s.stationId))
        .filter((s): s is StationSummary => !!s);
      const busy = pcs.filter((s) => s.activeSession);
      const free = pcs.filter((s) => !s.activeSession && s.isEnabled);
      try {
        if (busy.length > 0) {
          const marked = await api<{ checkedIn: string[] }>(
            `/reservations/${reservation.id}/check-in`,
            { method: 'POST', body: { stationIds: busy.map((s) => s.id) } },
          );
          if (marked.checkedIn.length > 0) {
            toast.success(t('reservations.arrivedMarked', { n: marked.checkedIn.length }));
          }
          void queryClient.invalidateQueries({ queryKey: ['reservations'] });
          void queryClient.invalidateQueries({ queryKey: ['stations'] });
        }
      } catch (err) {
        toast.error(err instanceof ApiError ? err.message : t('common.errorGeneric'));
      }
      if (free.length > 0) {
        setReservationsOpen(false);
        setArrival({ reservation, targets: free });
      } else if (busy.length === 0) {
        toast.toast('info', t('reservations.arrivedNone'));
      }
    },
    [list, queryClient, t, toast],
  );
  // Deep link from the reminder card (?reservation=<id>), once the PCs and the bookings are loaded.
  useEffect(() => {
    const id = params.get('reservation');
    if (!id || !stations.data || !reservations.data) return;
    params.delete('reservation');
    setParams(params, { replace: true });
    const reservation = reservations.data.items.find((r) => r.id === id);
    if (reservation) void arrive(reservation);
    else toast.toast('info', t('reservations.arrivedNone'));
  }, [params, setParams, stations.data, reservations.data, arrive, toast, t]);
  const visible = useMemo(
    () =>
      list.filter(
        (s) =>
          (!groupFilter || (s.group?.id ?? '') === groupFilter) &&
          (!statusFilter || bucketOf(s, now) === statusFilter),
      ),
    [list, groupFilter, statusFilter, now],
  );
  const counts = useMemo(() => {
    const enabled = list.filter((s) => s.isEnabled);
    return {
      online: enabled.filter((s) => s.device?.online).length,
      available: enabled.filter((s) => s.status === 'available').length,
      occupied: enabled.filter((s) => s.activeSession && s.activeSession.status === 'active')
        .length,
      paused: enabled.filter((s) => s.activeSession?.status === 'paused').length,
      maintenance: enabled.filter((s) => s.status === 'maintenance').length,
      offline: enabled.filter((s) => s.status === 'offline').length,
    };
  }, [list]);
  const endingSoon = useMemo(
    () => list.filter((s) => bucketOf(s, now) === 'expiring').length,
    [list, now],
  );
  const nextNumber = useMemo(
    () => (list.length ? Math.max(...list.map((s) => s.number)) + 1 : 1),
    [list],
  );
  const detail = list.find((s) => s.id === detailId) ?? null;
  // Selection pruned to stations that still exist and are visible in the current group filter.
  const selectedStations = useMemo(() => {
    const byId = new Map(visible.map((s) => [s.id, s]));
    return selectedIds.map((id) => byId.get(id)).filter((s): s is StationSummary => !!s);
  }, [selectedIds, visible]);
  const selectedSet = useMemo(() => new Set(selectedStations.map((s) => s.id)), [selectedStations]);
  const selected = selectedStations.find((s) => s.id === anchorId) ?? selectedStations[0] ?? null;
  // Stable handler identities for the map (tile memoization): the latest selection is read
  // through a ref, so the callbacks don't change identity every time the selection does.
  const selectionRef = useRef({ selectedSet, count: selectedStations.length });
  useEffect(() => {
    selectionRef.current = { selectedSet, count: selectedStations.length };
  }, [selectedSet, selectedStations]);
  const onPrimaryMap = useCallback(
    (id: string) => {
      // run() must see the newly selected station, so the primary action is
      // executed by the effect below once the selection has re-rendered.
      pendingPrimary.current = id;
      const { selectedSet, count } = selectionRef.current;
      if (!selectedSet.has(id) || count <= 1) setSelectedId(id);
      else setAnchorId(id);
      setMenu(null);
    },
    [setSelectedId, setAnchorId],
  );
  const onMenuMap = useCallback(
    (id: string, x: number, y: number) => {
      // selectTile() already handled the selection (keeps a group the tile is in).
      if (!selectionRef.current.selectedSet.has(id)) setSelectedId(id);
      setHover(null);
      setMenu({ x, y });
    },
    [setSelectedId],
  );
  const onHoverMap = useCallback((id: string, rect: DOMRect | null) => {
    if (rect) setPreviewArmed(true);
    setHover(rect ? { id, rect } : null);
  }, []);

  const selectedId = selected?.id ?? null;
  const displayOrder = useMemo(
    () => mapOrder(visible, groupByZone).flatMap((g) => g.items),
    [visible, groupByZone],
  );

  /** Click on a tile with modifier keys: plain = only this, Ctrl = toggle, Shift = range. */
  const selectTile = useCallback(
    (id: string, mods: SelectModifiers) => {
      setMenu(null);
      if (transferSourceId) {
        if (id === transferSourceId) {
          setTransferSourceId(null);
          return;
        }
        const target = list.find((s) => s.id === id);
        if (!target) return;
        if (!target.isEnabled) {
          toast.toast('warning', t('stations.move.disabled'));
          return;
        }
        if (target.archived) {
          toast.toast('warning', t('stations.move.archived'));
          return;
        }
        if (target.activeSession) {
          toast.toast('warning', t('stations.move.occupied'));
          return;
        }
        if (!target.device?.online) {
          toast.toast('warning', t('stations.move.offline'));
          return;
        }
        setTransferCandidate({ from: transferSourceId, to: id });
        return;
      }
      if (mods.keep && selectedSet.has(id)) {
        setAnchorId(id);
        return;
      }
      if (mods.range && anchorId) {
        const range = rangeIds(displayOrder, anchorId, id);
        if (range) {
          setSelectedIds(mods.toggle ? unionIds(selectedIds, range) : range);
          return; // the anchor stays where it was so the range can be re-stretched
        }
      }
      if (mods.toggle) {
        const next = toggleId(selectedIds, id);
        setSelectedIds(next.ids);
        setAnchorId(next.anchor);
        return;
      }
      setSelectedId(id);
    },
    [
      anchorId,
      displayOrder,
      selectedIds,
      selectedSet,
      setSelectedId,
      transferSourceId,
      list,
      toast,
      t,
    ],
  );

  /** A group of PCs (a zone title, a list checkbox): plain = exactly these; toggle = add them,
   *  or remove them when they are all selected already. */
  const selectGroup = useCallback(
    (ids: string[], mods: SelectModifiers) => {
      setMenu(null);
      if (ids.length === 0) return;
      if (mods.toggle) {
        const allIn = ids.every((id) => selectedSet.has(id));
        setSelectedIds(
          allIn ? selectedIds.filter((id) => !ids.includes(id)) : unionIds(selectedIds, ids),
        );
        setAnchorId(ids[ids.length - 1] ?? null);
        return;
      }
      setSelectedIds(ids);
      setAnchorId(ids[0] ?? null);
    },
    [selectedIds, selectedSet],
  );

  // Rubber-band selection: drag on the canvas background; tiles touching the box are selected
  // (Ctrl adds them to the current selection). A plain click on the background deselects.
  const hitTest = useCallback((x1: number, y1: number, x2: number, y2: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return [];
    const box = normalizeRect(x1, y1, x2, y2);
    const hits: string[] = [];
    for (const el of canvas.querySelectorAll<HTMLElement>('[data-pc][data-id]')) {
      if (intersects(box, el.getBoundingClientRect())) hits.push(el.dataset.id!);
    }
    return hits;
  }, []);
  const onCanvasPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || e.pointerType === 'touch') return;
    if (
      (e.target as HTMLElement).closest(
        '[data-pc], [role="checkbox"], button, input, select, a, label',
      )
    )
      return;
    // The start point is kept relative to the canvas so the box stays put if the page scrolls.
    const rc = e.currentTarget.getBoundingClientRect();
    drag.current = {
      startX: e.clientX - rc.left,
      startY: e.clientY - rc.top,
      additive: e.ctrlKey || e.metaKey,
      base: selectedIds,
      moved: false,
      raf: 0,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
    setMenu(null);
  };
  const onCanvasPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    const canvas = canvasRef.current;
    if (!d || !canvas) return;
    const { clientX, clientY } = e;
    const rc0 = canvas.getBoundingClientRect();
    if (!d.moved && Math.hypot(clientX - rc0.left - d.startX, clientY - rc0.top - d.startY) < 4)
      return;
    d.moved = true;
    e.preventDefault();
    if (d.raf) return; // one hit test per frame
    d.raf = window.requestAnimationFrame(() => {
      d.raf = 0;
      const rc = canvas.getBoundingClientRect();
      const x = clientX - rc.left;
      const y = clientY - rc.top;
      setMarquee({
        left: Math.min(d.startX, x),
        top: Math.min(d.startY, y),
        width: Math.abs(x - d.startX),
        height: Math.abs(y - d.startY),
      });
      const hits = hitTest(d.startX + rc.left, d.startY + rc.top, clientX, clientY);
      const next = d.additive ? unionIds(d.base, hits) : hits;
      setSelectedIds(next);
      setAnchorId(hits[hits.length - 1] ?? d.base[d.base.length - 1] ?? null);
    });
  };
  const onCanvasPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    if (d.raf) window.cancelAnimationFrame(d.raf);
    if (e.currentTarget.hasPointerCapture(e.pointerId))
      e.currentTarget.releasePointerCapture(e.pointerId);
    setMarquee(null);
    if (!d.moved && !d.additive) setSelectedId(null);
  };

  const invalidate = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['stations'] });
    void queryClient.invalidateQueries({ queryKey: ['devices'] });
    void queryClient.invalidateQueries({ queryKey: ['dashboard'] });
  }, [queryClient]);

  // 0.44.0 — the PC→PC move itself: one server call, the session (minutes, bill, customer,
  // products) lands on the target PC and both PCs are told what happened.
  const transfer = useMutation({
    mutationFn: ({ from, to }: { from: string; to: string }) => {
      const sessionId = list.find((s) => s.id === from)?.activeSession?.id;
      if (!sessionId) return Promise.reject(new Error(t('stations.move.missing')));
      return api<SessionMutationResponse>(`/sessions/${sessionId}/transfer`, {
        method: 'POST',
        body: { toStationId: to },
      });
    },
    onSuccess: (_data, vars) => {
      const to = list.find((s) => s.id === vars.to)?.code ?? '';
      toast.success(t('stations.move.done', { to }));
      setTransferCandidate(null);
      setTransferSourceId(null);
      invalidate();
    },
    onError: (err) => {
      setTransferCandidate(null);
      const msg = err instanceof ApiError ? err.message : err instanceof Error ? err.message : '';
      const code = err instanceof ApiError ? err.code : '';
      if (code === 'reservation_conflict' || /reserved/i.test(msg))
        toast.error(t('stations.move.reserved'));
      else if (code === 'target_offline' || code === 'target_no_device' || /offline/i.test(msg))
        toast.error(t('stations.move.offline'));
      else if (/running session/i.test(msg)) toast.error(t('stations.move.occupied'));
      else if (/disabled/i.test(msg)) toast.error(t('stations.move.disabled'));
      else if (/archived/i.test(msg)) toast.error(t('stations.move.archived'));
      else if (/already on this PC/i.test(msg)) toast.error(t('stations.move.samePc'));
      else toast.error(msg || t('common.errorGeneric'));
    },
  });
  const onTransfer = useCallback(
    (fromId: string, toId: string) => {
      if (!canControl) return;
      const target = list.find((s) => s.id === toId);
      if (
        !target ||
        !target.isEnabled ||
        target.archived ||
        target.activeSession ||
        fromId === toId
      ) {
        toast.toast('warning', t('stations.move.invalid'));
        return;
      }
      if (!target.device?.online) {
        toast.toast('warning', t('stations.move.offline'));
        return;
      }
      setTransferCandidate({ from: fromId, to: toId });
    },
    [canControl, list, toast, t],
  );
  // 0.44.0 — one-click actions on a tile: select the PC, then run once the selection settled.
  const pendingQuick = useRef<{ id: string; action: QuickAction } | null>(null);
  const onQuick = useCallback(
    (id: string, action: QuickAction) => {
      pendingQuick.current = { id, action };
      setSelectedId(id);
    },
    [setSelectedId],
  );

  const { actions, primary, run, busy, dialogs, multi } = useStationActions(
    selected,
    invalidate,
    (id) => setDetailId(id),
    selectedStations,
  );

  // Double-click / Enter on a tile: run the primary action for *that* station after the
  // selection has been applied (run() and primary are derived from the selected station).
  const pendingPrimary = useRef<string | null>(null);
  useEffect(() => {
    if (!selected || pendingPrimary.current !== selected.id) return;
    pendingPrimary.current = null;
    if (primary) run(primary);
  }, [selected, primary, run]);
  useEffect(() => {
    const pending = pendingQuick.current;
    if (!pending || !selected || selected.id !== pending.id) return;
    pendingQuick.current = null;
    run(pending.action);
  }, [selected, run]);

  // Keyboard: arrows move the selection on the map, Enter = primary action, Esc = deselect.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.closest('input, textarea, select, [role="dialog"]') || target.isContentEditable)
      )
        return;
      if (!visible.length) return;
      // A focused tile handles Enter itself (see StationTile) — avoid running the action twice.
      if (e.key === 'Enter' && target?.closest('[data-pc]')) return;
      const order = displayOrder;
      const idx = order.findIndex((s) => s.id === selectedId);
      const move = (delta: number) => {
        e.preventDefault();
        const next = idx < 0 ? 0 : Math.min(order.length - 1, Math.max(0, idx + delta));
        const id = order[next]!.id;
        // Shift+arrow grows the selection, a plain arrow moves it.
        if (e.shiftKey) setSelectedIds((prev) => (prev.includes(id) ? prev : [...prev, id]));
        else setSelectedIds([id]);
        setAnchorId(id);
        setMenu(null);
        // Focus follows the selection so Enter / context-menu keys act on the highlighted PC.
        document.querySelector<HTMLElement>(`[data-pc][data-id="${CSS.escape(id)}"]`)?.focus();
      };
      if (e.key === 'ArrowRight') move(1);
      else if (e.key === 'ArrowLeft') move(-1);
      else if (e.key === 'ArrowDown') move(perRow());
      else if (e.key === 'ArrowUp') move(-perRow());
      else if (e.key === ' ' && target?.closest('[data-pc]')) {
        // Space toggles the focused PC (the same as Ctrl+click), in every view.
        e.preventDefault();
        const id = target.closest<HTMLElement>('[data-pc]')!.dataset.id!;
        const next = toggleId(selectedIds, id);
        setSelectedIds(next.ids);
        setAnchorId(next.anchor);
        setMenu(null);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        setSelectedIds(order.map((s) => s.id));
        setAnchorId(selectedId ?? order[0]!.id);
        setMenu(null);
      } else if (e.key === 'Escape') {
        setMenu(null);
        if (transferSourceId) {
          setTransferSourceId(null);
          return;
        }
        setSelectedId(null);
      } else if (e.key === 'Enter' && selected && primary) {
        e.preventDefault();
        run(primary);
      }
    };
    const perRow = () => {
      const grid = document.querySelector('.pc-map__grid');
      const tile = grid?.querySelector<HTMLElement>('.pcg');
      if (!grid || !tile) return 1;
      return Math.max(1, Math.floor(grid.clientWidth / (tile.offsetWidth + 10)));
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [
    visible,
    displayOrder,
    selectedId,
    selectedIds,
    selected,
    primary,
    run,
    setSelectedId,
    transferSourceId,
  ]);

  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    window.addEventListener('click', close);
    window.addEventListener('scroll', close, true);
    window.addEventListener('resize', close);
    return () => {
      window.removeEventListener('click', close);
      window.removeEventListener('scroll', close, true);
      window.removeEventListener('resize', close);
    };
  }, [menu]);

  const changeSize = (n: number) => setIconSize(Math.min(150, Math.max(64, n)));
  const toggleGroup = (v: boolean) => setGroupByZone(v);

  const legendPill = (key: StatusFilter, count: number, text: string) => (
    <button
      type="button"
      className="map-legend__item"
      data-status={key}
      aria-pressed={statusFilter === key}
      title={t('map.filterHint')}
      onClick={() => setStatusFilter(statusFilter === key ? null : key)}
    >
      <i /> <strong className="num">{count}</strong> {text}
    </button>
  );

  return (
    <div className="map-page">
      <DebtReminder page="stations" />
      {transferSourceId && (
        <div className="transfer-banner" role="status">
          <ArrowRightLeft size={16} aria-hidden />
          <span>
            {t('stations.move.banner', {
              code: list.find((s) => s.id === transferSourceId)?.code ?? '',
            })}
          </span>
          <button
            type="button"
            className="transfer-banner__cancel"
            onClick={() => setTransferSourceId(null)}
          >
            <X size={14} aria-hidden /> {t('stations.move.cancel')}
          </button>
        </div>
      )}
      <BoardStatsBar
        stations={list}
        dashboard={dashboard.data}
        loading={dashboard.isFetching && !dashboard.data}
      />
      <div className="map-toolbar">
        <div className="map-legend" aria-label={t('stations.subtitle', counts)}>
          {legendPill('available', counts.available, t('map.free'))}
          {legendPill('occupied', counts.occupied, t('map.inUse'))}
          {legendPill('expiring', endingSoon, t('map.endingSoon'))}
          {legendPill('paused', counts.paused, t('map.paused'))}
          {counts.maintenance > 0 &&
            legendPill('maintenance', counts.maintenance, t('stations.status.maintenance'))}
          {legendPill('offline', counts.offline, t('map.offline'))}
        </div>
        <div className="map-toolbar__spacer" />
        {groupList.length > 0 && (
          <Select
            value={groupFilter}
            onChange={(e) => setGroupFilter(e.target.value)}
            aria-label={t('stations.group')}
          >
            <option value="">{t('map.allGroups')}</option>
            {groupList.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
          </Select>
        )}
        {groupList.length > 0 && (
          <Switch checked={groupByZone} onChange={toggleGroup} label={t('map.groupZones')} />
        )}
        <ViewMenu value={view} onChange={setView} />
        <label className="map-zoom" title={t('map.iconSize')}>
          <Monitor size={13} />
          <input
            type="range"
            min={64}
            max={150}
            step={2}
            value={iconSize}
            onChange={(e) => changeSize(Number(e.target.value))}
            aria-label={t('map.iconSize')}
          />
          <Monitor size={18} />
        </label>
        {can(PERMISSIONS.STATIONS_VIEW) && (
          <Button onClick={() => setReservationsOpen(true)} data-testid="reservations-open">
            <CalendarClock size={16} /> {t('reservations.button')}
            {openReservations > 0 && <Badge tone="info">{openReservations}</Badge>}
          </Button>
        )}
        {canDevices && (pending.data?.length ?? 0) > 0 && (
          <Button variant="primary" onClick={() => setPendingOpen(true)}>
            <Cpu size={16} /> {t('stations.pendingTitle')}{' '}
            <Badge tone="warning">{pending.data!.length}</Badge>
          </Button>
        )}
        {canDevices && outdatedOnline > 0 && (
          <Button onClick={() => pushUpdates.mutate()} loading={pushUpdates.isPending}>
            <DownloadCloud size={16} /> {t('stations.updateClients', { n: outdatedOnline })}
          </Button>
        )}
        {canPower && wakeableCount > 0 && (
          <Button
            onClick={() => setConfirmWakeAll(true)}
            loading={wakeAll.isPending}
            data-testid="wake-all"
          >
            <Zap size={16} /> {t('stations.wake.actionAll', { n: wakeableCount })}
          </Button>
        )}
        <ToolbarMenu
          label={t('map.more')}
          items={[
            ...(canDevices
              ? [
                  {
                    id: 'connect',
                    label: t('stations.connectPc'),
                    icon: <Link2 size={16} />,
                    onSelect: () => setConnectOpen(true),
                  },
                ]
              : []),
            ...(canManage
              ? [
                  {
                    id: 'archived',
                    label: showArchived ? t('stations.hideArchived') : t('stations.showArchived'),
                    icon: <Archive size={16} />,
                    active: showArchived,
                    testId: 'show-archived',
                    onSelect: () => setShowArchived((v) => !v),
                  },
                ]
              : []),
          ]}
        />
        {canManage && (
          <Button onClick={() => setCreateOpen(true)}>
            <Plus size={16} /> {t('stations.addStation')}
          </Button>
        )}
      </div>

      {canDevices && <FirewallCard bannerOnly />}

      <AwaitingPaymentStrip />

      <div
        className="map-actions"
        role="toolbar"
        aria-label={t('common.actions')}
        data-empty={!selected || undefined}
      >
        <div className="map-actions__target" data-multi={multi || undefined}>
          {multi && selected ? (
            <>
              <span className="map-actions__code">
                {t('map.nSelected', { n: selectedStations.length })}
                <button
                  type="button"
                  className="map-actions__clear"
                  onClick={() => setSelectedId(null)}
                  title={t('map.clearSelection')}
                  aria-label={t('map.clearSelection')}
                >
                  <X size={14} />
                </button>
              </span>
              <span
                className="map-actions__chips"
                title={selectedStations.map((s) => s.code).join(', ')}
              >
                {selectedStations.slice(0, 10).map((s) => (
                  <span key={s.id} className="map-chip" data-status={s.status}>
                    {s.code}
                  </span>
                ))}
                {selectedStations.length > 10 && (
                  <span className="map-chip">+{selectedStations.length - 10}</span>
                )}
              </span>
              <span className="map-actions__name">{t('map.multiHint')}</span>
            </>
          ) : selected ? (
            <>
              <span className="map-actions__code">{selected.code}</span>
              <span className="map-actions__name">
                {[selected.name !== selected.code ? selected.name : null, selected.group?.name]
                  .filter(Boolean)
                  .join(' · ')}
              </span>
              <SelectedSummary station={selected} fetchedAt={stations.dataUpdatedAt} />
            </>
          ) : (
            <span className="muted">{t('map.selectShort')}</span>
          )}
        </div>
        <Button
          size="sm"
          variant="ghost"
          data-testid="select-all-pcs"
          disabled={displayOrder.length === 0 || selectedIds.length === displayOrder.length}
          onClick={() => {
            // Every PC on the map (the same list Ctrl+A uses), so the bar actions apply to all.
            setSelectedIds(displayOrder.map((s) => s.id));
            setAnchorId(displayOrder[0]?.id ?? null);
            setMenu(null);
          }}
        >
          {t('map.selectAll')}
        </Button>
        <MapHelp />
        <ActionsBar
          actions={actions.filter((a) => a.bar && a.enabled)}
          primary={primary}
          busy={busy}
          onRun={run}
        />
      </div>

      {stations.isLoading && <Loading />}
      {stations.isError && (
        <Alert tone="danger">
          {t('common.errorGeneric')}{' '}
          <Button size="sm" onClick={() => void stations.refetch()}>
            {t('common.tryAgain')}
          </Button>
        </Alert>
      )}
      {stations.isSuccess && list.length === 0 && (
        <Card>
          <EmptyState
            icon={<Monitor size={24} />}
            title={t('stations.empty')}
            hint={t('stations.emptyHint')}
            action={
              canManage ? (
                <Button variant="primary" onClick={() => setCreateOpen(true)}>
                  <Plus size={16} /> {t('stations.addStation')}
                </Button>
              ) : undefined
            }
          />
        </Card>
      )}

      {visible.length === 0 && list.length > 0 && (
        <p className="muted map-nomatch">{t('map.noMatch')}</p>
      )}

      {visible.length > 0 && (
        <div
          className="map-canvas"
          ref={canvasRef}
          data-dragging={marquee ? '' : undefined}
          onPointerDown={onCanvasPointerDown}
          onPointerMove={onCanvasPointerMove}
          onPointerUp={onCanvasPointerUp}
          onPointerCancel={onCanvasPointerUp}
        >
          <StationMap
            stations={visible}
            fetchedAt={stations.dataUpdatedAt}
            selectedIds={selectedSet}
            size={iconSize}
            groupByZone={groupByZone}
            view={view}
            onSelect={selectTile}
            onSelectGroup={selectGroup}
            onPrimary={onPrimaryMap}
            onMenu={onMenuMap}
            onHover={onHoverMap}
            onQuick={onQuick}
            onTransfer={onTransfer}
            transferFrom={transferSourceId}
          />
          {hover && (
            <HoverCard
              hover={hover}
              station={visible.find((s) => s.id === hover.id)}
              feed={preview}
              canPreview={canPreview}
              fetchedAt={stations.dataUpdatedAt}
            />
          )}
          {marquee && (
            <div
              className="map-marquee"
              aria-hidden
              style={{
                left: marquee.left,
                top: marquee.top,
                width: marquee.width,
                height: marquee.height,
              }}
            />
          )}
        </div>
      )}

      {menu && selected && (
        <div
          className="ctx-menu"
          role="menu"
          style={{
            left: Math.min(menu.x, window.innerWidth - 240),
            top: Math.max(8, Math.min(menu.y, window.innerHeight - 380)),
            maxHeight: `calc(100vh - ${Math.max(8, Math.min(menu.y, window.innerHeight - 380)) + 8}px)`,
            overflowY: 'auto',
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <div className="ctx-menu__title">
            {multi
              ? `${t('map.nSelected', { n: selectedStations.length })} · ${selectedStations
                  .slice(0, 6)
                  .map((s) => s.code)
                  .join(', ')}${selectedStations.length > 6 ? '…' : ''}`
              : selected.name === selected.code
                ? selected.code
                : `${selected.code} · ${selected.name}`}
          </div>
          {actions.map((a) => (
            <button
              key={a.id}
              type="button"
              role="menuitem"
              className="ctx-menu__item"
              data-action={a.id}
              data-tone={a.tone}
              disabled={!a.enabled || busy}
              onClick={() => {
                setMenu(null);
                run(a.id);
              }}
            >
              <a.icon size={15} /> {a.label}
            </button>
          ))}
          {!multi && canControl && (
            <button
              type="button"
              role="menuitem"
              className="ctx-menu__item"
              data-action="badges"
              onClick={() => {
                setMenu(null);
                setBadgesFor(selected.id);
              }}
            >
              <Sparkles size={15} /> {t('board.badgesTitle')}
            </button>
          )}
        </div>
      )}

      {dialogs}
      {transferCandidate && (
        <ConfirmDialog
          open
          onClose={() => setTransferCandidate(null)}
          title={t('stations.move.confirmTitle', {
            to: list.find((s) => s.id === transferCandidate.to)?.code ?? '',
          })}
          body={
            <>
              <p>
                {t('stations.move.confirmBody', {
                  from: list.find((s) => s.id === transferCandidate.from)?.code ?? '',
                  to: list.find((s) => s.id === transferCandidate.to)?.code ?? '',
                })}
              </p>
              {(() => {
                const source = list.find((s) => s.id === transferCandidate.from);
                const remaining = source ? remainingSecondsOf(source, now) : null;
                return remaining !== null ? (
                  <p className="muted">
                    {t('stations.move.confirmBodyRemaining', {
                      minutes: Math.floor(remaining / 60),
                    })}
                  </p>
                ) : null;
              })()}
            </>
          }
          confirmLabel={t('stations.move.confirm')}
          loading={transfer.isPending}
          onConfirm={() => transfer.mutate(transferCandidate)}
        />
      )}
      {confirmWakeAll && (
        <ConfirmDialog
          open
          onClose={() => setConfirmWakeAll(false)}
          title={t('stations.wake.actionAll', { n: wakeableCount })}
          body={
            language === 'sq'
              ? `Dërgo sinjalin te ${wakeableCount} PC të fikura? Sinjali nuk garanton ndezjen.`
              : `Send the wake signal to ${wakeableCount} offline PCs? A signal does not guarantee a successful wake.`
          }
          onConfirm={() => {
            setConfirmWakeAll(false);
            wakeAll.mutate();
          }}
        />
      )}
      {reservationsOpen && (
        <ReservationsDialog
          open
          onClose={() => setReservationsOpen(false)}
          stations={list}
          initialStationIds={selectedIds}
          canControl={canControl}
          canSettings={canSettings}
          onArrive={(r) => void arrive(r)}
        />
      )}
      {arrival && arrival.targets[0] && (
        <QuickStartDialog
          station={arrival.targets[0]}
          others={arrival.targets.slice(1)}
          arrival={{
            reservationId: arrival.reservation.id,
            customerId: arrival.reservation.customerId,
            customerName: arrival.reservation.customerName,
            startsAt: arrival.reservation.startsAt,
          }}
          onClose={() => setArrival(null)}
          onStarted={() => {
            setArrival(null);
            invalidate();
            void queryClient.invalidateQueries({ queryKey: ['reservations'] });
          }}
        />
      )}
      {badgesFor && list.find((s) => s.id === badgesFor) && (
        <BadgesDialog
          station={list.find((s) => s.id === badgesFor)!}
          onClose={() => setBadgesFor(null)}
        />
      )}

      <StationFormDialog
        open={createOpen}
        onClose={() => setCreateOpen(false)}
        initial={emptyForm(nextNumber)}
        title={t('stations.newStation')}
        groups={groupList}
        onSubmit={async (values) => {
          const created = await api<StationSummary>('/stations', { method: 'POST', body: values });
          toast.success(t('stations.created', { code: created.code }));
          invalidate();
        }}
      />

      {connectOpen && canDevices && (
        <ConnectPcDialog
          onClose={() => setConnectOpen(false)}
          pendingCount={pending.data?.length ?? 0}
          pendingPanel={
            <PendingDevicesPanel
              devices={pending.data ?? []}
              stations={list}
              onChanged={invalidate}
            />
          }
        />
      )}

      {pendingOpen && canDevices && (
        <Dialog
          open
          onClose={() => setPendingOpen(false)}
          title={t('stations.pendingTitle')}
          size="lg"
        >
          {(pending.data?.length ?? 0) === 0 ? (
            <p className="muted">{t('common.none')}</p>
          ) : (
            <PendingDevicesPanel
              devices={pending.data ?? []}
              stations={list}
              onChanged={invalidate}
            />
          )}
        </Dialog>
      )}

      {detail && (
        <StationDetailDialog
          station={detail}
          approveRequestId={approveRequestId}
          onClose={() => {
            setDetailId(null);
            setApproveRequestId(null);
          }}
          onChanged={invalidate}
          groups={groupList}
        />
      )}
      {/* 0.36.0: the internet packages, sold from here without leaving the PCs. */}
      <InternetBar pinned />
      {/* 0.42.0: a customer card scanned here says who it is; the next start window has him. */}
      <CardScanRemember />
    </div>
  );
}

/** Live one-line summary of the selected PC shown in the action bar. */
/**
 * Small "?" button with a popover listing the mouse/keyboard shortcuts of the map, so the
 * instructions no longer take up space in the action bar.
 */
/** Filter buckets shown in the legend; they match the counts above the map. */
type StatusFilter = 'available' | 'occupied' | 'expiring' | 'paused' | 'maintenance' | 'offline';

/** Seconds left on a prepaid session (a paused one holds the clock); null when not applicable. */
function remainingSecondsOf(s: StationSummary, now: number): number | null {
  const live = s.activeSession;
  if (!live?.endsAt) return null;
  const end = Date.parse(live.endsAt);
  const held = live.pausedAt ? Date.parse(live.pausedAt) : now;
  return Math.max(0, Math.round((end - held) / 1000));
}

function bucketOf(s: StationSummary, now: number): StatusFilter | null {
  if (!s.isEnabled) return null;
  if (s.activeSession?.status === 'paused') return 'paused';
  const remaining = remainingSecondsOf(s, now);
  if (s.activeSession && remaining !== null && remaining <= 300) return 'expiring';
  if (s.activeSession?.status === 'active') return 'occupied';
  if (s.status === 'maintenance') return 'maintenance';
  if (s.status === 'offline') return 'offline';
  if (s.status === 'available') return 'available';
  return null;
}

interface ToolbarMenuItem {
  id: string;
  label: string;
  icon: ReactNode;
  active?: boolean;
  testId?: string;
  onSelect: () => void;
}

/** Secondary toolbar actions in one menu, so the top row keeps only the main controls. */
function ToolbarMenu({ items, label }: { items: ToolbarMenuItem[]; label: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);
  if (items.length === 0) return null;
  return (
    <div className="map-more" ref={ref}>
      <Button
        variant="ghost"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={label}
        title={label}
        onClick={() => setOpen((v) => !v)}
        data-testid="toolbar-more"
      >
        <MoreHorizontal size={16} />
      </Button>
      {open && (
        <div className="map-more__pop" role="menu">
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              className="map-more__item"
              data-testid={item.testId}
              onClick={() => {
                setOpen(false);
                item.onSelect();
              }}
            >
              {item.icon}
              <span>{item.label}</span>
              {item.active && <Check size={14} className="map-more__check" />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function MapHelp() {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey, true);
    };
  }, [open]);
  const rows: { keys: string[]; text: string }[] = [
    { keys: ['2×', 'Enter'], text: t('map.help.primary') },
    { keys: [t('map.help.rightClick')], text: t('map.help.menu') },
    { keys: ['Ctrl', 'Shift'], text: t('map.help.multi') },
    { keys: ['Ctrl', 'A'], text: t('map.help.all') },
    { keys: ['↑↓←→'], text: t('map.help.move') },
    { keys: ['Esc'], text: t('map.help.clear') },
    { keys: ['F9'], text: t('map.help.pos') },
  ];
  return (
    <div className="map-help" ref={ref}>
      <button
        type="button"
        className="map-help__btn"
        aria-expanded={open}
        aria-haspopup="dialog"
        title={t('map.help.title')}
        aria-label={t('map.help.title')}
        onClick={() => setOpen((v) => !v)}
      >
        <CircleHelp size={16} />
      </button>
      {open && (
        <div className="map-help__pop" role="dialog" aria-label={t('map.help.title')}>
          <div className="map-help__title">{t('map.help.title')}</div>
          <ul className="map-help__list">
            {rows.map((r) => (
              <li key={r.text}>
                <span className="map-help__keys">
                  {r.keys.map((k) => (
                    <Kbd key={k}>{k}</Kbd>
                  ))}
                </span>
                <span>{r.text}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function SelectedSummary({ station, fetchedAt }: { station: StationSummary; fetchedAt: number }) {
  const { t, td } = useI18n();
  const fmt = useFormat();
  const now = useNow();
  const live = station.activeSession;
  // 0.36.0: the customer's name opens what they have open and what they owe; "pay" from there.
  const [bill, setBill] = useState(false);
  const [payIds, setPayIds] = useState<string[] | null>(null);
  const [paid, setPaid] = useState<SessionPaid | null>(null);
  // Shown whether or not the session still runs: a payment can be what ended it. In the body, not
  // in the actions bar: the bar is its own layer, and the internet bar would cover the buttons.
  const payment = createPortal(
    <>
      {bill && live?.customerId && (
        <CustomerBillDialog
          customerId={live.customerId}
          onClose={() => setBill(false)}
          onPay={(ids) => {
            setBill(false);
            setPayIds(ids);
          }}
        />
      )}
      {payIds && (
        <PaySessionsDialog
          sessionIds={payIds}
          onClose={() => setPayIds(null)}
          onPaid={(receipt) => {
            setPayIds(null);
            setPaid(receipt);
          }}
        />
      )}
      {paid && <SessionPaidDialog paid={paid} onFinish={() => setPaid(null)} />}
    </>,
    document.body,
  );
  if (!live) {
    return (
      <span className="map-actions__status">
        <Badge tone={STATUS_TONE[station.isEnabled ? station.status : 'disabled']} dot>
          {td(`stations.status.${station.isEnabled ? station.status : 'disabled'}`, station.status)}
        </Badge>
        {station.device && (
          <span className="faint">
            {station.device.online ? (
              <Wifi size={13} className="text-success" />
            ) : (
              <WifiOff size={13} />
            )}{' '}
            {station.device.hostname ?? station.device.machineId.slice(0, 10)}
          </span>
        )}
        {station.device && <HardwareStrip device={station.device} />}
        {payment}
      </span>
    );
  }
  const { elapsed, remaining } = projectSession(
    {
      status: live.status,
      billableSeconds: live.elapsedSeconds,
      endsAt: live.endsAt,
      pausedAt: live.pausedAt,
    },
    fetchedAt,
    now,
  );
  return (
    <span className="map-actions__status">
      <Badge tone={live.status === 'paused' ? 'warning' : 'accent'} dot>
        {t(billingModeKey(live.billingMode))}
        {live.status === 'paused' ? ` · ${t('sessions.status.paused')}` : ''}
      </Badge>
      <span className="num">
        {remaining !== null
          ? `${t('sessions.remaining')} ${formatHms(remaining)}`
          : `${t('sessions.elapsed')} ${formatHms(elapsed)}`}
      </span>
      <span className="num">{fmt.money(live.currentPriceCents)}</span>
      {(live.dueCents ?? 0) + station.orders.openCents > 0 && (
        <span className="due-pill" data-testid="selected-due">
          {t('board.dueNow')} {fmt.money((live.dueCents ?? 0) + station.orders.openCents)}
        </span>
      )}
      {live.customerId ? (
        <button
          type="button"
          className="name-link"
          onClick={() => setBill(true)}
          title={t('customerBill.body')}
          data-testid="selected-customer"
        >
          {live.customerName}
        </button>
      ) : (
        live.customerName && <span className="muted">{live.customerName}</span>
      )}
      {station.device && <HardwareStrip device={station.device} />}
      {payment}
    </span>
  );
}

// ─── Pending devices ───────────────────────────────────────────────────────────
function PendingDevicesPanel({
  devices,
  stations,
  onChanged,
}: {
  devices: StationDeviceSummary[];
  stations: StationSummary[];
  onChanged: () => void;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const fmt = useFormat();
  const [selection, setSelection] = useState<Record<string, string>>({});
  const freeStations = stations.filter((s) => !s.device || s.device.status !== 'approved');

  const approve = useMutation({
    mutationFn: ({ deviceId, stationId }: { deviceId: string; stationId: string }) =>
      api<StationDeviceSummary>(`/devices/${deviceId}/approve`, {
        method: 'POST',
        body: { stationId },
      }),
    onSuccess: (_d, vars) => {
      const station = stations.find((s) => s.id === vars.stationId);
      toast.success(t('stations.approvedToast', { code: station?.code ?? '' }));
      onChanged();
    },
    onError: (err) => toast.error(err instanceof ApiError ? err.message : t('common.errorGeneric')),
  });
  const reject = useMutation({
    mutationFn: (deviceId: string) => api<void>(`/devices/${deviceId}/reject`, { method: 'POST' }),
    onSuccess: () => {
      toast.success(t('stations.rejected'));
      onChanged();
    },
    onError: (err) => toast.error(err instanceof ApiError ? err.message : t('common.errorGeneric')),
  });

  return (
    <Card
      title={
        <span className="row">
          <Cpu size={16} /> {t('stations.pendingTitle')}{' '}
          <Badge tone="warning">{devices.length}</Badge>
        </span>
      }
      flush
    >
      <div style={{ padding: '0 18px 6px' }} className="muted">
        {t('stations.pendingHint')}
      </div>
      {freeStations.length === 0 && (
        <div style={{ padding: '0 18px 12px' }}>
          <Alert tone="warning">{t('stations.noFreeStations')}</Alert>
        </div>
      )}
      <table className="table">
        <thead>
          <tr>
            <th>{t('stations.hostname')}</th>
            <th>{t('stations.machineId')}</th>
            <th>{t('stations.clientVersion')}</th>
            <th>{t('stations.ipAddress')}</th>
            <th>{t('stations.registered')}</th>
            <th>{t('stations.assignTo')}</th>
            <th className="right">{t('common.actions')}</th>
          </tr>
        </thead>
        <tbody>
          {devices.map((device) => (
            <tr key={device.id}>
              <td>
                <strong>{device.hostname ?? '—'}</strong>
                {device.osInfo && (
                  <div
                    className="faint"
                    title={device.osInfo}
                    style={{
                      fontSize: 12,
                      maxWidth: 220,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {device.osInfo}
                  </div>
                )}
              </td>
              <td className="mono" title={device.machineId}>
                {device.machineId.slice(0, 16)}…
              </td>
              <td>{device.appVersion ?? '—'}</td>
              <td className="mono">{device.lastIp ?? '—'}</td>
              <td>{fmt.dateTime(device.registeredAt)}</td>
              <td>
                <Select
                  value={selection[device.id] ?? ''}
                  onChange={(e) => setSelection((s) => ({ ...s, [device.id]: e.target.value }))}
                  style={{ minWidth: 180 }}
                >
                  <option value="">{t('stations.chooseStation')}</option>
                  {freeStations.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.code} · {s.name}
                    </option>
                  ))}
                </Select>
              </td>
              <td className="right">
                <div className="row" style={{ justifyContent: 'flex-end' }}>
                  <Button
                    size="sm"
                    variant="primary"
                    disabled={!selection[device.id]}
                    loading={approve.isPending && approve.variables?.deviceId === device.id}
                    onClick={() =>
                      approve.mutate({ deviceId: device.id, stationId: selection[device.id] ?? '' })
                    }
                  >
                    <Check size={14} /> {t('stations.approve')}
                  </Button>
                  <Button
                    size="sm"
                    variant="danger"
                    loading={reject.isPending && reject.variables === device.id}
                    onClick={() => reject.mutate(device.id)}
                  >
                    <X size={14} /> {t('stations.reject')}
                  </Button>
                </div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  );
}

// ─── Create / edit form ────────────────────────────────────────────────────────
function StationFormDialog({
  open,
  onClose,
  initial,
  title,
  groups,
  onSubmit,
}: {
  open: boolean;
  onClose: () => void;
  initial: StationForm;
  title: string;
  groups: StationGroupSummary[];
  onSubmit: (values: Record<string, unknown>) => Promise<void>;
}) {
  const { t } = useI18n();
  const [form, setForm] = useState<StationForm>(initial);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setForm(initial);
      setError(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await onSubmit({
        number: Number(form.number),
        name: form.name.trim(),
        groupId: form.groupId || null,
        notes: form.notes.trim() || null,
        isEnabled: form.isEnabled,
      });
      onClose();
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };
  const generic =
    error instanceof ApiError && !fieldError(error, 'number') && !fieldError(error, 'name')
      ? error.message
      : null;

  return (
    <Dialog open={open} onClose={onClose} title={title} size="sm">
      <form className="stack" onSubmit={submit}>
        {generic && <Alert tone="danger">{generic}</Alert>}
        <div className="form-grid">
          <Field
            label={t('stations.number')}
            hint={t('stations.numberHint')}
            error={fieldError(error, 'number')}
          >
            {(id, invalid) => (
              <Input
                id={id}
                type="number"
                min={1}
                max={999}
                value={form.number}
                onChange={(e) => setForm({ ...form, number: e.target.value })}
                aria-invalid={invalid}
                required
                autoFocus
              />
            )}
          </Field>
          <Field label={t('stations.stationName')} error={fieldError(error, 'name')}>
            {(id, invalid) => (
              <Input
                id={id}
                value={form.name}
                onChange={(e) => setForm({ ...form, name: e.target.value })}
                aria-invalid={invalid}
                required
                maxLength={60}
              />
            )}
          </Field>
          <Field label={t('stations.group')} optional className="span-2">
            {(id) => (
              <Select
                id={id}
                value={form.groupId}
                onChange={(e) => setForm({ ...form, groupId: e.target.value })}
              >
                <option value="">{t('stations.groupNone')}</option>
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t('common.notes')} optional className="span-2">
            {(id) => (
              <Textarea
                id={id}
                rows={2}
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: e.target.value })}
                maxLength={500}
              />
            )}
          </Field>
        </div>
        <Switch
          checked={form.isEnabled}
          onChange={(v) => setForm({ ...form, isEnabled: v })}
          label={
            <span>
              {t('stations.enabled')}
              <div className="faint" style={{ fontSize: 12 }}>
                {t('stations.enabledHint')}
              </div>
            </span>
          }
        />
        <div className="form-actions">
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button type="submit" variant="primary" loading={busy}>
            {t('common.save')}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

// ─── Detail dialog ─────────────────────────────────────────────────────────────
const LOG_PAGE = 5;
const LOG_STEP = 20;

/** The connection log line in words — the raw `details` JSON is for the server log, not people. */
function describeLog(entry: ConnectionLogEntry, t: ReturnType<typeof useI18n>['t']): string {
  const d = entry.details ?? {};
  const str = (k: string) => (typeof d[k] === 'string' ? (d[k] as string) : '');
  if (entry.event === 'connected') {
    return [
      str('ip'),
      str('appVersion') && t('stations.logDetail.client', { version: str('appVersion') }),
    ]
      .filter(Boolean)
      .join(' · ');
  }
  if (entry.event === 'disconnected' || entry.event === 'replaced') {
    const code = typeof d.code === 'number' ? d.code : null;
    const reason = str('reason');
    const known: Record<number, string> = {
      1000: t('stations.logDetail.closeNormal'),
      1001: t('stations.logDetail.closeNormal'),
      1005: t('stations.logDetail.closeNormal'),
      1006: t('stations.logDetail.closeLost'),
      1012: t('stations.logDetail.closeShutdown'),
      4001: t('stations.logDetail.closeUnauthorized'),
      4002: t('stations.logDetail.closeProtocol'),
      4003: t('stations.logDetail.closeIncompatible'),
      4004: t('stations.logDetail.closeReplaced'),
      4005: t('stations.logDetail.closeRevoked'),
      4010: t('stations.logDetail.closeShutdown'),
    };
    if (code !== null && known[code]) return known[code];
    return [reason, code !== null ? `(${code})` : ''].filter(Boolean).join(' ');
  }
  if (entry.event === 'rejected') {
    const reason = str('reason');
    return reason === 'machine id mismatch' ? t('stations.logDetail.machineMismatch') : reason;
  }
  if (entry.event === 'timeout') return t('stations.logDetail.timeout');
  const message = str('message') || str('reason') || str('error');
  if (message) return message;
  return Object.keys(d).length ? JSON.stringify(d) : '';
}

function StationDetailDialog({
  station,
  onClose,
  onChanged,
  approveRequestId = null,
  groups,
}: {
  station: StationSummary;
  onClose: () => void;
  onChanged: () => void;
  approveRequestId?: string | null;
  groups: StationGroupSummary[];
}) {
  const { t, td } = useI18n();
  const { can } = useAuth();
  const toast = useToast();
  const fmt = useFormat();
  const canManage = can(PERMISSIONS.STATIONS_MANAGE);
  const canDevices = can(PERMISSIONS.DEVICES_MANAGE);
  const [editOpen, setEditOpen] = useState(false);
  // 0.20.0: this PC's own look and wallpaper.
  const [lookOpen, setLookOpen] = useState(false);
  const [confirm, setConfirm] = useState<
    'revoke' | 'reissue' | 'delete' | 'archive' | 'unarchive' | null
  >(null);
  const [busy, setBusy] = useState(false);
  // 0.17.0: the dialog opens on a few short facts; everything else waits behind "Advanced".
  const [view, setView] = useState<'standard' | 'advanced'>('standard');
  const status = station.isEnabled ? station.status : 'disabled';
  const device = station.device;

  // Device details (machine id, hardware, Wake-on-LAN, token actions) stay folded: the dialog is
  // for starting sessions first. The log shows the last few lines and loads more on demand.
  const [deviceOpen, setDeviceOpen] = useState(false);
  const [logLimit, setLogLimit] = useState(LOG_PAGE);
  const logs = useQuery({
    queryKey: ['stations', station.id, 'connection-logs', logLimit],
    queryFn: () =>
      api<ConnectionLogEntry[]>(`/stations/${station.id}/connection-logs`, {
        query: { limit: logLimit + 1 },
      }),
    placeholderData: (prev) => prev,
    enabled: view === 'advanced',
  });
  const logRows = (logs.data ?? []).slice(0, logLimit);
  const logHasMore = (logs.data?.length ?? 0) > logLimit;

  const run = async (action: () => Promise<void>, message: string) => {
    setBusy(true);
    try {
      await action();
      toast.success(message);
      onChanged();
      void logs.refetch();
      setConfirm(null);
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('common.errorGeneric'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Dialog
        open
        onClose={onClose}
        // 0.18.0: the standard view is deliberately small — session controls first, everything
        // else (device facts, logs, management) lives behind "Advanced".
        size={view === 'standard' ? 'md' : 'lg'}
        title={`${station.code} · ${station.name}`}
        description={station.group?.name ?? undefined}
        footer={
          <>
            {canManage && !station.archived && (
              <Button
                variant="danger"
                onClick={() => setConfirm('delete')}
                title={t('stations.deleteConfirmBody')}
                data-testid="station-delete"
              >
                <Trash2 size={14} /> {t('common.delete')}
              </Button>
            )}
            {canManage && !station.archived && (
              <Button onClick={() => setConfirm('archive')} data-testid="station-archive">
                <Archive size={14} /> {t('stations.archive')}
              </Button>
            )}
            {canManage && station.archived && (
              <Button
                variant="primary"
                onClick={() => setConfirm('unarchive')}
                data-testid="station-unarchive"
              >
                <ArchiveRestore size={14} /> {t('stations.unarchive')}
              </Button>
            )}
            <div style={{ flex: 1 }} />
            {canManage && (
              <Button onClick={() => setLookOpen(true)} data-testid="station-look">
                {t('stations.look.button')}
              </Button>
            )}
            {canManage && (
              <Button onClick={() => setEditOpen(true)}>{t('stations.editStation')}</Button>
            )}
            <Button
              onClick={() => setView((v) => (v === 'standard' ? 'advanced' : 'standard'))}
              aria-pressed={view === 'advanced'}
              title={
                view === 'standard'
                  ? t('stations.viewAdvancedHint')
                  : t('stations.viewStandardHint')
              }
              data-testid="station-view-toggle"
            >
              <SlidersHorizontal size={14} />{' '}
              {view === 'standard' ? t('stations.viewAdvanced') : t('stations.viewStandard')}
            </Button>
            <Button variant="primary" onClick={onClose}>
              {t('common.close')}
            </Button>
          </>
        }
      >
        {station.archived && (
          <Alert tone="warning" data-testid="station-archived-banner">
            {t('stations.archivedAt', {
              when: fmt.dateTime(station.archived.at),
              who: station.archived.byName ?? '—',
            })}
            {station.archived.reason ? ` — ${station.archived.reason}` : ''}
          </Alert>
        )}
        {view === 'standard' ? (
          <div className="stack">
            <div className="st-status" data-testid="station-status">
              <Badge tone={STATUS_TONE[status]}>{td(`stations.status.${status}`, status)}</Badge>
              <span>
                {device
                  ? device.online
                    ? t('stations.online')
                    : t('stations.offline')
                  : t('stations.noDevice')}
              </span>
              {station.group && (
                <span className="group-chip">
                  <span
                    aria-hidden
                    className="pc-map__zone-dot"
                    style={{ background: station.group.color }}
                  />
                  {station.group.name}
                </span>
              )}
            </div>
            <Card title={t('sessions.title')}>
              <SessionPanel
                station={station}
                onChanged={onChanged}
                approveRequestId={approveRequestId}
              />
            </Card>
            <Card testId="station-device">
              {device ? (
                <div className="st-device">
                  <div className="st-device__row" data-testid="station-device-row">
                    <span className="st-device__name">
                      <Monitor size={14} /> {device.hostname ?? '—'}
                    </span>
                    <Badge tone={device.online ? 'success' : 'default'} dot={device.online}>
                      {device.online ? t('stations.online') : t('stations.offline')}
                    </Badge>
                    {device.appVersion && (
                      <span className="st-device__meta" title={t('stations.clientVersion')}>
                        v{device.appVersion}
                      </span>
                    )}
                  </div>
                  {device.status === 'approved' && (
                    <DeviceCommands station={station} online={device.online} onDone={onChanged} />
                  )}
                </div>
              ) : (
                <EmptyState
                  icon={<Cpu size={22} />}
                  title={t('stations.noDevice')}
                  hint={t('stations.pendingHint')}
                />
              )}
            </Card>
          </div>
        ) : (
          <>
            <div className="st-status" data-testid="station-status">
              <Badge tone={STATUS_TONE[status]}>{td(`stations.status.${status}`, status)}</Badge>
              <span>
                {t('stations.enabled')}:{' '}
                <b>{station.isEnabled ? t('common.yes') : t('common.no')}</b>
              </span>
              <span>
                {t('common.created')}: <b>{fmt.dateTime(station.createdAt)}</b>
              </span>
              {station.notes && <span className="st-status__notes">{station.notes}</span>}
            </div>

            <div className="grid grid--2 st-grid">
              <Card title={t('sessions.title')}>
                <SessionPanel
                  station={station}
                  onChanged={onChanged}
                  approveRequestId={approveRequestId}
                />
              </Card>
              <div className="stack">
                <Card
                  title={t('stations.device')}
                  testId="station-device"
                  actions={
                    device ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setDeviceOpen((v) => !v)}
                        aria-expanded={deviceOpen}
                        data-testid="station-device-toggle"
                      >
                        {deviceOpen ? t('stations.deviceLess') : t('stations.deviceDetails')}
                        <ChevronDown
                          size={14}
                          style={{
                            transform: deviceOpen ? 'rotate(180deg)' : undefined,
                            transition: 'transform 0.15s',
                          }}
                        />
                      </Button>
                    ) : null
                  }
                >
                  {device ? (
                    <div className="st-device">
                      <div className="st-device__row" data-testid="station-device-row">
                        <span className="st-device__name">
                          <Monitor size={14} /> {device.hostname ?? '—'}
                        </span>
                        <Badge tone={device.online ? 'success' : 'default'} dot={device.online}>
                          {device.online ? t('stations.online') : t('stations.offline')}
                        </Badge>
                        {device.appVersion && (
                          <span className="st-device__meta" title={t('stations.clientVersion')}>
                            v{device.appVersion}
                          </span>
                        )}
                        {device.lastIp && (
                          <span className="st-device__meta mono" title={t('stations.ipAddress')}>
                            {device.lastIp}
                          </span>
                        )}
                        <span className="st-device__meta" title={t('stations.lastSeen')}>
                          {t('stations.lastSeen')}:{' '}
                          {device.lastSeenAt ? fmt.dateTime(device.lastSeenAt) : t('common.never')}
                        </span>
                      </div>
                      {device.status === 'approved' && (
                        <DeviceCommands
                          station={station}
                          online={device.online}
                          onDone={onChanged}
                        />
                      )}
                      {deviceOpen && (
                        <div className="st-device__more" data-testid="station-device-more">
                          <div className="st-device__facts">
                            <span className="muted">{t('stations.approved')}</span>
                            <span>{fmt.dateTime(device.approvedAt)}</span>
                            <span className="muted">{t('stations.machineId')}</span>
                            <span
                              className="mono"
                              style={{ fontSize: 11.5, wordBreak: 'break-all' }}
                            >
                              {device.machineId}
                            </span>
                          </div>
                          <div>
                            <div className="muted" style={{ marginBottom: 6 }}>
                              {t('stations.hw.title')}
                            </div>
                            <HardwareDetails device={device} />
                            {!device.hardware?.os && device.osInfo && (
                              <div className="faint" style={{ fontSize: 12, marginTop: 6 }}>
                                {device.osInfo}
                              </div>
                            )}
                          </div>
                          {device.status === 'approved' && (
                            <WakePanel station={station} onChanged={onChanged} />
                          )}
                          {canDevices && (
                            <div className="row row--wrap">
                              <Button size="sm" onClick={() => setConfirm('reissue')}>
                                <KeyRound size={14} /> {t('stations.reissueToken')}
                              </Button>
                              <Button
                                size="sm"
                                variant="danger"
                                onClick={() => setConfirm('revoke')}
                              >
                                <ShieldOff size={14} /> {t('stations.revokeDevice')}
                              </Button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  ) : (
                    <EmptyState
                      icon={<Cpu size={22} />}
                      title={t('stations.noDevice')}
                      hint={t('stations.pendingHint')}
                    />
                  )}
                </Card>

                <Card title={t('stations.connectionLog')} flush testId="station-log">
                  {logs.isLoading && <Loading />}
                  {logs.data && logs.data.length === 0 && (
                    <div className="empty">{t('stations.noConnectionLog')}</div>
                  )}
                  {logRows.length > 0 && (
                    <ul className="st-log">
                      {logRows.map((entry) => (
                        <li key={entry.id} className="st-log__row" data-testid="station-log-row">
                          <span className="st-log__time num">{fmt.dateTime(entry.occurredAt)}</span>
                          <Badge
                            tone={
                              entry.event === 'connected'
                                ? 'success'
                                : entry.event === 'error' || entry.event === 'rejected'
                                  ? 'danger'
                                  : 'default'
                            }
                          >
                            {td(`stations.events.${entry.event}`, entry.event)}
                          </Badge>
                          <span className="st-log__detail faint">{describeLog(entry, t)}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {logHasMore && (
                    <div className="st-log__more">
                      <Button
                        size="sm"
                        variant="ghost"
                        loading={logs.isFetching}
                        onClick={() => setLogLimit((n) => n + LOG_STEP)}
                        data-testid="station-log-more"
                      >
                        {t('stations.showMore')}
                      </Button>
                    </div>
                  )}
                </Card>
              </div>
            </div>
          </>
        )}
      </Dialog>

      {lookOpen && <StationLookDialog station={station} onClose={() => setLookOpen(false)} />}

      <StationFormDialog
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title={t('stations.editStation')}
        groups={groups}
        initial={{
          number: String(station.number),
          name: station.name,
          groupId: station.group?.id ?? '',
          notes: station.notes ?? '',
          isEnabled: station.isEnabled,
        }}
        onSubmit={async (values) => {
          await api<StationSummary>(`/stations/${station.id}`, { method: 'PATCH', body: values });
          toast.success(t('stations.updated', { code: station.code }));
          onChanged();
        }}
      />

      <ConfirmDialog
        open={confirm === 'revoke'}
        onClose={() => setConfirm(null)}
        title={t('stations.revokeDevice')}
        body={t('stations.revokeConfirm')}
        danger
        loading={busy}
        confirmLabel={t('stations.revokeDevice')}
        onConfirm={() =>
          void run(
            () => api<void>(`/devices/${device?.id}/revoke`, { method: 'POST' }),
            t('stations.revoked'),
          )
        }
      />
      <ConfirmDialog
        open={confirm === 'reissue'}
        onClose={() => setConfirm(null)}
        title={t('stations.reissueToken')}
        body={t('stations.reissueHint')}
        loading={busy}
        confirmLabel={t('stations.reissueToken')}
        onConfirm={() =>
          void run(
            () => api<void>(`/devices/${device?.id}/reissue-token`, { method: 'POST' }),
            t('stations.reissued'),
          )
        }
      />
      <ReasonDialog
        open={confirm === 'delete'}
        onClose={() => setConfirm(null)}
        title={t('stations.deleteConfirmTitle', { code: station.code })}
        body={t('stations.deleteConfirmBody')}
        confirmLabel={t('common.delete')}
        danger
        loading={busy}
        onConfirm={(reason) =>
          void run(async () => {
            await api<void>(`/stations/${station.id}`, { method: 'DELETE', body: { reason } });
            onClose();
          }, t('stations.deleted'))
        }
      />
      <ReasonDialog
        open={confirm === 'archive'}
        onClose={() => setConfirm(null)}
        title={t('stations.archiveTitle', { code: station.code })}
        body={t('stations.archiveBody')}
        confirmLabel={t('stations.archive')}
        loading={busy}
        onConfirm={(reason) =>
          void run(async () => {
            await api<void>(`/stations/${station.id}/archive`, {
              method: 'POST',
              body: { reason },
            });
            // The station left the floor: drop the ?open= param, so it does not reopen when
            // archived PCs are shown again.
            onClose();
          }, t('stations.archivedDone'))
        }
      />
      <ConfirmDialog
        open={confirm === 'unarchive'}
        onClose={() => setConfirm(null)}
        title={t('stations.unarchiveTitle', { code: station.code })}
        body={t('stations.unarchiveBody')}
        loading={busy}
        confirmLabel={t('stations.unarchive')}
        onConfirm={() =>
          void run(
            () => api<void>(`/stations/${station.id}/unarchive`, { method: 'POST' }),
            t('stations.unarchivedDone'),
          )
        }
      />
    </>
  );
}

/**
 * Archive PC / delete (0.17.0): both need a written reason — it is kept on the station row and in
 * the audit log, so months later anyone can see why a PC left the floor.
 */
function ReasonDialog({
  open,
  onClose,
  title,
  body,
  confirmLabel,
  danger,
  loading,
  onConfirm,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  body: string;
  confirmLabel: string;
  danger?: boolean;
  loading?: boolean;
  onConfirm: (reason: string) => void;
}) {
  const { t } = useI18n();
  const [reason, setReason] = useState('');
  useEffect(() => {
    if (open) setReason('');
  }, [open]);
  const valid = reason.trim().length >= 3;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="sm"
      title={title}
      description={body}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            disabled={!valid}
            loading={loading}
            data-testid="reason-confirm"
            onClick={() => onConfirm(reason.trim())}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      <Field
        label={t('stations.reason')}
        hint={reason.trim().length > 0 && !valid ? t('stations.reasonShort') : undefined}
      >
        {(id) => (
          <Textarea
            id={id}
            rows={2}
            maxLength={300}
            autoFocus
            value={reason}
            placeholder={t('stations.reasonPlaceholder')}
            onChange={(e) => setReason(e.target.value)}
            data-testid="reason-input"
          />
        )}
      </Field>
    </Dialog>
  );
}

const COMMAND_LABEL = {
  lock: 'stations.commands.lock',
  unlock: 'stations.commands.unlock',
  'message.show': 'stations.commands.messageShow',
  'power.restart': 'stations.commands.powerRestart',
  'power.shutdown': 'stations.commands.powerShutdown',
  'update.apply': 'stations.commands.updateApply',
  'wol.configure': 'stations.commands.wolConfigure',
  'tasks.end': 'stations.commands.tasksEnd',
  'volume.set': 'stations.volume.title',
  'game.cs2': 'stations.cs2.title',
} as const;

/** Lock / unlock / message / power / update — each one is a server command acknowledged by the PC. */
function DeviceCommands({
  station,
  online,
  onDone,
}: {
  station: StationSummary;
  online: boolean;
  onDone: () => void;
}) {
  const { t } = useI18n();
  const { can } = useAuth();
  const toast = useToast();
  const [messageOpen, setMessageOpen] = useState(false);
  const [text, setText] = useState('');
  const [confirmPower, setConfirmPower] = useState<'power.restart' | 'power.shutdown' | null>(null);
  const canControl = can(PERMISSIONS.STATIONS_CONTROL);
  const canPower = can(PERMISSIONS.STATIONS_POWER);
  const canDevices = can(PERMISSIONS.DEVICES_MANAGE);

  const send = useMutation({
    mutationFn: (body: StationCommandRequest) =>
      api<StationCommandResponse>(`/stations/${station.id}/command`, { method: 'POST', body }),
    onSuccess: (r) => {
      if (r.ok) toast.success(t('stations.commandOk', { command: t(COMMAND_LABEL[r.command]) }));
      else toast.error(t('stations.commandFailed', { error: r.error ?? '' }));
      setMessageOpen(false);
      setConfirmPower(null);
      setText('');
      onDone();
    },
    onError: (err) => toast.error(err instanceof ApiError ? err.message : t('common.errorGeneric')),
  });

  // End Task (0.17.0): the last run on this PC, kept by the server until the next session
  // starts — it is what tells the desk whether the games are already closed.
  const ended = station.device?.tasksEnded ?? null;
  const endedText = !ended
    ? ''
    : ended.status === 'pending'
      ? t('stations.tasksEnd.pending')
      : [
          ended.closed.length > 0 ? t('stations.tasksEnd.closed', { n: ended.closed.length }) : '',
          ended.failed.length > 0 ? t('stations.tasksEnd.failed', { n: ended.failed.length }) : '',
          ended.closed.length === 0 && ended.failed.length === 0
            ? t('stations.tasksEnd.notRunning', { n: ended.notRunning.length })
            : '',
        ]
          .filter(Boolean)
          .join(' · ');
  const endedDetail = !ended
    ? ''
    : [
        ended.closed.length > 0 ? `✓ ${ended.closed.join(', ')}` : '',
        ended.notRunning.length > 0 ? `– ${ended.notRunning.join(', ')}` : '',
        ended.failed.length > 0 ? `✕ ${ended.failed.join('; ')}` : '',
      ]
        .filter(Boolean)
        .join('\n');

  if (!canControl) return null;
  const disabled = !online || send.isPending;
  // One compact row: icon buttons with the command name as tooltip (the dialog is for sessions
  // first — the device block must stay small).
  const cmd = (label: string, icon: ReactNode, onClick: () => void, testId?: string) => (
    <Button
      size="sm"
      icon
      disabled={disabled}
      onClick={onClick}
      title={label}
      aria-label={label}
      data-testid={testId}
    >
      {icon}
    </Button>
  );
  return (
    <div className="st-commands" title={online ? undefined : t('stations.commandsOffline')}>
      {cmd(
        t('stations.commands.lock'),
        <Lock size={15} />,
        () => send.mutate({ command: 'lock' }),
        'device-cmd-lock',
      )}
      {cmd(
        t('stations.commands.unlock'),
        <LockOpen size={15} />,
        () => send.mutate({ command: 'unlock' }),
        'device-cmd-unlock',
      )}
      {cmd(t(COMMAND_LABEL['message.show']), <MessageSquare size={15} />, () =>
        setMessageOpen(true),
      )}
      {cmd(
        ended ? `${t(COMMAND_LABEL['tasks.end'])} — ${endedText}` : t(COMMAND_LABEL['tasks.end']),
        <OctagonX size={15} />,
        () => send.mutate({ command: 'tasks.end' }),
        'device-cmd-tasks',
      )}
      {canPower &&
        cmd(t(COMMAND_LABEL['power.restart']), <RotateCcw size={15} />, () =>
          setConfirmPower('power.restart'),
        )}
      {canPower &&
        cmd(t(COMMAND_LABEL['power.shutdown']), <Power size={15} />, () =>
          setConfirmPower('power.shutdown'),
        )}
      {canDevices &&
        cmd(t(COMMAND_LABEL['update.apply']), <DownloadCloud size={15} />, () =>
          send.mutate({ command: 'update.apply' }),
        )}
      {ended && (
        <span
          className="st-commands__tasks"
          data-status={ended.status}
          data-testid="device-tasks-state"
          title={endedDetail}
        >
          <OctagonX size={12} />
          {endedText}
          <em>{t(`stations.tasksEnd.${ended.trigger === 'auto' ? 'automatic' : 'byStaff'}`)}</em>
        </span>
      )}
      {station.device?.widget && <WidgetReport report={station.device.widget} />}
      {!online && <span className="st-commands__offline">{t('stations.commandsOffline')}</span>}
      <Dialog
        open={messageOpen}
        onClose={() => setMessageOpen(false)}
        size="sm"
        title={t(COMMAND_LABEL['message.show'])}
        footer={
          <>
            <Button onClick={() => setMessageOpen(false)}>{t('common.cancel')}</Button>
            <Button
              variant="primary"
              loading={send.isPending}
              disabled={!text.trim()}
              onClick={() =>
                send.mutate({ command: 'message.show', text: text.trim(), durationSeconds: 20 })
              }
            >
              {t('stations.sendMessage')}
            </Button>
          </>
        }
      >
        <Field label={t('stations.messageText')}>
          {(id) => (
            <Input
              id={id}
              autoFocus
              maxLength={300}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={t('stations.messagePlaceholder')}
            />
          )}
        </Field>
      </Dialog>
      {confirmPower && (
        <ConfirmDialog
          open
          danger
          title={t(COMMAND_LABEL[confirmPower])}
          body={t('stations.powerConfirm', { code: station.code })}
          confirmLabel={t(COMMAND_LABEL[confirmPower])}
          loading={send.isPending}
          onClose={() => setConfirmPower(null)}
          onConfirm={() => send.mutate({ command: confirmPower })}
        />
      )}
    </div>
  );
}

/** The hover preview card, when the hovered PC is in the list. */
function HoverCard({
  hover,
  station,
  feed,
  canPreview,
  fetchedAt,
}: {
  hover: { id: string; rect: DOMRect };
  station: StationSummary | undefined;
  feed: ReturnType<typeof useLivePreview>;
  canPreview: boolean;
  fetchedAt: number;
}) {
  if (!station) return null;
  return (
    <>
      {canPreview && <LivePreviewCard station={station} rect={hover.rect} feed={feed} />}
      <HoverInfo station={station} rect={hover.rect} fetchedAt={fetchedAt} />
    </>
  );
}

/**
 * What the PC says about its countdown widget, in words the desk can act on (0.35.1): hidden by
 * the owner's own setting, covered by a game in exclusive fullscreen, or simply visible.
 */
function WidgetReport({ report }: { report: { ok: boolean; detail: string } }) {
  const { t } = useI18n();
  const game = report.detail.startsWith('fullscreen-app:')
    ? report.detail.slice('fullscreen-app:'.length)
    : null;
  const label = report.ok
    ? t('stations.widgetOk')
    : report.detail === 'hidden-for-game'
      ? t('stations.widgetHiddenForGame')
      : game !== null
        ? t('stations.widgetCovered')
        : t('stations.widgetHidden');
  const why = report.ok
    ? report.detail
    : report.detail === 'hidden-for-game'
      ? t('stations.widgetHiddenForGameHint')
      : game !== null
        ? t('stations.widgetCoveredHint', { game })
        : report.detail;
  return (
    <span
      className="st-commands__widget"
      data-ok={report.ok ? 'true' : 'false'}
      data-testid="device-widget"
      title={`${label} · ${why}`}
    >
      <MonitorCheck size={12} />
      {label}
    </span>
  );
}
