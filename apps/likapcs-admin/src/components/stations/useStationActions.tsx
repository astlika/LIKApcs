import { sessionProductsRequirePayment } from '../sessions/session-cart';
/**
 * Everything a cashier can do to the selected PC(s), as one list of actions that drives the big
 * action bar, the right-click menu and keyboard shortcuts. Each action is a server call; the PC
 * only mirrors the result (and acknowledges commands).
 *
 * With several PCs selected (marquee / Ctrl+click on the map) the stateless actions — start,
 * lock/unlock, message, restart, shutdown — are sent to every selected PC in parallel and the
 * outcome is summarised in one toast. Session actions that need a bill (end, extend,
 * cancellation) stay single-PC: each one has its own amount and payment.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  ArrowLeft,
  CalendarClock,
  Clock,
  Gift,
  Info,
  Lock,
  LockOpen,
  MessageSquare,
  MonitorPlay,
  Tag,
  OctagonX,
  Pause,
  Play,
  Banknote,
  ShoppingBag,
  Minus,
  Plus,
  Power,
  Tags,
  UserRound,
  RotateCcw,
  Square,
  Image as ImageIcon,
  Timer,
  Volume2,
  Keyboard,
  Gamepad2,
  Wallet,
  XCircle,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import {
  PERMISSIONS,
  wakeReadiness,
  type GamingPackageSummary,
  type CustomerSummary,
  type SalePaymentInput,
  type SessionMutationResponse,
  type SessionQuoteResponse,
  type SessionSummary,
  type StationCommandRequest,
  type StationCommandResponse,
  type StationSummary,
  type StationWakeResponse,
  type TimeCreditSummary,
  type WakeIssue,
} from '@likapcs/shared';
import { api, ApiError } from '../../lib/api';
import { useEnterSubmits } from '../../lib/enter-submit';
import { liveSessionPrice, projectSession } from '../../lib/session-time';
import { clockLabel } from '../../lib/station-board';
import { summarizeBulk, type BulkOutcome as BulkOutcomeOf } from '../../lib/map-selection';
import { awaitingAmountCents } from '../../lib/pay-all';
import { creditHolder, groupCredits, planEach, planSplit } from '../../lib/time-credit-assign';
import { useFormat } from '../../lib/format';
import { useI18n } from '../../i18n';
import { useAuth } from '../../state/auth';
import { useToast } from '../../state/toast';
import { isShiftRequired, useShiftGuard } from '../../state/shift-guard';
import { CustomerPicker } from '../customers/CustomerPicker';
import { CardScan, MemberPriceNote } from '../memberships/Memberships';
import { takeScannedCustomer } from '../../lib/membership';
import { TenderPanel, useTender } from '../payments/TenderPanel';
import { allocatePayments } from '../../lib/allocate-payments';
import { BulkMinutesDialog } from '../sessions/BulkMinutesDialog';
import { AddToSessionDialog } from '../sessions/AddToSessionDialog';
import { useAwaitingPayment } from '../sessions/AwaitingPayment';
import { PaySessionsDialog } from '../sessions/PaySessionsDialog';
import { SessionCustomerDialog } from '../sessions/SessionCustomer';
import { BulkRemoveTimeDialog } from '../sessions/BulkRemoveTimeDialog';
import { BulkSettleDialog } from '../sessions/BulkSettleDialog';
import { BulkWallpaperDialog } from './BulkWallpaperDialog';
import { VolumeDialog } from './VolumeDialog';
import { KeyboardDialog } from './KeyboardDialog';
import { Cs2Dialog } from './Cs2Dialog';
import { BulkStopDialog } from '../sessions/BulkStopDialog';
import { SessionPaidDialog, type SessionPaid } from '../sessions/SessionPaidDialog';
import {
  CancelSessionDialog,
  EndSessionDialog,
  ExtendSessionDialog,
  RemoveTimeDialog,
  notifyClientAck,
  paidFrom,
  useNow,
} from '../sessions/SessionPanel';
import { OfferSellDialog, useOffers } from '../pos/Offers';
import { Button, ConfirmDialog, Dialog, Field, Input, Kbd, Loading } from '../ui/primitives';

export type StationActionId =
  | 'start'
  | 'end'
  | 'pause'
  | 'resume'
  | 'extend'
  | 'offer'
  | 'remove-time'
  | 'settle'
  | 'pay'
  | 'customer'
  | 'add-items'
  | 'wallpaper'
  | 'volume'
  | 'keyboard'
  | 'cs2'
  | 'gift'
  | 'pc-name'
  | 'cancel'
  | 'lock'
  | 'unlock'
  | 'message'
  | 'restart'
  | 'shutdown'
  | 'wake'
  | 'tasks'
  | 'remote'
  | 'details';

/** Offline PC with a MAC on record — the only kind a magic packet can help. */
export function isWakeable(s: StationSummary): boolean {
  return !!s.device && !s.device.online && !!wakeReadiness(s.device.hardware, s.device.lastIp).mac;
}

export interface StationAction {
  id: StationActionId;
  label: string;
  icon: LucideIcon;
  /** Shown in the main bar (others only in the context menu). */
  bar: boolean;
  enabled: boolean;
  tone?: 'primary' | 'danger' | 'warning';
  shortcut?: string;
  /** Why it is disabled (tooltip). */
  hint?: string;
  /**
   * End Task (0.17.0): the action stays in the bar and shows its own state — pressed once the
   * programs were closed on this PC (until the next session starts), not pressed before.
   */
  pressed?: boolean;
}

type BulkOutcome = BulkOutcomeOf<StationSummary>;

type Flow =
  | { kind: 'start' }
  | { kind: 'end'; sessionId: string }
  | { kind: 'extend'; sessionId: string; gift?: boolean }
  | { kind: 'remove-time'; sessionId: string }
  | { kind: 'cancel'; sessionId: string }
  | { kind: 'message' }
  | { kind: 'wake-confirm' }
  | { kind: 'pc-name'; sessionId: string }
  | { kind: 'bulk-minutes' }
  | { kind: 'bulk-end' }
  | { kind: 'bulk-remove-time' }
  | { kind: 'bulk-settle' }
  | { kind: 'bulk-wallpaper' }
  | { kind: 'volume' }
  | { kind: 'keyboard' }
  | { kind: 'cs2' }
  /** 0.36.0: one receipt for these sessions (running or ended), at any time. */
  | { kind: 'pay'; sessionIds: string[] }
  /** 0.36.0: the registered customer of the running session(s). */
  | { kind: 'customer' }
  | { kind: 'add-items'; sessionId: string }
  /** 0.36.0: an offer (products + minutes at one price) sold for this PC. */
  | { kind: 'offer' }
  | { kind: 'power'; command: 'power.restart' | 'power.shutdown' }
  /** Money changed hands: change / receipt / Print / Finish, like the POS. */
  | { kind: 'paid'; paid: SessionPaid }
  | null;

/** 0.32.0: a start refused because a reservation holds the PC; `retry` starts it once confirmed. */
interface ReservationConflict {
  details: { customerName: string; startsAt: string; toleranceMinutes: number };
  retry: () => void;
}

