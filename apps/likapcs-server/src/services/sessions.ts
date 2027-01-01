/**
 * Gaming sessions — the authoritative clock and bill for every station (Phase 3).
 *
 * Model
 *  • prepaid  : the customer buys minutes (a package or a quoted amount) and pays at the start;
 *               the sale is recorded immediately. Extensions are further sales. The session
 *               expires on the server clock; the PC only mirrors the countdown.
 *  • postpaid : the clock runs until staff stop it; the bill is computed once at the end from the
 *               terms frozen on the row (`billing_terms`) and recorded as one sale + payment inside
 *               the same transaction that marks the session billed (`billed_at`/`sale_id`).
 *  • pauses are excluded from billable time; a prepaid expiry is shifted by the paused duration.
 *  • a PC that disconnects during a session is given `stations.session_grace_seconds`; after that
 *    the session is paused automatically from the moment of the disconnect, so nobody pays for a
 *    dead machine. Staff resume it when the PC is back.
 *
 * Every transition is one database transaction with the session row locked (`FOR UPDATE`), is
 * appended to `session_events`, mirrored to the PC through an acknowledged command and pushed to
 * every Admin app (`session.changed` + `station.changed`).
 */
import { randomUUID } from 'node:crypto';
import {
  allocatePayments,
  allocateWithCreditPrices,
  collectSessionSchema,
  billableSeconds,
  priceForSeconds,
  quotePrepaidMinutes,
  unpaidTimeDueCents,
  splitInclusiveTax,
  type BillingMode,
  type CollectSessionRequest,
  type CollectStationRequest,
  type CollectStationResponse,
  type EndSessionRequest,
  PERMISSIONS,
  endSessionSchema,
  type ExtendSessionRequest,
  type RemoveSessionTimeRequest,
  type SessionGiftRequest,
  type BulkMinutesRequest,
  type BulkMinutesResult,
  type BulkEndSessionsRequest,
  type BulkEndSessionsResult,
  type BulkRemoveTimeRequest,
  type BulkRemoveTimeResult,
  type AdjustPriceRequest,
  type AdjustPriceResult,
  type SaleSessionLink,
  type BulkSettleRequest,
  type BulkSettleResult,
  type BulkMinutesApplied,
  type BulkMinutesSkipped,
  type ClientSessionBilling,
  type PricingTerms,
  type SessionEventSummary,
  type SessionListQuery,
  type SessionQuoteRequest,
  type SessionQuoteResponse,
  type SessionSummary,
  type ClientAckSummary,
  type SalePaymentInput,
  type SessionMutationResponse,
  SESSION_STOP_CLOCK_GRACE_SECONDS,
  type SessionPaymentSummary,
  type StartSessionRequest,
  type RenameSessionPcRequest,
  type PaySessionsRequest,
  type PaySessionsResponse,
  type PaySessionsQuote,
  type SessionCustomerRequest,
  type CustomerOpenBills,
  type SessionMemberRate,
  SaleMathError,
  settlePayments,
} from '@likapcs/shared';
import { millsToCents, multiplyMillsByQuantity } from '@likapcs/shared';
import type { DbClient, DbPool, Queryable } from '../db/pool.js';
import { withTransaction } from '../db/pool.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../errors.js';
import type { RealtimeHub } from '../realtime/hub.js';
import { recordAudit, type AuditActor } from './audit.js';
import { applyMovement } from './catalog.js';
import { nextDocumentNumber } from './documents.js';
import type { PricingService } from './pricing.js';
import type { RequestCancelReason, SessionRequestsService } from './requests.js';
import type { SettingsService } from './settings.js';
import { shiftRequired, type CashService } from './cash.js';
import type { DebtsService } from './debts.js';
import type { WalletService } from './wallet.js';
import type { TimeCreditsService } from './time-credits.js';
import type { StationsService } from './stations.js';
import type { ReservationsService } from './reservations.js';
import type { MembershipsService } from './memberships.js';
import { lockCustomers } from '../db/locks.js';

interface SessionRow {
  id: string;
  station_id: string;
  station_code: string;
  station_name: string;
  device_id: string | null;
  customer_id: string | null;
  customer_name: string | null;
  pc_label: string | null;
  billing_mode: BillingMode;
  status: SessionSummary['status'];
  rule_name: string | null;
  package_name: string | null;
  rate_cents_per_hour: string | number;
  billing_terms: StoredTerms | null;
  planned_seconds: number | null;
  started_at: Date;
  ends_at: Date | null;
  paused_at: Date | null;
  paused_by: SessionSummary['pausedBy'];
  total_paused_seconds: number;
  ended_at: Date | null;
  end_reason: SessionSummary['endReason'];
  open_orders_cents: string | number;
  open_orders_credit_cents: string | number;
  open_orders_count: string | number;
  billable_seconds: number | null;
  quoted_price_cents: string | number | null;
  discount_cents: string | number;
  final_price_cents: string | number | null;
  sale_id: string | null;
  receipt_no: string | null;
  billed_at: Date | null;
  created_by_name: string | null;
  notes: string | null;
  created_at: Date;
  /** 0.36.0: a paid session's minutes added "to pay at the end" (see migration 0060). */
  unpaid_cents: string | number;
  unpaid_seconds: number;
  /** 0.36.0: open time — already paid while the session runs on. */
  paid_cents: string | number;
}

/**
 * `gaming_sessions.billing_terms`: the terms frozen at the start and, since 0.42.0, the member
 * price the session runs at — `rateCentsPerHour` is then the member's price for an hour,
 * `baseRateCentsPerHour` the rule's own (what the session goes back to when the customer is
 * taken off it), `member` the level that gave the price.
 */
interface StoredTerms extends Partial<PricingTerms> {
  baseRateCentsPerHour?: number;
  member?: { typeId: string; typeName: string } | null;
}

/** A customer's member price for an hour at a PC, as the sessions ask for it. */
interface MemberPcRate {
  typeId: string;
  typeName: string;
  rateCentsPerHour: number;
}

const SESSION_SELECT = `
  SELECT g.id, g.station_id, s.code AS station_code, s.name AS station_name, g.device_id, g.customer_id,
         COALESCE(g.customer_name, c.name) AS customer_name, g.pc_label, g.billing_mode, g.status,
         r.name AS rule_name, p.name AS package_name, g.rate_cents_per_hour, g.billing_terms,
         g.planned_seconds, g.started_at, g.ends_at, g.paused_at, g.paused_by, g.total_paused_seconds, g.ended_at,
         g.end_reason, g.billable_seconds, g.quoted_price_cents, g.discount_cents, g.final_price_cents,
         g.sale_id, sa.receipt_no, g.billed_at, u.full_name AS created_by_name, g.notes, g.created_at,
         g.unpaid_cents, g.unpaid_seconds, g.paid_cents,
         (SELECT COALESCE(SUM(o.total_cents), 0)::bigint FROM station_orders o
           WHERE o.session_id = g.id AND o.status = 'accepted') AS open_orders_cents,
         (SELECT COALESCE(SUM(CASE WHEN i.promo_allow_on_credit THEN i.line_total_cents
                    ELSE ROUND(i.regular_unit_price_cents::numeric * i.quantity_milli / 1000) END), 0)::bigint
            FROM station_orders o JOIN station_order_items i ON i.order_id = o.id
           WHERE o.session_id = g.id AND o.status = 'accepted') AS open_orders_credit_cents,
         (SELECT COUNT(*)::int FROM station_orders o
           WHERE o.session_id = g.id AND o.status = 'accepted') AS open_orders_count
    FROM gaming_sessions g
    JOIN stations s ON s.id = g.station_id
    LEFT JOIN customers c ON c.id = g.customer_id
    LEFT JOIN pricing_rules r ON r.id = g.pricing_rule_id
    LEFT JOIN gaming_packages p ON p.id = g.package_id
    LEFT JOIN sales sa ON sa.id = g.sale_id
    LEFT JOIN users u ON u.id = g.created_by`;

export type SessionMutationResult = SessionMutationResponse;

/** What one bill of a collect (or a pay-all step) produced, before the commit is announced. */
interface CollectedBill {
  session: SessionSummary;
  payment: SessionPaymentSummary | null;
  billedOrders: string[];
}

/** One ordered product line that joins the session's sale (snapshot prices from the order). */
export interface OrderLineForSale {
  itemId: number;
  orderId: string;
  productId: string;
  name: string;
  quantityMilli: number;
  unitPriceCents: number;
  lineTotalCents: number;
  regularUnitPriceCents: number;
  promoAllowOnCredit: boolean;
  trackStock: boolean;
  allowNegative: boolean;
  unitCostCents: number;
  /** Exact unit cost in mills (thousandths of €). */
  unitCostMills: number;
  /**
   * 0.40.0: when the product was put on the bill — the desk added it, or accepted what the
   * customer sent from the PC. It goes onto the sale line (`sale_items.added_at`): the bill is
   * paid later, and the receipt still has to say at what time each product was taken.
   */
  addedAt: Date;
}
/** Reprice only from the terms frozen when each product was added to the bill. */
function priceOrderLines(lines: OrderLineForSale[], credit: boolean): OrderLineForSale[] {
  if (!credit) return lines;
  return lines.map((line) => {
    if (line.promoAllowOnCredit) return line;
    const unitPriceCents = line.regularUnitPriceCents;
    return {
      ...line,
      unitPriceCents,
      lineTotalCents: Math.round((unitPriceCents * line.quantityMilli) / 1000),
    };
  });
}

function hasCredit(tenders: { paymentMethod: string; payments?: SalePaymentInput[] }): boolean {
  return tenders.payments
    ? tenders.payments.some((p) => p.method === 'credit' && p.amountCents > 0)
    : tenders.paymentMethod === 'credit';
}

export interface SessionOrdersHook {
  /** Locks and returns the lines of the session's accepted "on the bill" orders. */
  openLinesForSession(client: DbClient, sessionId: string): Promise<OrderLineForSale[]>;
  /** Marks those orders billed with the sale that settled them (same transaction). */
  markBilled(
    client: DbClient,
    orderIds: string[],
    saleId: string,
    actor: AuditActor,
  ): Promise<void>;
  /** After commit: tell the Admin and the PC. */
  announce(orderIds: string[]): Promise<void>;
}

export interface SessionActorContext extends AuditActor {
  permissions?: Set<string>;
}

/**
 * Money facts the PC may *display* (never decide): prepaid → the amount paid for the booked time;
 * postpaid → the terms plus a billable-seconds snapshot it counts on from. See ClientSessionBilling.
 */
export function clientBillingOf(session: SessionSummary): ClientSessionBilling {
  const prepaid = session.billingMode === 'prepaid';
  const endPay = session.billingMode === 'endpay';
  return {
    billingMode: session.billingMode,
    // 0.36.0: open time that was partly paid while it runs — the PC takes it off its running amount.
    paidCents: prepaid ? (session.quotedPriceCents ?? 0) : endPay ? 0 : session.advanceCents,
    // End pay: the PC shows "pay at the end · amount" — the reserved amount, never a running one.
    // 0.36.0: a paid session shows the minutes that were added "to pay at the end".
    dueCents: endPay ? (session.quotedPriceCents ?? 0) : prepaid ? session.dueCents : 0,
    terms: session.billingMode === 'postpaid' ? session.terms : null,
    billableSeconds: session.billableSeconds,
    asOf: new Date().toISOString(),
  };
}

/** End pay, ended early: the used time is billed, never more than the reserved amount. */
export function endPayAmountCents(
  usedSeconds: number,
  terms: PricingTerms,
  reservedCents: number,
): number {
  return Math.min(priceForSeconds(usedSeconds, terms), reservedCents);
}

export function termsFromRow(row: SessionRow): PricingTerms {
  const t = row.billing_terms ?? {};
  const tiers = Array.isArray(t.tiers) ? t.tiers : [];
  return {
    rateCentsPerHour: Number(t.rateCentsPerHour ?? row.rate_cents_per_hour ?? 0),
    billingIncrementMinutes: Number(t.billingIncrementMinutes ?? 1),
    minimumMinutes: Number(t.minimumMinutes ?? 0),
    minimumChargeCents: Number(t.minimumChargeCents ?? 0),
    roundingMode: t.roundingMode ?? 'up',
    roundingIncrementCents: Number(t.roundingIncrementCents ?? 1),
    freeMinutes: Number(t.freeMinutes ?? 0),
    ...(tiers.length > 0
      ? {
          tiers: (tiers as { upToMinutes: unknown; priceCents: unknown }[]).map((tier) => ({
            upToMinutes: Number(tier.upToMinutes),
            priceCents: Number(tier.priceCents),
          })),
        }
      : {}),
  };
}

/**
 * 0.36.0: time still to pay on a session right now (the products on its bill come on top).
 * `priceNow` is the running price of an open-time session; unused otherwise.
 */
export function timeDueCents(row: SessionRow, live: boolean, priceNow: number): number {
  if (row.status === 'cancelled') return 0;
  if (row.billing_mode === 'prepaid') return Number(row.unpaid_cents ?? 0);
  if (row.billed_at) return 0;
  // `paid_cents` is the money taken so far; a discount given with it is in `discount_cents`,
  // which the final price of an ended session already has taken off.
  const advance = Number(row.paid_cents ?? 0);
  if (row.billing_mode === 'postpaid') {
    const price = live
      ? priceNow - Number(row.discount_cents ?? 0)
      : Number(row.final_price_cents ?? 0);
    return Math.max(0, price - advance);
  }
  // Pay at the end: the reserved amount while it runs, the amount fixed at the end afterwards.
  const price = live
    ? Number(row.quoted_price_cents ?? 0)
    : Number(row.final_price_cents ?? row.quoted_price_cents ?? 0);
  return Math.max(0, price - advance);
}

/** What `repriceForMember` changes on a session row. */
export interface MemberRepricing {
  terms: StoredTerms;
  rateCentsPerHour: number;
  previousRateCentsPerHour: number;
  quotedPriceCents: number | null;
  finalPriceCents: number | null;
  unpaidCents: number;
  /** The level the session is priced by now; null = the normal price. */
  member: { typeId: string; typeName: string } | null;
}

/**
 * 0.42.0 — a session's price when its customer changes: `member` is what the (new) customer's
 * level gives, or null when he holds none. Pure: says what the row becomes, writes nothing.
 * Null when there is nothing to change.
 *
 * The price for an hour becomes the member's (never more than the rule's own, which is kept as
 * `baseRateCentsPerHour`), or goes back to the rule's own. Time that is not paid yet follows a
 * LOWER price: the amount reserved by a pay-at-the-end session, the minutes added "to pay at the
 * end", and the bill of an ended session that waits at the desk — each becomes what the same
 * time costs at the member's price, never more than it was. Open time needs nothing more: it is
 * priced from the terms when it is stopped. A HIGHER price (the customer was taken off) changes
 * the terms only: what was already quoted stays as it was said. Time that is paid is never touched.
 */
export function repriceForMember(
  row: SessionRow,
  member: MemberPcRate | null,
): MemberRepricing | null {
  if (row.status === 'cancelled') return null;
  // The time is paid: nothing about it can change any more.
  if (row.billing_mode !== 'prepaid' && row.billed_at) return null;
  const stored: StoredTerms = row.billing_terms ?? {};
  const current = termsFromRow(row);
  const base = Number(stored.baseRateCentsPerHour ?? current.rateCentsPerHour);
  const wanted = member && member.rateCentsPerHour < base ? member.rateCentsPerHour : base;
  const level =
    member && wanted < base ? { typeId: member.typeId, typeName: member.typeName } : null;
  if (
    wanted === current.rateCentsPerHour &&
    (stored.member?.typeId ?? null) === (level?.typeId ?? null)
  )
    return null;
  const { baseRateCentsPerHour: _base, member: _member, ...plain } = stored;
  const terms: StoredTerms = {
    ...plain,
    rateCentsPerHour: wanted,
    ...(level ? { baseRateCentsPerHour: base, member: level } : {}),
  };
  let quoted = row.quoted_price_cents === null ? null : Number(row.quoted_price_cents);
  let final = row.final_price_cents === null ? null : Number(row.final_price_cents);
  let unpaid = Number(row.unpaid_cents ?? 0);
  if (wanted < current.rateCentsPerHour) {
    const next: PricingTerms = { ...current, rateCentsPerHour: wanted };
    const live = row.status === 'active' || row.status === 'paused';
    const discount = Number(row.discount_cents ?? 0);
    if (row.billing_mode === 'endpay') {
      if (quoted !== null && row.planned_seconds)
        quoted = Math.min(quoted, quotePrepaidMinutes(Math.ceil(row.planned_seconds / 60), next));
      if (!live && final !== null) {
        // Ran out: the whole reservation is owed. Stopped earlier: the time that was used.
        const price =
          row.status === 'expired'
            ? (quoted ?? 0)
            : endPayAmountCents(row.billable_seconds ?? 0, next, quoted ?? 0);
        final = Math.min(final, Math.max(0, price - discount));
      }
    } else if (row.billing_mode === 'postpaid') {
      if (!live && final !== null) {
        const price = priceForSeconds(row.billable_seconds ?? 0, next);
        final = Math.min(final, Math.max(0, price - discount));
      }
    } else if (unpaid > 0 && Number(row.unpaid_seconds ?? 0) > 0) {
      // Minutes added "to pay at the end". While it runs: what those minutes cost. Ended: what of
      // them was used (the amount the end fixed), counted the same way at the lower price.
      const whole = quotePrepaidMinutes(Math.ceil(Number(row.unpaid_seconds) / 60), next);
      const due = live
        ? whole
        : unpaidTimeDueCents({
            usedSeconds: row.billable_seconds ?? 0,
            plannedSeconds: row.planned_seconds ?? 0,
            unpaidSeconds: Number(row.unpaid_seconds),
            unpaidCents: whole,
            terms: next,
          });
      unpaid = Math.min(unpaid, due);
    }
  }
  return {
    terms,
    rateCentsPerHour: wanted,
    previousRateCentsPerHour: current.rateCentsPerHour,
    quotedPriceCents: quoted,
    finalPriceCents: final,
    unpaidCents: unpaid,
    member: level,
  };
}

/** The row as `repriceForMember` says it becomes (for a quote; nothing is written). */
function withRepricing(row: SessionRow, change: MemberRepricing | null): SessionRow {
  if (!change) return row;
  return {
    ...row,
    billing_terms: change.terms,
    rate_cents_per_hour: change.rateCentsPerHour,
    quoted_price_cents: change.quotedPriceCents,
    final_price_cents: change.finalPriceCents,
    unpaid_cents: change.unpaidCents,
  };
}

/** The member price a session runs at, as the Admin shows it; null = the normal price. */
function memberRateOf(row: SessionRow): SessionMemberRate | null {
  const stored: StoredTerms = row.billing_terms ?? {};
  if (!stored.member || stored.baseRateCentsPerHour === undefined) return null;
  return {
    typeId: stored.member.typeId,
    typeName: stored.member.typeName,
    rateCentsPerHour: Number(stored.rateCentsPerHour ?? row.rate_cents_per_hour ?? 0),
    normalRateCentsPerHour: Number(stored.baseRateCentsPerHour),
  };
}

const MODE_WORDS: Record<BillingMode, string> = {
  prepaid: 'prepaid',
  postpaid: 'postpaid',
  endpay: 'pay at the end',
};

function describe(row: SessionRow, seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.ceil((seconds % 3600) / 60);
  const duration = h > 0 ? `${h}h ${String(m).padStart(2, '0')}m` : `${m} min`;
  return `${row.station_code} · ${duration} (${MODE_WORDS[row.billing_mode] ?? row.billing_mode})`;
}

/**
 * How late an expiry warning may still be sent. The watcher looks every second, so a warning
 * normally goes out within a second of its mark; anything later than this is no longer true.
 */
const WARNING_LATE_MINUTES = 0.5;

export class SessionsService {
  /** Stations whose device dropped while a session was live: stationId → disconnect time. */
  private readonly offlineSince = new Map<string, number>();
  private readonly warned = new Set<string>();
  private ticking = false;

  constructor(
    private readonly pool: DbPool,
    private readonly hub: RealtimeHub,
    private readonly settings: SettingsService,
    private readonly pricing: PricingService,
    private readonly stations: StationsService,
    private readonly cash: CashService,
    private readonly debts: DebtsService,
    private readonly wallet: WalletService,
    /** 0.19.0: prepaid time sold at the till, redeemed by start / extend. */
    private readonly credits: TimeCreditsService,
    private readonly log: {
      info: (o: unknown, m?: string) => void;
      warn: (o: unknown, m?: string) => void;
      error: (o: unknown, m?: string) => void;
    },
  ) {
    hub.on('device.offline', ({ stationId, deviceId }) => {
      void this.onDeviceOffline(stationId, deviceId);
    });
    hub.on('device.online', (presence) => {
      void this.onDeviceOnline(presence.stationId, presence.deviceId);
    });
  }

  /** Customer session requests (0.9.0) — wired after construction (the requests service quotes through us). */
  private reservations: ReservationsService | null = null;
  /** 0.32.0: a held PC needs the staff's confirmation (or the booked customer) to start. */
  useReservations(reservations: ReservationsService): void {
    this.reservations = reservations;
  }