export function useStationActions(
  station: StationSummary | null,
  onChanged: () => void,
  onDetails: (id: string) => void,
  /** Current multi-selection; when it holds more than one PC, bulk-capable actions target all. */
  targets: StationSummary[] = [],
): {
  actions: StationAction[];
  primary: StationActionId | null;
  run: (id: StationActionId) => void;
  busy: boolean;
  dialogs: ReactNode;
  /** True when actions apply to several PCs. */
  multi: boolean;
} {
  const { t, language } = useI18n();
  const { can } = useAuth();
  const fmt = useFormat();
  const toast = useToast();
  const shiftGuard = useShiftGuard();
  const queryClient = useQueryClient();
  const [flow, setFlow] = useState<Flow>(null);
  const canControl = can(PERMISSIONS.STATIONS_CONTROL);
  // 0.36.0: offers are sold from the PC too — the action shows once an offer is on sale.
  const canSell = can(PERMISSIONS.POS_SELL);
  const offerCount = (useOffers('active').data ?? []).filter((o) => o.minutes > 0).length;
  const canGift = can(PERMISSIONS.STATIONS_GIFT);
  const canDiscount = can(PERMISSIONS.POS_DISCOUNT);
  const canManageStations = can(PERMISSIONS.STATIONS_MANAGE);
  const canPower = can(PERMISSIONS.STATIONS_POWER);
  const canRemote = can(PERMISSIONS.REMOTE_VIEW);
  const navigate = useNavigate();
  const group = useMemo<StationSummary[]>(
    () => (targets.length > 1 ? targets : station ? [station] : []),
    [targets, station],
  );
  const multi = group.length > 1;

  const refresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: ['sessions'] });
    onChanged();
  }, [queryClient, onChanged]);

  const pcNameAct = useMutation({
    mutationFn: ({ sessionId, pcLabel }: { sessionId: string; pcLabel: string | null }) =>
      api(`/sessions/${sessionId}/pc-label`, { method: 'PATCH', body: { pcLabel } }),
    onSuccess: () => {
      toast.success(t('map.pcNameSaved'));
      setFlow(null);
      refresh();
    },
    onError: (err) => toast.error(err instanceof ApiError ? err.message : t('common.errorGeneric')),
  });

  const sessionAct = useMutation({
    mutationFn: ({
      sessionId,
      action,
      body,
    }: {
      sessionId: string;
      action: string;
      body?: Record<string, unknown>;
    }) =>
      api<SessionMutationResponse>(`/sessions/${sessionId}/${action}`, {
        method: 'POST',
        body: body ?? {},
      }),
    onSuccess: (result, { action }) => {
      const messages: Record<string, string> = {
        gift: t('sessions.gifted'),
        pause: t('sessions.paused'),
        resume: t('sessions.resumed'),
        extend: t('sessions.extended'),
        'remove-time': t('sessions.timeRemoved'),
        end: result.session.awaitingPayment
          ? t('sessions.endedAwaiting', {
              // What still waits at the desk: unpaid time and the products on the bill.
              total: fmt.money(awaitingAmountCents(result.session)),
            })
          : t('sessions.ended', {
              // What was taken now (the receipt's total, products included) when there is one.
              total: fmt.money(
                result.payment?.totalCents ??
                  result.session.finalPriceCents ??
                  result.session.currentPriceCents,
              ),
            }),
        cancel: t('sessions.cancelled'),
      };
      toast.success(messages[action] ?? t('common.saving'));
      notifyClientAck(result, toast, t);
      const paid = paidFrom(result);
      setFlow(paid ? { kind: 'paid', paid } : null);
      refresh();
    },
    onError: (err, variables) => {
      if (shiftGuard.handle(err, () => sessionAct.mutate(variables))) return;
      toast.error(err instanceof ApiError ? err.message : t('common.errorGeneric'));
    },
  });
  const command = useMutation({
    mutationFn: ({ stationId, body }: { stationId: string; body: StationCommandRequest }) =>
      api<StationCommandResponse>(`/stations/${stationId}/command`, { method: 'POST', body }),
    onSuccess: (r) => {
      const labels: Record<string, string> = {
        lock: t('stations.commands.lock'),
        unlock: t('stations.commands.unlock'),
        'message.show': t('stations.commands.messageShow'),
        'power.restart': t('stations.commands.powerRestart'),
        'power.shutdown': t('stations.commands.powerShutdown'),
        'update.apply': t('stations.commands.updateApply'),
        'tasks.end': t('stations.commands.tasksEnd'),
      };
      if (r.ok) toast.success(t('stations.commandOk', { command: labels[r.command] ?? r.command }));
      else toast.error(t('stations.commandFailed', { error: r.error ?? '' }));
      setFlow(null);
      onChanged();
    },
    onError: (err) => toast.error(err instanceof ApiError ? err.message : t('common.errorGeneric')),
  });
  // Wake-on-LAN: the server sends the magic packet; one toast per outcome.
  const issueText = useCallback(
    (issues: WakeIssue[]) => issues.map((i) => t(`stations.wake.issue.${i}`)).join(', '),
    [t],
  );
  const wake = useMutation({
    mutationFn: (stationId: string) =>
      api<StationWakeResponse>(`/stations/${stationId}/wake`, { method: 'POST' }),
    onSuccess: (r) => {
      if (r.warnings.length === 0) toast.success(t('stations.wake.sent', { code: r.code }));
      else
        toast.toast(
          'warning',
          t('stations.wake.sentWarn', { code: r.code, issues: issueText(r.warnings) }),
        );
      onChanged();
    },
    onError: (err) => toast.error(err instanceof ApiError ? err.message : t('common.errorGeneric')),
  });
  const wakeMany = useMutation({
    mutationFn: async (): Promise<BulkOutcome[]> =>
      Promise.all(
        group.filter(isWakeable).map(async (s): Promise<BulkOutcome> => {
          try {
            await api<StationWakeResponse>(`/stations/${s.id}/wake`, { method: 'POST' });
            return { station: s, ok: true };
          } catch (err) {
            return {
              station: s,
              ok: false,
              error: err instanceof ApiError ? err.message : String(err),
            };
          }
        }),
      ),
    onSuccess: (results) => {
      const sum = summarizeBulk(results);
      if (sum.failed === 0) toast.success(t('stations.wake.sentMany', { n: sum.ok }));
      else
        toast.error(
          t('stations.wake.sentManyPartial', {
            ok: sum.ok,
            skipped: sum.failed,
            codes: sum.failedCodes.join(', '),
          }),
        );
      onChanged();
    },
  });
  const sessionMany = useMutation({
    mutationFn: async (action: 'pause' | 'resume'): Promise<BulkOutcome[]> =>
      Promise.all(
        group
          .filter((s) => s.activeSession?.status === (action === 'pause' ? 'active' : 'paused'))
          .map(async (s): Promise<BulkOutcome> => {
            try {
              const result = await api<SessionMutationResponse>(
                `/sessions/${s.activeSession!.id}/${action}`,
                { method: 'POST', body: {} },
              );
              notifyClientAck(result, toast, t);
              return { station: s, ok: true };
            } catch (err) {
              return {
                station: s,
                ok: false,
                error: err instanceof Error ? err.message : String(err),
              };
            }
          }),
      ),
    onSuccess: (results, action) => {
      const sum = summarizeBulk(results);
      const command = t(action === 'pause' ? 'sessions.pause' : 'sessions.resume');
      if (sum.failed === 0) toast.success(t('stations.bulkOk', { command, n: sum.ok }));
      else
        toast.error(
          t('stations.bulkPartial', {
            command,
            ok: sum.ok,
            failed: sum.failed,
            codes: sum.failedCodes.join(', '),
          }),
        );
      refresh();
    },
  });
  // Same command to every online PC of the selection, in parallel; one toast with the outcome.
  const commandMany = useMutation({
    mutationFn: async (body: StationCommandRequest): Promise<BulkOutcome[]> =>
      Promise.all(
        group
          .filter((s) => s.device?.online)
          .map(async (s): Promise<BulkOutcome> => {
            try {
              const r = await api<StationCommandResponse>(`/stations/${s.id}/command`, {
                method: 'POST',
                body,
              });
              return { station: s, ok: r.ok, error: r.error ?? undefined };
            } catch (err) {
              return {
                station: s,
                ok: false,
                error: err instanceof ApiError ? err.message : String(err),
              };
            }
          }),
      ),
    onSuccess: (results, body) => {
      const labels: Record<string, string> = {
        lock: t('stations.commands.lock'),
        unlock: t('stations.commands.unlock'),
        'message.show': t('stations.commands.messageShow'),
        'power.restart': t('stations.commands.powerRestart'),
        'power.shutdown': t('stations.commands.powerShutdown'),
        'tasks.end': t('stations.commands.tasksEnd'),
      };
      const sum = summarizeBulk(results);
      const command = labels[body.command] ?? body.command;
      if (sum.failed === 0) toast.success(t('stations.bulkOk', { command, n: sum.ok }));
      else
        toast.error(
          t('stations.bulkPartial', {
            command,
            ok: sum.ok,
            failed: sum.failed,
            codes: sum.failedCodes.join(', '),
          }),
        );
      setFlow(null);
      onChanged();
    },
  });

  const live = station?.activeSession ?? null;
  const online = !!station?.device?.online;
  // 0.36.0 — "Paguaj": the sessions of the selection that can owe something — the running ones
  // and the ended ones whose bill waits at the desk.
  const waiting = useAwaitingPayment(canControl);
  const payIds = useMemo(() => {
    const stationIds = new Set(group.map((s) => s.id));
    const running = group.flatMap((s) => (s.activeSession ? [s.activeSession.id] : []));
    const ended = (waiting.data?.items ?? [])
      .filter((x) => x.stationId && stationIds.has(x.stationId))
      .map((x) => x.id);
    return [...new Set([...running, ...ended])];
  }, [group, waiting.data]);
  /** Something is owed for sure (open time always is); otherwise the button says "nothing". */
  const groupOwes = group.some(
    (s) =>
      s.awaitingPayment.count > 0 ||
      s.orders.openCents > 0 ||
      (!!s.activeSession &&
        (s.activeSession.dueCents > 0 || s.activeSession.billingMode === 'postpaid')),
  );
  const enabled = !!station?.isEnabled;
  const unlockable =
    online && !live && (station?.status === 'available' || station?.status === 'locked');
  const wakeable = !!station && isWakeable(station);
  // Bulk eligibility: what the selection as a whole can do.
  const groupOnline = group.filter((s) => s.device?.online).length;
  const groupWakeable = group.filter(isWakeable).length;
  const groupStartable = group.filter((s) => s.isEnabled && !s.activeSession).length;
  const groupWithSession = group.filter((s) => s.activeSession).length;
  const groupActive = group.filter((s) => s.activeSession?.status === 'active').length;
  const groupPaused = group.filter((s) => s.activeSession?.status === 'paused').length;
  const groupUnlockable =
    groupOnline > 0 &&
    group
      .filter((s) => s.device?.online)
      .every((s) => !s.activeSession && (s.status === 'available' || s.status === 'locked'));
  // End Task state: pressed when the PC already closed the programs (the server clears it when
  // the next session starts). With several PCs: pressed only when every online one has run it.
  const tasksPressed = !!station?.device?.tasksEnded;
  const groupTasksPressed =
    groupOnline > 0 && group.filter((s) => s.device?.online).every((s) => !!s.device?.tasksEnded);

  const actions = useMemo<StationAction[]>(() => {
    if (!station) return [];
    const offlineHint = t('stations.commandsOffline');
    if (multi) {
      // Several PCs: only the actions that make sense for all of them at once.
      const n = group.length;
      const noneOnline = groupOnline === 0;
      const singleOnly = t('map.singleOnly');
      const bulk: StationAction[] = [
        {
          id: 'start',
          label: `${t('map.start')} (${groupStartable})`,
          icon: Play,
          bar: true,
          enabled: canControl && groupStartable > 0,
          tone: 'primary',
          shortcut: 'Enter',
          hint: groupStartable === 0 ? t('map.noneStartable') : undefined,
        },
        {
          // 0.19.4: "Ndalo" works for the whole selection (one confirm, nothing charged now).
          id: 'end',
          label: `${t('map.stop')} (${groupWithSession})`,
          icon: Square,
          bar: true,
          enabled: canControl && groupWithSession > 0,
          tone: 'danger',
          hint: groupWithSession === 0 ? t('map.noneWithSession') : undefined,
        },
        {
          id: 'pause',
          label: `${t('sessions.pause')} (${groupActive})`,
          icon: Pause,
          bar: false,
          enabled: canControl && groupActive > 0 && !sessionMany.isPending,
          tone: 'warning',
        },
        {
          id: 'resume',
          label: `${t('sessions.resume')} (${groupPaused})`,
          icon: Play,
          bar: false,
          enabled: canControl && groupPaused > 0 && !sessionMany.isPending,
        },
        // 0.36.0: what a cashier does all day comes first — these six are the inline buttons.
        {
          // 0.18.0: "+ minutes" now works for the whole selection — one dialog, one server call,
          // a per-PC outcome summary (stations without a live session are reported as skipped).
          id: 'extend',
          label: `${t('map.addTime')} (${n})`,
          icon: Plus,
          bar: true,
          enabled: canControl && groupWithSession > 0,
          hint: groupWithSession === 0 ? t('map.noneWithSession') : undefined,
        },
        {
          // 0.36.0: one receipt for the selection, at any time; running sessions go on.
          id: 'pay',
          label: `${t('map.pay')} (${payIds.length})`,
          icon: Banknote,
          bar: true,
          enabled: canControl && payIds.length > 0 && groupOwes,
          tone: 'primary',
          hint: payIds.length === 0 || !groupOwes ? t('map.payNothing') : undefined,
        },
        {
          // 0.36.0: the registered customer for every running session of the selection.
          id: 'customer',
          label: `${t('map.customer')} (${groupWithSession})`,
          icon: UserRound,
          bar: true,
          enabled: canControl && groupWithSession > 0,
          hint: groupWithSession === 0 ? t('map.noneWithSession') : undefined,
        },
        {
          // "Zbrit kohën" for the whole selection: same minutes off each running session.
          id: 'remove-time',
          label: `${t('sessions.removeTime')} (${groupWithSession})`,
          icon: Minus,
          bar: true,
          enabled: canControl && groupWithSession > 0,
          hint: groupWithSession === 0 ? t('map.noneWithSession') : undefined,
        },
        {
          // 0.23.0: a fixed payment or a discount for the whole selection.
          id: 'settle',
          label: `${t('map.settle')} (${groupWithSession})`,
          icon: Wallet,
          bar: true,
          enabled: canControl && canDiscount && groupWithSession > 0,
          hint:
            groupWithSession === 0
              ? t('map.noneWithSession')
              : !canDiscount
                ? t('map.settleNeedsDiscount')
                : undefined,
        },
        {
          // 0.23.0: one picture for the selection (or all PCs): lock screen or Windows desktop.
          id: 'wallpaper',
          label: `${t('map.wallpaper')} (${n})`,
          icon: ImageIcon,
          bar: true,
          enabled: canManageStations && n > 0,
        },
        {
          id: groupUnlockable ? 'unlock' : 'lock',
          label: `${groupUnlockable ? t('stations.commands.unlock') : t('stations.commands.lock')} (${groupOnline})`,
          icon: groupUnlockable ? LockOpen : Lock,
          bar: true,
          enabled: canControl && !noneOnline,
          hint: noneOnline ? offlineHint : undefined,
        },
        {
          id: 'cs2',
          label: t('stations.cs2.title'),
          icon: Gamepad2,
          bar: true,
          enabled: canControl && groupOnline > 0,
        },
        {
          id: 'keyboard',
          label: t('stations.keyboardEditor.title'),
          icon: Keyboard,
          bar: false,
          enabled: canControl,
        },
        {
          id: 'volume',
          label: t('stations.volume.title'),
          icon: Volume2,
          bar: false,
          enabled: canControl && groupOnline > 0,
          hint: noneOnline ? offlineHint : undefined,
        },
        {
          id: 'message',
          label: `${t('map.message')} (${groupOnline})`,
          icon: MessageSquare,
          bar: true,
          enabled: canControl && !noneOnline,
          hint: noneOnline ? offlineHint : undefined,
        },
        {
          id: 'tasks',
          label: `${t('map.endTasks')} (${groupOnline})`,
          icon: OctagonX,
          bar: true,
          enabled: canControl && !noneOnline,
          hint: noneOnline ? offlineHint : t('map.endTasksHint'),
          pressed: groupTasksPressed,
        },
        {
          id: 'restart',
          label: `${t('map.restart')} (${groupOnline})`,
          icon: RotateCcw,
          bar: true,
          enabled: canPower && !noneOnline,
          hint: noneOnline ? offlineHint : undefined,
        },
        {
          id: 'shutdown',
          label: `${t('map.shutdown')} (${groupOnline})`,
          icon: Power,
          bar: true,
          enabled: canPower && !noneOnline,
          hint: noneOnline ? offlineHint : undefined,
        },
        {
          id: 'wake',
          label: `${t('map.wake')} (${groupWakeable})`,
          icon: Zap,
          bar: groupWakeable > 0,
          enabled: canPower && groupWakeable > 0,
          hint: groupWakeable === 0 ? t('stations.wake.noMac') : undefined,
        },
        {
          id: 'details',
          label: t('common.details'),
          icon: Info,
          bar: true,
          enabled: false,
          hint: `${singleOnly} (${n})`,
        },
      ];
      return bulk;
    }
    const list: StationAction[] = [
      {
        id: 'start',
        label: t('map.start'),
        icon: Play,
        bar: !live,
        enabled: canControl && enabled && !live,
        tone: 'primary',
        shortcut: 'Enter',
      },
      {
        id: 'end',
        label: t('map.stop'),
        icon: Square,
        bar: !!live,
        enabled: canControl && !!live,
        tone: 'danger',
        shortcut: 'Enter',
      },
      {
        id: 'extend',
        label: t('map.addTime'),
        icon: Plus,
        bar: true,
        // Prepaid and end pay reserve time; open time (postpaid) runs until stopped.
        enabled: canControl && !!live && live.billingMode !== 'postpaid',
        hint: live && live.billingMode === 'postpaid' ? t('map.addTimePostpaid') : undefined,
      },
      ...(canSell && canControl && offerCount > 0
        ? [
            {
              // 0.36.0: an offer for this PC — it starts, or its session gets the minutes, when
              // it is paid. Not on open time: that session takes no prepaid minutes.
              id: 'offer' as const,
              label: t('map.offer'),
              icon: Tags,
              bar: true,
              enabled: enabled && live?.billingMode !== 'postpaid',
              hint: live?.billingMode === 'postpaid' ? t('map.addTimePostpaid') : undefined,
            },
          ]
        : []),
      {
        // 0.36.0: pay what this PC owes right now — the session goes on (open time can stop).
        id: 'pay',
        label: t('map.pay'),
        icon: Banknote,
        bar: !!live || payIds.length > 0,
        enabled: canControl && payIds.length > 0 && groupOwes,
        tone: 'primary',
        hint: payIds.length === 0 || !groupOwes ? t('map.payNothing') : undefined,
      },
      {
        id: live?.status === 'paused' ? 'resume' : 'pause',
        label: live?.status === 'paused' ? t('sessions.resume') : t('sessions.pause'),
        icon: live?.status === 'paused' ? Play : Pause,
        bar: true,
        enabled: canControl && !!live,
        tone: 'warning',
      },
      {
        id: 'add-items',
        label: t('addItems.button'),
        icon: ShoppingBag,
        bar: !!live,
        enabled: canSell && !!live,
      },
      {
        // 0.36.0: the registered customer of the running session (a debt needs a name).
        id: 'customer',
        label: t('map.customer'),
        icon: UserRound,
        bar: !!live,
        enabled: canControl && !!live,
      },
      {
        // 0.20.11: the "−" beside "+ Add time" — minutes come off a running prepaid / end-pay session.
        id: 'remove-time' as const,
        label: t('sessions.removeTime'),
        icon: Minus,
        bar: true,
        enabled: canControl && !!live && live.billingMode !== 'postpaid',
        hint: live && live.billingMode === 'postpaid' ? t('map.addTimePostpaid') : undefined,
      },
      ...(canGift
        ? [
            {
              // 0.19.1 (item 3): gift minutes get their own button, not only inside "+ time".
              id: 'gift' as const,
              label: t('map.gift'),
              icon: Gift,
              bar: true,
              enabled: canControl && !!live && live.billingMode !== 'postpaid',
              tone: 'primary' as const,
              hint: live && live.billingMode === 'postpaid' ? t('map.addTimePostpaid') : undefined,
            },
          ]
        : []),
      {
        // An idle PC shows its lock screen; staff can open it for maintenance (time-limited grant
        // on the server). In maintenance or during a session the action locks the screen.
        id: unlockable ? 'unlock' : 'lock',
        label: unlockable ? t('stations.commands.unlock') : t('stations.commands.lock'),
        icon: unlockable ? LockOpen : Lock,
        bar: true,
        enabled: canControl && online,
        hint: online ? undefined : offlineHint,
      },
      {
        id: 'cs2',
        label: t('stations.cs2.title'),
        icon: Gamepad2,
        bar: false,
        enabled: canControl && online,
      },
      {
        id: 'keyboard',
        label: t('stations.keyboardEditor.title'),
        icon: Keyboard,
        bar: false,
        enabled: canControl,
      },
      {
        id: 'volume',
        label: t('stations.volume.title'),
        icon: Volume2,
        bar: false,
        enabled: canControl && online,
        hint: online ? undefined : offlineHint,
      },
      {
        id: 'message',
        label: t('map.message'),
        icon: MessageSquare,
        bar: true,
        enabled: canControl && online,
        hint: online ? undefined : offlineHint,
      },
      {
        // 0.33.0: the name this PC shows during the running session (ends with it).
        id: 'pc-name',
        label: t('map.pcName'),
        icon: Tag,
        bar: false,
        enabled: canControl && !!live,
      },
      {
        // End Task: always visible, pressed / not pressed shows whether the games are closed.
        id: 'tasks',
        label: t('map.endTasks'),
        icon: OctagonX,
        bar: true,
        enabled: canControl && online,
        hint: online ? t('map.endTasksHint') : offlineHint,
        pressed: tasksPressed,
      },
      {
        id: 'restart',
        label: t('map.restart'),
        icon: RotateCcw,
        bar: true,
        enabled: canPower && online,
        hint: online ? undefined : offlineHint,
      },
      {
        id: 'shutdown',
        label: t('map.shutdown'),
        icon: Power,
        bar: true,
        enabled: canPower && online,
        hint: online ? undefined : offlineHint,
      },
      {
        // Offline PC: the server can send a Wake-on-LAN magic packet (needs a MAC on record).
        id: 'wake',
        label: t('map.wake'),
        icon: Zap,
        bar: !online,
        enabled: canPower && wakeable,
        tone: wakeable ? 'primary' : undefined,
        hint: online
          ? t('stations.wake.alreadyOnline')
          : wakeable
            ? undefined
            : t('stations.wake.noMac'),
      },
      // Context menu only (not in the bar): opens this PC in the live screens, focus view.
      ...(canRemote
        ? [
            {
              id: 'remote' as const,
              label: t('remote.viewScreen'),
              icon: MonitorPlay,
              bar: false,
              enabled: online,
              hint: online ? undefined : t('remote.offline'),
            },
          ]
        : []),
      {
        id: 'cancel',
        label: t('sessions.cancel'),
        icon: XCircle,
        bar: false,
        // Nothing was taken for open time / end pay, so they can simply be voided.
        enabled: canControl && !!live && live.billingMode !== 'prepaid',
      },
      { id: 'details', label: t('common.details'), icon: Info, bar: true, enabled: true },
    ];
    return list;
  }, [
    station,
    live,
    online,
    enabled,
    unlockable,
    wakeable,
    canControl,
    canSell,
    offerCount,
    canPower,
    canRemote,
    canGift,
    canDiscount,
    canManageStations,
    t,
    multi,
    group.length,
    groupOnline,
    groupStartable,
    groupWithSession,
    groupActive,
    groupPaused,
    sessionMany.isPending,
    groupUnlockable,
    groupWakeable,
    tasksPressed,
    groupTasksPressed,
    payIds,
    groupOwes,
  ]);

  const primary: StationActionId | null = !station
    ? null
    : multi
      ? canControl && groupStartable > 0
        ? 'start'
        : null
      : live
        ? 'end'
        : canControl && enabled
          ? 'start'
          : 'details';

  const run = useCallback(
    (id: StationActionId) => {
      if (!station) return;
      const action = actions.find((a) => a.id === id);
      if (!action || !action.enabled) return;
      switch (id) {
        case 'start':
          setFlow({ kind: 'start' });
          break;
        case 'end':
          // 0.19.4: several PCs → one confirm, every running session stopped, nothing charged now.
          if (multi) setFlow({ kind: 'bulk-end' });
          else if (live) setFlow({ kind: 'end', sessionId: live.id });
          break;
        case 'extend':
          if (multi) setFlow({ kind: 'bulk-minutes' });
          else if (live) setFlow({ kind: 'extend', sessionId: live.id });
          break;
        case 'settle':
          if (multi) setFlow({ kind: 'bulk-settle' });
          break;
        case 'wallpaper':
          if (multi) setFlow({ kind: 'bulk-wallpaper' });
          break;
        case 'remove-time':
          if (multi) setFlow({ kind: 'bulk-remove-time' });
          else if (live) setFlow({ kind: 'remove-time', sessionId: live.id });
          break;
        case 'gift':
          if (live) setFlow({ kind: 'extend', sessionId: live.id, gift: true });
          break;
        case 'cancel':
          if (live) setFlow({ kind: 'cancel', sessionId: live.id });
          break;
        case 'pause':
        case 'resume':
          if (multi) sessionMany.mutate(id);
          else if (live) sessionAct.mutate({ sessionId: live.id, action: id });
          break;
        case 'lock':
        case 'unlock':
          if (multi) commandMany.mutate({ command: id });
          else command.mutate({ stationId: station.id, body: { command: id } });
          break;
        case 'cs2':
          setFlow({ kind: 'cs2' });
          break;
        case 'keyboard':
          setFlow({ kind: 'keyboard' });
          break;
        case 'volume':
          setFlow({ kind: 'volume' });
          break;
        case 'message':
          setFlow({ kind: 'message' });
          break;
        case 'pc-name':
          if (live) setFlow({ kind: 'pc-name', sessionId: live.id });
          break;
        case 'pay':
          if (payIds.length > 0) setFlow({ kind: 'pay', sessionIds: payIds });
          break;
        case 'add-items':
          if (live) setFlow({ kind: 'add-items', sessionId: live.id });
          break;
        case 'customer':
          setFlow({ kind: 'customer' });
          break;
        case 'offer':
          setFlow({ kind: 'offer' });
          break;
        case 'tasks':
          // No dialog: the list of programs is the owner's (Settings › Stations), the desk only
          // says "close them". Pressing it again simply runs it once more.
          if (multi) commandMany.mutate({ command: 'tasks.end' });
          else command.mutate({ stationId: station.id, body: { command: 'tasks.end' } });
          break;
        case 'restart':
          setFlow({ kind: 'power', command: 'power.restart' });
          break;
        case 'shutdown':
          setFlow({ kind: 'power', command: 'power.shutdown' });
          break;
        case 'wake':
          if (multi) setFlow({ kind: 'wake-confirm' });
          else wake.mutate(station.id);
          break;
        case 'details':
          onDetails(station.id);
          break;
        case 'remote':
          navigate(`/remote?focus=${encodeURIComponent(station.id)}`);
          break;
      }
    },
    [
      station,
      actions,
      live,
      sessionAct,
      sessionMany,
      command,
      commandMany,
      wake,
      multi,
      onDetails,
      navigate,
      payIds,
    ],
  );

  const busy =
    sessionAct.isPending ||
    command.isPending ||
    commandMany.isPending ||
    wake.isPending ||
    wakeMany.isPending;
  const close = () => setFlow(null);
  const dialogs: ReactNode = station && flow && (
    <>
      {flow.kind === 'volume' && <VolumeDialog stations={group} onClose={close} />}
      {flow.kind === 'keyboard' && <KeyboardDialog stations={group} onClose={close} />}
      {flow.kind === 'cs2' && <Cs2Dialog stations={group} onClose={close} />}
      {flow.kind === 'start' && (
        <QuickStartDialog
          station={station}
          others={multi ? group.filter((s) => s.id !== station.id) : []}
          onClose={close}
          onStarted={(result) => {
            const paid = result ? paidFrom(result) : null;
            setFlow(paid ? { kind: 'paid', paid } : null);
            refresh();
          }}
        />
      )}
      {flow.kind === 'add-items' && (
        <SessionFlow sessionId={flow.sessionId} onClose={close} fresh>
          {(session) => (
            <AddToSessionDialog
              sessionId={session.id}
              billed={sessionProductsRequirePayment(session)}
              onClose={close}
              onDone={() => {
                close();
                refresh();
              }}
            />
          )}
        </SessionFlow>
      )}
      {flow.kind === 'paid' && <SessionPaidDialog paid={flow.paid} onFinish={close} />}
      {flow.kind === 'pay' && (
        <PaySessionsDialog
          sessionIds={flow.sessionIds}
          onClose={close}
          onPaid={(paid) => {
            setFlow({ kind: 'paid', paid });
            refresh();
          }}
        />
      )}
      {flow.kind === 'customer' && (
        <SessionCustomerDialog
          targets={group.flatMap((s) =>
            s.activeSession
              ? [
                  {
                    sessionId: s.activeSession.id,
                    code: s.code,
                    customerId: s.activeSession.customerId,
                    customerName: s.activeSession.customerName,
                  },
                ]
              : [],
          )}
          onClose={close}
          onDone={() => {
            setFlow(null);
            refresh();
          }}
        />
      )}
      {flow.kind === 'end' && (
        <SessionFlow sessionId={flow.sessionId} onClose={close}>
          {(s, elapsed, livePrice) => (
            <EndSessionDialog
              session={s}
              elapsedSeconds={elapsed}
              livePrice={livePrice}
              busy={sessionAct.isPending}
              onClose={close}
              onConfirm={(body) => sessionAct.mutate({ sessionId: s.id, action: 'end', body })}
            />
          )}
        </SessionFlow>
      )}
      {flow.kind === 'extend' && (
        <SessionFlow sessionId={flow.sessionId} onClose={close}>
          {(s) => (
            <ExtendSessionDialog
              session={s}
              busy={sessionAct.isPending}
              onClose={close}
              canGift={canGift}
              initialGift={!!flow.gift}
              onConfirm={(body, action) =>
                sessionAct.mutate({ sessionId: s.id, action: action ?? 'extend', body })
              }
            />
          )}
        </SessionFlow>
      )}
      {flow.kind === 'remove-time' && (
        <SessionFlow sessionId={flow.sessionId} onClose={close}>
          {(s) => (
            <RemoveTimeDialog
              session={s}
              busy={sessionAct.isPending}
              onClose={close}
              onConfirm={(body) =>
                sessionAct.mutate({ sessionId: s.id, action: 'remove-time', body })
              }
            />
          )}
        </SessionFlow>
      )}
      {flow.kind === 'bulk-end' && (
        <BulkStopDialog
          stations={group}
          onClose={close}
          onDone={(result) => {
            setFlow(null);
            refresh();
            if (result.ended === 0) toast.toast('info', t('map.stopNone'));
            else if (result.failed === 0)
              toast.success(t('map.stopResult', { ended: result.ended }));
            else
              toast.toast(
                'warning',
                t('map.stopPartial', { ended: result.ended, failed: result.failed }),
              );
          }}
        />
      )}
      {flow.kind === 'bulk-wallpaper' && (
        <BulkWallpaperDialog
          stations={group}
          onClose={close}
          onDone={(result) => {
            setFlow(null);
            refresh();
            toast.success(t('map.wallpaperDone', { n: result.updated }));
          }}
        />
      )}
      {flow.kind === 'bulk-settle' && (
        <BulkSettleDialog
          stations={group}
          onClose={close}
          onDone={(result) => {
            setFlow(null);
            refresh();
            if (result.settled === 0) toast.toast('info', t('map.settleNone'));
            else if (result.failed === 0)
              toast.success(t('map.settleResult', { settled: result.settled }));
            else
              toast.toast(
                'warning',
                t('map.settlePartial', { settled: result.settled, failed: result.failed }),
              );
          }}
        />
      )}
      {flow.kind === 'bulk-remove-time' && (
        <BulkRemoveTimeDialog
          stations={group}
          onClose={close}
          onDone={(result) => {
            setFlow(null);
            refresh();
            if (result.removed === 0) toast.toast('info', t('map.removeTimeNone'));
            else if (result.failed === 0)
              toast.success(t('map.removeTimeResult', { ended: result.removed }));
            else
              toast.toast(
                'warning',
                t('map.removeTimePartial', { ended: result.removed, failed: result.failed }),
              );
          }}
        />
      )}
      {flow.kind === 'bulk-minutes' && (
        <BulkMinutesDialog
          stations={group}
          onClose={close}
          onDone={(result, gifted) => {
            setFlow(null);
            const applied = result.applied.length;
            const skipped = result.skipped.length;
            if (applied === 0)
              toast.toast('info', t('map.bulkNone', { skipped, reason: t('map.bulkReasonFirst') }));
            else if (
              !gifted &&
              result.applied.some((a) => (a.laterCents ?? 0) > 0) &&
              result.totalCents === 0
            )
              // 0.36.0: nothing was paid now — the minutes wait on each PC's bill.
              toast.success(
                t('map.bulkLaterDone', {
                  n: applied,
                  amount: fmt.money(
                    result.applied.reduce((acc, a) => acc + (a.laterCents ?? 0), 0),
                  ),
                }),
              );
            else
              toast.success(
                gifted
                  ? t('map.bulkGiftResult', { applied, skipped })
                  : t('map.bulkResult', {
                      applied,
                      skipped,
                      total: fmt.money(result.totalCents),
                    }),
              );
            // Name the PCs that did not get the minutes, and why (not just a count).
            if (skipped > 0) {
              const list = result.skipped
                .map((s) => {
                  const why =
                    s.reason === 'not_extendable'
                      ? t('map.skipPostpaid')
                      : s.reason === 'error'
                        ? (s.detail ?? t('map.skipError'))
                        : t('map.skipNoSession');
                  return `${s.code} (${why})`;
                })
                .join(', ');
              toast.toast('info', t('map.bulkSkippedList', { list }));
            }
            refresh();
          }}
        />
      )}
      {flow.kind === 'cancel' && (
        <CancelSessionDialog
          busy={sessionAct.isPending}
          onClose={close}
          onConfirm={(reason) =>
            sessionAct.mutate({ sessionId: flow.sessionId, action: 'cancel', body: { reason } })
          }
        />
      )}
      {flow.kind === 'pc-name' && (
        <PcNameDialog
          busy={pcNameAct.isPending}
          initial={station.activeSession?.pcLabel ?? station.activeSession?.customerName ?? ''}
          onClose={close}
          onSave={(value) =>
            pcNameAct.mutate({ sessionId: flow.sessionId, pcLabel: value.trim() || null })
          }
        />
      )}
      {flow.kind === 'offer' && <OfferSellDialog station={station} onClose={close} />}
      {flow.kind === 'wake-confirm' && (
        <ConfirmDialog
          open
          onClose={close}
          title={t('map.wake')}
          body={`${language === 'sq' ? 'Dërgo sinjalin e ndezjes te PC-të e zgjedhura' : 'Send wake signal to the selected PCs'}: ${group
            .filter(isWakeable)
            .map((s) => s.code)
            .join(
              ', ',
            )}. ${language === 'sq' ? 'Sinjali nuk garanton ndezjen.' : 'A signal does not guarantee a successful wake.'}`}
          confirmLabel={t('map.wake')}
          loading={wakeMany.isPending}
          onConfirm={() => {
            setFlow(null);
            wakeMany.mutate();
          }}
        />
      )}
      {flow.kind === 'message' && (
        <MessageDialog
          busy={command.isPending || commandMany.isPending}
          count={multi ? groupOnline : 1}
          onClose={close}
          onSend={(text) =>
            multi
              ? commandMany.mutate({ command: 'message.show', text, durationSeconds: 20 })
              : command.mutate({
                  stationId: station.id,
                  body: { command: 'message.show', text, durationSeconds: 20 },
                })
          }
        />
      )}
      {flow.kind === 'power' && (
        <ConfirmDialog
          open
          danger
          title={
            flow.command === 'power.restart'
              ? t('stations.commands.powerRestart')
              : t('stations.commands.powerShutdown')
          }
          body={
            multi
              ? t('stations.powerConfirmMany', {
                  n: groupOnline,
                  codes: group
                    .filter((s) => s.device?.online)
                    .map((s) => s.code)
                    .join(', '),
                })
              : t('stations.powerConfirm', { code: station.code })
          }
          confirmLabel={flow.command === 'power.restart' ? t('map.restart') : t('map.shutdown')}
          loading={command.isPending || commandMany.isPending}
          onClose={close}
          onConfirm={() =>
            multi
              ? commandMany.mutate({ command: flow.command })
              : command.mutate({ stationId: station.id, body: { command: flow.command } })
          }
        />
      )}
    </>
  );

  return { actions, primary, run, busy, dialogs, multi };
}

// ─── Load the full session for end/extend dialogs ──────────────────────────────
function SessionFlow({
  sessionId,
  onClose,
  children,
  fresh = false,
}: {
  sessionId: string;
  onClose: () => void;
  fresh?: boolean;
  children: (session: SessionSummary, elapsedSeconds: number, livePrice: number) => ReactNode;
}) {
  const { t } = useI18n();
  const now = useNow();
  const session = useQuery({
    queryKey: ['sessions', sessionId],
    queryFn: () => api<SessionSummary>(`/sessions/${sessionId}`),
    refetchOnMount: fresh ? 'always' : true,
    refetchOnWindowFocus: fresh ? false : true,
    refetchOnReconnect: fresh ? false : true,
  });
  if ((fresh && session.isFetching) || !session.data || (fresh && session.isError)) {
    return (
      <Dialog open onClose={onClose} title={t('sessions.title')} size="sm">
        {session.isError ? <p className="text-danger">{t('common.errorGeneric')}</p> : <Loading />}
      </Dialog>
    );
  }
  const s = session.data;
  const { elapsed } = projectSession(s, session.dataUpdatedAt, now);
  const livePrice = liveSessionPrice(s, Math.floor(elapsed));
  return <>{children(s, Math.floor(elapsed), livePrice)}</>;
}