  private requests: SessionRequestsService | null = null;
  useRequests(requests: SessionRequestsService): void {
    this.requests = requests;
  }

  /** 0.42.0: memberships — a member pays his level's price for an hour at a PC. */
  private memberships: MembershipsService | null = null;
  useMemberships(memberships: MembershipsService): void {
    this.memberships = memberships;
  }

  /** The member price of this customer for an hour at a PC; null when he has none. */
  private async memberRateFor(
    customerId: string | null | undefined,
    db: Queryable = this.pool,
  ): Promise<MemberPcRate | null> {
    if (!customerId || !this.memberships) return null;
    const benefits = await this.memberships.benefitsOf(customerId, db);
    if (!benefits || benefits.pcRateCentsPerHour === null) return null;
    return {
      typeId: benefits.typeId,
      typeName: benefits.typeName,
      rateCentsPerHour: benefits.pcRateCentsPerHour,
    };
  }

  /** Orders from the PC (0.10.0): "on the bill" orders are settled inside the end transaction. */
  private orders: SessionOrdersHook | null = null;
  useOrders(orders: SessionOrdersHook): void {
    this.orders = orders;
  }

  /**
   * End Task (0.17.0): with `stations.end_tasks_auto` on, every session end (time ran out,
   * stopped or cancelled by staff) is followed by "close the listed programs" on that PC. Runs
   * after the response — the PC acks at once but the desk must not wait for `taskkill`; a
   * failure is logged and audited by the hook, never swallowed.
   */
  private endTasksHook: ((stationId: string, actor: AuditActor) => Promise<unknown>) | null = null;
  useEndTasks(hook: (stationId: string, actor: AuditActor) => Promise<unknown>): void {
    this.endTasksHook = hook;
  }
  private autoEndTasks(session: SessionSummary, actor: AuditActor): void {
    const hook = this.endTasksHook;
    if (!hook) return;
    void (async () => {
      try {
        if (!(await this.settings.get('stations.end_tasks_auto'))) return;
        await hook(session.stationId, actor);
      } catch (err) {
        this.log.warn(
          { err, sessionId: session.id, stationId: session.stationId },
          'automatic End Task after the session failed',
        );
      }
    })();
  }

  /**
   * Inside a session transaction: answer the request this action approves, or cancel the pending
   * ones it made moot. Returns the ids to announce once the transaction committed.
   */
  private async settleRequests(
    client: DbClient,
    opts: {
      stationId: string;
      sessionId: string;
      approve?: { requestId: string; kind: 'start' | 'extend' } | null;
      cancel: { kinds: ('start' | 'extend')[]; reason: RequestCancelReason };
    },
    actor: SessionActorContext,
  ): Promise<{ approved: string | null; cancelled: string[] }> {
    if (!this.requests) return { approved: null, cancelled: [] };
    if (opts.approve) {
      await this.requests.approveInTransaction(
        client,
        opts.approve.requestId,
        { kind: opts.approve.kind, stationId: opts.stationId, sessionId: opts.sessionId },
        actor,
      );
    }
    const cancelled = await this.requests.cancelForStation(
      client,
      opts.stationId,
      opts.cancel.kinds,
      opts.cancel.reason,
      actor,
    );
    return { approved: opts.approve?.requestId ?? null, cancelled };
  }

  private async announceRequests(settled: { approved: string | null; cancelled: string[] }) {
    if (!this.requests) return;
    if (settled.approved) await this.requests.announceApproved(settled.approved);
    if (settled.cancelled.length) await this.requests.announceCancelled(settled.cancelled);
  }

  // ─── Mapping ─────────────────────────────────────────────────────────────────

  /** Customer pauses end by themselves after `sessions.pause_max_minutes` (cached each tick). */
  private pauseMaxMinutes = 15;

  mapRow(row: SessionRow, now: Date = new Date()): SessionSummary {
    const terms = termsFromRow(row);
    const autoResumeAt =
      row.status === 'paused' &&
      row.paused_by === 'customer' &&
      row.paused_at &&
      this.pauseMaxMinutes > 0
        ? new Date(row.paused_at.getTime() + this.pauseMaxMinutes * 60_000).toISOString()
        : null;
    const live = row.status === 'active' || row.status === 'paused';
    const seconds = live
      ? billableSeconds({
          startedAt: row.started_at,
          endedAt: now,
          totalPausedSeconds: row.total_paused_seconds,
          pausedAt: row.paused_at,
        })
      : (row.billable_seconds ?? 0);
    let currentPrice: number;
    if (!live) currentPrice = Number(row.final_price_cents ?? row.quoted_price_cents ?? 0);
    else if (row.billing_mode === 'postpaid') currentPrice = priceForSeconds(seconds, terms);
    // Prepaid: what was paid. End pay: what will be due (the reserved amount).
    else currentPrice = Number(row.quoted_price_cents ?? 0);
    const dueCents = timeDueCents(row, live, currentPrice);
    // 0.28.0: a prepaid PC whose ended session still has products on its bill waits at the desk
    // too (the time was paid at the start, so only the products are due). 0.36.0: so does one
    // with minutes that were added "to pay at the end" — and a cancelled session keeps the
    // products that were handed over: they are owed whatever happened to the time.
    const openOrders = Number(row.open_orders_cents ?? 0) > 0;
    const awaitingPayment =
      !live &&
      (row.status === 'cancelled'
        ? openOrders
        : row.billing_mode === 'prepaid'
          ? openOrders || dueCents > 0
          : row.billed_at === null || openOrders);
    return {
      id: row.id,
      stationId: row.station_id,
      stationCode: row.station_code,
      stationName: row.station_name,
      customerId: row.customer_id,
      customerName: row.customer_name,
      pcLabel: row.pc_label,
      billingMode: row.billing_mode,
      status: row.status,
      ruleName: row.rule_name,
      packageName: row.package_name,
      rateCentsPerHour: terms.rateCentsPerHour,
      terms,
      memberRate: memberRateOf(row),
      plannedSeconds: row.planned_seconds,
      startedAt: row.started_at.toISOString(),
      endsAt: row.ends_at?.toISOString() ?? null,
      pausedAt: row.paused_at?.toISOString() ?? null,
      pausedBy: row.status === 'paused' ? row.paused_by : null,
      autoResumeAt,
      totalPausedSeconds: row.total_paused_seconds,
      endedAt: row.ended_at?.toISOString() ?? null,
      endReason: row.end_reason,
      billableSeconds: seconds,
      currentPriceCents: currentPrice,
      quotedPriceCents: row.quoted_price_cents === null ? null : Number(row.quoted_price_cents),
      discountCents: Number(row.discount_cents),
      finalPriceCents: row.final_price_cents === null ? null : Number(row.final_price_cents),
      saleId: row.sale_id,
      receiptNo: row.receipt_no,
      billedAt: row.billed_at?.toISOString() ?? null,
      createdByName: row.created_by_name,
      notes: row.notes,
      openOrdersCents: Number(row.open_orders_cents ?? 0),
      openOrdersCreditCents: Number(row.open_orders_credit_cents ?? 0),
      openOrdersCount: Number(row.open_orders_count ?? 0),
      dueCents,
      advanceCents: row.billing_mode === 'postpaid' ? Number(row.paid_cents ?? 0) : 0,
      unpaidSeconds: row.billing_mode === 'prepaid' ? Number(row.unpaid_seconds ?? 0) : 0,
      awaitingPayment,
      createdAt: row.created_at.toISOString(),
    };
  }

  // ─── Reads ───────────────────────────────────────────────────────────────────

  async getById(id: string, db: Queryable = this.pool): Promise<SessionSummary> {
    const result = await db.query<SessionRow>(`${SESSION_SELECT} WHERE g.id = $1`, [id]);
    if (!result.rows[0]) throw notFound('Session');
    return this.mapRow(result.rows[0]);
  }

  async liveForStation(
    stationId: string,
    db: Queryable = this.pool,
  ): Promise<SessionSummary | null> {
    const result = await db.query<SessionRow>(
      `${SESSION_SELECT} WHERE g.station_id = $1 AND g.status IN ('active', 'paused')`,
      [stationId],
    );
    return result.rows[0] ? this.mapRow(result.rows[0]) : null;
  }

  /** The customer the PC is playing on right now (null: no live session or a walk-in). */
  async customerOfStation(stationId: string): Promise<string | null> {
    const r = await this.pool.query<{ customer_id: string | null }>(
      `SELECT customer_id FROM gaming_sessions WHERE station_id = $1 AND status IN ('active', 'paused') LIMIT 1`,
      [stationId],
    );
    return r.rows[0]?.customer_id ?? null;
  }

  async list(query: SessionListQuery): Promise<{ items: SessionSummary[]; total: number }> {
    const where: string[] = [];
    const params: unknown[] = [];
    if (query.status) {
      params.push(query.status);
      where.push(`g.status = $${params.length}`);
    }
    if (query.stationId) {
      params.push(query.stationId);
      where.push(`g.station_id = $${params.length}`);
    }
    if (query.customerId) {
      params.push(query.customerId);
      where.push(`g.customer_id = $${params.length}`);
    }
    if (query.awaitingPayment)
      where.push(
        // The same rule as `awaitingPayment` in mapRow (0.36.0: unpaid added minutes, and the
        // products of any ended session — a cancelled one too).
        // 0.37.0: the same sessions, found through the index of the waiting ones
        // (gaming_sessions_station_awaiting_idx) and the open orders instead of reading every
        // session there ever was: this list is asked for all day by the Stations page and the till.
        `g.id IN (
           SELECT a.id FROM gaming_sessions a
            WHERE a.status IN ('expired', 'completed')
              AND ((a.billing_mode IN ('endpay', 'postpaid') AND a.billed_at IS NULL)
                OR (a.billing_mode = 'prepaid' AND a.unpaid_cents > 0))
           UNION
           SELECT o.session_id FROM station_orders o JOIN gaming_sessions a ON a.id = o.session_id
            WHERE o.status = 'accepted' AND a.status IN ('expired', 'completed', 'cancelled'))`,
      );
    if (query.from) {
      params.push(query.from);
      where.push(`g.started_at >= $${params.length}`);
    }
    if (query.to) {
      params.push(query.to);
      where.push(`g.started_at < $${params.length}`);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const total = await this.pool.query<{ count: string }>(
      `SELECT count(*)::text AS count FROM gaming_sessions g ${clause}`,
      params,
    );
    params.push(query.pageSize, (query.page - 1) * query.pageSize);
    const rows = await this.pool.query<SessionRow>(
      `${SESSION_SELECT} ${clause} ORDER BY g.started_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    const now = new Date();
    return {
      items: rows.rows.map((r) => this.mapRow(r, now)),
      total: Number(total.rows[0]?.count ?? 0),
    };
  }

  async events(id: string): Promise<SessionEventSummary[]> {
    await this.getById(id);
    const result = await this.pool.query<{
      id: string;
      event_type: string;
      occurred_at: Date;
      actor_name: string | null;
      payload: Record<string, unknown>;
    }>(
      `SELECT e.id, e.event_type, e.occurred_at, u.full_name AS actor_name, e.payload
         FROM session_events e LEFT JOIN users u ON u.id = e.actor_user_id
        WHERE e.session_id = $1 ORDER BY e.occurred_at, e.id`,
      [id],
    );
    return result.rows.map((r) => ({
      id: Number(r.id),
      eventType: r.event_type,
      occurredAt: r.occurred_at.toISOString(),
      actorName: r.actor_name,
      payload: r.payload,
    }));
  }

  /**
   * What a prepaid/postpaid session on this station costs right now.
   * 0.42.0: for a member (`req.customerId` holds a level with a price of its own) an hour costs
   * the level's price — never more than the rule's. A package never costs him more than its
   * minutes at that price; a package that is cheaper stays cheaper.
   */
  async quote(
    req: SessionQuoteRequest,
    at: Date = new Date(),
    db: Queryable = this.pool,
  ): Promise<SessionQuoteResponse> {
    const rule = await this.pricing.resolveTerms(req.stationId, at);
    const memberRate = rule.rule ? await this.memberRateFor(req.customerId, db) : null;
    const member: SessionMemberRate | null =
      memberRate && memberRate.rateCentsPerHour < rule.terms.rateCentsPerHour
        ? { ...memberRate, normalRateCentsPerHour: rule.terms.rateCentsPerHour }
        : null;
    const resolved = member
      ? { ...rule, terms: { ...rule.terms, rateCentsPerHour: member.rateCentsPerHour } }
      : rule;
    const base: SessionQuoteResponse = {
      billingMode: req.billingMode,
      minutes: null,
      priceCents: 0,
      rule: resolved.rule
        ? {
            id: resolved.rule.id,
            name: resolved.rule.name,
            rateCentsPerHour: resolved.rule.rateCentsPerHour,
          }
        : null,
      package: null,
      terms: resolved.terms,
      member,
    };
    if (req.billingMode === 'postpaid') return base;
    if (req.packageId) {
      const pkg = await this.pricing.getPackage(req.packageId);
      const clock = await this.clock(at);
      if (!this.pricing.packageAvailable(pkg, req.stationId, clock)) {
        throw badRequest('This package is not available for this station right now');
      }
      // The member's own price is the most he pays for time, however it is sold.
      const atMemberPrice = member
        ? quotePrepaidMinutes(pkg.durationMinutes, resolved.terms)
        : pkg.priceCents;
      return {
        ...base,
        minutes: pkg.durationMinutes,
        priceCents: Math.min(pkg.priceCents, atMemberPrice),
        package: { id: pkg.id, name: pkg.name, priceCents: pkg.priceCents },
      };
    }
    const minutes = req.minutes ?? 0;
    if (minutes <= 0) throw badRequest('minutes must be positive');
    if (!resolved.rule)
      throw badRequest('No pricing rule applies to this station right now — add one under Pricing');
    return { ...base, minutes, priceCents: quotePrepaidMinutes(minutes, resolved.terms) };
  }

  private async clock(at: Date) {
    const { localClock } = await import('@likapcs/shared');
    const { safeTimeZone } = await import('./pricing.js');
    return localClock(at, safeTimeZone(await this.settings.get('locale.timezone')));
  }

  // ─── Lifecycle ───────────────────────────────────────────────────────────────

  async start(
    req: StartSessionRequest,
    actor: SessionActorContext,
  ): Promise<SessionMutationResult> {
    const now = new Date();
    if (req.clientRequestId) {
      const existing = await this.pool.query<{ id: string }>(
        'SELECT id FROM gaming_sessions WHERE client_request_id = $1',
        [req.clientRequestId],
      );
      if (existing.rows[0])
        return { session: await this.getById(existing.rows[0].id), client: null };
    }
    const station = await this.stations.getById(req.stationId);
    if (!station.isEnabled) throw conflict('Station is disabled');
    if (req.creditId && (req.billingMode !== 'prepaid' || req.packageId)) {
      throw badRequest('A time credit starts a prepaid session by minutes only');
    }
    const quote = await this.quote(req, now);
    const plannedSeconds = quote.minutes ? quote.minutes * 60 : null;
    let payment: SessionPaymentSummary | null = null;
    let settled = { approved: null as string | null, cancelled: [] as string[] };
    let redeemed: { creditId: string; minutesLeft: number } | null = null;

    const session = await withTransaction(this.pool, async (client) => {
      // Customer first (see db/locks.ts): several PCs started at once on one tab must queue, not
      // deadlock on the receipt number.
      await lockCustomers(client, req.customerId);
      const live = await client.query(
        'SELECT id FROM gaming_sessions WHERE station_id = $1 AND status IN ($2, $3) FOR UPDATE',
        [req.stationId, 'active', 'paused'],
      );
      if (live.rowCount) throw conflict('A session is already running on this station');
      // 0.32.0: a PC a reservation keeps asks first (a warning, not a lock).
      // 0.33.4: only inside the booking's window (reminder time → end of the tolerance); a booking
      // for later does not touch the PC. The booked customer (the same customer record, or
      // `reservationId` sent by the desk — early arrivals too) uses up the hold. Anyone else needs
      // ignoreReservation, and then the booking KEEPS its PC.
      const hold = (await this.reservations?.holdFor(client, req.stationId, now)) ?? null;
      let checkInReservationId: string | null = null;
      if (req.reservationId) {
        const own =
          hold?.reservationId === req.reservationId
            ? hold
            : ((await this.reservations?.holdOf(client, req.stationId, req.reservationId, now)) ??
              null);
        if (!own) {
          throw new AppError(
            409,
            'reservation_mismatch',
            'This reservation does not keep this PC',
            {
              reservationId: req.reservationId,
            },
          );
        }
        checkInReservationId = own.reservationId;
      } else if (hold) {
        if (hold.customerId && hold.customerId === req.customerId) {
          checkInReservationId = hold.reservationId;
        } else if (!req.ignoreReservation) {
          throw new AppError(409, 'reservation_conflict', 'This PC is reserved', {
            reservationId: hold.reservationId,
            customerName: hold.customerName,
            startsAt: hold.startsAt.toISOString(),
            windowEndsAt: hold.windowEndsAt.toISOString(),
            toleranceMinutes: hold.toleranceMinutes,
          });
        }
      }
      // A customer session supersedes a staff maintenance unlock.
      await client.query(
        'UPDATE stations SET maintenance_until = NULL, maintenance_by = NULL, maintenance_by_name = NULL WHERE id = $1',
        [req.stationId],
      );
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO gaming_sessions (station_id, device_id, customer_id, customer_name, pc_label, billing_mode, status,
           pricing_rule_id, package_id, rate_cents_per_hour, billing_terms, planned_seconds, started_at, ends_at,
           quoted_price_cents, created_by, notes, client_request_id)
         VALUES ($1, $2, $3, $4, $5, $6, 'active', $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17) RETURNING id`,
        [
          req.stationId,
          station.device?.id ?? null,
          req.customerId ?? null,
          req.customerName || null,
          req.pcLabel || null,
          req.billingMode,
          quote.rule?.id ?? null,
          quote.package?.id ?? null,
          quote.terms.rateCentsPerHour,
          // 0.42.0: with the member's price, the rule's own price is kept beside it.
          JSON.stringify({
            ...quote.terms,
            ...(quote.member
              ? {
                  baseRateCentsPerHour: quote.member.normalRateCentsPerHour,
                  member: { typeId: quote.member.typeId, typeName: quote.member.typeName },
                }
              : {}),
          } satisfies StoredTerms),
          plannedSeconds,
          now,
          plannedSeconds ? new Date(now.getTime() + plannedSeconds * 1000) : null,
          // Prepaid: the amount paid. End pay: the amount due at the desk when the time ends.
          req.billingMode === 'postpaid' ? null : req.creditId ? 0 : quote.priceCents,
          actor.userId ?? null,
          req.notes ?? null,
          req.clientRequestId ?? null,
        ],
      );
      const id = inserted.rows[0]!.id;
      await this.addEvent(client, id, 'created', actor, { billingMode: req.billingMode, quote });
      if (checkInReservationId) {
        await this.reservations!.checkIn(client, req.stationId, checkInReservationId, id);
      }
      if (req.creditId) {
        // 0.19.0: the minutes were paid at the till; this takes them from the credit, all or nothing.
        redeemed = await this.credits.redeem(client, {
          creditId: req.creditId,
          stationId: req.stationId,
          minutes: quote.minutes ?? 0,
        });
      }
      await this.addEvent(client, id, 'started', actor, {
        startedAt: now.toISOString(),
        plannedSeconds,
        // End pay (0.14.0): nothing is taken now; the figure is what the desk collects later.
        ...(req.billingMode === 'endpay' ? { dueCents: quote.priceCents, endPay: true } : {}),
        ...(redeemed ? { creditId: redeemed.creditId, creditMinutes: quote.minutes } : {}),
      });
      if (req.billingMode === 'prepaid' && redeemed) {
        // Already paid at the till (see sales): no sale here, nothing billed twice. Migration 0032
        // lets a session be billed by a credit (billed_at, no sale of its own).
        await client.query(
          'UPDATE gaming_sessions SET billed_at = $2, final_price_cents = 0, time_credit_id = $3 WHERE id = $1 AND billed_at IS NULL',
          [id, now, redeemed.creditId],
        );
        await this.addEvent(client, id, 'billed', actor, {
          saleId: null,
          receiptNo: null,
          amountCents: 0,
          creditId: redeemed.creditId,
        });
      } else if (req.billingMode === 'prepaid') {
        const sale = await this.recordSale(client, {
          sessionId: id,
          description: `${station.code} · ${quote.minutes} min (prepaid${quote.package ? `: ${quote.package.name}` : ''})`,
          priceCents: quote.priceCents,
          discountCents: 0,
          tenders: req,
          customerId: req.customerId ?? null,
          actor,
          at: now,
        });
        payment = sale.payment;
        await client.query(
          `UPDATE gaming_sessions SET sale_id = $2, billed_at = $3, final_price_cents = $4 WHERE id = $1 AND billed_at IS NULL`,
          [id, sale.saleId, now, quote.priceCents],
        );
        await this.addEvent(client, id, 'billed', actor, {
          saleId: sale.saleId,
          receiptNo: sale.receiptNo,
          amountCents: quote.priceCents,
          methods: sale.methods,
        });
      }
      await recordAudit(client, actor, {
        action: 'session.start',
        entityType: 'gaming_session',
        entityId: id,
        details: {
          stationCode: station.code,
          billingMode: req.billingMode,
          minutes: quote.minutes,
          priceCents: quote.priceCents,
          requestId: req.requestId ?? null,
        },
      });
      // A customer's start request is answered by this start (approved) — any other pending
      // start request on the PC is moot now; a pending extension cannot exist without a session.
      settled = await this.settleRequests(
        client,
        {
          stationId: req.stationId,
          sessionId: id,
          approve: req.requestId ? { requestId: req.requestId, kind: 'start' } : null,
          cancel: { kinds: ['start', 'extend'], reason: 'session_started' },
        },
        actor,
      );
      return this.getById(id, client);
    });
    await this.announceRequests(settled);