// ─── Quick start: one click on "open time" or a package ────────────────────────
const QUICK = [30, 60, 120];

/** 0.33.4: the PCs are started as the arrival of this reservation (see ReservationAlerts / the dialog). */
export interface ReservationArrival {
  reservationId: string;
  customerId: string | null;
  customerName: string;
  startsAt: string;
}

type QuickStartProps = {
  station: StationSummary;
  /** Further PCs that get the same choice (multi-selection); each is billed by its own rule. */
  others?: StationSummary[];
  onClose: () => void;
  /** The single start's result (to show the "paid" dialog); undefined for bulk starts. */
  onStarted: (result?: SessionMutationResponse) => void;
  /** 0.33.4: the booked customer arrived: the name is pre-filled and each start uses up its hold. */
  arrival?: ReservationArrival | null;
};

/** 0.32.0: a start refused because a reservation holds the PC asks the staff to confirm first. */
export function QuickStartDialog(props: QuickStartProps) {
  const { t } = useI18n();
  const fmt = useFormat();
  const [conflict, setConflict] = useState<ReservationConflict | null>(null);
  return (
    <>
      <QuickStartBody {...props} onReservationConflict={setConflict} />
      {conflict && (
        <ConfirmDialog
          open
          title={t('reservations.conflictTitle', { code: props.station.code })}
          body={t('reservations.conflictBody', {
            name: conflict.details.customerName,
            time: clockLabel(conflict.details.startsAt, fmt.timeZone),
            minutes: conflict.details.toleranceMinutes,
          })}
          confirmLabel={t('reservations.conflictConfirm')}
          onClose={() => setConflict(null)}
          onConfirm={() => {
            const retry = conflict.retry;
            setConflict(null);
            retry();
          }}
        />
      )}
    </>
  );
}

function QuickStartBody({
  station,
  others = [],
  onClose,
  onStarted,
  arrival = null,
  onReservationConflict,
}: QuickStartProps & { onReservationConflict: (c: ReservationConflict | null) => void }) {
  const { t } = useI18n();
  const fmt = useFormat();
  const toast = useToast();
  const shiftGuard = useShiftGuard();
  const [customerName, setCustomerName] = useState(
    arrival && !arrival.customerId ? arrival.customerName : '',
  );
  // 0.33.4: a PC kept by a reservation right now (inside its window). Ticked: the booked customer
  // sits down (the hold is used up). Unticked: someone else — the booking keeps its PC.
  const [bookedCame, setBookedCame] = useState(true);
  // 0.33.4: how the minutes paid at the till are used by a multi-selection.
  const [creditMode, setCreditMode] = useState<'each' | 'split' | 'none'>('each');
  // 0.33.0: the name this PC shows for the session; blank = the customer's name.
  const [pcLabel, setPcLabel] = useState('');
  // 0.42.0: a card scanned a moment ago on this page is the customer this window starts with.
  const [customer, setCustomer] = useState<CustomerSummary | null>(() =>
    arrival ? null : takeScannedCustomer(),
  );
  const [custom, setCustom] = useState('');
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [quoting, setQuoting] = useState(false);
  // Prepaid: the tile picks the time, then the tender step takes the money (cash with change,
  // End Pay, balance, pay later) — the same panel as the POS. For a multi-selection every PC is
  // quoted by its own rule and the step shows the sum; the tenders are then split per session.
  // Open time skips the step (billed at the end).
  const [pending, setPending] = useState<{
    body: Record<string, unknown>;
    label: string;
    totalCents: number;
    /** One bill per start target (same order as `startTargets`); 0 for a PC with paid minutes. */
    bills: number[];
    /** 0.42.0: whose prices these are (a member pays his own) — priced again when it changes. */
    customerId: string | null;
  } | null>(null);
  // The booked customer of an arrival, as a full summary (so the session lands on that account).
  const bookedCustomer = useQuery({
    queryKey: ['customers', arrival?.customerId ?? null],
    queryFn: () => api<CustomerSummary>(`/customers/${arrival!.customerId}`),
    enabled: !!arrival?.customerId,
    staleTime: 15_000,
  });
  useEffect(() => {
    if (bookedCustomer.data && !customer) setCustomer(bookedCustomer.data);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the booked customer arrives
  }, [bookedCustomer.data]);
  // Only PCs that can actually take a session; the server is still the judge.
  const startTargets = useMemo(
    () => [station, ...others].filter((s) => s.isEnabled && !s.activeSession),
    [station, others],
  );
  const bulk = others.length > 0;

  // 0.19.0: PC time sold at the till and not yet used. One PC: what it can take (its own credits
  // and the any-PC ones). Several PCs (0.20.9): every open credit, so each PC can get its own.
  const credits = useQuery({
    queryKey: ['time-credits', bulk ? 'all' : station.id],
    queryFn: () =>
      api<{ credits: TimeCreditSummary[] }>(
        '/time-credits',
        bulk ? {} : { query: { stationId: station.id } },
      ),
    staleTime: 0,
  });
  // 0.33.4: one plan for the whole selection — which PC starts with which paid minutes. `each`:
  // one credit per PC, used whole. `split`: one payment shared equally over every PC. `none`: the
  // paid minutes are left alone. PCs without paid minutes start with the time chosen below.
  const openCredits = useMemo(() => credits.data?.credits ?? [], [credits.data]);
  const eachPlan = useMemo(
    () => (bulk ? planEach(startTargets, openCredits) : []),
    [bulk, startTargets, openCredits],
  );
  const splitPlan = useMemo(
    () => (bulk ? planSplit(startTargets, openCredits) : null),
    [bulk, startTargets, openCredits],
  );
  const eachCovered = eachPlan.filter((a) => a.credit).length;
  // Sharing is offered only when it helps: not every PC has its own credit.
  const canSplit = !!splitPlan && eachCovered < startTargets.length;
  const hasCredits = bulk && (eachCovered > 0 || canSplit);
  const mode = creditMode === 'split' && !canSplit ? 'each' : creditMode;
  const creditRows =
    !hasCredits || mode === 'none' ? [] : mode === 'split' ? splitPlan!.rows : eachPlan;
  const covered = creditRows.filter((a) => a.credit);
  const coveredIds = new Set(covered.map((a) => a.target.id));
  const uncovered = startTargets.filter((s) => !coveredIds.has(s.id));
  // Prices are shown for a PC that actually starts (the first one), not for a busy one in the selection.
  const priceRef = startTargets[0] ?? station;
  const heldTargets = arrival ? [] : startTargets.filter((s) => s.reservation);
  const packages = useQuery({
    queryKey: ['pricing', 'packages', 'available', priceRef.id],
    queryFn: () =>
      api<GamingPackageSummary[]>('/pricing/packages', { query: { stationId: priceRef.id } }),
    staleTime: 30_000,
  });
  // 0.42.0: every price in this window is the customer's — a member sees and pays the price of
  // his level, from the tiles to the money step.
  const who = customer ? { customerId: customer.id } : {};
  const quotes = useQueries({
    queries: [
      { stationId: priceRef.id, billingMode: 'postpaid' as const, ...who },
      ...QUICK.map((minutes) => ({
        stationId: priceRef.id,
        billingMode: 'prepaid' as const,
        minutes,
        ...who,
      })),
    ].map((body) => ({
      queryKey: ['sessions', 'quote', body],
      queryFn: () => api<SessionQuoteResponse>('/sessions/quote', { method: 'POST', body }),
      staleTime: 15_000,
    })),
  });
  const openQuote = quotes[0]?.data;
  // 0.42.0: a package never costs a member more than its minutes at his price, so its tile is
  // priced for him by the server. Everyone else sees the package's own price, as before.
  const memberPc = customer?.member?.pcRateCentsPerHour != null;
  const packageQuotes = useQueries({
    queries: (memberPc && customer ? (packages.data ?? []) : []).map((pkg) => {
      const body = {
        stationId: priceRef.id,
        billingMode: 'prepaid' as const,
        packageId: pkg.id,
        customerId: customer!.id,
      };
      return {
        queryKey: ['sessions', 'quote', body],
        queryFn: () => api<SessionQuoteResponse>('/sessions/quote', { method: 'POST', body }),
        staleTime: 15_000,
      };
    }),
  });
  /** What this customer pays for a package; `null` while his price is being asked. */
  const packageCents = (pkg: GamingPackageSummary, index: number): number | null =>
    memberPc ? (packageQuotes[index]?.data?.priceCents ?? null) : pkg.priceCents;
  const customMinutes = Number.parseInt(custom, 10);
  const customValid = Number.isInteger(customMinutes) && customMinutes > 0 && customMinutes <= 1440;
  const customQuote = useQuery({
    queryKey: [
      'sessions',
      'quote',
      { stationId: priceRef.id, billingMode: 'prepaid', minutes: customMinutes, ...who },
    ],
    queryFn: () =>
      api<SessionQuoteResponse>('/sessions/quote', {
        method: 'POST',
        body: { stationId: priceRef.id, billingMode: 'prepaid', minutes: customMinutes, ...who },
      }),
    enabled: customValid,
  });

  // 0.33.4: what a start says about the reservation that keeps the PC. An arrival, or the ticked
  // notice: the booked customer sits down (`reservationId`). Unticked: someone else
  // (`ignoreReservation`; the booking keeps its PC). A PC no reservation keeps says nothing.
  const reservationOf = (target: StationSummary): Record<string, unknown> => {
    if (arrival) return { reservationId: arrival.reservationId };
    if (!target.reservation) return {};
    return bookedCame
      ? { reservationId: target.reservation.reservationId }
      : { ignoreReservation: true };
  };
  const startOne = (target: StationSummary, body: Record<string, unknown>) =>
    api<SessionMutationResponse>('/sessions', {
      method: 'POST',
      body: {
        stationId: target.id,
        ...body,
        ...reservationOf(target),
        customerId: customer?.id,
        pcLabel: bulk ? undefined : pcLabel.trim() || undefined,
        // The booked customer's session carries the booking's name unless another one is typed.
        customerName: customer
          ? undefined
          : customerName.trim() ||
            (!arrival && bookedCame ? target.reservation?.customerName : undefined) ||
            undefined,
        // One idempotency key per PC so a retry never double-starts any of them.
        clientRequestId: bulk ? `${requestId}:${target.number}` : requestId,
      },
    });
  type StartVars = {
    body: Record<string, unknown>;
    /** Bulk + paid now: the tenders of each target, split from the one amount handed over. */
    perTarget?: SalePaymentInput[][];
    /** Bulk + PC time credits (0.20.9): each PC's own body; only the PCs listed here start. */
    targetBodies?: Record<string, Record<string, unknown>>;
    /** Bulk + cash: what goes back to the customer (shown in the toast). */
    changeCents?: number;
  };
  const start = useMutation({
    mutationFn: async ({ body, perTarget, targetBodies }: StartVars) => {
      if (!bulk) return { single: await startOne(station, body), outcomes: [] as BulkOutcome[] };
      const outcomes = await Promise.all(
        startTargets
          .flatMap((s, i) => {
            const own = targetBodies?.[s.id];
            if (targetBodies && !own) return [];
            return [{ s, i, own }];
          })
          .map(async ({ s, i, own }): Promise<BulkOutcome> => {
            try {
              const b = own ?? body;
              // Minutes paid at the till take no payment here.
              await startOne(
                s,
                perTarget && !b.creditId ? { ...b, payments: perTarget[i] ?? [] } : b,
              );
              return { station: s, ok: true };
            } catch (err) {
              // A missing cash shift stops the whole batch: onError offers to open one and retries.
              if (isShiftRequired(err)) throw err;
              return {
                station: s,
                ok: false,
                error: err instanceof ApiError ? err.message : String(err),
              };
            }
          }),
      );
      return { single: null, outcomes };
    },
    onSuccess: ({ single, outcomes }, vars) => {
      if (single) {
        toast.success(t('sessions.started', { code: station.code }));
        notifyClientAck(single, toast, t);
        onStarted(single);
        return;
      }
      const sum = summarizeBulk(outcomes);
      if (sum.failed === 0)
        toast.success(
          vars.changeCents
            ? t('map.startedManyChange', { n: sum.ok, change: fmt.money(vars.changeCents) })
            : t('map.startedMany', { n: sum.ok }),
        );
      else
        toast.error(
          t('map.startedPartial', {
            ok: sum.ok,
            failed: sum.failed,
            codes: sum.failedCodes.join(', '),
          }),
          // 0.33.4: say why, PC by PC (the first reasons), instead of the codes alone.
          outcomes
            .filter((o) => !o.ok)
            .slice(0, 4)
            .map((o) => `${o.station.code}: ${o.error ?? ''}`)
            .join(' · '),
        );
      setRequestId(crypto.randomUUID());
      if (sum.ok > 0) onStarted();
    },
    onError: (err, vars) => {
      setRequestId(crypto.randomUUID());
      if (err instanceof ApiError && err.code === 'reservation_conflict') {
        const d = (err.details ?? {}) as Partial<ReservationConflict['details']>;
        onReservationConflict({
          details: {
            customerName: d.customerName ?? '',
            startsAt: d.startsAt ?? new Date().toISOString(),
            toleranceMinutes: d.toleranceMinutes ?? 5,
          },
          retry: () => start.mutate({ ...vars, body: { ...vars.body, ignoreReservation: true } }),
        });
        return;
      }
      if (shiftGuard.handle(err, () => start.mutate(vars))) return;
      toast.error(err instanceof ApiError ? err.message : t('common.errorGeneric'));
    },
  });
  // Several PCs with PC time from the till (0.20.9). 0.33.4: the plan above says which PC takes
  // which paid minutes; those were paid at the till, so they take no bill and no tender here.
  const creditBodies = (): Record<string, Record<string, unknown>> => {
    const bodies: Record<string, Record<string, unknown>> = {};
    for (const a of covered) {
      bodies[a.target.id] = { billingMode: 'prepaid', minutes: a.minutes, creditId: a.credit!.id };
    }
    return bodies;
  };
  /** Only the PCs with paid minutes start; the others stay as they are. */
  const startWithCredits = () => start.mutate({ body: {}, targetBodies: creditBodies() });
  /**
   * Every selected PC starts at once: the PCs with paid minutes use them, the others take `body`
   * (0.33.4). Without paid minutes in play this is the plain bulk start.
   */
  const startAll = (body: Record<string, unknown>, extra: Partial<StartVars> = {}) => {
    if (covered.length === 0) {
      start.mutate({ body, ...extra });
      return;
    }
    const targetBodies = creditBodies();
    for (const s of uncovered) targetBodies[s.id] = body;
    start.mutate({ body, targetBodies, ...extra });
  };
  const noPricing = openQuote && !openQuote.rule;
  /**
   * A tile was chosen: open time and free time start right away; paid time goes to the tender
   * step. A multi-selection is quoted PC by PC first (each has its own rule) so the step can show
   * the real sum and split the money correctly.
   */
  /** What each start target pays for `body`, for this customer (0 for minutes paid at the till). */
  const quoteTargets = (body: Record<string, unknown>, customerId: string | null) =>
    Promise.all(
      startTargets.map((s) =>
        bulk && coveredIds.has(s.id)
          ? Promise.resolve(0)
          : api<SessionQuoteResponse>('/sessions/quote', {
              method: 'POST',
              body: { stationId: s.id, ...body, ...(customerId ? { customerId } : {}) },
            }).then((q) => q.priceCents),
      ),
    );
  const choose = async (
    body: Record<string, unknown>,
    label: string,
    /** `null`: not known yet (a member's package whose price is still being asked). */
    totalCents: number | null,
  ) => {
    const customerId = customer?.id ?? null;
    if (!bulk && totalCents !== null) {
      if (totalCents <= 0) start.mutate({ body });
      else setPending({ body, label, totalCents, bills: [totalCents], customerId });
      return;
    }
    setQuoting(true);
    try {
      // A PC that starts with minutes paid at the till has nothing to pay here.
      const bills = await quoteTargets(body, customerId);
      const sum = bills.reduce((a, b) => a + b, 0);
      if (sum <= 0) {
        if (bulk) startAll(body);
        else start.mutate({ body });
      } else setPending({ body, label, totalCents: sum, bills, customerId });
    } catch (err) {
      toast.error(err instanceof ApiError ? err.message : t('common.errorGeneric'));
    } finally {
      setQuoting(false);
    }
  };
  // 0.42.0: the customer changed at the money step (picked for "pay later", or his card scanned):
  // the amount due is asked again for him before any money is taken.
  const pendingFor = pending?.customerId;
  const customerIdNow = customer?.id ?? null;
  useEffect(() => {
    if (!pending || pendingFor === customerIdNow) return;
    let stale = false;
    setQuoting(true);
    quoteTargets(pending.body, customerIdNow)
      .then((bills) => {
        if (stale) return;
        setPending((p) =>
          p
            ? {
                ...p,
                bills,
                totalCents: bills.reduce((a, b) => a + b, 0),
                customerId: customerIdNow,
              }
            : p,
        );
      })
      .catch((err) => {
        if (stale) return;
        toast.error(err instanceof ApiError ? err.message : t('common.errorGeneric'));
        setPending(null);
      })
      .finally(() => {
        if (!stale) setQuoting(false);
      });
    return () => {
      stale = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when the customer of the step changes
  }, [pendingFor, customerIdNow]);

  if (pending) {
    return (
      <Dialog
        open
        onClose={onClose}
        title={
          bulk
            ? t('map.startManyTitle', { n: startTargets.length })
            : t('map.startTitle', { code: station.code })
        }
        description={[
          bulk ? startTargets.map((s) => s.code).join(', ') : null,
          pending.label,
          // 0.42.0: whose price this is — the amount below is his (a member pays his own).
          customer?.name,
          customer?.member?.name,
        ]
          .filter(Boolean)
          .join(' · ')}
        size="md"
      >
        {bulk && (
          <ul className="bulk-bills" data-testid="quick-start-bills">
            {startTargets.map((s, i) => (
              <li key={s.id}>
                <span>{s.code}</span>
                <strong>
                  {coveredIds.has(s.id)
                    ? t('map.bulkPaidAtTill')
                    : fmt.money(pending.bills[i] ?? 0)}
                </strong>
              </li>
            ))}
          </ul>
        )}
        <CardScan onCustomer={setCustomer} />
        <QuickStartTender
          totalCents={pending.totalCents}
          customer={customer}
          onCustomerChange={setCustomer}
          busy={start.isPending || quoting}
          onBack={() => setPending(null)}
          onStart={(payments, endPay, changeCents) => {
            if (endPay) {
              if (bulk) startAll({ ...pending.body, billingMode: 'endpay' });
              else start.mutate({ body: { ...pending.body, billingMode: 'endpay' } });
              return;
            }
            if (!bulk) {
              start.mutate({ body: { ...pending.body, payments } });
              return;
            }
            try {
              startAll(pending.body, {
                perTarget: allocatePayments(payments, pending.bills),
                changeCents,
              });
            } catch {
              toast.error(t('map.bulkTenderShort'));
            }
          }}
        />
      </Dialog>
    );
  }

  return (
    <Dialog
      open
      onClose={onClose}
      title={
        bulk
          ? t('map.startManyTitle', { n: startTargets.length })
          : t('map.startTitle', { code: station.code })
      }
      size="md"
    >
      <div className="stack">
        {bulk && (
          <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
            <strong>{startTargets.map((s) => s.code).join(', ')}</strong>
            {' · '}
            {t('map.startManyHint', { code: priceRef.code })}
          </p>
        )}
        {arrival && (
          <div className="rz-notice rz-notice--arrival" data-testid="start-arrival">
            <CalendarClock size={16} aria-hidden />
            <span>
              <strong>
                {t('reservations.arrivalTitle', {
                  name: arrival.customerName,
                  time: clockLabel(arrival.startsAt, fmt.timeZone),
                })}
              </strong>
              <span className="faint">{t('reservations.arrivalHint')}</span>
            </span>
          </div>
        )}
        {heldTargets.length > 0 && (
          <label className="rz-notice" data-testid="start-reservation-notice">
            <input
              type="checkbox"
              checked={bookedCame}
              onChange={(e) => setBookedCame(e.target.checked)}
            />
            <span>
              <strong>
                {t('reservations.noticeTitle', {
                  name: [...new Set(heldTargets.map((s) => s.reservation!.customerName))].join(
                    ', ',
                  ),
                  time: clockLabel(heldTargets[0]!.reservation!.startsAt, fmt.timeZone),
                })}
                {bulk ? ` · ${heldTargets.map((s) => s.code).join(', ')}` : ''}
              </strong>
              <span className="faint">
                {bookedCame ? t('reservations.noticeCame') : t('reservations.noticeOther')}
              </span>
            </span>
          </label>
        )}
        <CardScan onCustomer={setCustomer} />
        <div className="row row--between row--wrap" style={{ gap: 10 }}>
          <CustomerPicker
            value={customer}
            onChange={setCustomer}
            text={customerName}
            onTextChange={setCustomerName}
            allowFreeText
            placeholder={t('map.customerPlaceholder')}
            style={{ maxWidth: 260 }}
          />
          <MemberPriceNote member={openQuote?.member} />
        </div>
        {!bulk && (
          <Field label={t('map.pcNameLabel')} hint={t('map.pcNameHint')}>
            {(id) => (
              <Input
                id={id}
                maxLength={60}
                value={pcLabel}
                onChange={(e) => setPcLabel(e.target.value)}
                placeholder={t('map.pcNamePlaceholder')}
              />
            )}
          </Field>
        )}
        {noPricing && <p className="text-danger">{t('sessions.noRule')}</p>}
        {hasCredits && (
          <section className="bulk-credits" data-testid="bulk-credits" data-mode={mode}>
            <p className="bulk-credits__title">{t('map.bulkCreditsTitle')}</p>
            <div className="chips" role="group" aria-label={t('map.bulkCreditsTitle')}>
              {eachCovered > 0 && (
                <button
                  type="button"
                  className="chip"
                  aria-pressed={mode === 'each'}
                  onClick={() => setCreditMode('each')}
                  data-testid="bulk-credit-mode-each"
                >
                  {t('map.bulkCreditEach')}
                </button>
              )}
              {canSplit && (
                <button
                  type="button"
                  className="chip"
                  aria-pressed={mode === 'split'}
                  onClick={() => setCreditMode('split')}
                  data-testid="bulk-credit-mode-split"
                >
                  {t('map.bulkCreditSplit', {
                    n: startTargets.length,
                    minutes: splitPlan!.minutesEach,
                  })}
                </button>
              )}
              <button
                type="button"
                className="chip"
                aria-pressed={mode === 'none'}
                onClick={() => setCreditMode('none')}
                data-testid="bulk-credit-mode-none"
              >
                {t('map.bulkCreditNoneMode')}
              </button>
            </div>
            {covered.length > 0 && (
              <ul className="bulk-bills">
                {covered.map((a) => (
                  <li key={a.target.id} data-testid="bulk-credit-row">
                    <span>{a.target.code}</span>
                    <strong>
                      {[
                        a.credit!.offerName ?? a.credit!.holderName,
                        t('map.useCreditSub', { n: a.minutes }),
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </strong>
                  </li>
                ))}
              </ul>
            )}
            {covered.length > 0 && uncovered.length > 0 && (
              <p className="muted bulk-credits__rest" data-testid="bulk-credit-rest">
                {t('map.bulkCreditRest', {
                  n: uncovered.length,
                  codes: uncovered.map((s) => s.code).join(', '),
                })}
              </p>
            )}
            {covered.length > 0 && (
              <Button
                variant={uncovered.length === 0 ? 'primary' : 'default'}
                disabled={start.isPending || quoting}
                onClick={startWithCredits}
                data-testid="bulk-start-credits"
              >
                <Timer size={16} />{' '}
                {uncovered.length === 0
                  ? t('map.bulkCreditStart', { n: covered.length })
                  : t('map.bulkCreditStartOnly', { n: covered.length })}
              </Button>
            )}
          </section>
        )}
        {bulk && covered.length > 0 && uncovered.length === 0 ? null : (
          <>
            <div className="start-grid">
              {/* 0.36.1: minutes paid at the till come first — an offer under its own name, and
                  the ones the desk cannot tell apart as one tile ("× 3"). */}
              {!bulk &&
                groupCredits(credits.data?.credits ?? []).map(({ credit: cr, count }) => (
                  <button
                    key={cr.id}
                    type="button"
                    className="start-tile start-tile--paid"
                    disabled={start.isPending || quoting}
                    onClick={() =>
                      start.mutate({
                        body: {
                          billingMode: 'prepaid',
                          minutes: cr.minutesRemaining,
                          creditId: cr.id,
                        },
                      })
                    }
                    data-testid="start-use-credit"
                  >
                    <Timer size={22} />
                    <span className="start-tile__title">{cr.offerName ?? t('map.useCredit')}</span>
                    <span className="start-tile__sub">
                      {[
                        cr.offerName
                          ? t('map.useCreditPaid', { n: cr.minutesRemaining })
                          : t('map.useCreditSub', { n: cr.minutesRemaining }),
                        creditHolder(cr),
                        count > 1 ? t('map.useCreditCount', { n: count }) : null,
                      ]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </button>
                ))}
              <button
                type="button"
                className="start-tile start-tile--open"
                disabled={start.isPending || quoting || !openQuote?.rule}
                onClick={() =>
                  bulk
                    ? startAll({ billingMode: 'postpaid' })
                    : start.mutate({ body: { billingMode: 'postpaid' } })
                }
                data-testid="quick-start-open"
              >
                <Clock size={22} />
                <span className="start-tile__title">{t('map.openTime')}</span>
                <span className="start-tile__sub">
                  {openQuote?.rule
                    ? `${fmt.money(openQuote.terms.rateCentsPerHour)}${t('sessions.perHour')}`
                    : '—'}
                </span>
              </button>
              {(packages.data ?? []).map((p, i) => {
                const cents = packageCents(p, i);
                return (
                  <button
                    key={p.id}
                    type="button"
                    className="start-tile"
                    disabled={start.isPending || quoting}
                    onClick={() =>
                      choose(
                        { billingMode: 'prepaid', packageId: p.id },
                        `${p.name} · ${p.durationMinutes} min`,
                        cents,
                      )
                    }
                    data-testid="quick-start-package"
                  >
                    <Timer size={22} />
                    <span className="start-tile__title">{p.name}</span>
                    <span className="start-tile__sub">
                      {p.durationMinutes} min ·{' '}
                      <strong>{cents === null ? '…' : fmt.money(cents)}</strong>
                      {/* 0.42.0: cheaper for this member than the package's own price. */}
                      {cents !== null && cents < p.priceCents && (
                        <>
                          {' '}
                          <s className="faint" data-testid="quick-start-package-was">
                            {fmt.money(p.priceCents)}
                          </s>
                        </>
                      )}
                    </span>
                  </button>
                );
              })}
              {QUICK.map((minutes, i) => {
                const q = quotes[i + 1]?.data;
                return (
                  <button
                    key={minutes}
                    type="button"
                    className="start-tile"
                    disabled={start.isPending || quoting || !q?.rule}
                    onClick={() =>
                      choose(
                        { billingMode: 'prepaid', minutes },
                        `${minutes} min`,
                        q?.priceCents ?? 0,
                      )
                    }
                    data-testid="quick-start-minutes"
                  >
                    <Timer size={22} />
                    <span className="start-tile__title">
                      {minutes >= 60 ? `${minutes / 60} h` : `${minutes} min`}
                    </span>
                    <span className="start-tile__sub">
                      {q ? <strong>{fmt.money(q.priceCents)}</strong> : '…'}
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="row" style={{ gap: 8, alignItems: 'flex-end' }}>
              <Field label={t('sessions.customMinutes')} className="grow">
                {(id) => (
                  <Input
                    id={id}
                    type="number"
                    min={1}
                    max={1440}
                    value={custom}
                    onChange={(e) => setCustom(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && customValid && customQuote.data?.rule)
                        choose(
                          { billingMode: 'prepaid', minutes: customMinutes },
                          `${customMinutes} min`,
                          customQuote.data.priceCents,
                        );
                    }}
                  />
                )}
              </Field>
              <Button
                variant="primary"
                disabled={!customValid || !customQuote.data?.rule}
                loading={start.isPending || quoting}
                onClick={() =>
                  customQuote.data &&
                  choose(
                    { billingMode: 'prepaid', minutes: customMinutes },
                    `${customMinutes} min`,
                    customQuote.data.priceCents,
                  )
                }
              >
                <Play size={14} /> {t('map.start')}
                {customValid && customQuote.data
                  ? ` · ${fmt.money(customQuote.data.priceCents)}`
                  : ''}
              </Button>
            </div>
          </>
        )}
        {!station.device?.online && (
          <p className="muted" style={{ fontSize: 12.5 }}>
            {t('sessions.pcOffline')}
          </p>
        )}
      </div>
    </Dialog>
  );
}

/** Second step of the quick start: the shared tender panel for the chosen time. */
function QuickStartTender({
  totalCents,
  customer,
  onCustomerChange,
  busy,
  onBack,
  onStart,
}: {
  totalCents: number;
  customer: CustomerSummary | null;
  onCustomerChange: (customer: CustomerSummary | null) => void;
  busy: boolean;
  onBack: () => void;
  /** `endPay`: nothing paid now — start the session as end pay instead of prepaid. */
  onStart: (payments: SalePaymentInput[], endPay: boolean, changeCents: number) => void;
}) {
  const { t } = useI18n();
  const tender = useTender({ totalCents, customer, allowEndPay: true });
  const submit = () => {
    if (tender.covered && !busy)
      onStart(tender.endPay ? [] : tender.payments, tender.endPay, tender.changeCents);
  };
  // End Pay has no cash field to press Enter in — Enter anywhere in the step starts the session.
  useEnterSubmits(submit);
  return (
    <div className="stack">
      <TenderPanel
        tender={tender}
        onSubmit={submit}
        onCustomerChange={onCustomerChange}
        testId="quick-start"
      />
      <div className="row row--between" style={{ marginTop: 4 }}>
        <Button onClick={onBack}>
          <ArrowLeft size={14} /> {t('common.back')}
        </Button>
        <Button
          variant="primary"
          size="lg"
          disabled={!tender.covered}
          loading={busy}
          onClick={submit}
          data-testid="quick-start-submit"
        >
          <Play size={14} />{' '}
          {tender.endPay
            ? t('map.startEndPay')
            : tender.mode === 'credit' && tender.creditCents > 0
              ? t('pos.completeOnTab')
              : t('map.start')}{' '}
          <Kbd>Enter</Kbd>
        </Button>
      </div>
    </div>
  );
}

function PcNameDialog({
  busy,
  initial,
  onClose,
  onSave,
}: {
  busy: boolean;
  /** The name the PC shows now (the typed name, else the customer's). */
  initial: string;
  onClose: () => void;
  onSave: (value: string) => void;
}) {
  const { t } = useI18n();
  const [value, setValue] = useState(initial);
  return (
    <Dialog
      open
      onClose={onClose}
      size="sm"
      title={t('map.pcName')}
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button variant="primary" loading={busy} onClick={() => onSave(value)}>
            {t('common.save')}
          </Button>
        </>
      }
    >
      <div className="stack">
        <p className="muted" style={{ fontSize: 12.5, margin: 0 }}>
          {t('map.pcNameHint')}
        </p>
        <Field label={t('map.pcNameLabel')}>
          {(id) => (
            <Input
              id={id}
              autoFocus
              maxLength={60}
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder={t('map.pcNamePlaceholder')}
              onKeyDown={(e) => {
                if (e.key === 'Enter') onSave(value.trim());
              }}
            />
          )}
        </Field>
      </div>
    </Dialog>
  );
}

function MessageDialog({
  busy,
  count,
  onClose,
  onSend,
}: {
  busy: boolean;
  /** Number of PCs the message goes to (title shows it when > 1). */
  count: number;
  onClose: () => void;
  onSend: (text: string) => void;
}) {
  const { t } = useI18n();
  const [text, setText] = useState('');
  const presets = [t('map.presetClosing'), t('map.presetCome'), t('map.presetQuiet')];
  return (
    <Dialog
      open
      onClose={onClose}
      size="sm"
      title={
        count > 1
          ? `${t('stations.commands.messageShow')} · ${t('map.nPcs', { n: count })}`
          : t('stations.commands.messageShow')
      }
      footer={
        <>
          <Button onClick={onClose}>{t('common.cancel')}</Button>
          <Button
            variant="primary"
            loading={busy}
            disabled={!text.trim()}
            onClick={() => onSend(text.trim())}
          >
            {t('stations.sendMessage')}
          </Button>
        </>
      }
    >
      <div className="stack">
        <div className="chips">
          {presets.map((p) => (
            <button key={p} type="button" className="chip" onClick={() => setText(p)}>
              {p}
            </button>
          ))}
        </div>
        <Field label={t('stations.messageText')}>
          {(id) => (
            <Input
              id={id}
              autoFocus
              maxLength={300}
              value={text}
              onChange={(e) => setText(e.target.value)}
              placeholder={t('stations.messagePlaceholder')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && text.trim()) onSend(text.trim());
              }}
            />
          )}
        </Field>
      </div>
    </Dialog>
  );
}