    const ack = await this.mirror(
      session,
      'session.start',
      {
        sessionId: session.id,
        startedAt: session.startedAt,
        endsAt: session.endsAt,
        billing: clientBillingOf(session),
      },
      actor,
    );
    await this.broadcast(session);
    return { session, client: ack, payment };
  }

  async pause(
    id: string,
    actor: SessionActorContext,
    at: Date = new Date(),
    systemReason?: 'grace' | 'customer',
  ): Promise<SessionMutationResult> {
    const pausedBy = systemReason ?? 'staff';
    const session = await withTransaction(this.pool, async (client) => {
      const row = await this.lock(client, id);
      if (row.status !== 'active') throw conflict(`Session is ${row.status}, not active`);
      const pausedAt = at < row.started_at ? row.started_at : at;
      await client.query(
        'UPDATE gaming_sessions SET status = $2, paused_at = $3, paused_by = $4, version = version + 1 WHERE id = $1',
        [id, 'paused', pausedAt, pausedBy],
      );
      await this.addEvent(client, id, systemReason === 'grace' ? 'grace_ended' : 'paused', actor, {
        pausedAt: pausedAt.toISOString(),
        reason: pausedBy,
      });
      return this.getById(id, client);
    });
    const remaining = session.endsAt
      ? Math.max(
          0,
          Math.round(
            (Date.parse(session.endsAt) - Date.parse(session.pausedAt ?? session.endsAt)) / 1000,
          ),
        )
      : null;
    const ack = await this.mirror(
      session,
      'session.pause',
      {
        sessionId: id,
        remainingSeconds: remaining,
        pausedBy: session.pausedBy,
        autoResumeAt: session.autoResumeAt,
      },
      actor,
    );
    await this.broadcast(session);
    return { session, client: ack };
  }

  async resume(
    id: string,
    actor: SessionActorContext,
    at: Date = new Date(),
    /** `customer` = pressed Resume on the PC; `auto` = the customer pause ran past its limit. */
    by: 'staff' | 'customer' | 'auto' = 'staff',
  ): Promise<SessionMutationResult> {
    const session = await withTransaction(this.pool, async (client) => {
      const row = await this.lock(client, id);
      if (row.status !== 'paused' || !row.paused_at)
        throw conflict(`Session is ${row.status}, not paused`);
      const pausedFor = Math.max(0, Math.floor((at.getTime() - row.paused_at.getTime()) / 1000));
      const endsAt = row.ends_at ? new Date(row.ends_at.getTime() + pausedFor * 1000) : null;
      await client.query(
        `UPDATE gaming_sessions SET status = 'active', paused_at = NULL, paused_by = NULL,
           total_paused_seconds = total_paused_seconds + $2, ends_at = $3, version = version + 1 WHERE id = $1`,
        [id, pausedFor, endsAt],
      );
      await this.addEvent(client, id, 'resumed', actor, {
        pausedForSeconds: pausedFor,
        endsAt: endsAt?.toISOString() ?? null,
        by,
      });
      return this.getById(id, client);
    });
    this.warned.forEach((k) => k.startsWith(`${id}:`) && this.warned.delete(k));
    const ack = await this.mirror(
      session,
      'session.resume',
      { sessionId: id, endsAt: session.endsAt, billing: clientBillingOf(session), by },
      actor,
    );
    await this.broadcast(session);
    return { session, client: ack };
  }

  /**
   * More minutes for a running session. A paid session pays them now (a second sale) — or, with
   * `later` (0.36.0), takes them on its bill "to pay at the end": nothing is taken here and the
   * amount waits at the desk when the session ends. A pay-at-the-end session always adds them to
   * its bill. `payerId` (a batch of PCs paid by one person): the sale goes on that customer, the
   * session keeps its own.
   */
  async extend(
    id: string,
    req: ExtendSessionRequest,
    actor: SessionActorContext,
    opts: { payerId?: string | null } = {},
  ): Promise<SessionMutationResult> {
    const now = new Date();
    let payment: SessionPaymentSummary | null = null;
    let settled = { approved: null as string | null, cancelled: [] as string[] };
    const session = await withTransaction(this.pool, async (client) => {
      const row = await this.lock(client, id);
      await lockCustomers(client, row.customer_id, req.customerId, opts.payerId);
      if (row.billing_mode === 'postpaid')
        throw conflict(
          'Only prepaid / end-pay sessions can be extended; postpaid sessions run until stopped',
        );
      if (row.status !== 'active' && row.status !== 'paused')
        throw conflict(`Session is ${row.status}`);
      const endPay = row.billing_mode === 'endpay';
      // 0.36.0: the customer picked in the "+ minutes" window was never sent, so pay later only
      // worked on a session that was started with one.
      if (req.customerId && req.customerId !== row.customer_id)
        await this.attachCustomer(client, row, req.customerId, null, actor);
      if (req.clientRequestId) {
        const dup = await client.query(
          'SELECT 1 FROM session_events WHERE session_id = $1 AND event_type = $2 AND payload->>$3 = $4',
          [id, 'extended', 'clientRequestId', req.clientRequestId],
        );
        if (dup.rowCount) return this.getById(id, client);
      }
      const quote = await this.quote(
        {
          stationId: row.station_id,
          billingMode: 'prepaid',
          packageId: req.packageId,
          minutes: req.minutes,
          // 0.42.0: a member adds minutes at his own price.
          ...(row.customer_id ? { customerId: row.customer_id } : {}),
        },
        now,
        client,
      );
      const extraSeconds = (quote.minutes ?? 0) * 60;
      // 0.19.0: minutes from a time credit were paid at the till — they add no price here.
      const priceCents = req.creditId ? 0 : quote.priceCents;
      let redeemed: { creditId: string; minutesLeft: number } | null = null;
      if (req.creditId) {
        if (req.packageId) throw badRequest('A time credit extends a session by minutes only');
        redeemed = await this.credits.redeem(client, {
          creditId: req.creditId,
          stationId: row.station_id,
          minutes: quote.minutes ?? 0,
        });
      }
      // Prepaid: the extension is paid right now (a second sale) — or, with `later`, it joins
      // the bill as unpaid minutes. End pay: it is added to the amount the desk collects when
      // the time ends. In both of the latter no money moves here.
      const later = !!req.later && !endPay && !redeemed && priceCents > 0;
      const sale =
        endPay || redeemed || later
          ? null
          : await this.recordSale(client, {
              sessionId: id,
              description: `${row.station_code} · +${quote.minutes} min (extension${quote.package ? `: ${quote.package.name}` : ''})`,
              priceCents: quote.priceCents,
              discountCents: 0,
              tenders: req,
              customerId: opts.payerId ?? row.customer_id,
              actor,
              at: now,
            });
      payment = sale?.payment ?? null;
      if (later) {
        // quoted / final stay "what was paid": the added minutes are owed, not paid.
        await client.query(
          `UPDATE gaming_sessions SET planned_seconds = planned_seconds + $2, ends_at = ends_at + make_interval(secs => $2),
             unpaid_cents = unpaid_cents + $3, unpaid_seconds = unpaid_seconds + $2, version = version + 1
           WHERE id = $1`,
          [id, extraSeconds, priceCents],
        );
      } else {
        await client.query(
          `UPDATE gaming_sessions SET planned_seconds = planned_seconds + $2, ends_at = ends_at + make_interval(secs => $2),
             quoted_price_cents = quoted_price_cents + $3, final_price_cents = final_price_cents + $3, version = version + 1
           WHERE id = $1`,
          [id, extraSeconds, priceCents],
        );
      }
      await this.addEvent(client, id, 'extended', actor, {
        minutes: quote.minutes,
        priceCents,
        ...(redeemed ? { creditId: redeemed.creditId } : {}),
        saleId: sale?.saleId ?? null,
        receiptNo: sale?.receiptNo ?? null,
        deferred: endPay || later,
        ...(later ? { later: true, dueCents: Number(row.unpaid_cents ?? 0) + priceCents } : {}),
        clientRequestId: req.clientRequestId ?? null,
      });
      await recordAudit(client, actor, {
        action: 'session.extend',
        entityType: 'gaming_session',
        entityId: id,
        details: {
          minutes: quote.minutes,
          priceCents: quote.priceCents,
          requestId: req.requestId ?? null,
        },
      });
      settled = await this.settleRequests(
        client,
        {
          stationId: row.station_id,
          sessionId: id,
          approve: req.requestId ? { requestId: req.requestId, kind: 'extend' } : null,
          cancel: { kinds: ['extend'], reason: 'session_extended' },
        },
        actor,
      );
      return this.getById(id, client);
    });
    await this.announceRequests(settled);
    this.warned.forEach((k) => k.startsWith(`${id}:`) && this.warned.delete(k));
    const ack = await this.mirror(
      session,
      'session.extend',
      { sessionId: id, endsAt: session.endsAt, billing: clientBillingOf(session) },
      actor,
    );
    await this.broadcast(session);
    return { session, client: ack, payment };
  }

  /**
   * 0.20.11: take minutes off a running prepaid or pay-at-the-end session. No money moves: a prepaid
   * session keeps what was paid (the minutes are simply not used); a pay-at-the-end session gets a
   * smaller reservation, by the price of those minutes. Postpaid sessions run until stopped. At
   * least one minute must stay, so a session is never ended by this action (use stop for that).
   * Recorded as a `correction` event and an audit row (`session.remove_time`).
   */
  async removeTime(
    id: string,
    req: RemoveSessionTimeRequest,
    actor: SessionActorContext,
  ): Promise<SessionMutationResult> {
    const now = new Date();
    const session = await withTransaction(this.pool, async (client) => {
      const row = await this.lock(client, id);
      if (row.billing_mode === 'postpaid')
        throw conflict('Postpaid sessions run until stopped; there is no time to remove');
      if (row.status !== 'active' && row.status !== 'paused')
        throw conflict(`Session is ${row.status}`);
      if (!row.ends_at) throw conflict('Session has no end time');
      if (req.clientRequestId) {
        const dup = await client.query(
          `SELECT 1 FROM session_events WHERE session_id = $1 AND event_type = 'correction'
             AND payload->>'kind' = 'time_removed' AND payload->>'clientRequestId' = $2`,
          [id, req.clientRequestId],
        );
        if (dup.rowCount) return this.getById(id, client);
      }
      // A paused session counts its remaining time from the moment it was paused.
      const from = row.status === 'paused' && row.paused_at ? row.paused_at : now;
      const remainingSeconds = Math.floor((row.ends_at.getTime() - from.getTime()) / 1000);
      const maxMinutes = Math.floor((remainingSeconds - 1) / 60);
      if (req.minutes > maxMinutes)
        throw conflict(
          maxMinutes > 0
            ? `At most ${maxMinutes} minutes can be removed; the session keeps at least one`
            : 'No minutes can be removed from this session',
          { code: 'TIME_INSUFFICIENT', maxMinutes },
        );
      const removeSeconds = req.minutes * 60;
      // 0.36.0: a paid session with minutes added "to pay at the end" gives those back first —
      // they are the last minutes of its time — and owes that much less.
      const unpaidSeconds = Number(row.unpaid_seconds ?? 0);
      const unpaidSecondsOff =
        row.billing_mode === 'prepaid' ? Math.min(removeSeconds, unpaidSeconds) : 0;
      const unpaidCentsOff =
        unpaidSecondsOff <= 0
          ? 0
          : unpaidSecondsOff >= unpaidSeconds
            ? Number(row.unpaid_cents ?? 0)
            : Math.floor((Number(row.unpaid_cents ?? 0) * unpaidSecondsOff) / unpaidSeconds);
      // Pay at the end: the reservation shrinks by what those minutes were worth (never below 0).
      let priceCents = 0;
      if (row.billing_mode === 'endpay') {
        const quote = await this.quote(
          {
            stationId: row.station_id,
            billingMode: 'prepaid',
            minutes: req.minutes,
            ...(row.customer_id ? { customerId: row.customer_id } : {}),
          },
          now,
          client,
        );
        priceCents = Math.min(quote.priceCents, Number(row.quoted_price_cents ?? 0));
      }
      await client.query(
        `UPDATE gaming_sessions SET planned_seconds = GREATEST(planned_seconds - $2, 0),
           ends_at = ends_at - make_interval(secs => $2),
           quoted_price_cents = quoted_price_cents - $3, final_price_cents = final_price_cents - $3,
           unpaid_seconds = unpaid_seconds - $4, unpaid_cents = unpaid_cents - $5,
           version = version + 1
         WHERE id = $1`,
        [id, removeSeconds, priceCents, unpaidSecondsOff, unpaidCentsOff],
      );
      await this.addEvent(client, id, 'correction', actor, {
        kind: 'time_removed',
        minutes: req.minutes,
        priceCents,
        ...(unpaidCentsOff > 0 ? { unpaidCents: unpaidCentsOff } : {}),
        clientRequestId: req.clientRequestId ?? null,
      });
      await recordAudit(client, actor, {
        action: 'session.remove_time',
        entityType: 'gaming_session',
        entityId: id,
        details: { minutes: req.minutes, priceCents },
      });
      return this.getById(id, client);
    });
    this.warned.forEach((k) => k.startsWith(`${id}:`) && this.warned.delete(k));
    const ack = await this.mirror(
      session,
      'session.extend',
      { sessionId: id, endsAt: session.endsAt, billing: clientBillingOf(session) },
      actor,
    );
    await this.broadcast(session);
    return { session, client: ack, payment: null };
  }

  /**
   * 0.18.0: free minutes — a gesture from the house (`stations.gift`, owner/admin). No sale and no
   * money: the session gets an `extended` event with `gift: true` and price 0, an audit row
   * (`session.gift`), and the PC plays a celebration so the customer actually sees the gift.
   *
   * 0.18.1: also for pay-at-the-end sessions. A gift changes neither `quoted_price_cents` nor
   * the bill: end-pay bills are capped at the reserved amount (`endPayAmountCents`), so the
   * gifted minutes can only be used up inside that cap — they never turn into money.
   * Postpaid sessions run until stopped; there is nothing to give away.
   */
  async gift(
    id: string,
    req: SessionGiftRequest,
    actor: SessionActorContext,
  ): Promise<SessionMutationResult> {
    let settled = { approved: null as string | null, cancelled: [] as string[] };
    const session = await withTransaction(this.pool, async (client) => {
      const row = await this.lock(client, id);
      await lockCustomers(client, row.customer_id);
      if (row.billing_mode === 'postpaid')
        throw conflict('Postpaid sessions run until stopped — there is no time to give away');
      if (row.status !== 'active' && row.status !== 'paused')
        throw conflict(`Session is ${row.status}`);
      await client.query(
        `UPDATE gaming_sessions
            SET planned_seconds = planned_seconds + $2,
                ends_at = ends_at + make_interval(secs => $2),
                version = version + 1
          WHERE id = $1`,
        [id, req.minutes * 60],
      );
      await this.addEvent(client, id, 'extended', actor, {
        minutes: req.minutes,
        priceCents: 0,
        gift: true,
        reason: req.reason ?? null,
      });
      await recordAudit(client, actor, {
        action: 'session.gift',
        entityType: 'gaming_session',
        entityId: id,
        details: { minutes: req.minutes, reason: req.reason ?? null },
      });
      settled = await this.settleRequests(
        client,
        {
          stationId: row.station_id,
          sessionId: id,
          approve: null,
          cancel: { kinds: ['extend'], reason: 'session_extended' },
        },
        actor,
      );
      return this.getById(id, client);
    });
    await this.announceRequests(settled);
    this.warned.forEach((k) => k.startsWith(`${id}:`) && this.warned.delete(k));
    // The clock first, then the party: the widget must show the new end time while it celebrates.
    const ack = await this.mirror(
      session,
      'session.extend',
      { sessionId: id, endsAt: session.endsAt, billing: clientBillingOf(session) },
      actor,
    );
    const deviceId = await this.deviceForStation(session.stationId);
    if (deviceId && this.hub.isDeviceOnline(deviceId)) {
      const result = await this.hub.sendCommand(
        deviceId,
        'celebrate',
        { minutes: req.minutes, endsAt: session.endsAt },
        { timeoutMs: 5000 },
      );
      if (!result.ok)
        this.log.warn(
          { sessionId: id, error: result.error },
          'PC did not confirm the gift celebration',
        );
    }
    await this.broadcast(session);
    return { session, client: ack, payment: null };
  }

  /**
   * 0.18.0: "+ minutes" for every selected PC in one click. Stations without a live session, and
   * postpaid sessions, are reported as skipped — nothing half-applies and the desk sees the exact
   * outcome per PC.
   *
   * 0.18.1 — one tender step for the whole batch: the prepaid bills (each PC priced by its own
   * rule) are covered by `payments`, split by `allocatePayments` before any time moves. Tenders
   * that do not cover the bills refuse the whole batch. End-pay sessions get their time added to
   * the bill collected at their end (nothing taken now). Gift mode takes nothing.
   */
  async bulkMinutes(
    req: BulkMinutesRequest,
    actor: SessionActorContext,
  ): Promise<BulkMinutesResult> {
    if (req.gift && !actor.permissions?.has(PERMISSIONS.STATIONS_GIFT))
      throw forbidden('Giving minutes away needs the stations.gift permission');
    // 0.36.0: one person pays the batch (pay later, the balance): checked before anything moves.
    if (req.customerId) {
      const found = await this.pool.query<{ status: string }>(
        'SELECT status FROM customers WHERE id = $1',
        [req.customerId],
      );
      if (!found.rows[0] || found.rows[0].status === 'archived')
        throw badRequest('Customer not found');
    }
    const applied: BulkMinutesApplied[] = [];
    const skipped: BulkMinutesSkipped[] = [];
    const stations = await this.pool.query<{ id: string; code: string }>(
      `SELECT id, code FROM stations WHERE id = ANY($1::uuid[]) AND archived_at IS NULL`,
      [req.stationIds],
    );
    const codeOf = new Map(stations.rows.map((r) => [r.id, r.code]));

    // Pass 1 — plan: quote every live, extendable session. Nothing is changed yet.
    type Planned = {
      stationId: string;
      code: string;
      sessionId: string;
      endPay: boolean;
      minutes: number;
      priceCents: number;
      /** Paid now: a prepaid bill that takes part in the single tender step. */
      payer: boolean;
    };
    const planned: Planned[] = [];
    for (const stationId of req.stationIds) {
      const code = codeOf.get(stationId) ?? stationId.slice(0, 8);
      const live = await this.liveForStation(stationId);
      if (!live) {
        skipped.push({ stationId, code, reason: 'no_active_session' });
        continue;
      }
      if (live.billingMode === 'postpaid') {
        skipped.push({ stationId, code, reason: 'not_extendable', detail: 'postpaid' });
        continue;
      }
      try {
        const quote = await this.quote(
          {
            stationId,
            billingMode: 'prepaid',
            packageId: req.packageId,
            minutes: req.minutes,
            // 0.42.0: what `extend` will charge — the member price of the PC's own customer.
            ...(live.customerId ? { customerId: live.customerId } : {}),
          },
          new Date(),
        );
        planned.push({
          stationId,
          code,
          sessionId: live.id,
          endPay: live.billingMode === 'endpay',
          minutes: quote.minutes ?? req.minutes ?? 0,
          priceCents: quote.priceCents,
          // 0.36.0: with `later` nobody pays now — the minutes join each PC's bill.
          payer: !req.gift && !req.later && live.billingMode === 'prepaid' && quote.priceCents > 0,
        });
      } catch (err) {
        skipped.push({
          stationId,
          code,
          reason: 'error',
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // One tender step, split across the paying bills — or refused whole, before anything moves.
    const payers = planned.filter((p) => p.payer);
    let perPayer: SalePaymentInput[][] | null = null;
    if (!req.gift && payers.length > 0) {
      const tenders: SalePaymentInput[] = req.payments ?? [
        // Older clients: one tender of the chosen method for the whole batch.
        { method: req.paymentMethod, amountCents: payers.reduce((a, p) => a + p.priceCents, 0) },
      ];
      try {
        perPayer = allocatePayments(
          tenders,
          payers.map((p) => p.priceCents),
        );
      } catch {
        throw badRequest('The tenders do not cover the bills of this batch');
      }
    }

    // Pass 2 — apply, one session at a time. Each extension records its own bill / reservation.
    let totalCents = 0;
    for (const p of planned) {
      const payerIndex = p.payer ? payers.indexOf(p) : -1;
      try {
        if (req.gift) {
          await this.gift(p.sessionId, { minutes: p.minutes, reason: req.reason }, actor);
          applied.push({ stationId: p.stationId, code: p.code, minutes: p.minutes, priceCents: 0 });
          continue;
        }
        await this.extend(
          p.sessionId,
          {
            packageId: req.packageId,
            minutes: req.packageId ? undefined : p.minutes,
            paymentMethod: req.paymentMethod,
            // A zero quote needs no tender; end-pay takes nothing now (its time joins the bill).
            payments: payerIndex >= 0 && perPayer ? (perPayer[payerIndex] ?? []) : [],
            later: req.later,
          },
          actor,
          { payerId: req.customerId ?? null },
        );
        if (p.payer) totalCents += p.priceCents;
        applied.push({
          stationId: p.stationId,
          code: p.code,
          minutes: p.minutes,
          priceCents: p.payer ? p.priceCents : 0,
          ...(!p.payer && p.priceCents > 0 ? { laterCents: p.priceCents } : {}),
        });
      } catch (err) {
        skipped.push({
          stationId: p.stationId,
          code: p.code,
          reason: 'error',
          detail: err instanceof Error ? err.message : String(err),
        });
      }
    }
    await recordAudit(this.pool, actor, {
      action: 'station.bulk_minutes',
      entityType: null,
      entityId: null,
      details: {
        stations: req.stationIds.length,
        applied: applied.length,
        skipped: skipped.length,
        gift: req.gift,
        minutes: req.minutes ?? null,
        packageId: req.packageId ?? null,
        totalCents,
      },
    });
    return { applied, skipped, totalCents };
  }

  /** Staff stop. Postpaid sessions are billed here, exactly once. */
  async end(
    id: string,
    req: EndSessionRequest,
    actor: SessionActorContext,
    at: Date = new Date(),
  ): Promise<SessionMutationResult> {
    let payment: SessionPaymentSummary | null = null;
    let settled = { approved: null as string | null, cancelled: [] as string[] };
    let billedOrders: string[] = [];
    const requestedAt = at;
    const session = await withTransaction(this.pool, async (client) => {
      const row = await this.lock(client, id);
      await lockCustomers(client, row.customer_id, req.customerId);
      if (row.status !== 'active' && row.status !== 'paused')
        throw conflict(`Session already ${row.status}`);
      // Drinks / snacks ordered from the seat and accepted "on the bill" are settled right here,
      // on the same receipt as the time (postpaid) or on their own receipt (prepaid).
      const orderLines = this.orders ? await this.orders.openLinesForSession(client, id) : [];
      const orderIds = [...new Set(orderLines.map((l) => l.orderId))];
      // Staff may stop the clock when they open the checkout, within a bounded window: the price
      // the customer was told is the price billed, but the server decides how far back "now" goes.
      let at = requestedAt;
      if (
        req.stoppedSecondsAgo &&
        (row.billing_mode !== 'prepaid' || Number(row.unpaid_cents ?? 0) > 0) &&
        row.status === 'active'
      ) {
        const back = Math.min(req.stoppedSecondsAgo, SESSION_STOP_CLOCK_GRACE_SECONDS) * 1000;
        at = new Date(Math.max(row.started_at.getTime(), requestedAt.getTime() - back));
      }
      const seconds = billableSeconds({
        startedAt: row.started_at,
        endedAt: at,
        totalPausedSeconds: row.total_paused_seconds,
        pausedAt: row.paused_at,
      });
      if (req.customerId && req.customerId !== row.customer_id) {
        const found = await client.query<{ status: string }>(
          'SELECT status FROM customers WHERE id = $1',
          [req.customerId],
        );
        if (!found.rows[0] || found.rows[0].status === 'archived')
          throw badRequest('Customer not found');
        await client.query(
          'UPDATE gaming_sessions SET customer_id = $2, customer_name = NULL WHERE id = $1',
          [id, req.customerId],
        );
        row.customer_id = req.customerId;
      }
      // 0.42.0: a card shown only now, or a membership bought while playing — the lower price counts.
      await this.applyMemberPrice(client, row, actor, {
        customerId: row.customer_id,
        lowerOnly: true,
      });
      if (row.billing_mode === 'postpaid' && req.parkForDesk) {
        // 0.19.4: bulk stop — the time is priced now, the bill waits at the desk (collect / pay all).
        if (row.billed_at) throw conflict('Session is already billed');
        const price = priceForSeconds(seconds, termsFromRow(row));
        // 0.36.0: what was paid while the session ran (and a discount given then) comes off.
        const advance = Number(row.paid_cents ?? 0);
        const earlier = Number(row.discount_cents ?? 0);
        const owed = Math.max(0, price - earlier - advance);
        if (req.discountCents > 0 && !actor.permissions?.has('pos.discount'))
          throw forbidden('Missing permission: pos.discount');
        if (req.discountCents > owed) throw badRequest('Discount exceeds the price');
        const final = Math.max(0, price - earlier - req.discountCents);
        // 0.36.0: nothing owed (free minutes, or all of it paid while it ran) and no product on
        // the bill — there is nothing to wait for at the desk: the bill is closed here.
        const nothingOwed = owed - req.discountCents === 0 && orderLines.length === 0;
        await client.query(
          `UPDATE gaming_sessions SET status = 'completed', ended_at = $2, end_reason = 'stopped_by_staff', billable_seconds = $3,
             discount_cents = discount_cents + $4, final_price_cents = $5, paused_at = NULL, paused_by = NULL,
             notes = COALESCE($6, notes), billed_at = CASE WHEN $7 THEN $2::timestamptz ELSE NULL END,
             version = version + 1
           WHERE id = $1 AND billed_at IS NULL`,
          [id, at, seconds, req.discountCents, final, req.notes ?? null, nothingOwed],
        );
        await this.addEvent(client, id, 'stopped', actor, {
          endedAt: at.toISOString(),
          billableSeconds: seconds,
          ...(nothingOwed
            ? { nothingOwed: true }
            : { awaitingPayment: true, dueCents: owed - req.discountCents }),
        });
        if (req.discountCents > 0)
          await this.addEvent(client, id, 'discount_applied', actor, {
            discountCents: req.discountCents,
          });
      } else if (row.billing_mode === 'postpaid') {
        if (row.billed_at) throw conflict('Session is already billed');
        const price = priceForSeconds(seconds, termsFromRow(row));
        // 0.36.0: what was paid while the session ran (and a discount given then) comes off.
        const advance = Number(row.paid_cents ?? 0);
        const earlier = Number(row.discount_cents ?? 0);
        const owed = Math.max(0, price - earlier - advance);
        if (req.discountCents > 0 && !actor.permissions?.has('pos.discount'))
          throw forbidden('Missing permission: pos.discount');
        if (req.discountCents > owed) throw badRequest('Discount exceeds the price');
        const final = Math.max(0, price - earlier - req.discountCents);
        // 0.36.0: nothing owed and no product on the bill: closed without a receipt. A session
        // that ended inside its free minutes used to make a receipt of 0.00.
        const nothingOwed = owed - req.discountCents === 0 && orderLines.length === 0;
        const sale = nothingOwed
          ? null
          : await this.recordSale(client, {
              sessionId: id,
              description: describe(row, seconds),
              priceCents: owed,
              discountCents: req.discountCents,
              tenders: req,
              customerId: row.customer_id,
              actor,
              at,
              orderLines,
            });
        payment = sale?.payment ?? null;
        if (sale && orderIds.length && this.orders) {
          await this.orders.markBilled(client, orderIds, sale.saleId, actor);
          billedOrders = orderIds;
        }
        const updated = await client.query(
          `UPDATE gaming_sessions SET status = 'completed', ended_at = $2, end_reason = 'stopped_by_staff', billable_seconds = $3,
             discount_cents = discount_cents + $4, final_price_cents = $5, sale_id = $6, billed_at = $2, paused_at = NULL,
             notes = COALESCE($7, notes), version = version + 1
           WHERE id = $1 AND billed_at IS NULL`,
          [id, at, seconds, req.discountCents, final, sale?.saleId ?? null, req.notes ?? null],
        );
        if (updated.rowCount !== 1) throw conflict('Session was billed concurrently');
        await this.addEvent(client, id, 'stopped', actor, {
          endedAt: at.toISOString(),
          billableSeconds: seconds,
        });
        if (req.discountCents > 0)
          await this.addEvent(client, id, 'discount_applied', actor, {
            discountCents: req.discountCents,
          });
        await this.addEvent(client, id, 'billed', actor, {
          saleId: sale?.saleId ?? null,
          receiptNo: sale?.receiptNo ?? null,
          amountCents: owed - req.discountCents,
          methods: sale?.methods ?? [],
          ...(nothingOwed ? { nothingOwed: true } : {}),
        });
      } else if (row.billing_mode === 'endpay') {
        // Pay at the end (0.14.0), stopped by staff before the time ran out: the used time is
        // billed, capped at the reserved amount. With `payments` the money is taken right here
        // (one receipt, open orders included); without, the PC is freed now and the bill waits at
        // the desk ("awaiting payment") until `collect`.
        if (row.billed_at) throw conflict('Session is already billed');
        const reserved = Number(row.quoted_price_cents ?? 0);
        const price = endPayAmountCents(seconds, termsFromRow(row), reserved);
        if (req.discountCents > 0 && !actor.permissions?.has('pos.discount'))
          throw forbidden('Missing permission: pos.discount');
        if (req.discountCents > price) throw badRequest('Discount exceeds the price');
        const final = price - req.discountCents;
        // 0.36.0: nothing owed (the customer left inside the free minutes) and no product on the
        // bill: there is nothing to collect — closed here, with no receipt and no waiting bill.
        const nothingOwed = final === 0 && orderLines.length === 0;
        if (req.payments && !nothingOwed) {
          const sale = await this.recordSale(client, {
            sessionId: id,
            description: describe(row, seconds),
            priceCents: price,
            discountCents: req.discountCents,
            tenders: req,
            customerId: row.customer_id,
            actor,
            at,
            orderLines,
          });
          payment = sale.payment;
          if (orderIds.length && this.orders) {
            await this.orders.markBilled(client, orderIds, sale.saleId, actor);
            billedOrders = orderIds;
          }
          const updated = await client.query(
            `UPDATE gaming_sessions SET status = 'completed', ended_at = $2, end_reason = 'stopped_by_staff', billable_seconds = $3,
               discount_cents = $4, final_price_cents = $5, sale_id = $6, billed_at = $2, paused_at = NULL, paused_by = NULL,
               notes = COALESCE($7, notes), version = version + 1
             WHERE id = $1 AND billed_at IS NULL`,
            [id, at, seconds, req.discountCents, final, sale.saleId, req.notes ?? null],
          );
          if (updated.rowCount !== 1) throw conflict('Session was billed concurrently');
          await this.addEvent(client, id, 'stopped', actor, {
            endedAt: at.toISOString(),
            billableSeconds: seconds,
            reservedCents: reserved,
          });
          if (req.discountCents > 0)
            await this.addEvent(client, id, 'discount_applied', actor, {
              discountCents: req.discountCents,
            });
          await this.addEvent(client, id, 'billed', actor, {
            saleId: sale.saleId,
            receiptNo: sale.receiptNo,
            amountCents: final,
            methods: sale.methods,
          });
        } else {
          await client.query(
            `UPDATE gaming_sessions SET status = 'completed', ended_at = $2, end_reason = 'stopped_by_staff', billable_seconds = $3,
               discount_cents = $4, final_price_cents = $5, paused_at = NULL, paused_by = NULL, notes = COALESCE($6, notes),
               billed_at = CASE WHEN $7 THEN $2::timestamptz ELSE NULL END, version = version + 1
             WHERE id = $1 AND billed_at IS NULL`,
            [id, at, seconds, req.discountCents, final, req.notes ?? null, nothingOwed],
          );
          await this.addEvent(client, id, 'stopped', actor, {
            endedAt: at.toISOString(),
            billableSeconds: seconds,
            reservedCents: reserved,
            ...(nothingOwed ? { nothingOwed: true } : { awaitingPayment: true, dueCents: final }),
          });
          if (req.discountCents > 0)
            await this.addEvent(client, id, 'discount_applied', actor, {
              discountCents: req.discountCents,
            });
        }
      } else {
        // 0.19.4: a bulk stop leaves the orders open on the bill (nothing is charged now).
        const ordersDueCents = orderLines.reduce((acc, l) => acc + l.lineTotalCents, 0);
        // 0.36.0: minutes that were added "to pay at the end". Stopped early, only the time used
        // beyond the paid part is owed; the amount is fixed here and waits with the products.
        const unpaidDue = unpaidTimeDueCents({
          usedSeconds: seconds,
          plannedSeconds: row.planned_seconds ?? 0,
          unpaidSeconds: Number(row.unpaid_seconds ?? 0),
          unpaidCents: Number(row.unpaid_cents ?? 0),
          terms: termsFromRow(row),
        });
        const payNow = !!req.payments && req.payments.length > 0 && !req.parkForDesk;
        const somethingDue = orderLines.length > 0 || unpaidDue > 0;
        if (somethingDue && payNow) {
          // Prepaid time was paid at the start; the added minutes and the orders are billed now.
          const sale = await this.recordSale(client, {
            sessionId: id,
            description:
              unpaidDue > 0
                ? `${row.station_code} · added minutes (paid at the end)`
                : describe(row, seconds),
            priceCents: unpaidDue > 0 ? unpaidDue : null,
            discountCents: 0,
            tenders: req,
            customerId: row.customer_id,
            actor,
            at,
            orderLines,
          });
          payment = sale.payment;
          if (orderIds.length && this.orders) {
            await this.orders.markBilled(client, orderIds, sale.saleId, actor);
            billedOrders = orderIds;
          }
          await this.addEvent(client, id, 'billed', actor, {
            saleId: sale.saleId,
            receiptNo: sale.receiptNo,
            amountCents: sale.payment.totalCents,
            methods: sale.methods,
            orders: orderIds.length,
            ...(unpaidDue > 0 ? { addedMinutesCents: unpaidDue } : {}),
          });
        }
        // Paid now: the added minutes become part of what was paid. Not paid: what is owed for
        // them is fixed (less than was added when the session stopped early).
        const paidNow = somethingDue && payNow ? unpaidDue : 0;
        await client.query(
          `UPDATE gaming_sessions SET status = 'completed', ended_at = $2, end_reason = 'stopped_by_staff', billable_seconds = $3,
             paused_at = NULL, paused_by = NULL, notes = COALESCE($4, notes),
             quoted_price_cents = quoted_price_cents + $5,
             final_price_cents = CASE WHEN $5 > 0 THEN COALESCE(final_price_cents, 0) + $5 ELSE final_price_cents END,
             unpaid_cents = $6, version = version + 1 WHERE id = $1`,
          [id, at, seconds, req.notes ?? null, paidNow, paidNow > 0 ? 0 : unpaidDue],
        );
        await this.addEvent(client, id, 'stopped', actor, {
          endedAt: at.toISOString(),
          billableSeconds: seconds,
          unusedSeconds: Math.max(0, (row.planned_seconds ?? 0) - seconds),
          // What is still owed waits at the desk (collected later, the time stays paid).
          ...(somethingDue && !payNow
            ? { awaitingPayment: true, dueCents: ordersDueCents + unpaidDue }
            : {}),
        });
      }
      await recordAudit(client, actor, {
        action: 'session.end',
        entityType: 'gaming_session',
        entityId: id,
        details: { billableSeconds: seconds, billingMode: row.billing_mode },
      });
      settled = await this.settleRequests(
        client,
        {
          stationId: row.station_id,
          sessionId: id,
          cancel: { kinds: ['extend'], reason: 'session_ended' },
        },
        actor,
      );
      return this.getById(id, client);
    });
    await this.announceRequests(settled);
    if (billedOrders.length && this.orders) await this.orders.announce(billedOrders);
    const ack = await this.mirror(session, 'session.end', { sessionId: id }, actor);
    await this.broadcast(session);
    this.autoEndTasks(session, actor);
    return { session, client: ack, payment };
  }

  /**
   * 0.19.4: "Ndalo" for several PCs at once. Each session is stopped the way the single stop does,
   * but nothing is charged now: postpaid and pay-at-the-end bills wait at the desk, prepaid time is
   * already paid and open orders stay open. One session failing (for example one that ended a
   * moment before) does not stop the others; every outcome is reported.
   */
  /**
   * Fixed payment or discount for several PCs (0.23.0). A running session is ended first (it waits
   * at the desk like a bulk stop), then collected with the discount that gives the wanted amount.
   * Each session is handled alone; prepaid and already paid sessions are refused before anything
   * is changed. The fixed mode and any discount need pos.discount.
   */
  async bulkSettle(req: BulkSettleRequest, actor: SessionActorContext): Promise<BulkSettleResult> {
    const canDiscount = !!actor.permissions?.has(PERMISSIONS.POS_DISCOUNT);
    const canAdjustPaid = !!actor.permissions?.has(PERMISSIONS.POS_ADJUST_PAID);
    if (!canDiscount && !canAdjustPaid) throw forbidden('Missing permission: pos.discount');
    const results: BulkSettleResult['results'] = [];
    for (const sessionId of [...new Set(req.sessionIds)]) {
      try {
        const before = await this.pool.query<{
          billing_mode: string;
          status: string;
          billed_at: Date | null;
        }>('SELECT billing_mode, status, billed_at FROM gaming_sessions WHERE id = $1', [
          sessionId,
        ]);
        if (!before.rowCount) throw notFound('Session');
        const b = before.rows[0]!;
        if (b.status === 'cancelled') throw conflict('Session was cancelled; nothing to settle');
        // 0.27.0: a paid bill (prepaid time, or one already collected) gets a price change instead.
        if (b.billing_mode === 'prepaid' || b.billed_at) {
          const out = await this.adjustPrice(
            sessionId,
            {
              mode: req.mode,
              amountCents: req.amountCents,
              method: req.method,
              reason: 'Ndryshim i çmimit (shumë PC)',
            },
            actor,
          );
          results.push({
            sessionId,
            ok: true,
            error: null,
            finalCents: out.adjustment.newCents,
          });
          continue;
        }
        if (!canDiscount) throw forbidden('Missing permission: pos.discount');
        if (b.status === 'active' || b.status === 'paused')
          await this.end(sessionId, endSessionSchema.parse({ parkForDesk: true }), actor);
        const row = await this.pool.query<{
          final_price_cents: number | null;
          quoted_price_cents: number | null;
          paid_cents: number | null;
        }>(
          'SELECT final_price_cents, quoted_price_cents, paid_cents FROM gaming_sessions WHERE id = $1',
          [sessionId],
        );
        // What is still owed: an open-time bill that was partly paid while it ran owes the rest.
        const due = Math.max(
          0,
          Number(row.rows[0]!.final_price_cents ?? row.rows[0]!.quoted_price_cents ?? 0) -
            Number(row.rows[0]!.paid_cents ?? 0),
        );
        if (req.mode === 'fixed' && req.amountCents > due)
          throw badRequest(
            `The fixed amount is above the bill (${due} cents); use a discount instead`,
          );
        const discountCents = req.mode === 'fixed' ? due - req.amountCents : req.amountCents;
        const out = await this.collect(
          sessionId,
          collectSessionSchema.parse({ discountCents, paymentMethod: 'cash' }),
          actor,
        );
        results.push({
          sessionId,
          ok: true,
          error: null,
          finalCents: out.session.finalPriceCents ?? due - discountCents,
        });
      } catch (err) {
        results.push({
          sessionId,
          ok: false,
          error: err instanceof Error ? err.message : 'failed',
          finalCents: null,
        });
      }
    }
    return {
      settled: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      results,
    };
  }

  /**
   * 0.27.0 — change the price of a bill that is already paid (prepaid time, or a collected bill).
   * The new price is what the PC time costs from now on. A lower price gives the difference back
   * as a refund (a `price_adjustment` refund, paid from the open cash shift for cash); a higher one
   * takes the difference in as a payment on the same sale. Orders on the same bill are not touched.
   * Refused when there is no open shift for a cash change, when the sale cannot take it, or when
   * more would be given back than was paid. Recorded as a session correction and an audit row.
   */
  /** 0.33.0: the name a running session shows on its PC. Session-scoped: it ends with the session. */
  /**
   * 0.44.0 — move a running session to another PC, keeping the same session: the remaining
   * minutes, the bill so far, the customer, the products on it, the pause and the gift minutes
   * all travel. The session row is updated in place (never closed and reopened), an
   * `transferred_out` / `transferred_in` pair of events is logged, pending requests of the old PC
   * are cancelled, the old PC is locked and the new one is sent `session.start`.
   * Refused (nothing is written) when the target PC is disabled, archived, already running a
   * session, has no approved device or is offline — and when a booking keeps the target PC
   * unless the booked customer is the one moving.
   */
  async transfer(
    id: string,
    toStationId: string,
    actor: SessionActorContext,
  ): Promise<SessionMutationResult> {
    let fromStationId: string | null = null;
    let settled = { approved: null as string | null, cancelled: [] as string[] };
    const session = await withTransaction(this.pool, async (client) => {
      const row = await this.lock(client, id);
      if (row.status !== 'active' && row.status !== 'paused')
        throw conflict(`Session already ${row.status}`);
      if (row.station_id === toStationId) throw badRequest('The session is already on this PC');
      // The target PC, locked for the move: no one can start a session on it meanwhile.
      const target = await client.query<{
        id: string;
        code: string;
        is_enabled: boolean;
        archived_at: Date | null;
      }>('SELECT id, code, is_enabled, archived_at FROM stations WHERE id = $1 FOR UPDATE', [
        toStationId,
      ]);
      const toStation = target.rows[0];
      if (!toStation) throw notFound('Station');
      if (!toStation.is_enabled) throw conflict('Target PC is disabled');
      if (toStation.archived_at) throw conflict('Target PC is archived');
      const live = await client.query(
        'SELECT id FROM gaming_sessions WHERE station_id = $1 AND status IN ($2, $3)',
        [toStationId, 'active', 'paused'],
      );
      if (live.rowCount) throw conflict('The target PC already has a running session');
      const fromRow = await client.query<{ code: string }>(
        'SELECT code FROM stations WHERE id = $1',
        [row.station_id],
      );
      const fromStationCode = fromRow.rows[0]?.code ?? null;
      fromStationId = row.station_id;
      const now = new Date();
      // 0.44.0: the PC taking the session must be able to show it — an offline (or never
      // connected) target would leave the customer on a locked old PC with a session nobody
      // can use. Refused before anything is written.
      const device = await client.query<{ id: string }>(
        `SELECT id FROM station_devices WHERE station_id = $1 AND status = 'approved'`,
        [toStationId],
      );
      const toDeviceId = device.rows[0]?.id ?? null;
      if (!toDeviceId)
        throw new AppError(409, 'target_no_device', 'The target PC is not connected to LIKApcs');
      if (!this.hub.isDeviceOnline(toDeviceId))
        throw new AppError(409, 'target_offline', 'The target PC is offline');
      // 0.32.0: a PC a reservation keeps is the booker's until they sit down. The booked
      // customer (the same record) may take it — the hold is used up, like a check-in.
      const hold = (await this.reservations?.holdFor(client, toStationId, now)) ?? null;
      let checkInReservationId: string | null = null;
      if (hold) {
        if (hold.customerId && hold.customerId === row.customer_id) {
          checkInReservationId = hold.reservationId;
        } else {
          throw new AppError(409, 'reservation_conflict', 'This PC is reserved', {
            reservationId: hold.reservationId,
            customerName: hold.customerName,
            startsAt: hold.startsAt.toISOString(),
            windowEndsAt: hold.windowEndsAt.toISOString(),
            toleranceMinutes: hold.toleranceMinutes,
          });
        }
      }
      await client.query(
        'UPDATE gaming_sessions SET station_id = $2, device_id = $3, version = version + 1 WHERE id = $1',
        [id, toStationId, toDeviceId],
      );
      if (checkInReservationId)
        await this.reservations!.checkIn(client, toStationId, checkInReservationId, id);
      await this.addEvent(client, id, 'transferred_out', actor, {
        fromStationId: row.station_id,
        fromStationCode,
        toStationId,
        toStationCode: toStation.code,
      });
      await this.addEvent(client, id, 'transferred_in', actor, {
        fromStationId: row.station_id,
        fromStationCode,
        toStationId,
        toStationCode: toStation.code,
      });
      await recordAudit(client, actor, {
        action: 'session.transfer',
        entityType: 'gaming_session',
        entityId: id,
        details: {
          fromStationId: row.station_id,
          fromStationCode,
          toStationId,
          toStationCode: toStation.code,
          customerId: row.customer_id,
          billingMode: row.billing_mode,
        },
      });
      // A pending request on the old PC (+ time, start) is moot once the customer moved.
      settled = await this.settleRequests(
        client,
        {
          stationId: row.station_id,
          sessionId: id,
          approve: null,
          cancel: { kinds: ['start', 'extend'], reason: 'transferred' },
        },
        actor,
      );
      return this.getById(id, client);
    });
    await this.announceRequests(settled);

    // The old PC goes back to the lock screen, with a note of where the session went.
    if (fromStationId) {
      const oldDeviceId = await this.deviceForStation(fromStationId);
      if (oldDeviceId && this.hub.isDeviceOnline(oldDeviceId)) {
        const result = await this.hub.sendCommand(
          oldDeviceId,
          'lock',
          { reason: 'session_transferred', toStationId },
          { timeoutMs: 8000 },
        );
        await this.pool.query(
          `INSERT INTO session_events (session_id, event_type, actor_user_id, actor_device_id, command_id, payload) VALUES ($1, $2, $3, $4, $5, $6)`,
          [
            session.id,
            result.ok ? 'client_ack' : 'client_timeout',
            actor.userId ?? null,
            oldDeviceId,
            result.commandId,
            JSON.stringify({ command: 'lock', ok: result.ok, error: result.error ?? null }),
          ],
        );
        if (!result.ok)
          this.log.warn(
            { sessionId: session.id, error: result.error },
            'The old PC did not confirm the lock after the transfer',
          );
        // Best effort: tell the customer where the session went (the lock screen toast shows it).
        const language = await this.settings.get('locale.default_language');
        const toCode = session.stationCode ?? '';
        const text =
          language === 'sq'
            ? `Seanca juaj u zhvendos te ${toCode}`
            : `Your session moved to ${toCode}`;
        const notice = await this.hub.sendCommand(
          oldDeviceId,
          'message.show',
          { text, durationSeconds: 30 },
          { timeoutMs: 5000 },
        );
        if (!notice.ok)
          this.log.warn(
            { sessionId: session.id, error: notice.error },
            'The old PC did not confirm the move notice',
          );
      } else {
        await this.pool.query(
          `INSERT INTO session_events (session_id, event_type, payload) VALUES ($1, 'client_timeout', $2)`,
          [session.id, JSON.stringify({ command: 'lock', reason: 'client offline' })],
        );
      }
      await this.stations.broadcastStation(fromStationId);
    }

    // Mirrored to the *new* PC (the session now points at it) and announced to every Admin app.
    const ack = await this.mirror(
      session,
      'session.start',
      {
        sessionId: session.id,
        startedAt: session.startedAt,
        endsAt: session.endsAt,
        billing: clientBillingOf(session),
      },
      actor,
    );
    await this.broadcast(session);
    return { session, client: ack };
  }

  async setPcLabel(
    id: string,
    req: RenameSessionPcRequest,
    actor: SessionActorContext,
  ): Promise<SessionSummary> {
    const session = await withTransaction(this.pool, async (client) => {
      const row = await this.lock(client, id);
      if (row.status !== 'active' && row.status !== 'paused')
        throw conflict('Session is not running');
      await client.query('UPDATE gaming_sessions SET pc_label = $2 WHERE id = $1', [
        id,
        req.pcLabel,
      ]);
      await recordAudit(client, actor, {
        action: 'session.pc_label',
        entityType: 'gaming_session',
        entityId: id,
        details: { pcLabel: req.pcLabel },
      });
      return this.getById(id, client);
    });
    await this.broadcast(session);
    return session;
  }

  async adjustPrice(
    id: string,
    req: AdjustPriceRequest,
    actor: SessionActorContext,
  ): Promise<AdjustPriceResult> {
    if (!actor.permissions?.has(PERMISSIONS.POS_ADJUST_PAID))
      throw forbidden('Missing permission: pos.adjust_paid');
    if (!actor.userId) throw forbidden('A signed-in user is required');
    const userId = actor.userId;
    const outcome = await withTransaction(this.pool, async (client) => {
      const row = await this.lock(client, id);
      if (row.status === 'cancelled') throw conflict('Session was cancelled');
      if (!row.billed_at || !row.sale_id)
        throw conflict('This bill is not paid yet; collect it first, then change the price');
      const saleId = row.sale_id;
      const sale = await client.query<{
        status: string;
        total_cents: string;
        refunded_cents: string;
        customer_id: string | null;
      }>(
        'SELECT status, total_cents::text, refunded_cents::text, customer_id FROM sales WHERE id = $1 FOR UPDATE',
        [saleId],
      );
      const s = sale.rows[0];
      if (!s) throw notFound('Sale');
      if (s.status !== 'completed' && s.status !== 'partially_refunded')
        throw conflict('This sale cannot be changed');
      const paidRes = await client.query<{ net: string }>(
        `SELECT COALESCE(SUM(CASE WHEN kind = 'refund' THEN -amount_cents ELSE amount_cents END), 0)::text AS net
           FROM payments WHERE sale_id = $1 AND kind IN ('sale', 'refund')`,
        [saleId],
      );
      const netPaid = Number(paidRes.rows[0]!.net);

      const current = Number(row.final_price_cents ?? row.quoted_price_cents ?? 0);
      const target = req.mode === 'fixed' ? req.amountCents : current - req.amountCents;
      if (target < 0) throw badRequest('The discount is more than the bill');
      const delta = target - current;
      if (delta === 0) throw conflict('The price is already this amount');
      const now = new Date();
      let refundNo: string | null = null;

      if (delta < 0) {
        const amount = -delta;
        if (amount > netPaid)
          throw conflict('More would be given back than was paid for this bill');
        refundNo = await nextDocumentNumber(client, 'refund', now);
        const refundId = (
          await client.query<{ id: string }>(
            `INSERT INTO refunds (refund_no, sale_id, total_cents, reason, restock, created_by, authorized_by, kind)
             VALUES ($1, $2, $3, $4, false, $5, $5, 'price_adjustment') RETURNING id`,
            [refundNo, saleId, amount, req.reason, userId],
          )
        ).rows[0]!.id;
        const shiftId = await this.cash.attachTender(client, {
          method: req.method,
          amountCents: -amount,
          type: 'refund',
          referenceType: 'refund',
          referenceId: refundId,
          reason: `${refundNo} · ${req.reason}`,
          actorUserId: userId,
        });
        if (req.method === 'cash' && !shiftId) throw shiftRequired();
        await client.query(
          `INSERT INTO payments (kind, method, amount_cents, sale_id, refund_id, customer_id, shift_id, received_at, created_by)
           VALUES ('refund', $1, $2, $3, $4, $5, $6, $7, $8)`,
          [req.method, amount, saleId, refundId, s.customer_id, shiftId, now, userId],
        );
        const refundedCents = Number(s.refunded_cents) + amount;
        await client.query('UPDATE sales SET refunded_cents = $2, status = $3 WHERE id = $1', [
          saleId,
          refundedCents,
          refundedCents >= Number(s.total_cents) ? 'refunded' : 'partially_refunded',
        ]);
      } else {
        const shiftId = await this.cash.attachTender(client, {
          method: req.method,
          amountCents: delta,
          type: 'sale',
          referenceType: 'bill_adjustment',
          referenceId: id,
          reason: req.reason,
          actorUserId: userId,
        });
        if (req.method === 'cash' && !shiftId) throw shiftRequired();
        await client.query(
          'UPDATE sales SET subtotal_cents = subtotal_cents + $2, total_cents = total_cents + $2 WHERE id = $1',
          [saleId, delta],
        );
        await client.query(
          `INSERT INTO payments (kind, method, amount_cents, sale_id, customer_id, shift_id, received_at, created_by)
           VALUES ('sale', $1, $2, $3, $4, $5, $6, $7)`,
          [req.method, delta, saleId, s.customer_id, shiftId, now, userId],
        );
      }

      await client.query(
        'UPDATE gaming_sessions SET final_price_cents = $2, version = version + 1 WHERE id = $1',
        [id, target],
      );
      const details = {
        previousCents: current,
        newCents: target,
        deltaCents: delta,
        method: req.method,
        reason: req.reason,
        refundNo,
      };
      await this.addEvent(client, id, 'correction', actor, { kind: 'price_adjusted', ...details });
      await recordAudit(client, actor, {
        action: 'session.adjust_price',
        entityType: 'gaming_session',
        entityId: id,
        details,
        severity: 'warning',
      });
      return {
        session: await this.getById(id, client),
        result: {
          previousCents: current,
          newCents: target,
          deltaCents: delta,
          method: req.method,
          refundNo,
        },
      };
    });
    await this.broadcast(outcome.session);
    return { session: outcome.session, adjustment: outcome.result };
  }

  /** The PC session behind a sale (for the Sales page), or null when the sale has no PC time. */
  /** 0.36.0: the sale has at least one PC session on it (its receipt is a session receipt). */
  async saleHasSessions(saleId: string): Promise<boolean> {
    const found = await this.pool.query(
      'SELECT 1 FROM sale_items WHERE sale_id = $1 AND gaming_session_id IS NOT NULL LIMIT 1',
      [saleId],
    );
    return (found.rowCount ?? 0) > 0;
  }

  /**
   * 0.36.0: the customer's sessions that run or whose bill waits, with the products on each
   * bill — "who bought what and has not paid", before any of it is a sale.
   */
  async openBillsOfCustomer(customerId: string): Promise<CustomerOpenBills> {
    const found = await this.pool.query<SessionRow>(
      `${SESSION_SELECT}
        WHERE g.customer_id = $1
          AND (g.status IN ('active', 'paused')
            OR (g.billing_mode IN ('endpay', 'postpaid') AND g.billed_at IS NULL AND g.status IN ('expired', 'completed'))
            OR (g.billing_mode = 'prepaid' AND g.status IN ('expired', 'completed') AND g.unpaid_cents > 0)
            OR (g.status IN ('expired', 'completed', 'cancelled')
                AND EXISTS (SELECT 1 FROM station_orders o WHERE o.session_id = g.id AND o.status = 'accepted')))
        ORDER BY g.started_at`,
      [customerId],
    );
    const sessions = found.rows.map((row) => this.mapRow(row));
    // 0.40.0: one row per time a product was put on the bill, with that moment — the desk reads
    // it when the bill is questioned. (Until then: one row per product, the times lost.)
    const items = await this.pool.query<{
      session_id: string;
      name: string;
      quantity_milli: string;
      amount: string;
      added_at: Date;
    }>(
      `SELECT o.session_id, oi.name, oi.quantity_milli, oi.line_total_cents AS amount,
              COALESCE(o.decided_at, o.requested_at) AS added_at
         FROM station_orders o JOIN station_order_items oi ON oi.order_id = o.id
        WHERE o.session_id = ANY($1::uuid[]) AND o.status = 'accepted'
        ORDER BY COALESCE(o.decided_at, o.requested_at), o.requested_at, oi.id`,
      [sessions.map((x) => x.id)],
    );
    const bills = sessions.map((session) => ({
      session,
      items: items.rows
        .filter((i) => i.session_id === session.id)
        .map((i) => ({
          name: i.name,
          quantityMilli: Number(i.quantity_milli),
          lineTotalCents: Number(i.amount),
          addedAt: i.added_at.toISOString(),
        })),
    }));
    return {
      customerId,
      bills,
      totalCents: sessions.reduce((acc, x) => acc + x.dueCents + x.openOrdersCents, 0),
    };
  }

  async saleLink(saleId: string): Promise<SaleSessionLink | null> {
    const found = await this.pool.query<{
      id: string;
      billing_mode: BillingMode;
      final_price_cents: string | null;
      code: string;
    }>(
      `SELECT g.id, g.billing_mode, g.final_price_cents::text, st.code
         FROM gaming_sessions g JOIN stations st ON st.id = g.station_id
        WHERE g.sale_id = $1 ORDER BY g.created_at DESC LIMIT 1`,
      [saleId],
    );
    const row = found.rows[0];
    if (!row) return null;
    const paid = await this.pool.query<{ net: string }>(
      `SELECT COALESCE(SUM(CASE WHEN kind = 'refund' THEN -amount_cents ELSE amount_cents END), 0)::text AS net
         FROM payments WHERE sale_id = $1 AND kind IN ('sale', 'refund')`,
      [saleId],
    );
    return {
      sessionId: row.id,
      stationCode: row.code,
      billingMode: row.billing_mode,
      finalPriceCents: row.final_price_cents === null ? null : Number(row.final_price_cents),
      paidCents: Number(paid.rows[0]!.net),
    };
  }

  /**
   * Removes the same minutes from several running sessions. Each session is checked on its own
   * (postpaid, ended, or too little time left are refused for that session only).
   */
  async bulkRemoveTime(
    req: BulkRemoveTimeRequest,
    actor: SessionActorContext,
  ): Promise<BulkRemoveTimeResult> {
    const results: BulkRemoveTimeResult['results'] = [];
    for (const sessionId of [...new Set(req.sessionIds)]) {
      try {
        await this.removeTime(sessionId, { minutes: req.minutes }, actor);
        results.push({ sessionId, ok: true, error: null });
      } catch (err) {
        results.push({
          sessionId,
          ok: false,
          error: err instanceof Error ? err.message : 'failed',
        });
      }
    }
    return {
      removed: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      results,
    };
  }

  async bulkEnd(
    req: BulkEndSessionsRequest,
    actor: SessionActorContext,
  ): Promise<BulkEndSessionsResult> {
    const results: BulkEndSessionsResult['results'] = [];
    for (const sessionId of [...new Set(req.sessionIds)]) {
      try {
        const out = await this.end(sessionId, endSessionSchema.parse({ parkForDesk: true }), actor);
        results.push({ sessionId, stationId: out.session.stationId, ok: true, error: null });
      } catch (err) {
        results.push({
          sessionId,
          stationId: null,
          ok: false,
          error: err instanceof Error ? err.message : 'failed',
        });
      }
    }
    return {
      ended: results.filter((r) => r.ok).length,
      failed: results.filter((r) => !r.ok).length,
      results,
    };
  }

  /**
   * End pay (0.14.0): staff take the money for a session that has ended (ran out or was stopped
   * without payment). One receipt: the time (the amount due, minus an optional discount) plus
   * any orders still open on the bill. Exactly once — `billed_at` guards it.
   */
  async collect(
    id: string,
    req: CollectSessionRequest,
    actor: SessionActorContext,
    at: Date = new Date(),
  ): Promise<SessionMutationResult> {
    const { session, payment, billedOrders } = await withTransaction(this.pool, (client) =>
      this.collectInTx(client, id, req, actor, at),
    );
    if (billedOrders.length && this.orders) await this.orders.announce(billedOrders);
    await this.broadcast(session);
    return { session, client: null, payment };
  }

  /**
   * The body of `collect`, run inside a transaction the caller owns (one bill, or one of the bills
   * of pay-all). Nothing is broadcast here: the caller does that after its commit.
   */
  private async collectInTx(
    client: DbClient,
    id: string,
    req: CollectSessionRequest,
    actor: SessionActorContext,
    at: Date,
  ): Promise<CollectedBill> {
    let payment: SessionPaymentSummary | null = null;
    let billedOrders: string[] = [];
    const row = await this.lock(client, id);
    await lockCustomers(client, row.customer_id, req.customerId);
    // 0.19.4: a postpaid bill parked by a bulk stop waits at the desk too.
    // 0.28.0: a prepaid PC collects only its products (the time was paid at the start).
    // 0.36.0: … and the minutes that were added "to pay at the end". A cancelled session, and one
    // whose time is paid already, still collect the products left on their bill.
    const prepaid = row.billing_mode === 'prepaid';
    const cancelled = row.status === 'cancelled';
    if (!prepaid && row.billing_mode !== 'endpay' && row.billing_mode !== 'postpaid')
      throw conflict('Only pay-at-the-end sessions are collected at the desk');
    if (row.status === 'active' || row.status === 'paused')
      throw conflict('Session is still running — end it first');
    const orderLines = this.orders ? await this.orders.openLinesForSession(client, id) : [];
    const orderIds = [...new Set(orderLines.map((l) => l.orderId))];
    if (cancelled && orderLines.length === 0)
      throw conflict('Session was cancelled; nothing to collect');
    if (!prepaid && !cancelled && row.billed_at && orderLines.length === 0)
      throw conflict('Session is already paid');
    /** Only products are left: the time is paid, or the session was cancelled. */
    const timeSettled = cancelled || (!prepaid && !!row.billed_at);
    let unpaid = prepaid && !cancelled ? Number(row.unpaid_cents ?? 0) : 0;
    if (prepaid && !cancelled && orderLines.length === 0 && unpaid === 0)
      throw conflict('Nothing to collect: the time was paid at the start');
    if (req.customerId && req.customerId !== row.customer_id) {
      const found = await client.query<{ status: string }>(
        'SELECT status FROM customers WHERE id = $1',
        [req.customerId],
      );
      if (!found.rows[0] || found.rows[0].status === 'archived')
        throw badRequest('Customer not found');
      await client.query(
        'UPDATE gaming_sessions SET customer_id = $2, customer_name = NULL WHERE id = $1',
        [id, req.customerId],
      );
      row.customer_id = req.customerId;
    }
    // 0.42.0: the card was shown at the desk — time that is not paid yet takes the member price.
    if (!timeSettled) {
      await this.applyMemberPrice(client, row, actor, {
        customerId: row.customer_id,
        lowerOnly: true,
      });
      if (prepaid) unpaid = Number(row.unpaid_cents ?? 0);
    }
    // The amount due was fixed when the session ended (used time capped at the reservation, or
    // the full reservation when it ran out); a discount already applied at the end stays. An
    // open-time bill that was partly paid while it ran owes the rest (0.36.0).
    const full = Number(row.final_price_cents ?? row.quoted_price_cents ?? 0);
    const due = timeSettled
      ? 0
      : prepaid
        ? unpaid
        : Math.max(0, full - Number(row.paid_cents ?? 0));
    if (req.discountCents > 0 && !actor.permissions?.has('pos.discount'))
      throw forbidden('Missing permission: pos.discount');
    if (req.discountCents > 0 && due === 0 && (prepaid || timeSettled))
      throw badRequest('A discount applies to time, not to products on a prepaid bill');
    if (req.discountCents > due) throw badRequest('Discount exceeds the amount due');
    const final = due - req.discountCents;
    const sale = await this.recordSale(client, {
      sessionId: id,
      description:
        prepaid && due > 0
          ? `${row.station_code} · added minutes (paid at the end)`
          : describe(row, row.billable_seconds ?? 0),
      // A bill whose time is paid has no session line: only its products are sold.
      priceCents: timeSettled || (prepaid && due === 0) ? null : due,
      discountCents: req.discountCents,
      tenders: req,
      customerId: row.customer_id,
      actor,
      at,
      orderLines,
    });
    payment = sale.payment;
    if (orderIds.length && this.orders) {
      await this.orders.markBilled(client, orderIds, sale.saleId, actor);
      billedOrders = orderIds;
    }
    if (timeSettled) {
      // Nothing about the time changes; the products are settled on their own receipt.
      await client.query('UPDATE gaming_sessions SET version = version + 1 WHERE id = $1', [id]);
    } else if (prepaid) {
      // The session keeps its paid time; the added minutes join it once they are paid.
      await client.query(
        `UPDATE gaming_sessions SET quoted_price_cents = quoted_price_cents + $2,
           final_price_cents = CASE WHEN $2 > 0 THEN COALESCE(final_price_cents, 0) + $2 ELSE final_price_cents END,
           discount_cents = discount_cents + $3, unpaid_cents = 0, unpaid_seconds = 0, version = version + 1
         WHERE id = $1`,
        [id, final, req.discountCents],
      );
      if (req.discountCents > 0)
        await this.addEvent(client, id, 'discount_applied', actor, {
          discountCents: req.discountCents,
        });
    } else {
      const updated = await client.query(
        `UPDATE gaming_sessions SET discount_cents = discount_cents + $2, final_price_cents = $3, sale_id = $4, billed_at = $5,
         notes = COALESCE($6, notes), version = version + 1
       WHERE id = $1 AND billed_at IS NULL`,
        [id, req.discountCents, full - req.discountCents, sale.saleId, at, req.notes ?? null],
      );
      if (updated.rowCount !== 1) throw conflict('Session was collected concurrently');
      if (req.discountCents > 0)
        await this.addEvent(client, id, 'discount_applied', actor, {
          discountCents: req.discountCents,
        });
    }
    await this.addEvent(client, id, 'billed', actor, {
      saleId: sale.saleId,
      receiptNo: sale.receiptNo,
      amountCents: final,
      methods: sale.methods,
      collected: true,
      orders: orderIds.length,
    });
    await recordAudit(client, actor, {
      action: 'session.collect',
      entityType: 'gaming_session',
      entityId: id,
      details: {
        stationCode: row.station_code,
        amountCents: final,
        discountCents: req.discountCents,
        orders: orderIds.length,
      },
    });
    return { session: await this.getById(id, client), payment, billedOrders };
  }

  /**
   * 0.21.0 — pay all: every bill waiting at one PC (pay-at-the-end sessions that ended and are not
   * paid) is collected in ONE tender step and ONE transaction. Each bill keeps its own sale and
   * receipt. The tenders are split across the bills by `allocatePayments`; a tender that does not
   * cover every bill refuses the whole step, so nothing half-applies.
   */
  async collectStation(
    stationId: string,
    req: CollectStationRequest,
    actor: SessionActorContext,
    at: Date = new Date(),
  ): Promise<CollectStationResponse> {
    return this.collectWaiting(stationId, req, actor, at);
  }

  /**
   * 0.19.5 — collect all PCs: the same single tender step and transaction, but over the bills
   * waiting at EVERY PC (one button for the whole strip when several PCs ended together).
   */
  async collectAllPcs(
    req: CollectStationRequest,
    actor: SessionActorContext,
    at: Date = new Date(),
  ): Promise<CollectStationResponse> {
    return this.collectWaiting(null, req, actor, at);
  }

  /** `stationId` null means every PC. */
  private async collectWaiting(
    stationId: string | null,
    req: CollectStationRequest,
    actor: SessionActorContext,
    at: Date,
  ): Promise<CollectStationResponse> {
    const scopeLabel = stationId ? 'at this PC' : 'at any PC';
    const outcome = await withTransaction(this.pool, async (client) => {
      // Lock the waiting bills in id order, so two desks paying the same PC cannot deadlock.
      // 0.36.0: the same bills the desk's waiting list shows — a paid session with minutes
      // added "to pay at the end" or with products on its bill was left out, so "pay all" did
      // not take what the list said was owed.
      const waiting = await client.query<{
        id: string;
        billing_mode: BillingMode;
        status: string;
        billed_at: Date | null;
        final_price_cents: string | number | null;
        quoted_price_cents: string | number | null;
        unpaid_cents: string | number;
        paid_cents: string | number;
      }>(
        `SELECT g.id, g.billing_mode, g.status, g.billed_at, g.final_price_cents, g.quoted_price_cents,
                g.unpaid_cents, g.paid_cents
           FROM gaming_sessions g
          WHERE ($1::uuid IS NULL OR g.station_id = $1)
            AND ((g.billing_mode IN ('endpay', 'postpaid') AND g.billed_at IS NULL AND g.status IN ('expired', 'completed'))
              OR (g.billing_mode = 'prepaid' AND g.status IN ('expired', 'completed') AND g.unpaid_cents > 0)
              OR (g.status IN ('expired', 'completed', 'cancelled')
                  AND EXISTS (SELECT 1 FROM station_orders o WHERE o.session_id = g.id AND o.status = 'accepted')))
          ORDER BY g.id FOR UPDATE OF g`,
        [stationId],
      );
      if (waiting.rowCount === 0) throw conflict(`No bill is waiting ${scopeLabel}`);
      // The same total collect() would bill: the amount due plus the open orders on the session.
      const bills: { sessionId: string; totalCents: number; creditCents: number }[] = [];
      for (const row of waiting.rows) {
        const lines = this.orders ? await this.orders.openLinesForSession(client, row.id) : [];
        const due =
          row.status === 'cancelled'
            ? 0
            : row.billing_mode === 'prepaid'
              ? Number(row.unpaid_cents ?? 0)
              : row.billed_at
                ? 0
                : Math.max(
                    0,
                    Number(row.final_price_cents ?? row.quoted_price_cents ?? 0) -
                      Number(row.paid_cents ?? 0),
                  );
        const ordersCents = lines.reduce((acc, l) => acc + l.lineTotalCents, 0);
        const creditOrdersCents = priceOrderLines(lines, true).reduce(
          (acc, l) => acc + l.lineTotalCents,
          0,
        );
        bills.push({
          sessionId: row.id,
          totalCents: due + ordersCents,
          creditCents: due + creditOrdersCents,
        });
      }
      let total = bills.reduce((acc, b) => acc + b.totalCents, 0);
      let perBill: SalePaymentInput[][];
      if (total === 0 && !hasCredit(req)) {
        perBill = bills.map(() => []);
      } else {
        const tenders: SalePaymentInput[] = req.payments ?? [
          { method: req.paymentMethod as SalePaymentInput['method'], amountCents: total },
        ];
        try {
          const allocated = allocateWithCreditPrices(
            tenders,
            bills.map((b) => ({ regularCents: b.totalCents, creditCents: b.creditCents })),
          );
          perBill = allocated.allocations;
          total = allocated.totals.reduce((sum, amount) => sum + amount, 0);
        } catch {
          throw badRequest(`The tenders do not cover the bills waiting ${scopeLabel}`);
        }
      }
      const collected: CollectedBill[] = [];
      for (let i = 0; i < bills.length; i++) {
        collected.push(
          await this.collectInTx(
            client,
            bills[i]!.sessionId,
            { discountCents: 0, paymentMethod: req.paymentMethod, payments: perBill[i] ?? [] },
            actor,
            at,
          ),
        );
      }
      await recordAudit(client, actor, {
        action: 'session.collect_all',
        entityType: 'station',
        entityId: stationId,
        details: {
          count: bills.length,
          totalCents: total,
          method: req.paymentMethod,
          scope: stationId ? 'station' : 'all',
        },
      });
      return { collected, total };
    });
    for (const c of outcome.collected) {
      if (c.billedOrders.length && this.orders) await this.orders.announce(c.billedOrders);
      await this.broadcast(c.session);
    }
    return {
      stationId,
      collected: outcome.collected.map((c) => ({
        sessionId: c.session.id,
        receiptNo: c.payment?.receiptNo ?? '',
        totalCents: c.payment?.totalCents ?? 0,
        payment: c.payment,
      })),
      totalCents: outcome.total,
    };
  }

  /**
   * 0.36.0 — what `pay` would put on the receipt right now, without changing anything. The desk
   * shows these lines; `asOf` goes back with the payment so the amount shown is the amount billed.
   */
  async payQuote(
    req: Pick<PaySessionsRequest, 'sessionIds' | 'stopOpen'> & { customerId?: string | null },
    at: Date = new Date(),
  ): Promise<PaySessionsQuote> {
    const ids = [...new Set(req.sessionIds)].sort();
    const found = await this.pool.query<SessionRow>(
      `${SESSION_SELECT} WHERE g.id = ANY($1::uuid[]) ORDER BY g.id`,
      [ids],
    );
    // 0.42.0: the amounts as `pay` will take them — at the member price of each PC's customer,
    // and of the payer when the payment is for one PC (see `memberPriceAtPayment`).
    for (const [i, row] of found.rows.entries()) {
      found.rows[i] = await this.memberPriceAtPayment(this.pool, row, {
        payerId: found.rows.length === 1 ? (req.customerId ?? null) : null,
      });
    }
    const skipped: PaySessionsResponse['skipped'] = ids
      .filter((id) => !found.rows.some((r) => r.id === id))
      .map((sessionId) => ({ sessionId, reason: 'not_found' as const }));
    const bills: PaySessionsQuote['bills'] = [];
    // The order lines are read the way the payment reads them (a short transaction of its own).
    const linesOf = new Map<string, OrderLineForSale[]>();
    if (this.orders) {
      const orders = this.orders;
      await withTransaction(this.pool, async (client) => {
        for (const row of found.rows)
          linesOf.set(row.id, await orders.openLinesForSession(client, row.id));
      });
    }
    for (const row of found.rows) {
      const lines = linesOf.get(row.id) ?? [];
      const planned = this.planPayment(row, lines, req.stopOpen, at);
      if (!planned) {
        skipped.push({
          sessionId: row.id,
          reason: row.status === 'cancelled' ? 'cancelled' : 'nothing_due',
        });
        continue;
      }
      bills.push({
        sessionId: row.id,
        stationId: row.station_id,
        stationCode: row.station_code,
        stationName: row.station_name,
        customerId: row.customer_id,
        customerName: row.customer_name,
        billingMode: row.billing_mode,
        timeCents: planned.timeCents,
        discountCents: 0,
        ordersCents: planned.ordersCents,
        creditOrdersCents: priceOrderLines(lines, true).reduce(
          (sum, l) => sum + l.lineTotalCents,
          0,
        ),
        stopped: planned.stop,
        running: planned.live && !planned.stop,
        member: planned.timeCents > 0 || planned.stop ? memberRateOf(row) : null,
        items: lines.map((l) => ({
          name: l.name,
          quantityMilli: l.quantityMilli,
          lineTotalCents: l.lineTotalCents,
          ...(l.promoAllowOnCredit
            ? {}
            : {
                creditLineTotalCents: priceOrderLines([l], true)[0]!.lineTotalCents,
              }),
          addedAt: l.addedAt.toISOString(),
        })),
      });
    }
    const timeCents = bills.reduce((acc, b) => acc + b.timeCents, 0);
    const ordersCents = bills.reduce((acc, b) => acc + b.ordersCents, 0);
    return {
      asOf: at.toISOString(),
      bills,
      skipped,
      timeCents,
      ordersCents,
      totalCents: timeCents + ordersCents,
    };
  }

  /** What one session owes at `at`; null when nothing is owed and it is not to be stopped. */
  private planPayment(
    row: SessionRow,
    orderLines: OrderLineForSale[],
    stopOpen: boolean,
    at: Date,
  ): {
    live: boolean;
    stop: boolean;
    seconds: number;
    priceNow: number;
    timeCents: number;
    ordersCents: number;
  } | null {
    const live = row.status === 'active' || row.status === 'paused';
    const seconds = live
      ? billableSeconds({
          startedAt: row.started_at,
          endedAt: new Date(Math.max(row.started_at.getTime(), at.getTime())),
          totalPausedSeconds: row.total_paused_seconds,
          pausedAt: row.paused_at,
        })
      : (row.billable_seconds ?? 0);
    const openTime = row.billing_mode === 'postpaid';
    const priceNow = live && openTime ? priceForSeconds(seconds, termsFromRow(row)) : 0;
    const timeCents = timeDueCents(row, live, priceNow);
    const ordersCents = orderLines.reduce((acc, l) => acc + l.lineTotalCents, 0);
    const stop = live && openTime && stopOpen;
    if (timeCents <= 0 && ordersCents <= 0 && !stop) return null;
    return { live, stop, seconds, priceNow, timeCents, ordersCents };
  }

  /**
   * 0.36.0 — payment for one or several PCs on ONE receipt, at any time (see `paySessionsSchema`).
   * Everything happens in one transaction: either every selected PC is on the receipt and the
   * money is taken once, or nothing changed.
   */
  async pay(
    req: PaySessionsRequest,
    actor: SessionActorContext,
    now: Date = new Date(),
  ): Promise<PaySessionsResponse> {
    if (req.discountCents > 0 && !actor.permissions?.has('pos.discount'))
      throw forbidden('Missing permission: pos.discount');
    // The desk froze the clock when it showed the amounts; the server bounds how far back.
    const asOf = req.asOf ? new Date(req.asOf) : now;
    const at = new Date(
      Math.min(
        now.getTime(),
        Math.max(asOf.getTime(), now.getTime() - SESSION_STOP_CLOCK_GRACE_SECONDS * 1000),
      ),
    );
    const ids = [...new Set(req.sessionIds)].sort();
    let cancelledRequests: string[] = [];
    /** 0.42.0: sessions whose price for an hour changed here (a member's price). */
    const repriced: string[] = [];
    const outcome = await withTransaction(this.pool, async (client) => {
      const skipped: PaySessionsResponse['skipped'] = [];
      // Sessions in id order, then the customers: two desks paying the same PCs queue up.
      const rows: SessionRow[] = [];
      for (const id of ids) {
        const found = await client.query<SessionRow>(
          `${SESSION_SELECT} WHERE g.id = $1 FOR UPDATE OF g`,
          [id],
        );
        if (found.rows[0]) rows.push(found.rows[0]);
        else skipped.push({ sessionId: id, reason: 'not_found' });
      }
      await lockCustomers(client, req.customerId, ...rows.map((r) => r.customer_id));
      if (req.clientRequestId) {
        const dup = await client.query<{ sale_id: string | null }>(
          `SELECT payload->>'saleId' AS sale_id FROM session_events
            WHERE session_id = ANY($1::uuid[]) AND event_type = 'billed'
              AND payload->>'clientRequestId' = $2 LIMIT 1`,
          [ids, req.clientRequestId],
        );
        const saleId = dup.rows[0]?.sale_id;
        if (saleId) return { done: false as const, replay: await this.paidAlready(client, saleId) };
      }
      if (req.customerId) {
        const found = await client.query<{ status: string }>(
          'SELECT status FROM customers WHERE id = $1',
          [req.customerId],
        );
        if (!found.rows[0] || found.rows[0].status === 'archived')
          throw badRequest('Customer not found');
      }

      // 0.42.0: one PC with no customer of its own — whoever pays is who played: the card shown
      // at the desk gives its price, and the session keeps the customer.
      const only = rows.length === 1 ? rows[0]! : null;
      if (only && !only.customer_id && req.customerId && only.status !== 'cancelled')
        await this.attachCustomer(client, only, req.customerId, null, actor);
      for (const row of rows) {
        const before = Number(row.rate_cents_per_hour);
        await this.memberPriceAtPayment(client, row, {
          payerId: only ? (req.customerId ?? null) : null,
          write: actor,
        });
        if (Number(row.rate_cents_per_hour) !== before) repriced.push(row.id);
      }

      type Planned = NonNullable<ReturnType<SessionsService['planPayment']>> & {
        row: SessionRow;
        orderLines: OrderLineForSale[];
        discountCents: number;
      };
      const plan: Planned[] = [];
      for (const row of rows) {
        const orderLines = this.orders ? await this.orders.openLinesForSession(client, row.id) : [];
        const pricedLines = priceOrderLines(orderLines, hasCredit(req));
        const planned = this.planPayment(row, pricedLines, req.stopOpen, at);
        if (!planned) {
          skipped.push({
            sessionId: row.id,
            reason: row.status === 'cancelled' ? 'cancelled' : 'nothing_due',
          });
          continue;
        }
        plan.push({ ...planned, row, orderLines: pricedLines, discountCents: 0 });
      }
      if (plan.length === 0)
        throw new AppError(409, 'nothing_due', 'Nothing is owed on the selected PCs');

      // A discount comes off the time, spread over the PCs by their share of it.
      const timeTotal = plan.reduce((acc, b) => acc + b.timeCents, 0);
      if (req.discountCents > timeTotal) throw badRequest('Discount exceeds the time on the bill');
      if (req.discountCents > 0) {
        const timed = plan.filter((b) => b.timeCents > 0);
        for (const b of timed)
          b.discountCents = Math.floor((req.discountCents * b.timeCents) / timeTotal);
        let left = req.discountCents - timed.reduce((acc, b) => acc + b.discountCents, 0);
        for (const b of timed) {
          if (left <= 0) break;
          const add = Math.min(left, b.timeCents - b.discountCents);
          b.discountCents += add;
          left -= add;
        }
      }

      const text = (b: Planned): string => {
        if (b.row.billing_mode === 'prepaid')
          return `${b.row.station_code} · added minutes (paid at the end)`;
        if (b.row.billing_mode === 'endpay' && b.live)
          return `${b.row.station_code} · ${Math.round((b.row.planned_seconds ?? 0) / 60)} min (pay at the end, paid while running)`;
        if (b.live && !b.stop) return `${describe(b.row, b.seconds)} · so far`;
        return describe(b.row, b.live ? b.seconds : (b.row.billable_seconds ?? 0));
      };
      // A PC that only pays products has no time line; a stopped one shows its time even at 0.
      const line = (b: Planned): number | null => (b.timeCents > 0 || b.stop ? b.timeCents : null);
      // An open-time session that is stopped and owes nothing (it ended inside its free minutes,
      // or all of it was paid while it ran) is closed without being on a receipt.
      const owesNothing = (b: Planned) => b.stop && b.timeCents <= 0 && b.ordersCents <= 0;
      const charge = plan.filter((b) => !owesNothing(b));
      const own = [...new Set(charge.map((b) => b.row.customer_id))];
      // Nobody named at the desk: the receipt goes on the customer all these PCs share, if any.
      const customerId = req.customerId ?? (own.length === 1 ? (own[0] ?? null) : null);
      const first = charge[0];
      const codes = plan.map((b) => b.row.station_code).join(', ');
      const sale = first
        ? await this.recordSale(client, {
            sessionId: first.row.id,
            description: text(first),
            priceCents: line(first),
            orderLines: first.orderLines,
            more: charge.slice(1).map((b) => ({
              sessionId: b.row.id,
              description: text(b),
              priceCents: line(b),
              orderLines: b.orderLines,
            })),
            label:
              charge.length === 1
                ? text(first)
                : `${charge.length} PC · ${charge.map((b) => b.row.station_code).join(', ')}`.slice(
                    0,
                    160,
                  ),
            discountCents: req.discountCents,
            tenders: req,
            customerId,
            actor,
            at,
          })
        : null;

      const billedOrders: string[] = [];
      const stopped: string[] = [];
      const refreshed: string[] = [];
      for (const b of plan) {
        const { row } = b;
        const orderIds = [...new Set(b.orderLines.map((l) => l.orderId))];
        if (sale && orderIds.length && this.orders) {
          await this.orders.markBilled(client, orderIds, sale.saleId, actor);
          billedOrders.push(...orderIds);
        }
        const net = b.timeCents - b.discountCents;
        // A session on the receipt is linked to its sale; one that owed nothing has none.
        const saleId = owesNothing(b) ? null : (sale?.saleId ?? null);
        if (row.status === 'cancelled' || (b.timeCents <= 0 && !b.stop)) {
          // Only products: nothing about the time changes.
          await client.query('UPDATE gaming_sessions SET version = version + 1 WHERE id = $1', [
            row.id,
          ]);
        } else if (row.billing_mode === 'prepaid') {
          // The added minutes are paid: they join what was paid for the time.
          await client.query(
            `UPDATE gaming_sessions SET quoted_price_cents = quoted_price_cents + $2,
               final_price_cents = COALESCE(final_price_cents, 0) + $2, discount_cents = discount_cents + $3,
               unpaid_cents = 0, unpaid_seconds = 0, version = version + 1
             WHERE id = $1`,
            [row.id, net, b.discountCents],
          );
          if (b.live) refreshed.push(row.id);
        } else if (row.billing_mode === 'endpay' && b.live) {
          // Paid while it runs: from here on it is a paid session until its time is up.
          const updated = await client.query(
            `UPDATE gaming_sessions SET billing_mode = 'prepaid', quoted_price_cents = $2, final_price_cents = $2,
               discount_cents = discount_cents + $3, sale_id = $4, billed_at = $5, version = version + 1
             WHERE id = $1 AND billed_at IS NULL`,
            [row.id, net, b.discountCents, saleId, at],
          );
          if (updated.rowCount !== 1) throw conflict('Session was billed concurrently');
          await this.addEvent(client, row.id, 'correction', actor, {
            kind: 'paid_while_running',
            from: 'endpay',
            to: 'prepaid',
            amountCents: net,
          });
          refreshed.push(row.id);
        } else if (b.live && b.stop) {
          // Open time, stopped by this payment: billed in full, like "Stop" with a tender.
          const earlier = Number(row.discount_cents ?? 0);
          const updated = await client.query(
            `UPDATE gaming_sessions SET status = 'completed', ended_at = $2, end_reason = 'stopped_by_staff', billable_seconds = $3,
               discount_cents = discount_cents + $4, final_price_cents = $5, sale_id = $6, billed_at = $2,
               paused_at = NULL, paused_by = NULL, version = version + 1
             WHERE id = $1 AND billed_at IS NULL`,
            [
              row.id,
              at,
              b.seconds,
              b.discountCents,
              Math.max(0, b.priceNow - earlier - b.discountCents),
              saleId,
            ],
          );
          if (updated.rowCount !== 1) throw conflict('Session was billed concurrently');
          await this.addEvent(client, row.id, 'stopped', actor, {
            endedAt: at.toISOString(),
            billableSeconds: b.seconds,
          });
          const settled = await this.settleRequests(
            client,
            {
              stationId: row.station_id,
              sessionId: row.id,
              cancel: { kinds: ['extend'], reason: 'session_ended' },
            },
            actor,
          );
          cancelledRequests = cancelledRequests.concat(settled.cancelled);
          stopped.push(row.id);
        } else if (b.live) {
          // Open time that runs on: the money taken so far comes off the final bill.
          await client.query(
            `UPDATE gaming_sessions SET paid_cents = paid_cents + $2, discount_cents = discount_cents + $3,
               version = version + 1 WHERE id = $1`,
            [row.id, net, b.discountCents],
          );
        } else {
          // Ended, its bill waited at the desk.
          const full = Number(row.final_price_cents ?? row.quoted_price_cents ?? 0);
          const updated = await client.query(
            `UPDATE gaming_sessions SET discount_cents = discount_cents + $2, final_price_cents = $3, sale_id = $4,
               billed_at = $5, version = version + 1
             WHERE id = $1 AND billed_at IS NULL`,
            [row.id, b.discountCents, full - b.discountCents, saleId, at],
          );
          if (updated.rowCount !== 1) throw conflict('Session was collected concurrently');
        }
        if (b.discountCents > 0)
          await this.addEvent(client, row.id, 'discount_applied', actor, {
            discountCents: b.discountCents,
          });
        await this.addEvent(client, row.id, 'billed', actor, {
          saleId,
          receiptNo: saleId ? (sale?.receiptNo ?? null) : null,
          amountCents: net + b.ordersCents,
          methods: saleId ? (sale?.methods ?? []) : [],
          ...(saleId ? {} : { nothingOwed: true }),
          orders: orderIds.length,
          pcs: plan.length,
          ...(b.live && !b.stop ? { whileRunning: true } : {}),
          clientRequestId: req.clientRequestId ?? null,
        });
      }
      await recordAudit(client, actor, {
        action: 'session.pay',
        entityType: sale ? 'sale' : null,
        entityId: sale?.saleId ?? null,
        details: {
          pcs: plan.length,
          stations: codes,
          totalCents: sale?.payment.totalCents ?? 0,
          discountCents: req.discountCents,
          stopped: stopped.length,
        },
      });
      return {
        done: true as const,
        payment: sale?.payment ?? null,
        bills: plan.map((b) => ({
          sessionId: b.row.id,
          stationId: b.row.station_id,
          stationCode: b.row.station_code,
          stationName: b.row.station_name,
          timeCents: b.timeCents - b.discountCents,
          discountCents: b.discountCents,
          ordersCents: b.ordersCents,
          stopped: b.stop,
          running: b.live && !b.stop,
        })),
        skipped,
        billedOrders,
        stopped,
        refreshed,
      };
    });
    if (!outcome.done) return outcome.replay;

    await this.announceRequests({ approved: null, cancelled: cancelledRequests });
    if (outcome.billedOrders.length && this.orders)
      await this.orders.announce(outcome.billedOrders);
    for (const bill of outcome.bills) {
      const session = await this.getById(bill.sessionId);
      if (outcome.stopped.includes(bill.sessionId)) {
        await this.mirror(session, 'session.end', { sessionId: bill.sessionId }, actor);
        this.autoEndTasks(session, actor);
      } else if (outcome.refreshed.includes(bill.sessionId) && session.endsAt) {
        // The PC's money line: "paid" instead of "to pay at the end".
        await this.mirror(
          session,
          'session.extend',
          { sessionId: bill.sessionId, endsAt: session.endsAt, billing: clientBillingOf(session) },
          actor,
        );
      } else if (repriced.includes(bill.sessionId)) {
        // Open time that runs on at a member's price: the PC's running amount follows.
        await this.mirrorBilling(session, actor);
      }
      await this.broadcast(session);
    }
    return {
      payment: outcome.payment,
      bills: outcome.bills,
      skipped: outcome.skipped,
      totalCents: outcome.payment?.totalCents ?? 0,
    };
  }

  /** The answer of a `pay` that already happened (a retried request): read back from its sale. */
  private async paidAlready(client: DbClient, saleId: string): Promise<PaySessionsResponse> {
    const sale = await client.query<{
      receipt_no: string;
      total_cents: string;
      paid_cents: string;
      change_cents: string;
    }>('SELECT receipt_no, total_cents, paid_cents, change_cents FROM sales WHERE id = $1', [
      saleId,
    ]);
    if (!sale.rows[0]) throw notFound('Sale');
    const debt = await client.query<{ amount: string; due_date: string | null }>(
      `SELECT COALESCE(SUM(amount_cents), 0)::bigint AS amount, MIN(to_char(due_date, 'YYYY-MM-DD')) AS due_date
         FROM customer_debts WHERE sale_id = $1`,
      [saleId],
    );
    const lines = await client.query<{
      session_id: string;
      station_id: string;
      code: string;
      name: string;
      status: string;
      time_cents: string;
      orders_cents: string;
    }>(
      `SELECT g.id AS session_id, g.station_id, s.code, s.name, g.status,
              COALESCE(SUM(i.line_total_cents) FILTER (WHERE i.product_id IS NULL), 0)::bigint AS time_cents,
              COALESCE(SUM(i.line_total_cents) FILTER (WHERE i.product_id IS NOT NULL), 0)::bigint AS orders_cents
         FROM sale_items i
         JOIN gaming_sessions g ON g.id = i.gaming_session_id
         JOIN stations s ON s.id = g.station_id
        WHERE i.sale_id = $1
        GROUP BY g.id, g.station_id, s.code, s.name, g.status
        ORDER BY MIN(i.line_no)`,
      [saleId],
    );
    const s0 = sale.rows[0];
    return {
      payment: {
        saleId,
        receiptNo: s0.receipt_no,
        totalCents: Number(s0.total_cents),
        paidCents: Number(s0.paid_cents),
        changeCents: Number(s0.change_cents),
        creditCents: Number(debt.rows[0]?.amount ?? 0),
        dueDate: debt.rows[0]?.due_date ?? null,
      },
      bills: lines.rows.map((l) => ({
        sessionId: l.session_id,
        stationId: l.station_id,
        stationCode: l.code,
        stationName: l.name,
        timeCents: Number(l.time_cents),
        discountCents: 0,
        ordersCents: Number(l.orders_cents),
        stopped: false,
        running: l.status === 'active' || l.status === 'paused',
      })),
      skipped: [],
      totalCents: Number(s0.total_cents),
    };
  }

  /**
   * 0.36.0: who sits at this session — the registered customer, a typed name, or nobody. For a
   * running session and for an ended one whose bill still waits at the desk.
   */
  async setCustomer(
    id: string,
    req: SessionCustomerRequest,
    actor: SessionActorContext,
  ): Promise<SessionSummary> {
    let repriced = false;
    const session = await withTransaction(this.pool, async (client) => {
      const row = await this.lock(client, id);
      await lockCustomers(client, row.customer_id, req.customerId);
      const before = this.mapRow(row);
      const live = row.status === 'active' || row.status === 'paused';
      if (!live && !before.awaitingPayment)
        throw conflict('This session is closed; its customer cannot be changed');
      const name = req.customerId ? null : (req.customerName ?? '').trim() || null;
      await this.attachCustomer(client, row, req.customerId, name, actor);
      await recordAudit(client, actor, {
        action: 'session.customer',
        entityType: 'gaming_session',
        entityId: id,
        details: {
          stationCode: row.station_code,
          customerId: req.customerId,
          customerName: name,
          previousCustomerId: before.customerId,
        },
      });
      const after = await this.getById(id, client);
      repriced =
        after.rateCentsPerHour !== before.rateCentsPerHour || after.dueCents !== before.dueCents;
      return after;
    });
    await this.broadcast(session);
    // 0.42.0: a member's price changed the figures — the PC's own display follows (not waited for).
    if (repriced)
      void this.mirrorBilling(session, actor).catch((err) =>
        this.log.warn({ err, sessionId: id }, 'PC was not told about the member price'),
      );
    return session;
  }

  /** Postpaid / end pay: stop without charging (wrong station, test, customer left immediately). */
  async cancel(
    id: string,
    actor: SessionActorContext,
    reason: string,
    at: Date = new Date(),
  ): Promise<SessionMutationResult> {
    let settled = { approved: null as string | null, cancelled: [] as string[] };
    const session = await withTransaction(this.pool, async (client) => {
      const row = await this.lock(client, id);
      await lockCustomers(client, row.customer_id);
      if (row.status !== 'active' && row.status !== 'paused')
        throw conflict(`Session already ${row.status}`);
      // End pay (0.14.0) took no money, so it cancels like postpaid.
      if (row.billing_mode === 'prepaid')
        throw conflict('Prepaid sessions are already paid; refund them from the sale instead');
      // 0.36.0: an open-time session that was paid while it ran has taken money too.
      if (Number(row.paid_cents ?? 0) > 0)
        throw conflict('Part of this session is already paid; stop it and refund from the sale');
      await client.query(
        `UPDATE gaming_sessions SET status = 'cancelled', ended_at = $2, end_reason = 'cancelled', billable_seconds = 0,
           final_price_cents = 0, paused_at = NULL, notes = COALESCE(notes || E'\\n', '') || $3, version = version + 1 WHERE id = $1`,
        [id, at, `Cancelled: ${reason}`],
      );
      await this.addEvent(client, id, 'cancelled', actor, { reason });
      await recordAudit(client, actor, {
        action: 'session.cancel',
        entityType: 'gaming_session',
        entityId: id,
        details: { reason },
        severity: 'warning',
      });
      settled = await this.settleRequests(
        client,
        {
          stationId: row.station_id,
          sessionId: id,
          cancel: { kinds: ['extend'], reason: 'session_ended' },
        },
        actor,
      );
      return this.getById(id, client);
    });
    await this.announceRequests(settled);
    const ack = await this.mirror(session, 'session.end', { sessionId: id }, actor);
    await this.broadcast(session);
    this.autoEndTasks(session, actor);
    return { session, client: ack };
  }

  /**
   * Prepaid / end-pay expiry — idempotent; ended exactly at `ends_at`, never at "now". An end-pay
   * session that runs out owes the full reserved amount: it is parked as "awaiting payment" (the
   * PC locks, the bill waits at the desk until `collect`).
   */
  async expire(
    id: string,
    actor: AuditActor = { label: 'system' },
  ): Promise<SessionSummary | null> {
    let settled = { approved: null as string | null, cancelled: [] as string[] };
    const session = await withTransaction(this.pool, async (client) => {
      const row = await this.lock(client, id);
      if (row.status !== 'active' || row.billing_mode === 'postpaid' || !row.ends_at) return null;
      if (row.ends_at.getTime() > Date.now()) return null;
      const seconds = billableSeconds({
        startedAt: row.started_at,
        endedAt: row.ends_at,
        totalPausedSeconds: row.total_paused_seconds,
        pausedAt: null,
      });
      const endPay = row.billing_mode === 'endpay';
      await client.query(
        `UPDATE gaming_sessions SET status = 'expired', ended_at = ends_at, end_reason = 'expired', billable_seconds = $2,
           final_price_cents = CASE WHEN billing_mode = 'endpay' THEN quoted_price_cents ELSE final_price_cents END,
           version = version + 1
         WHERE id = $1`,
        [id, seconds],
      );
      const unpaid = Number(row.unpaid_cents ?? 0);
      await this.addEvent(client, id, 'expired', actor, {
        endsAt: row.ends_at.toISOString(),
        ...(endPay ? { awaitingPayment: true, dueCents: Number(row.quoted_price_cents ?? 0) } : {}),
        // 0.36.0: minutes added "to pay at the end" are owed in full once the time ran out.
        ...(!endPay && unpaid > 0 ? { awaitingPayment: true, dueCents: unpaid } : {}),
      });
      settled = await this.settleRequests(
        client,
        {
          stationId: row.station_id,
          sessionId: id,
          cancel: { kinds: ['extend'], reason: 'session_ended' },
        },
        actor,
      );
      return this.getById(id, client);
    });
    if (!session) return null;
    await this.announceRequests(settled);
    // 0.35.0: `reason` tells the PC the time ran out (it then says "Koha juaj mbaroi"); staff
    // ending a session, or the customer leaving, stays silent.
    await this.mirror(session, 'session.end', { sessionId: id, reason: 'expired' }, actor);
    await this.broadcast(session);
    this.autoEndTasks(session, actor);
    return session;
  }

  // ─── Client reconciliation ───────────────────────────────────────────────────

  /** `session` field of server.welcome: what the PC must show right after (re)connecting. */
  async welcomePayload(stationId: string) {
    const live = await this.liveForStation(stationId);
    if (!live) return null;
    const remaining = live.endsAt
      ? Math.max(
          0,
          Math.round(
            (Date.parse(live.endsAt) - (live.pausedAt ? Date.parse(live.pausedAt) : Date.now())) /
              1000,
          ),
        )
      : null;
    return {
      id: live.id,
      status: live.status as 'active' | 'paused',
      startedAt: live.startedAt,
      endsAt: live.endsAt,
      pausedAt: live.pausedAt,
      pausedBy: live.pausedBy,
      autoResumeAt: live.autoResumeAt,
      remainingSeconds: remaining,
      billing: clientBillingOf(live),
    };
  }

  // ─── Pause / resume from the PC (0.10.0) ─────────────────────────────────────

  /** The customer pauses their own session at the PC (Settings › Stations › Customer pause). */
  async pauseFromDevice(stationId: string, deviceId: string): Promise<SessionSummary> {
    if (!(await this.settings.get('sessions.customer_pause')))
      throw new AppError(403, 'pause_disabled', 'Pausing from the PC is switched off');
    const live = await this.liveForStation(stationId);
    if (!live) throw new AppError(409, 'no_session', 'No session is running on this PC');
    if (live.status === 'paused') return live;
    const result = await this.pause(
      live.id,
      { deviceId, label: 'customer' },
      new Date(),
      'customer',
    );
    return result.session;
  }

  /** "Resume" pressed on the paused screen of the PC. */
  async resumeFromDevice(stationId: string, deviceId: string): Promise<SessionSummary> {
    if (!(await this.settings.get('sessions.customer_resume')))
      throw new AppError(403, 'resume_disabled', 'Resuming from the PC is switched off');
    const live = await this.liveForStation(stationId);
    if (!live) throw new AppError(409, 'no_session', 'No session is running on this PC');
    if (live.status === 'active') return live;
    const result = await this.resume(
      live.id,
      { deviceId, label: 'customer' },
      new Date(),
      'customer',
    );
    return result.session;
  }

  /** The PC says its prepaid time ran out: trust the server clock, expire only if really due. */
  async clientReportsExpired(sessionId: string, deviceId: string): Promise<void> {
    try {
      await this.expire(sessionId, { deviceId, label: 'client' });
    } catch (err) {
      this.log.warn({ err, sessionId }, 'client expiry report ignored');
    }
  }

  // ─── Background tick ─────────────────────────────────────────────────────────

  /** Runs every second: prepaid expiries, expiry warnings, grace handling for offline PCs. */
  async tick(now: Date = new Date()): Promise<void> {
    if (this.ticking) return;
    this.ticking = true;
    try {
      const due = await this.pool.query<{ id: string }>(
        `SELECT id FROM gaming_sessions WHERE status = 'active' AND billing_mode IN ('prepaid', 'endpay') AND ends_at <= $1`,
        [now],
      );
      for (const row of due.rows) await this.expire(row.id);

      const thresholds = await this.settings.get('stations.expiry_warning_minutes');
      if (thresholds.length) {
        const soon = await this.pool.query<{
          id: string;
          station_id: string;
          device_id: string | null;
          ends_at: Date;
        }>(
          `SELECT id, station_id, device_id, ends_at FROM gaming_sessions
            WHERE status = 'active' AND billing_mode IN ('prepaid', 'endpay') AND ends_at <= $1`,
          [new Date(now.getTime() + Math.max(...thresholds) * 60_000)],
        );
        const language = await this.settings.get('locale.default_language');
        for (const s of soon.rows) {
          const remaining = (s.ends_at.getTime() - now.getTime()) / 60_000;
          for (const minutes of thresholds) {
            const key = `${s.id}:${minutes}`;
            if (remaining > minutes || this.warned.has(key)) continue;
            this.warned.add(key);
            // 0.35.0: the PC says the minutes aloud, so they have to be true. A mark that was
            // passed a while ago (a session that began with less time, a resume or an extension
            // near the end, a server restart) is skipped: "5 minutes" with 3 left is wrong.
            if (remaining < minutes - WARNING_LATE_MINUTES) continue;
            const text =
              language === 'sq'
                ? `Edhe ${minutes} minuta kohë`
                : `${minutes} minute${minutes === 1 ? '' : 's'} remaining`;
            const deviceId = s.device_id ?? (await this.deviceForStation(s.station_id));
            const ack = deviceId
              ? await this.hub.sendCommand(
                  deviceId,
                  'message.show',
                  // 0.35.0: `announce` lets the PC say it as well ("Edhe 5 minuta"); an older
                  // client shows the text and ignores the rest.
                  { text, durationSeconds: 15, announce: { minutes } },
                  { timeoutMs: 5000 },
                )
              : null;
            await this.pool.query(
              `INSERT INTO session_events (session_id, event_type, payload) VALUES ($1, 'warning_sent', $2)`,
              [s.id, JSON.stringify({ minutes, delivered: ack?.ok ?? false })],
            );
          }
        }
      }

      // Customer pauses are bounded: past the limit the clock runs again (back-dated to the
      // deadline, so the watcher's own delay never costs the customer anything).
      this.pauseMaxMinutes = await this.settings.get('sessions.pause_max_minutes');
      if (this.pauseMaxMinutes > 0) {
        const overdue = await this.pool.query<{ id: string; paused_at: Date }>(
          `SELECT id, paused_at FROM gaming_sessions
            WHERE status = 'paused' AND paused_by = 'customer' AND paused_at <= $1`,
          [new Date(now.getTime() - this.pauseMaxMinutes * 60_000)],
        );
        for (const row of overdue.rows) {
          const deadline = new Date(row.paused_at.getTime() + this.pauseMaxMinutes * 60_000);
          await this.resume(row.id, { label: 'system' }, deadline, 'auto').catch((err) =>
            this.log.warn({ err, sessionId: row.id }, 'auto-resume failed'),
          );
        }
      }

      if (this.offlineSince.size) {
        const grace = (await this.settings.get('stations.session_grace_seconds')) * 1000;
        for (const [stationId, since] of this.offlineSince) {
          if (now.getTime() - since < grace) continue;
          const live = await this.liveForStation(stationId);
          this.offlineSince.delete(stationId);
          if (!live || live.status !== 'active') continue;
          await this.pause(live.id, { label: 'system' }, new Date(since), 'grace');
          this.log.warn(
            { sessionId: live.id, stationId },
            'session paused: client offline beyond grace period',
          );
        }
      }
    } catch (err) {
      this.log.error({ err }, 'session tick failed');
    } finally {
      this.ticking = false;
    }
  }

  private async onDeviceOffline(stationId: string, deviceId: string): Promise<void> {
    // Capture the disconnect time synchronously: the grace pause is back-dated to it so the
    // customer is never billed for time the PC was unreachable.
    const since = Date.now();
    try {
      const live = await this.liveForStation(stationId);
      if (!live || live.status !== 'active') return;
      this.offlineSince.set(stationId, since);
      await this.pool.query(
        `INSERT INTO session_events (session_id, event_type, actor_device_id, payload) VALUES ($1, 'grace_started', $2, $3)`,
        [
          live.id,
          deviceId,
          JSON.stringify({
            graceSeconds: await this.settings.get('stations.session_grace_seconds'),
          }),
        ],
      );
    } catch (err) {
      this.log.error({ err }, 'grace start failed');
    }
  }

  private async onDeviceOnline(stationId: string, deviceId: string): Promise<void> {
    const wasOffline = this.offlineSince.delete(stationId);
    try {
      const live = await this.liveForStation(stationId);
      if (!live) return;
      if (wasOffline) {
        await this.pool.query(
          `INSERT INTO session_events (session_id, event_type, actor_device_id, payload) VALUES ($1, 'client_reconnected', $2, '{}')`,
          [live.id, deviceId],
        );
      }
    } catch (err) {
      this.log.error({ err }, 'reconnect bookkeeping failed');
    }
  }

  // ─── Internals ───────────────────────────────────────────────────────────────

  /**
   * 0.36.0: puts a registered customer (or a typed name, or nobody) on a session, inside the
   * caller's transaction. The products that wait on the session's bill follow: they are what the
   * customer "bought and has not paid", and the customer's page reads them by customer.
   */
  private async attachCustomer(
    client: DbClient,
    row: SessionRow,
    customerId: string | null,
    customerName: string | null,
    actor: AuditActor,
  ): Promise<void> {
    if (customerId) {
      const found = await client.query<{ status: string }>(
        'SELECT status FROM customers WHERE id = $1',
        [customerId],
      );
      if (!found.rows[0] || found.rows[0].status === 'archived')
        throw badRequest('Customer not found');
    }
    await client.query(
      'UPDATE gaming_sessions SET customer_id = $2, customer_name = $3, version = version + 1 WHERE id = $1',
      [row.id, customerId, customerId ? null : customerName || null],
    );
    await client.query(
      `UPDATE station_orders SET customer_id = $2
        WHERE session_id = $1 AND status IN ('pending', 'accepted')`,
      [row.id, customerId],
    );
    await this.addEvent(client, row.id, 'correction', actor, {
      kind: 'customer_changed',
      customerId,
      customerName: customerId ? null : customerName || null,
      previousCustomerId: row.customer_id,
    });
    row.customer_id = customerId;
    row.customer_name = customerId ? null : customerName || null;
    // 0.42.0: the session's price follows who sits there — a member's price, or the normal one.
    await this.applyMemberPrice(client, row, actor, { customerId, lowerOnly: false });
  }

  /**
   * 0.42.0: brings a session's price in line with the membership of `customerId` (see
   * `repriceForMember`), writes it and updates `row` in place. `lowerOnly`: a refresh at payment
   * time — the session only ever gets cheaper by it (a session that started at a member's price
   * keeps it, whoever pays and whatever became of the membership since).
   */
  private async applyMemberPrice(
    client: DbClient,
    row: SessionRow,
    actor: AuditActor,
    opts: { customerId: string | null; lowerOnly: boolean },
  ): Promise<void> {
    const change = repriceForMember(row, await this.memberRateFor(opts.customerId, client));
    if (!change) return;
    if (opts.lowerOnly && change.rateCentsPerHour >= change.previousRateCentsPerHour) return;
    await client.query(
      `UPDATE gaming_sessions SET billing_terms = $2::jsonb, rate_cents_per_hour = $3, quoted_price_cents = $4,
         final_price_cents = $5, unpaid_cents = $6, version = version + 1
       WHERE id = $1`,
      [
        row.id,
        JSON.stringify(change.terms),
        change.rateCentsPerHour,
        change.quotedPriceCents,
        change.finalPriceCents,
        change.unpaidCents,
      ],
    );
    await this.addEvent(client, row.id, 'correction', actor, {
      kind: 'member_price',
      member: change.member,
      rateCentsPerHour: change.rateCentsPerHour,
      previousRateCentsPerHour: change.previousRateCentsPerHour,
      ...(change.quotedPriceCents !==
      (row.quoted_price_cents === null ? null : Number(row.quoted_price_cents))
        ? {
            quotedPriceCents: change.quotedPriceCents,
            previousQuotedPriceCents: row.quoted_price_cents,
          }
        : {}),
      ...(change.finalPriceCents !==
      (row.final_price_cents === null ? null : Number(row.final_price_cents))
        ? {
            finalPriceCents: change.finalPriceCents,
            previousFinalPriceCents: row.final_price_cents,
          }
        : {}),
      ...(change.unpaidCents !== Number(row.unpaid_cents ?? 0)
        ? { unpaidCents: change.unpaidCents, previousUnpaidCents: Number(row.unpaid_cents ?? 0) }
        : {}),
    });
    Object.assign(row, withRepricing(row, change));
  }

  /**
   * 0.42.0: the row as a payment counts it — at the member price of the session's own customer
   * (a membership bought while playing) and, for a payment of ONE PC, of whoever pays (a card
   * shown only at the desk). Only ever cheaper. With `write` the change is stored (inside the
   * caller's transaction); without, the row is only worked out, for the quote.
   */
  private async memberPriceAtPayment(
    db: Queryable,
    row: SessionRow,
    opts: { payerId: string | null; write?: AuditActor },
  ): Promise<SessionRow> {
    let priced = row;
    const candidates = [...new Set([row.customer_id, opts.payerId])].filter(
      (id): id is string => !!id,
    );
    for (const customerId of candidates) {
      if (opts.write) {
        await this.applyMemberPrice(db as DbClient, priced, opts.write, {
          customerId,
          lowerOnly: true,
        });
        continue;
      }
      const change = repriceForMember(priced, await this.memberRateFor(customerId, db));
      if (change && change.rateCentsPerHour < change.previousRateCentsPerHour)
        priced = withRepricing(priced, change);
    }
    return priced;
  }

  /**
   * 0.42.0: the figures of a running session changed without its time changing (a member's
   * price): the PC is told, so its own display agrees with the desk. A session with an end takes
   * them with an `extend` to the same end; open time has no end to send — a `resume` of a session
   * that runs changes nothing but the figures. A paused open session gets them when it resumes.
   */
  private async mirrorBilling(session: SessionSummary, actor: AuditActor): Promise<void> {
    if (session.status !== 'active' && session.status !== 'paused') return;
    const payload = {
      sessionId: session.id,
      endsAt: session.endsAt,
      billing: clientBillingOf(session),
    };
    if (session.endsAt) await this.mirror(session, 'session.extend', payload, actor);
    else if (session.status === 'active')
      await this.mirror(session, 'session.resume', payload, actor);
  }

  private async lock(client: DbClient, id: string): Promise<SessionRow> {
    const result = await client.query<SessionRow>(
      `${SESSION_SELECT} WHERE g.id = $1 FOR UPDATE OF g`,
      [id],
    );
    if (!result.rows[0]) throw notFound('Session');
    return result.rows[0];
  }

  private async addEvent(
    client: DbClient,
    sessionId: string,
    type: string,
    actor: AuditActor,
    payload: Record<string, unknown>,
  ): Promise<void> {
    await client.query(
      `INSERT INTO session_events (session_id, event_type, actor_user_id, actor_device_id, payload) VALUES ($1, $2, $3, $4, $5)`,
      [sessionId, type, actor.userId ?? null, actor.deviceId ?? null, JSON.stringify(payload)],
    );
  }

  /**
   * One completed sale with a single gaming line and its payment. Gaming prices are tax-inclusive
   * at the default rate (the quoted price is what the customer pays).
   */
  /**
   * Writes the sale that bills a session (one line, tax split out of the inclusive price) and
   * settles it with the given tenders — exactly like a POS sale: cash minus change goes into the
   * open shift, card/other count as non-cash, `credit` opens a debt on the session's customer.
   * `tenders.payments` wins over the single `paymentMethod` (turned into one exact tender).
   */
  private async recordSale(
    client: DbClient,
    input: {
      sessionId: string;
      description: string;
      /** Session line price; null = no session line (prepaid end that only bills the orders). */
      priceCents: number | null;
      discountCents: number;
      tenders: { paymentMethod: string; payments?: SalePaymentInput[] };
      customerId: string | null;
      actor: AuditActor & { permissions?: ReadonlySet<string> };
      at: Date;
      /** Ordered products settled on this receipt (0.10.0). */
      orderLines?: OrderLineForSale[];
      /**
       * 0.36.0: more PCs on the same receipt — each with its own session line and its own
       * products. `sessionId`, `priceCents` and `orderLines` above are the first PC.
       */
      more?: {
        sessionId: string;
        description: string;
        priceCents: number | null;
        orderLines?: OrderLineForSale[];
      }[];
      /** What the drawer, the debt and the balance call this receipt (default: `description`). */
      label?: string;
    },
  ): Promise<{
    saleId: string;
    receiptNo: string;
    methods: string[];
    payment: SessionPaymentSummary;
  }> {
    const bills = [
      {
        sessionId: input.sessionId,
        description: input.description,
        priceCents: input.priceCents,
        orderLines: priceOrderLines(input.orderLines ?? [], hasCredit(input.tenders)),
      },
      ...(input.more ?? []).map((b) => ({
        ...b,
        orderLines: priceOrderLines(b.orderLines ?? [], hasCredit(input.tenders)),
      })),
    ];
    const label = input.label ?? input.description;
    const orderLines = bills.flatMap((b) => b.orderLines);
    const ordersCents = orderLines.reduce((acc, l) => acc + l.lineTotalCents, 0);
    const sessionCents = bills.reduce((acc, b) => acc + (b.priceCents ?? 0), 0);
    const subtotal = sessionCents + ordersCents;
    const total = subtotal - input.discountCents;
    const payments: SalePaymentInput[] =
      total > 0
        ? (input.tenders.payments ?? [
            {
              method: input.tenders.paymentMethod as SalePaymentInput['method'],
              amountCents: total,
            },
          ])
        : [];
    let settled = { paidCents: 0, changeCents: 0 };
    if (total > 0) {
      try {
        settled = settlePayments(total, payments);
      } catch (err) {
        if (err instanceof SaleMathError) throw badRequest(err.message, { code: 'PAYMENT' });
        throw err;
      }
    }
    const rateBp = await this.settings.get('tax.default_rate_bp');
    const { tax } = splitInclusiveTax(total, rateBp);
    const receiptNo = await nextDocumentNumber(client, 'receipt', input.at);
    const sale = await client.query<{ id: string }>(
      `INSERT INTO sales (receipt_no, status, source, customer_id, cashier_user_id, subtotal_cents, discount_cents, tax_cents,
         total_cents, paid_cents, change_cents, discount_authorized_by, completed_at)
       VALUES ($1, 'completed', 'gaming', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
      [
        receiptNo,
        input.customerId,
        input.actor.userId,
        subtotal,
        input.discountCents,
        tax,
        total,
        settled.paidCents,
        settled.changeCents,
        input.discountCents > 0 ? input.actor.userId : null,
        input.at,
      ],
    );
    const saleId = sale.rows[0]!.id;
    let lineNo = 0;
    // One PC after the other: its time, then what it had on its bill.
    for (const bill of bills) {
      if (bill.priceCents !== null) {
        lineNo += 1;
        await client.query(
          `INSERT INTO sale_items (sale_id, line_no, gaming_session_id, description, quantity_milli, unit_price_cents, discount_cents,
             tax_rate_bp, tax_cents, line_total_cents)
           VALUES ($1, $7, $2, $3, 1000, $4, 0, $5, $6, $4)`,
          [
            saleId,
            bill.sessionId,
            bill.description,
            bill.priceCents,
            rateBp,
            splitInclusiveTax(bill.priceCents, rateBp).tax,
            lineNo,
          ],
        );
      }
      // Ordered products: real sale lines (with cost) and real stock movements — the same facts
      // a POS sale writes, so reports and inventory see nothing special about an order.
      for (const line of bill.orderLines) {
        lineNo += 1;
        await client.query(
          `UPDATE station_order_items SET paid_unit_price_cents = $2, paid_line_total_cents = $3 WHERE id = $1`,
          [line.itemId, line.unitPriceCents, line.lineTotalCents],
        );
        await client.query(
          `INSERT INTO sale_items (sale_id, line_no, product_id, gaming_session_id, description, quantity_milli, unit_price_cents,
             discount_cents, tax_rate_bp, tax_cents, line_total_cents, cost_cents, added_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $8, $9, $10, $11, $12)`,
          [
            saleId,
            lineNo,
            line.productId,
            bill.sessionId,
            line.name,
            line.quantityMilli,
            line.unitPriceCents,
            rateBp,
            splitInclusiveTax(line.lineTotalCents, rateBp).tax,
            line.lineTotalCents,
            multiplyMillsByQuantity(line.unitCostMills, line.quantityMilli),
            // 0.40.0: the time the product was put on the bill, not the time of this payment.
            line.addedAt,
          ],
        );
      }
    }
    const pricedOrderIds = [...new Set(orderLines.map((line) => line.orderId))];
    if (pricedOrderIds.length) {
      await client.query(
        `UPDATE station_orders o SET total_cents = (
          SELECT COALESCE(SUM(COALESCE(i.paid_line_total_cents, i.line_total_cents)), 0)
          FROM station_order_items i WHERE i.order_id = o.id
        ) WHERE o.id = ANY($1::uuid[])`,
        [pricedOrderIds],
      );
    }
    const perProduct = new Map<string, OrderLineForSale & { qty: number }>();
    for (const line of orderLines) {
      const prev = perProduct.get(line.productId);
      perProduct.set(line.productId, { ...line, qty: (prev?.qty ?? 0) + line.quantityMilli });
    }
    for (const [productId, line] of [...perProduct.entries()].sort(([a], [b]) =>
      a < b ? -1 : 1,
    )) {
      if (!line.trackStock) continue;
      await applyMovement(client, {
        productId,
        type: 'sale',
        delta: -line.qty,
        unitCostCents: millsToCents(line.unitCostMills),
        unitCostMills: line.unitCostMills,
        reason: null,
        referenceType: 'sale',
        referenceId: saleId,
        actorUserId: input.actor.userId ?? null,
        // 0.33.4: these products were handed over when the order was accepted (the quantity was
        // checked against the stock then). The bill must always close: if the stock was sold
        // elsewhere in the meantime it goes below zero until it is counted, as an offline sale does.
        allowNegative: true,
      });
    }
    let creditCents = 0;
    let dueDate: string | null = null;
    if (total > 0) {
      const cashTendered = payments
        .filter((p) => p.method === 'cash')
        .reduce((acc, p) => acc + p.amountCents, 0);
      const shiftId = await this.cash.attachTender(client, {
        method: cashTendered > 0 ? 'cash' : (payments[0]?.method ?? 'other'),
        amountCents: cashTendered - settled.changeCents,
        type: 'sale',
        referenceType: 'sale',
        referenceId: saleId,
        reason: `${receiptNo} · ${label}`,
        actorUserId: input.actor.userId ?? null,
      });
      for (const [i, p] of payments.entries()) {
        await client.query(
          `INSERT INTO payments (kind, method, amount_cents, sale_id, customer_id, reference, shift_id, received_at, created_by)
           VALUES ('sale', $1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            p.method,
            p.amountCents,
            saleId,
            input.customerId,
            p.reference ?? null,
            shiftId,
            new Date(input.at.getTime() + i),
            input.actor.userId,
          ],
        );
      }
      const credit = payments.filter((p) => p.method === 'credit');
      if (credit.length) {
        creditCents = credit.reduce((acc, p) => acc + p.amountCents, 0);
        const debtId = await this.debts.open(client, {
          customerId: input.customerId,
          saleId,
          amountCents: creditCents,
          dueDate: credit.find((p) => p.dueDate)?.dueDate ?? null,
          notes: `${receiptNo} · ${label}`,
          actor: input.actor,
        });
        const d = await client.query<{ due_date: string }>(
          `SELECT to_char(due_date, 'YYYY-MM-DD') AS due_date FROM customer_debts WHERE id = $1`,
          [debtId],
        );
        dueDate = d.rows[0]?.due_date ?? null;
      }
      // Prepaid balance (0.11.0): the customer's wallet pays (part of) the bill.
      const fromWallet = payments
        .filter((p) => p.method === 'wallet')
        .reduce((acc, p) => acc + p.amountCents, 0);
      if (fromWallet > 0) {
        await this.wallet.spend(client, {
          customerId: input.customerId,
          amountCents: fromWallet,
          referenceType: 'sale',
          referenceId: saleId,
          note: `${receiptNo} · ${label}`,
          actor: input.actor,
        });
      }
      await client.query('UPDATE sales SET shift_id = $2 WHERE id = $1', [saleId, shiftId]);
    }
    return {
      saleId,
      receiptNo,
      methods: [...new Set(payments.map((p) => p.method))],
      payment: {
        saleId,
        receiptNo,
        totalCents: total,
        paidCents: settled.paidCents,
        changeCents: settled.changeCents,
        creditCents,
        dueDate,
      },
    };
  }

  private async deviceForStation(stationId: string): Promise<string | null> {
    const r = await this.pool.query<{ id: string }>(
      `SELECT id FROM station_devices WHERE station_id = $1 AND status = 'approved'`,
      [stationId],
    );
    return r.rows[0]?.id ?? null;
  }

  /** Send the mirrored command to the PC and log the outcome on the session. */
  private async mirror(
    session: SessionSummary,
    command:
      'session.start' | 'session.pause' | 'session.resume' | 'session.extend' | 'session.end',
    payload: Record<string, unknown>,
    actor: AuditActor,
  ): Promise<ClientAckSummary | null> {
    const deviceId = await this.deviceForStation(session.stationId);
    if (!deviceId || !this.hub.isDeviceOnline(deviceId)) {
      await this.pool.query(
        `INSERT INTO session_events (session_id, event_type, payload) VALUES ($1, 'client_timeout', $2)`,
        [session.id, JSON.stringify({ command, reason: 'client offline' })],
      );
      return null;
    }
    const commandId = randomUUID();
    const result = await this.hub.sendCommand(deviceId, command, payload, {
      timeoutMs: 8000,
      commandId,
    });
    await this.pool.query(
      `INSERT INTO session_events (session_id, event_type, actor_user_id, actor_device_id, command_id, payload) VALUES ($1, $2, $3, $4, $5, $6)`,
      [
        session.id,
        result.ok ? 'client_ack' : 'client_timeout',
        actor.userId ?? null,
        deviceId,
        commandId,
        JSON.stringify({ command, ok: result.ok, error: result.error ?? null }),
      ],
    );
    if (!result.ok)
      this.log.warn(
        { sessionId: session.id, command, error: result.error },
        'PC did not confirm session command',
      );
    return { commandId, command, ok: result.ok, error: result.error };
  }

  private async broadcast(session: SessionSummary): Promise<void> {
    this.hub.broadcastToAdmins('session.changed', session);
    // Every session transition rewrites the PC's activeSession/status, so push the fresh station
    // alongside the session: admins patch the board cache in place instead of refetching every PC
    // on each session event. Re-read from the database so the payload is authoritative.
    await this.stations.broadcastStation(session.stationId);
    // The session on this PC is over: any live view or control of it stops (remote.ts).
    if (session.status !== 'active' && session.status !== 'paused') {
      for (const view of this.hub.remote.endStation(session.stationId)) {
        const actor = { userId: view.admin.userId, label: view.admin.username };
        if (view.wasControlling) {
          void recordAudit(this.pool, actor, {
            action: 'remote.control_ended',
            entityType: 'station',
            entityId: view.stationId,
            details: { reason: 'session_ended' },
          }).catch(() => undefined);
        }
        void recordAudit(this.pool, actor, {
          action: 'remote.view_ended',
          entityType: 'station',
          entityId: view.stationId,
          details: { reason: 'session_ended' },
        }).catch(() => undefined);
      }
    }
    await this.stations.broadcastStation(session.stationId);
  }
}
