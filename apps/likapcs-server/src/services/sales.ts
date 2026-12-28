/**
 * Point of sale: completed sales, suspended (parked) sales, refunds and receipts.
 *
 * Every sale is recomputed on the server from database prices with the shared `computeSale`
 * arithmetic — the POS only sends product ids, quantities, discounts and payments. One transaction
 * writes the sale, its lines, the payments, the stock movements and the audit entry; a retry with
 * the same `clientRequestId` returns the sale that already exists instead of selling twice.
 */
import {
  allocateProportionally,
  computeSale,
  customerDiscountCents,
  memberLineDiscountCents,
  offerLinePrice,
  refundAmountForQuantity,
  shareOfferPrice,
  settlePayments,
  SaleMathError,
  type CreateSaleRequest,
  syncSaleItemSchema,
  type SyncSaleResult,
  type FreeSaleItemInput,
  type MembershipSaleItemInput,
  type OfferSaleItemInput,
  type ReceiptData,
  type SessionQuoteRequest,
  type SessionQuoteResponse,
  type TimeSaleItemInput,
  type RefundRequest,
  type RefundSummary,
  type DebtStatus,
  type SaleDetail,
  type SaleItemInput,
  type SaleItemSummary,
  type SaleListQuery,
  type SalePaymentSummary,
  type SaleSummary,
  type SalesListResponse,
  type SuspendSaleRequest,
  type ClaimPin,
  type ProductKind,
} from '@likapcs/shared';
import { millsToCents, multiplyMillsByQuantity } from '@likapcs/shared';
import type { DbClient, DbPool, Queryable } from '../db/pool.js';
import { withTransaction } from '../db/pool.js';
import { captureCompletedSale, commercialCaptureEnabled } from '../commercial/capture-usage.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../errors.js';
import { recordAudit, type AuditActor } from './audit.js';
import { ACTIVE_PROMO_CREDIT_SQL, ACTIVE_PROMO_SQL } from './ads.js';
import { takeAccessCodes } from './internet-access.js';
import { applyMovement } from './catalog.js';
import { nextDocumentNumber } from './documents.js';
import type { SettingsService } from './settings.js';
import type { CashService } from './cash.js';
import type { DebtsService } from './debts.js';
import type { WalletService } from './wallet.js';
import { lockCustomers } from '../db/locks.js';
import type { TimeCreditsService } from './time-credits.js';
import type { MemberBenefits, MembershipsService, PlannedMembership } from './memberships.js';

/** The part of SessionsService that prices a PC-time line (0.19.0). */
export interface TimeLineQuoter {
  quote(req: SessionQuoteRequest, at?: Date): Promise<SessionQuoteResponse>;
}

/** A prepaid PC-time line, priced by the server: by sale-item index. */
interface TimeLine {
  /** null: sold without a PC; the minutes are used at any PC by name + PIN (0.20.8). */
  stationId: string | null;
  stationCode: string | null;
  holderName: string | null;
  minutes: number;
  priceCents: number;
}
type TimeLines = Map<number, TimeLine>;

const isTimeItem = (i: SaleItemInput): i is TimeSaleItemInput => 'minutes' in i;
const isOfferItem = (i: SaleItemInput): i is OfferSaleItemInput => 'offerId' in i;
/** 0.42.0: a membership sold on this sale (see `membershipSaleItemSchema`). */
const isMembershipItem = (i: SaleItemInput): i is MembershipSaleItemInput =>
  'membershipTypeId' in i;
/** 0.42.0: the member's free internet code of the day (a product line that costs nothing). */
const isMemberWifiItem = (i: SaleItemInput): boolean => 'productId' in i && i.memberWifi === true;

/**
 * The membership lines of a sale, checked and dated: by sale-item index. `description` is the
 * text of the sale line — what was bought and up to which day it counts.
 */
type MembershipLines = Map<number, PlannedMembership & { description: string }>;

/** `2027-01-11` → `11.01.2027`, as a receipt line says it. */
const receiptDay = (day: string): string => day.split('-').reverse().join('.');

/**
 * 0.36.0: a sale item as the sale is written. An offer of the request is replaced by its
 * products and its PC time before anything is priced (`expandOffers`).
 */
type PlainSaleItem = Exclude<SaleItemInput, OfferSaleItemInput>;
const isPlainItem = (i: SaleItemInput): i is PlainSaleItem => !isOfferItem(i);
interface PlainSale extends Omit<SuspendSaleRequest, 'items'> {
  items: PlainSaleItem[];
}

/** The offer a written line belongs to — by index of the plain items. */
interface OfferLine {
  offerId: string;
  name: string;
  /** 1, 2, … within the sale: the lines of one sold offer share it. */
  group: number;
  /** What all the lines of the group cost together. */
  priceCents: number;
}
type OfferLines = Map<number, OfferLine>;

/** The most lines a sale is written with once its offers are opened up. */
const MAX_SALE_LINES = 400;

/** Product ids of a sale request — off-inventory ("free") lines have none (0.19.0). */
const productIdsOf = (items: readonly SaleItemInput[]): string[] =>
  items.flatMap((i) => ('productId' in i ? [i.productId] : []));

export interface SaleActor extends AuditActor {
  userId: string;
  permissions: ReadonlySet<string>;
}

interface SaleRow {
  id: string;
  receipt_no: string | null;
  local_number: string | null;
  price_changed: boolean;
  status: SaleSummary['status'];
  source: SaleSummary['source'];
  customer_id: string | null;
  customer_name: string | null;
  cashier_user_id: string;
  cashier_name: string | null;
  subtotal_cents: string;
  discount_cents: string;
  tax_cents: string;
  total_cents: string;
  paid_cents: string;
  change_cents: string;
  refunded_cents: string;
  item_count: string;
  notes: string | null;
  invoice_id: string | null;
  invoice_no: string | null;
  created_at: Date;
  completed_at: Date | null;
}

const SALE_SELECT = `
  SELECT s.id, s.receipt_no, s.local_number, s.price_changed, s.status, s.source, s.customer_id, c.name AS customer_name, s.cashier_user_id,
         u.full_name AS cashier_name, s.subtotal_cents::text, s.discount_cents::text, s.tax_cents::text,
         s.total_cents::text, s.paid_cents::text, s.change_cents::text, s.refunded_cents::text,
         (SELECT count(*) FROM sale_items i WHERE i.sale_id = s.id)::text AS item_count,
         s.notes, inv.id AS invoice_id, inv.invoice_no, s.created_at, s.completed_at
    FROM sales s
    LEFT JOIN LATERAL (
      SELECT id, invoice_no FROM invoices
       WHERE sale_id = s.id AND kind = 'invoice' AND status = 'issued' LIMIT 1
    ) inv ON true
    LEFT JOIN customers c ON c.id = s.customer_id
    LEFT JOIN users u ON u.id = s.cashier_user_id`;

/** The part of a customer record that influences a sale. */
interface CustomerTerms {
  discountBp: number;
  /** 0.42.0: what the membership the customer holds today gives; null = none. */
  member: MemberBenefits | null;
}

/** 0.19.1: the extras of a product as loaded for a sale. */
interface AddonForSale {
  id: string;
  name: string;
  price_cents: string | number;
}

/** 0.19.1: the chosen extras of one line; an id the product does not have is refused. */
export function resolveAddons(p: ProductForSale, ids: string[] | undefined) {
  const chosen: { id: string; name: string; priceCents: number }[] = [];
  for (const id of new Set(ids ?? [])) {
    const a = (p.addons ?? []).find((x) => x.id === id);
    if (!a) throw badRequest(`${p.name} has no such extra`, { field: 'addonIds', productId: p.id });
    chosen.push({ id: a.id, name: a.name, priceCents: Number(a.price_cents) });
  }
  return chosen;
}

interface ProductForSale {
  addons?: AddonForSale[];
  id: string;
  name: string;
  /** 0.34.0: `internet_access` → each unit sold hands out one of the package's codes. */
  kind: ProductKind;
  sku: string;
  selling_price_cents: string | number;
  /** Live promo price (Admin › Ads) or null — see ACTIVE_PROMO_SQL. */
  promo_price_cents: string | number | null;
  promo_allow_on_credit: boolean;
  price_includes_tax: boolean;
  average_cost_cents: string | number;
  purchase_cost_cents: string | number;
  average_cost_mills: string | number;
  purchase_cost_mills: string | number;
  track_stock: boolean;
  allow_negative_stock: boolean;
  is_active: boolean;
  tax_rate_bp: number | null;
}

function mapSale(row: SaleRow): SaleSummary {
  return {
    id: row.id,
    receiptNo: row.receipt_no,
    localNumber: row.local_number,
    priceChanged: row.price_changed,
    status: row.status,
    source: row.source,
    customerId: row.customer_id,
    customerName: row.customer_name,
    cashierUserId: row.cashier_user_id,
    cashierName: row.cashier_name,
    subtotalCents: Number(row.subtotal_cents),
    discountCents: Number(row.discount_cents),
    taxCents: Number(row.tax_cents),
    totalCents: Number(row.total_cents),
    paidCents: Number(row.paid_cents),
    changeCents: Number(row.change_cents),
    refundedCents: Number(row.refunded_cents),
    itemCount: Number(row.item_count),
    notes: row.notes,
    invoiceId: row.invoice_id,
    invoiceNo: row.invoice_no,
    createdAt: row.created_at.toISOString(),
    completedAt: row.completed_at?.toISOString() ?? null,
  };
}

/**
 * Punkti 4 (0.28.0): what an offline sale may contain. Anything that needs the live server
 * (a customer tab, pay-later, time, free-typed items, a staff purchase) is refused here, so
 * the PC never queues something the server cannot settle later.
 */
function assertOfflineRules(input: CreateSaleRequest): void {
  if (!input.offline) return;
  if (input.clientRequestId === undefined) {
    throw badRequest('An offline sale needs a clientRequestId', { code: 'OFFLINE_ID' });
  }
  if (input.customerId) {
    throw badRequest('An offline sale cannot use a customer tab', { code: 'OFFLINE_CUSTOMER' });
  }
  if (input.staff) {
    throw badRequest('A staff purchase cannot be made offline', { code: 'OFFLINE_STAFF' });
  }
  if (input.payments.some((p) => p.method === 'credit' || p.method === 'staff')) {
    throw badRequest('An offline sale cannot be paid later or with the staff tender', {
      code: 'OFFLINE_PAYMENT',
    });
  }
  const priced = new Set(input.offline.unitPrices.map((u) => u.productId));
  for (const item of input.items) {
    if (!('productId' in item)) {
      throw badRequest('An offline sale takes product lines only', { code: 'OFFLINE_ITEMS' });
    }
    if (!priced.has(item.productId)) {
      throw badRequest('Every product of an offline sale needs its unit price', {
        code: 'OFFLINE_PRICES',
      });
    }
  }
}

export class SalesService {
  private commercialGuard: (() => void) | null = null;
  useCommercialGuard(guard: () => void): void {
    this.commercialGuard = guard;
  }
  constructor(
    private readonly pool: DbPool,
    private readonly settings: SettingsService,
    private readonly cash: CashService,
    private readonly debts: DebtsService,
    private readonly wallet: WalletService,
    private readonly timeCredits: TimeCreditsService,
    private readonly sessions: TimeLineQuoter,
  ) {}

  /** 0.42.0: memberships — sold here as a sale line, and what a member pays at the till. */
  private memberships: MembershipsService | null = null;
  useMemberships(memberships: MembershipsService): void {
    this.memberships = memberships;
  }

  // ─── Reads ──────────────────────────────────────────────────────────────────

  async getById(id: string, db: Queryable = this.pool): Promise<SaleDetail> {
    const r = await db.query<SaleRow>(`${SALE_SELECT} WHERE s.id = $1`, [id]);
    if (!r.rows[0]) throw notFound('Sale');
    const [items, payments, refunds, debt] = await Promise.all([
      this.items(id, db),
      this.payments(id, db),
      this.refunds(id, db),
      this.debt(id, db),
    ]);
    return { ...mapSale(r.rows[0]), items, payments, refunds, debt };
  }

  private async debt(saleId: string, db: Queryable): Promise<SaleDetail['debt']> {
    const r = await db.query<{
      id: string;
      amount_cents: string;
      paid_cents: string;
      status: DebtStatus;
      due_date: string;
    }>(
      `SELECT id, amount_cents::text, paid_cents::text, status, to_char(due_date, 'YYYY-MM-DD') AS due_date
         FROM customer_debts WHERE sale_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [saleId],
    );
    const d = r.rows[0];
    if (!d) return null;
    const open = d.status === 'open' || d.status === 'partial';
    return {
      id: d.id,
      amountCents: Number(d.amount_cents),
      remainingCents: open ? Number(d.amount_cents) - Number(d.paid_cents) : 0,
      dueDate: d.due_date,
      status: d.status,
    };
  }

  private async items(saleId: string, db: Queryable): Promise<SaleItemSummary[]> {
    const r = await db.query<{
      id: string;
      line_no: number;
      product_id: string | null;
      gaming_session_id: string | null;
      description: string;
      sku: string | null;
      quantity_milli: string;
      unit_price_cents: string;
      discount_cents: string;
      tax_rate_bp: number;
      tax_cents: string;
      line_total_cents: string;
      refunded_milli: string;
      addons: { id: string }[];
      access_codes: string[] | null;
      offer_id: string | null;
      offer_name: string | null;
      offer_group: number | null;
      added_at: Date | null;
    }>(
      `SELECT i.id::text, i.line_no, i.product_id, i.gaming_session_id, i.description, p.sku, i.quantity_milli::text,
              i.unit_price_cents::text, i.discount_cents::text, i.tax_rate_bp, i.tax_cents::text,
              i.line_total_cents::text, i.refunded_milli::text, i.addons,
              i.offer_id, i.offer_name, i.offer_group, i.added_at,
              (SELECT array_agg(c.code ORDER BY c.id) FROM internet_access_codes c
                WHERE c.sale_item_id = i.id) AS access_codes
         FROM sale_items i LEFT JOIN products p ON p.id = i.product_id
        WHERE i.sale_id = $1 ORDER BY i.line_no`,
      [saleId],
    );
    return r.rows.map((i) => ({
      id: Number(i.id),
      lineNo: i.line_no,
      productId: i.product_id,
      gamingSessionId: i.gaming_session_id,
      description: i.description,
      sku: i.sku,
      quantityMilli: Number(i.quantity_milli),
      unitPriceCents: Number(i.unit_price_cents),
      discountCents: Number(i.discount_cents),
      taxRateBp: i.tax_rate_bp,
      taxCents: Number(i.tax_cents),
      lineTotalCents: Number(i.line_total_cents),
      refundedMilli: Number(i.refunded_milli),
      addonIds: (i.addons ?? []).map((a) => a.id),
      accessCodes: i.access_codes ?? [],
      offer:
        i.offer_group === null || i.offer_name === null
          ? null
          : { id: i.offer_id, name: i.offer_name, group: i.offer_group },
      addedAt: i.added_at ? i.added_at.toISOString() : null,
    }));
  }

  /**
   * 0.36.0: the PC minutes of this sale's offers that wait at their PC — sold for a PC, not used
   * yet. The till gives them to the PC as soon as the sale is paid (see `routes/sales.ts`).
   */
  async offerCredits(
    saleId: string,
  ): Promise<{ creditId: string; stationId: string; stationCode: string; minutes: number }[]> {
    const r = await this.pool.query<{
      id: string;
      station_id: string;
      code: string;
      minutes_remaining: number;
    }>(
      `SELECT c.id, c.station_id, s.code, c.minutes_remaining
         FROM time_credits c
         JOIN sale_items i ON i.id = c.sale_item_id
         JOIN stations s ON s.id = c.station_id
        WHERE c.sale_id = $1 AND i.offer_group IS NOT NULL
          AND c.cancelled_at IS NULL AND c.minutes_remaining > 0
        ORDER BY i.line_no`,
      [saleId],
    );
    return r.rows.map((x) => ({
      creditId: x.id,
      stationId: x.station_id,
      stationCode: x.code,
      minutes: x.minutes_remaining,
    }));
  }

  private async payments(saleId: string, db: Queryable): Promise<SalePaymentSummary[]> {
    const r = await db.query<{
      id: string;
      kind: 'sale' | 'refund';
      method: string;
      amount_cents: string;
      reference: string | null;
      received_at: Date;
    }>(
      `SELECT id, kind, method, amount_cents::text, reference, received_at FROM payments
        WHERE sale_id = $1 ORDER BY received_at, id`,
      [saleId],
    );
    return r.rows.map((p) => ({
      id: p.id,
      kind: p.kind,
      method: p.method,
      amountCents: Number(p.amount_cents),
      reference: p.reference,
      receivedAt: p.received_at.toISOString(),
    }));
  }

  private async refunds(saleId: string, db: Queryable): Promise<RefundSummary[]> {
    const r = await db.query<{
      id: string;
      refund_no: string | null;
      total_cents: string;
      reason: string;
      restock: boolean;
      method: string | null;
      created_by_name: string | null;
      created_at: Date;
      items: { sale_item_id: string; quantity_milli: string; amount_cents: string }[] | null;
    }>(
      `SELECT r.id, r.refund_no, r.total_cents::text, r.reason, r.restock, u.full_name AS created_by_name, r.created_at,
              (SELECT method FROM payments p WHERE p.refund_id = r.id LIMIT 1) AS method,
              (SELECT json_agg(json_build_object('sale_item_id', ri.sale_item_id, 'quantity_milli', ri.quantity_milli,
                                                 'amount_cents', ri.amount_cents))
                 FROM refund_items ri WHERE ri.refund_id = r.id) AS items
         FROM refunds r LEFT JOIN users u ON u.id = r.created_by
        WHERE r.sale_id = $1 ORDER BY r.created_at`,
      [saleId],
    );
    return r.rows.map((x) => ({
      id: x.id,
      refundNo: x.refund_no,
      totalCents: Number(x.total_cents),
      reason: x.reason,
      restock: x.restock,
      method: x.method ?? 'cash',
      createdByName: x.created_by_name,
      createdAt: x.created_at.toISOString(),
      items: (x.items ?? []).map((i) => ({
        saleItemId: Number(i.sale_item_id),
        quantityMilli: Number(i.quantity_milli),
        amountCents: Number(i.amount_cents),
      })),
    }));
  }

  /**
   * The price of PC time bought without a PC: the rule for every PC, at this moment (0.20.8).
   * 0.42.0: for a member, at his level's price for an hour (`member` says so).
   */
  async quoteTime(minutes: number, customerId?: string) {
    const q = await this.sessions.quote({
      stationId: '',
      billingMode: 'prepaid',
      minutes,
      ...(customerId ? { customerId } : {}),
    });
    return {
      minutes,
      priceCents: q.priceCents,
      rule: q.rule?.name ?? null,
      rateCentsPerHour: q.terms.rateCentsPerHour,
      member: q.member ?? null,
    };
  }

  async list(query: SaleListQuery): Promise<SalesListResponse> {
    const where: string[] = [];
    const values: unknown[] = [];
    if (query.status) {
      values.push(query.status);
      where.push(`s.status = $${values.length}`);
    } else {
      where.push(`s.status <> 'void'`);
    }
    if (query.source) {
      values.push(query.source);
      where.push(`s.source = $${values.length}`);
    }
    if (query.cashierId) {
      values.push(query.cashierId);
      where.push(`s.cashier_user_id = $${values.length}`);
    }
    if (query.customerId) {
      values.push(query.customerId);
      where.push(`s.customer_id = $${values.length}`);
    }
    if (query.kind === 'time') {
      where.push('EXISTS (SELECT 1 FROM time_credits tk WHERE tk.sale_id = s.id)');
    } else if (query.kind === 'refund') {
      where.push('s.refunded_cents > 0');
    }
    if (query.tender === 'staff') {
      where.push(
        "EXISTS (SELECT 1 FROM payments sp WHERE sp.sale_id = s.id AND sp.method = 'staff')",
      );
    }
    if (query.q) {
      values.push(`%${query.q.toUpperCase()}%`);
      where.push(`upper(COALESCE(s.receipt_no, '')) LIKE $${values.length}`);
    }
    if (query.from) {
      values.push(query.from);
      where.push(`COALESCE(s.completed_at, s.created_at) >= $${values.length}`);
    }
    if (query.to) {
      values.push(query.to);
      where.push(`COALESCE(s.completed_at, s.created_at) <= $${values.length}`);
    }
    const clause = `WHERE ${where.join(' AND ')}`;
    const summary = await this.pool.query<{
      n: string;
      total: string;
      refunded: string;
      minutes_sold: string;
      minutes_used: string;
    }>(
      `SELECT count(*)::text AS n,
              COALESCE(sum(CASE WHEN s.status <> 'suspended' THEN s.total_cents ELSE 0 END), 0)::text AS total,
              COALESCE(sum(s.refunded_cents), 0)::text AS refunded,
              COALESCE(sum((SELECT COALESCE(sum(tc.minutes_total), 0) FROM time_credits tc
                             WHERE tc.sale_id = s.id AND tc.cancelled_at IS NULL)), 0)::text AS minutes_sold,
              COALESCE(sum((SELECT COALESCE(sum(tc.minutes_total - tc.minutes_remaining), 0) FROM time_credits tc
                             WHERE tc.sale_id = s.id AND tc.cancelled_at IS NULL)), 0)::text AS minutes_used
         FROM sales s ${clause}`,
      values,
    );
    values.push(query.pageSize, (query.page - 1) * query.pageSize);
    const rows = await this.pool.query<SaleRow>(
      `${SALE_SELECT} ${clause} ORDER BY COALESCE(s.completed_at, s.created_at) DESC
        LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    return {
      items: rows.rows.map(mapSale),
      total: Number(summary.rows[0]!.n),
      page: query.page,
      pageSize: query.pageSize,
      summary: {
        count: Number(summary.rows[0]!.n),
        totalCents: Number(summary.rows[0]!.total),
        refundedCents: Number(summary.rows[0]!.refunded),
        minutesSold: Number(summary.rows[0]!.minutes_sold),
        minutesUsed: Number(summary.rows[0]!.minutes_used),
      },
    };
  }

  async receipt(id: string, actor: AuditActor, reprint: boolean): Promise<ReceiptData> {
    const sale = await this.getById(id);
    if (sale.status === 'suspended' || sale.status === 'void')
      throw conflict('This sale has no receipt');
    const s = await this.settings.getAll();
    if (reprint) {
      await this.pool.query(
        `INSERT INTO print_jobs (document_type, document_id, is_reprint, printed_by, status) VALUES ('receipt', $1, true, $2, 'printed')`,
        [id, actor.userId ?? null],
      );
      await recordAudit(this.pool, actor, {
        action: 'sale.receipt.reprinted',
        entityType: 'sale',
        entityId: id,
        details: { receiptNo: sale.receiptNo },
      });
    }
    return {
      business: {
        name: s['business.name'],
        legalName: s['business.legal_name'],
        address: s['business.address'],
        city: s['business.city'],
        phone: s['business.phone'],
        taxId: s['business.tax_id'],
        footer: s['business.receipt_footer'],
      },
      sale,
      currency: s['locale.currency'],
      widthMm: s['pos.receipt_width_mm'],
      autoPrint: s['pos.auto_print_receipt'],
      autoFinishSeconds: s['pos.auto_finish_seconds'],
      printedAt: new Date().toISOString(),
      isReprint: reprint,
    };
  }

  // ─── Writes ─────────────────────────────────────────────────────────────────

  /** Completes a sale (items + payments) in one transaction. */
  async create(input: CreateSaleRequest, actor: SaleActor): Promise<SaleDetail> {
    // 0.28.0: a staff purchase is not a sale any more; it is recorded with POST /staff-purchases.
    if (input.staff || input.payments.some((p) => p.method === 'staff')) {
      throw badRequest('A staff purchase is recorded with POST /staff-purchases', {
        code: 'STAFF_MOVED',
      });
    }
    if (input.offline) assertOfflineRules(input);
    if (input.clientRequestId) {
      const existing = await this.pool.query<{ id: string }>(
        'SELECT id FROM sales WHERE client_request_id = $1',
        [input.clientRequestId],
      );
      if (existing.rows[0]) return this.getById(existing.rows[0].id);
    }
    return withTransaction(this.pool, async (client) =>
      this.createInTransaction(client, input, actor),
    );
  }

  /**
   * Punkti 4 (0.28.0): syncs the sales a PC made offline, one transaction per sale, in order.
   * A sale that already reached the server (same clientRequestId) is reported as `duplicate`
   * and nothing is written again. A failed sale does not stop the others; it is reported with
   * its reason so the PC can show it for review.
   */
  async syncOffline(rawSales: unknown[], actor: SaleActor): Promise<SyncSaleResult[]> {
    const results: SyncSaleResult[] = [];
    for (const raw of rawSales) {
      const parsed = syncSaleItemSchema.safeParse(raw);
      if (!parsed.success) {
        const id = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
        results.push({
          clientRequestId: typeof id.clientRequestId === 'string' ? id.clientRequestId : '',
          localNumber:
            typeof (id.offline as Record<string, unknown> | undefined)?.localNumber === 'string'
              ? String((id.offline as Record<string, unknown>).localNumber)
              : '',
          status: 'failed',
          saleId: null,
          receiptNo: null,
          priceChanged: false,
          error: {
            code: 'INVALID_SALE',
            message: parsed.error.issues
              .map((i) => `${i.path.join('.') || 'sale'}: ${i.message}`)
              .join('; '),
          },
        });
        continue;
      }
      const sale = parsed.data as CreateSaleRequest;
      const offline = sale.offline!;
      const clientRequestId = sale.clientRequestId!;
      const base = {
        clientRequestId,
        localNumber: offline.localNumber,
        saleId: null,
        receiptNo: null,
        priceChanged: false,
      };
      try {
        const existing = await this.pool.query<{ id: string }>(
          'SELECT id FROM sales WHERE client_request_id = $1',
          [clientRequestId],
        );
        if (existing.rows[0]) {
          const done = await this.getById(existing.rows[0].id);
          results.push({
            ...base,
            status: 'duplicate',
            saleId: done.id,
            receiptNo: done.receiptNo,
            error: null,
          });
          continue;
        }
        const created = await this.create(sale, actor);
        const priced = await this.pool.query<{ price_changed: boolean }>(
          'SELECT price_changed FROM sales WHERE id = $1',
          [created.id],
        );
        results.push({
          ...base,
          status: 'created',
          saleId: created.id,
          receiptNo: created.receiptNo,
          priceChanged: priced.rows[0]?.price_changed ?? false,
          error: null,
        });
      } catch (err) {
        if (err instanceof AppError) {
          results.push({
            ...base,
            status: 'failed',
            // The business reason (details.code, e.g. OFFLINE_PRICES) is more useful than the HTTP class.
            error: {
              code: (err.details as { code?: string } | undefined)?.code ?? err.code,
              message: err.message,
            },
          });
        } else {
          throw err;
        }
      }
    }
    return results;
  }

  /**
   * The same completed sale, written inside a transaction the caller owns (orders from the PC
   * are accepted and sold atomically, 0.10.0). `fixedPrices` pins unit prices agreed earlier
   * (an order's snapshot) instead of the live shelf / promo price, and skips member discounts.
   */
  async createInTransaction(
    client: DbClient,
    input: CreateSaleRequest,
    actor: SaleActor,
    opts: { fixedPrices?: Map<string, number> } = {},
  ): Promise<SaleDetail> {
    if (input.clientRequestId) {
      const existing = await client.query<{ id: string }>(
        'SELECT id FROM sales WHERE client_request_id = $1',
        [input.clientRequestId],
      );
      if (existing.rows[0]) return this.getById(existing.rows[0].id, client);
    }
    // Customer first (see db/locks.ts): two sales on one tab at the same time queue instead of
    // deadlocking on the receipt number.
    await lockCustomers(client, input.customerId);
    const saleId = await this.insertSaleShell(client, input, actor, 'completed');
    const offline = input.offline;
    if (offline) {
      await client
        .query(
          `UPDATE sales SET local_number = $2, device_code = $3, offline_created_at = $4
            WHERE id = $1`,
          [saleId, offline.localNumber, offline.deviceCode, offline.createdAt],
        )
        .catch((err: { code?: string }) => {
          if (err.code === '23505')
            throw conflict('This local number was already synced', {
              field: 'localNumber',
              code: 'LOCAL_NUMBER_TAKEN',
            });
          throw err;
        });
    }
    // The prices the cashier saw win over the live prices (see `assertOfflineRules`).
    const fixedPrices = offline
      ? new Map(offline.unitPrices.map((u) => [u.productId, u.unitPriceCents]))
      : opts.fixedPrices;
    const claimPins: ClaimPin[] = [];
    await this.fillAndComplete(
      client,
      saleId,
      input,
      input.payments,
      actor,
      fixedPrices,
      input.staff,
      claimPins,
      Boolean(offline),
      input.accessCodes,
    );
    const sale = await this.getById(saleId, client);
    return claimPins.length > 0 ? { ...sale, claimPins } : sale;
  }

  /** Parks a sale (no stock change, no payment, no receipt number) to be completed later. */
  async suspend(input: SuspendSaleRequest, actor: SaleActor): Promise<SaleDetail> {
    if (!actor.permissions.has('pos.suspend')) throw forbidden('Missing permission: pos.suspend');
    // A parked sale is resumed as it was typed; PC time has no product to resume from, and its
    // credit is only made when the sale is paid. So it is completed or removed, never parked.
    if (input.items.some(isTimeItem)) {
      throw conflict('PC time cannot be parked — complete the sale or remove the PC time line', {
        code: 'TIME_NOT_PARKABLE',
      });
    }
    // 0.36.0: nor an offer — it is resumed as products at their own prices, and its minutes are
    // only given when the sale is paid.
    if (input.items.some(isOfferItem)) {
      throw conflict('An offer cannot be parked — complete the sale or remove the offer', {
        code: 'OFFER_NOT_PARKABLE',
      });
    }
    // 0.42.0: nor a membership or a member's free internet code — both are given when the sale is
    // paid, and a parked sale is resumed as plain products.
    if (input.items.some((i) => isMembershipItem(i) || isMemberWifiItem(i))) {
      throw conflict('A membership cannot be parked — complete the sale or remove the line', {
        code: 'MEMBERSHIP_NOT_PARKABLE',
      });
    }
    const given = input;
    return withTransaction(this.pool, async (client) => {
      const input: PlainSale = { ...given, items: given.items.filter(isPlainItem) };
      const saleId = await this.insertSaleShell(client, input, actor, 'suspended');
      const products = await this.loadProducts(client, productIdsOf(input.items), false);
      const timeLines = await this.priceTimeLines(client, input.items, new Date());
      // A parked sale is written without the member's product discount: it is resumed as it was
      // typed and the discount is worked out again when it is paid.
      const terms = await this.customerTerms(client, input.customerId);
      const totals = this.compute(
        input,
        products,
        actor,
        await this.defaultTaxRate(client),
        terms ? { ...terms, member: null } : null,
        undefined,
        timeLines,
      );
      await this.writeLines(client, saleId, input, products, totals, timeLines);
      await client.query(
        `UPDATE sales SET subtotal_cents = $2, discount_cents = $3, tax_cents = $4, total_cents = $5 WHERE id = $1`,
        [saleId, totals.subtotalCents, totals.discountCents, totals.taxCents, totals.totalCents],
      );
      await recordAudit(client, actor, {
        action: 'sale.suspended',
        entityType: 'sale',
        entityId: saleId,
        details: { items: input.items.length, totalCents: totals.totalCents },
      });
      return this.getById(saleId, client);
    });
  }

  /** Completes a suspended sale, replacing its lines with the submitted ones. */
  async completeSuspended(
    id: string,
    input: CreateSaleRequest,
    actor: SaleActor,
  ): Promise<SaleDetail> {
    return withTransaction(this.pool, async (client) => {
      const s = await client.query<{ status: string; client_request_id: string | null }>(
        'SELECT status, client_request_id FROM sales WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!s.rows[0]) throw notFound('Sale');
      // 0.34.0: the same request sent again (its answer was lost on the way) gets the sale it
      // already completed — with its internet codes — instead of an error.
      if (
        s.rows[0].status !== 'suspended' &&
        s.rows[0].status !== 'void' &&
        input.clientRequestId &&
        s.rows[0].client_request_id === input.clientRequestId
      ) {
        return this.getById(id, client);
      }
      if (s.rows[0].status !== 'suspended') throw conflict('Only suspended sales can be completed');
      await client.query('DELETE FROM sale_items WHERE sale_id = $1', [id]);
      await client.query(
        `UPDATE sales SET cashier_user_id = $2, customer_id = $3, notes = $4, client_request_id = COALESCE($5, client_request_id)
          WHERE id = $1`,
        [id, actor.userId, input.customerId, input.notes ?? null, input.clientRequestId ?? null],
      );
      await this.fillAndComplete(
        client,
        id,
        input,
        input.payments,
        actor,
        undefined,
        false,
        [],
        false,
        input.accessCodes,
      );
      return this.getById(id, client);
    });
  }

  async voidSuspended(id: string, actor: SaleActor): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      const r = await client.query(
        `UPDATE sales SET status = 'void' WHERE id = $1 AND status = 'suspended'`,
        [id],
      );
      if (!r.rowCount) throw conflict('Only suspended sales can be voided');
      await recordAudit(client, actor, { action: 'sale.voided', entityType: 'sale', entityId: id });
    });
  }

  async refund(saleId: string, input: RefundRequest, actor: SaleActor): Promise<SaleDetail> {
    if (!actor.permissions.has('pos.refund')) throw forbidden('Missing permission: pos.refund');
    return withTransaction(this.pool, async (client) => {
      const sale = await client.query<{
        status: string;
        discount_cents: string;
        total_cents: string;
        refunded_cents: string;
        receipt_no: string | null;
        customer_id: string | null;
      }>(
        'SELECT status, discount_cents::text, total_cents::text, refunded_cents::text, receipt_no, customer_id FROM sales WHERE id = $1 FOR UPDATE',
        [saleId],
      );
      if (!sale.rows[0]) throw notFound('Sale');
      if (sale.rows[0].status !== 'completed' && sale.rows[0].status !== 'partially_refunded') {
        throw conflict('This sale cannot be refunded');
      }
      // A staff purchase took no money, so there is no money to give back (0.20.7).
      const staffSale = await client.query(
        "SELECT 1 FROM payments WHERE sale_id = $1 AND method = 'staff' LIMIT 1",
        [saleId],
      );
      if (staffSale.rows[0]) throw conflict('A staff purchase cannot be refunded');
      const lines = await client.query<{
        id: string;
        product_id: string | null;
        quantity_milli: string;
        line_total_cents: string;
        refunded_milli: string;
        refunded_cents: string;
        track_stock: boolean | null;
        kind: ProductKind | null;
      }>(
        `SELECT i.id::text, i.product_id, i.quantity_milli::text, i.line_total_cents::text, i.refunded_milli::text,
                COALESCE((SELECT sum(ri.amount_cents) FROM refund_items ri WHERE ri.sale_item_id = i.id), 0)::text AS refunded_cents,
                p.track_stock, p.kind
           FROM sale_items i LEFT JOIN products p ON p.id = i.product_id
          WHERE i.sale_id = $1 ORDER BY i.line_no FOR UPDATE OF i`,
        [saleId],
      );
      const allocation = allocateProportionally(
        Number(sale.rows[0].discount_cents),
        lines.rows.map((l) => Number(l.line_total_cents)),
      );
      const now = new Date();
      const refundNo = await nextDocumentNumber(client, 'refund', now);
      const refundId = (
        await client.query<{ id: string }>(
          `INSERT INTO refunds (refund_no, sale_id, total_cents, reason, restock, created_by, authorized_by)
           VALUES ($1, $2, 1, $3, $4, $5, $5) RETURNING id`,
          [refundNo, saleId, input.reason, input.restock, actor.userId],
        )
      ).rows[0]!.id;
      let total = 0;
      for (const item of input.items) {
        const idx = lines.rows.findIndex((l) => Number(l.id) === item.saleItemId);
        if (idx < 0) throw badRequest(`Line ${item.saleItemId} does not belong to this sale`);
        const line = lines.rows[idx]!;
        // PC time sold on this line: refused once any of it was used; otherwise the credit goes.
        await this.timeCredits.cancelForSaleItem(client, Number(line.id), actor);
        // 0.42.0: a membership sold on this line no longer counts (see `cancelForSaleItem`).
        await this.memberships?.cancelForSaleItem(client, Number(line.id), actor);
        const remainingMilli = Number(line.quantity_milli) - Number(line.refunded_milli);
        if (item.quantityMilli > remainingMilli) {
          throw conflict('Refund quantity exceeds what was sold', {
            saleItemId: item.saleItemId,
            remainingMilli,
          });
        }
        const amount = refundAmountForQuantity(
          {
            lineTotalCents: Number(line.line_total_cents),
            allocatedSaleDiscountCents: allocation[idx]!,
            quantityMilli: Number(line.quantity_milli),
          },
          Number(line.refunded_cents),
          item.quantityMilli,
        );
        await client.query(
          'INSERT INTO refund_items (refund_id, sale_item_id, quantity_milli, amount_cents) VALUES ($1, $2, $3, $4)',
          [refundId, item.saleItemId, item.quantityMilli, amount],
        );
        await client.query(
          'UPDATE sale_items SET refunded_milli = refunded_milli + $2 WHERE id = $1',
          [item.saleItemId, item.quantityMilli],
        );
        // 0.34.0: the money of an internet access line can be given back, but its code was handed
        // out and may have been used: it stays sold and never returns to the stock.
        if (
          input.restock &&
          line.product_id &&
          line.track_stock &&
          line.kind !== 'internet_access'
        ) {
          await applyMovement(client, {
            productId: line.product_id,
            type: 'sale_return',
            delta: item.quantityMilli,
            unitCostCents: null,
            reason: input.reason,
            referenceType: 'refund',
            referenceId: refundId,
            actorUserId: actor.userId,
            allowNegative: true,
          });
        }
        total += amount;
      }
      if (total <= 0) throw badRequest('Nothing left to refund on these lines');
      await client.query('UPDATE refunds SET total_cents = $2 WHERE id = $1', [refundId, total]);
      // Cash refunds leave the drawer of the shift that is open now (not the original sale's).
      const refundShiftId = await this.cash.attachTender(client, {
        method: input.method,
        amountCents: -total,
        type: 'refund',
        referenceType: 'refund',
        referenceId: refundId,
        reason: `${refundNo} · ${input.reason}`,
        actorUserId: actor.userId,
      });
      await client.query(
        `INSERT INTO payments (kind, method, amount_cents, sale_id, refund_id, customer_id, shift_id, received_at, created_by)
         VALUES ('refund', $1, $2, $3, $4, $5, $6, $7, $8)`,
        [
          input.method,
          total,
          saleId,
          refundId,
          sale.rows[0].customer_id,
          refundShiftId,
          now,
          actor.userId,
        ],
      );
      // Refunded onto the customer's balance (0.11.0) instead of out of the drawer.
      if (input.method === 'wallet') {
        await this.wallet.creditBack(client, {
          customerId: sale.rows[0].customer_id,
          amountCents: total,
          refundId,
          note: `${refundNo} · ${sale.rows[0].receipt_no ?? ''}`.trim(),
          actor,
        });
      }
      const refundedCents = Number(sale.rows[0].refunded_cents) + total;
      const fully = await client.query<{ open: string }>(
        `SELECT count(*)::text AS open FROM sale_items WHERE sale_id = $1 AND refunded_milli < quantity_milli`,
        [saleId],
      );
      const status =
        Number(fully.rows[0]!.open) === 0 || refundedCents >= Number(sale.rows[0].total_cents)
          ? 'refunded'
          : 'partially_refunded';
      await client.query('UPDATE sales SET refunded_cents = $2, status = $3 WHERE id = $1', [
        saleId,
        refundedCents,
        status,
      ]);
      await recordAudit(client, actor, {
        action: 'sale.refunded',
        entityType: 'sale',
        entityId: saleId,
        details: {
          refundNo,
          receiptNo: sale.rows[0].receipt_no,
          totalCents: total,
          reason: input.reason,
          restock: input.restock,
        },
        severity: 'warning',
      });
      return this.getById(saleId, client);
    });
  }

  // ─── Internals ──────────────────────────────────────────────────────────────

  private async defaultTaxRate(db: Queryable): Promise<number> {
    const r = await db.query<{ rate_bp: number }>(
      'SELECT rate_bp FROM tax_categories WHERE is_default LIMIT 1',
    );
    return r.rows[0]?.rate_bp ?? (await this.settings.get('tax.default_rate_bp'));
  }

  private async insertSaleShell(
    client: DbClient,
    input: SuspendSaleRequest,
    actor: SaleActor,
    status: 'completed' | 'suspended',
  ): Promise<string> {
    const r = await client
      .query<{ id: string }>(
        `INSERT INTO sales (status, source, customer_id, cashier_user_id, notes, client_request_id)
         VALUES ($1, 'retail', $2, $3, $4, $5) RETURNING id`,
        [
          status,
          input.customerId,
          actor.userId,
          input.notes ?? null,
          input.clientRequestId ?? null,
        ],
      )
      .catch((err: { code?: string }) => {
        if (err.code === '23505')
          throw conflict('This sale was already submitted', { field: 'clientRequestId' });
        throw err;
      });
    return r.rows[0]!.id;
  }

  /** Locks and loads the products of a sale in a stable order (prevents cashier deadlocks). */
  private async loadProducts(
    client: DbClient,
    ids: string[],
    lock: boolean,
  ): Promise<Map<string, ProductForSale>> {
    const unique = [...new Set(ids)].sort();
    const r = await client.query<ProductForSale>(
      `SELECT p.id, p.name, p.kind, p.sku, p.selling_price_cents, p.price_includes_tax, p.average_cost_cents, p.purchase_cost_cents,
             p.average_cost_mills, p.purchase_cost_mills,
              p.track_stock, p.allow_negative_stock, p.is_active, tc.rate_bp AS tax_rate_bp,
              ${ACTIVE_PROMO_SQL('p')} AS promo_price_cents,
              ${ACTIVE_PROMO_CREDIT_SQL('p')} AS promo_allow_on_credit
         FROM products p LEFT JOIN tax_categories tc ON tc.id = p.tax_category_id
        WHERE p.id = ANY($1::uuid[]) ORDER BY p.id ${lock ? 'FOR UPDATE OF p' : ''}`,
      [unique],
    );
    const map = new Map(r.rows.map((p) => [p.id, p]));
    if (unique.length > 0) {
      const extras = await client.query<AddonForSale & { product_id: string }>(
        `SELECT id, product_id, name, price_cents FROM product_addons
          WHERE product_id = ANY($1::uuid[]) ORDER BY sort_order, created_at`,
        [unique],
      );
      for (const a of extras.rows) {
        const p = map.get(a.product_id);
        if (p) (p.addons ??= []).push({ id: a.id, name: a.name, price_cents: a.price_cents });
      }
    }
    for (const id of unique) {
      const p = map.get(id);
      if (!p) throw notFound(`Product ${id}`);
      if (!p.is_active)
        throw conflict(`${p.name} is archived and cannot be sold`, { productId: id });
    }
    return map;
  }

  /**
   * Prices and tax always come from the product rows — a live promo (Admin › Ads) replaces the
   * regular price, so the screen, the shelf and the receipt agree. Cashier-entered discounts need
   * `pos.discount`; a customer's configured default discount (`customers.discount_bp`) is applied by
   * the server itself when no explicit sale discount was entered — it was authorised when the
   * customer record was set up, so no extra permission is required.
   */
  private compute(
    input: PlainSale,
    products: Map<string, ProductForSale>,
    actor: SaleActor,
    defaultRate: number,
    customer: CustomerTerms | null,
    fixedPrices: Map<string, number> | undefined,
    timeLines: TimeLines,
    staff = false,
    offerLines: OfferLines = new Map(),
    membershipLines: MembershipLines = new Map(),
    creditSale = false,
  ) {
    const hasDiscount = input.discountCents > 0 || input.items.some((i) => i.discountCents > 0);
    if (staff && hasDiscount) {
      throw badRequest('A staff purchase cannot carry a discount', { code: 'STAFF_DISCOUNT' });
    }
    if (hasDiscount && !actor.permissions.has('pos.discount')) {
      throw forbidden('Discounts require the pos.discount permission');
    }
    if (fixedPrices || staff) customer = null;
    const lines = input.items.map((i, idx) => {
      if (isMembershipItem(i)) {
        // 0.42.0: a membership — the level's price (tax included, default rate), one unit.
        if (staff)
          throw badRequest('A staff purchase takes stock items only', { code: 'STAFF_ITEMS' });
        return {
          unitPriceCents: membershipLines.get(idx)!.type.priceCents,
          quantityMilli: 1000,
          discountCents: i.discountCents,
          taxRateBp: defaultRate,
          priceIncludesTax: true,
        };
      }
      if (isTimeItem(i)) {
        // PC time: the station's quoted price (tax included, default rate), one unit. Free for
        // staff (0.20.7).
        return {
          unitPriceCents: staff ? 0 : timeLines.get(idx)!.priceCents,
          quantityMilli: 1000,
          discountCents: i.discountCents,
          taxRateBp: defaultRate,
          priceIncludesTax: true,
        };
      }
      if (!('productId' in i)) {
        // A staff purchase is priced at cost, so it can only take stock items (0.20.7).
        if (staff)
          throw badRequest('A staff purchase takes stock items only', { code: 'STAFF_ITEMS' });
        // Off-inventory line: the typed price, the default tax, prices include tax.
        return {
          unitPriceCents: i.unitPriceCents,
          quantityMilli: i.quantityMilli,
          discountCents: i.discountCents,
          taxRateBp: defaultRate,
          priceIncludesTax: true,
        };
      }
      const p = products.get(i.productId)!;
      const addonsCents = resolveAddons(p, i.addonIds).reduce((sum, a) => sum + a.priceCents, 0);
      if (staff) {
        // Staff pay the purchase cost, with no add-ons and no promo (0.20.7).
        return {
          unitPriceCents: Number(p.purchase_cost_cents),
          quantityMilli: i.quantityMilli,
          discountCents: 0,
          taxRateBp: p.tax_rate_bp ?? defaultRate,
          priceIncludesTax: p.price_includes_tax,
        };
      }
      const extrasCents = addonsCents;
      // A till may have shown an old price when a promotion started or ended. Never silently
      // settle a different amount; fixed-price offline sales and PC orders retain their snapshots.
      if (
        !fixedPrices &&
        !i.memberWifi &&
        i.expectedPriceCents !== undefined &&
        i.expectedPriceCents !==
          Number(
            creditSale && !p.promo_allow_on_credit
              ? p.selling_price_cents
              : (p.promo_price_cents ?? p.selling_price_cents),
          )
      ) {
        throw conflict('Product price changed; refresh the cart before taking payment', {
          code: 'PRICE_CHANGED',
          productId: i.productId,
          productName: p.name,
        });
      }
      if (i.memberWifi) {
        // 0.42.0: the member's free internet code of the day (checked in `fillAndComplete`).
        return {
          unitPriceCents: 0,
          quantityMilli: i.quantityMilli,
          discountCents: 0,
          taxRateBp: p.tax_rate_bp ?? defaultRate,
          priceIncludesTax: p.price_includes_tax,
        };
      }
      return {
        unitPriceCents:
          (fixedPrices?.get(i.productId) ??
            Number(
              creditSale && !p.promo_allow_on_credit
                ? p.selling_price_cents
                : (p.promo_price_cents ?? p.selling_price_cents),
            )) + extrasCents,
        quantityMilli: i.quantityMilli,
        discountCents: i.discountCents,
        taxRateBp: p.tax_rate_bp ?? defaultRate,
        priceIncludesTax: p.price_includes_tax,
      };
    });
    try {
      // 0.36.0: the lines of one offer together cost the offer's price. It is shared among them
      // by what each costs outside the offer (its product price, the PC's quote for the time),
      // so every line keeps its own tax rate, cost and report. The share is tax included.
      const groups = new Map<number, number[]>();
      for (const [idx, offer] of offerLines) {
        const members = groups.get(offer.group) ?? [];
        members.push(idx);
        groups.set(offer.group, members);
      }
      if (groups.size > 0) {
        const outside = computeSale(lines, 0).lines;
        for (const members of groups.values()) {
          const shares = shareOfferPrice(
            offerLines.get(members[0]!)!.priceCents,
            members.map((idx) => outside[idx]!.lineTotalCents),
          );
          for (const [k, idx] of members.entries()) {
            const line = lines[idx]!;
            lines[idx] = {
              ...line,
              ...offerLinePrice(shares[k]!, line.quantityMilli),
              priceIncludesTax: true,
            };
          }
        }
      }
      // 0.42.0: a member's discount on products — a percentage off each product line of its own
      // (never PC time, a membership, the lines of an offer or the free internet code), so every
      // line keeps the tax and the refund of what it really cost. Like the customer's own
      // discount it gives way to what the cashier typed: nothing on a line that has a discount,
      // nothing at all when the sale has one.
      const memberBp = customer?.member?.productDiscountBp ?? 0;
      let memberProductDiscountCents = 0;
      if (memberBp > 0 && input.discountCents === 0) {
        const outside = computeSale(lines, 0).lines;
        for (const [idx, item] of input.items.entries()) {
          if (!('productId' in item) || item.memberWifi || offerLines.has(idx)) continue;
          if (item.discountCents > 0) continue;
          const off = memberLineDiscountCents(outside[idx]!.grossCents, memberBp);
          if (off <= 0) continue;
          lines[idx] = { ...lines[idx]!, discountCents: off };
          memberProductDiscountCents += off;
        }
      }
      let totals = computeSale(lines, input.discountCents);
      // The customer's own discount on the whole sale — not on top of a level's product discount.
      const memberDiscount =
        customer && memberBp === 0
          ? customerDiscountCents(totals.subtotalCents, customer.discountBp, input.discountCents)
          : 0;
      if (memberDiscount > 0) totals = computeSale(lines, memberDiscount);
      return { ...totals, cashierDiscount: hasDiscount, memberProductDiscountCents };
    } catch (err) {
      if (err instanceof SaleMathError) throw badRequest(err.message, { code: err.code });
      throw err;
    }
  }

  /** Loads the customer attached to a sale; blocked or archived customers cannot buy. */
  private async customerTerms(
    client: DbClient,
    customerId: string | null | undefined,
  ): Promise<CustomerTerms | null> {
    if (!customerId) return null;
    const r = await client.query<{ status: string; discount_bp: number; name: string }>(
      'SELECT status, discount_bp, name FROM customers WHERE id = $1',
      [customerId],
    );
    const c = r.rows[0];
    if (!c) throw notFound('Customer');
    if (c.status !== 'active')
      throw conflict(`Customer ${c.name} is ${c.status} and cannot be attached to a sale`, {
        field: 'customerId',
        code: 'CUSTOMER_NOT_ACTIVE',
      });
    return {
      discountBp: Number(c.discount_bp),
      member: (await this.memberships?.benefitsOf(customerId, client)) ?? null,
    };
  }

  private async writeLines(
    client: DbClient,
    saleId: string,
    input: PlainSale,
    products: Map<string, ProductForSale>,
    totals: ReturnType<typeof computeSale>,
    timeLines: TimeLines,
    offerLines: OfferLines = new Map(),
    membershipLines: MembershipLines = new Map(),
  ): Promise<Map<number, number>> {
    const saleItemIds = new Map<number, number>();
    for (const [i, line] of totals.lines.entries()) {
      const item = input.items[i]!;
      const time = timeLines.get(i);
      const offer = offerLines.get(i) ?? null;
      const membership = membershipLines.get(i) ?? null;
      // Off-inventory and PC-time lines book no product and no cost: their margin is the whole price.
      const p = 'productId' in item ? products.get(item.productId)! : null;
      // Unit cost in mills; the sale's cost is the line's cost in mills, rounded to the cent.
      const unitCostMills = p ? Number(p.average_cost_mills) || Number(p.purchase_cost_mills) : 0;
      const extras = p && 'addonIds' in item ? resolveAddons(p, item.addonIds) : [];
      // 0.36.1: the minutes of an offer sold at the desk read "60 min PC" under the offer's name
      // on the receipt, in any language; PC time sold on its own keeps its wording.
      const description = membership
        ? membership.description
        : time
          ? time.stationCode
            ? `${time.stationCode} · ${time.minutes} min`
            : offer
              ? `${time.minutes} min PC${time.holderName ? ` · ${time.holderName}` : ''}`
              : `PC time · ${time.minutes} min${time.holderName ? ` · ${time.holderName}` : ''}`
          : p
            ? [p.name, ...extras.map((a) => a.name)].join(' + ')
            : (item as FreeSaleItemInput).description;
      const r = await client.query<{ id: string }>(
        `INSERT INTO sale_items (sale_id, line_no, product_id, description, quantity_milli, unit_price_cents, discount_cents,
                                 tax_rate_bp, tax_cents, line_total_cents, cost_cents, addons,
                                 offer_id, offer_name, offer_group)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12::jsonb, $13, $14, $15) RETURNING id`,
        [
          saleId,
          i + 1,
          p?.id ?? null,
          description,
          line.quantityMilli,
          line.unitPriceCents,
          line.discountCents,
          line.taxRateBp,
          line.taxCents,
          line.lineTotalCents,
          multiplyMillsByQuantity(unitCostMills, line.quantityMilli),
          JSON.stringify(extras),
          offer?.offerId ?? null,
          offer?.name ?? null,
          offer?.group ?? null,
        ],
      );
      saleItemIds.set(i, Number(r.rows[0]!.id));
    }
    return saleItemIds;
  }

  /**
   * 0.36.0: opens up the offers of a request. Each offer is replaced, in its place, by one
   * product item per product of the offer and one PC-time item for its minutes (for the PC the
   * cashier chose, for a name without a PC, or — 0.36.1, neither given — for the desk to give to
   * any PC). `offerLines` says which of the resulting items
   * belong to which sold offer and what the offer costs; `compute` prices them from that.
   * Refused: an offer that is off the till, and an offer that has nothing left in it.
   */
  private async expandOffers(
    client: DbClient,
    items: readonly SaleItemInput[],
    staff: boolean,
  ): Promise<{ items: PlainSaleItem[]; offerLines: OfferLines }> {
    const offerLines: OfferLines = new Map();
    const ids = [...new Set(items.filter(isOfferItem).map((i) => i.offerId))].sort();
    if (ids.length === 0) return { items: items.filter(isPlainItem), offerLines };
    // A staff purchase is priced at cost: it takes stock items, never a priced bundle.
    if (staff) throw badRequest('A staff purchase takes stock items only', { code: 'STAFF_ITEMS' });
    const offers = await client.query<{
      id: string;
      name: string;
      price_cents: string;
      minutes: number;
      is_active: boolean;
    }>(
      `SELECT id, name, price_cents::text, minutes, is_active FROM offers
        WHERE id = ANY($1::uuid[]) ORDER BY id FOR SHARE`,
      [ids],
    );
    const parts = await client.query<{
      offer_id: string;
      product_id: string;
      quantity_milli: string;
    }>(
      `SELECT offer_id, product_id, quantity_milli::text FROM offer_items
        WHERE offer_id = ANY($1::uuid[]) ORDER BY sort_order, product_id`,
      [ids],
    );
    const byId = new Map(offers.rows.map((o) => [o.id, o]));
    const out: PlainSaleItem[] = [];
    let group = 0;
    for (const item of items) {
      if (!isOfferItem(item)) {
        out.push(item);
        continue;
      }
      const offer = byId.get(item.offerId);
      if (!offer) throw notFound('Offer');
      if (!offer.is_active)
        throw conflict(`${offer.name} is not on sale any more`, {
          code: 'OFFER_INACTIVE',
          offerId: offer.id,
        });
      const own = parts.rows.filter((part) => part.offer_id === offer.id);
      if (own.length === 0 && offer.minutes === 0)
        throw conflict(`${offer.name} has nothing in it`, {
          code: 'OFFER_EMPTY',
          offerId: offer.id,
        });
      group += 1;
      const line: OfferLine = {
        offerId: offer.id,
        name: offer.name,
        group,
        priceCents: Number(offer.price_cents),
      };
      for (const part of own) {
        offerLines.set(out.length, line);
        out.push({
          productId: part.product_id,
          quantityMilli: Number(part.quantity_milli),
          discountCents: 0,
          addonIds: [],
        });
      }
      if (offer.minutes > 0) {
        offerLines.set(out.length, line);
        out.push({
          ...(item.stationId ? { stationId: item.stationId } : {}),
          ...(!item.stationId && item.holderName ? { holderName: item.holderName } : {}),
          minutes: offer.minutes,
          discountCents: 0,
        });
      }
    }
    if (out.length > MAX_SALE_LINES)
      throw badRequest('This sale has too many lines', { code: 'TOO_MANY_LINES' });
    return { items: out, offerLines };
  }

  /**
   * 0.19.0: prices every PC-time line at the station's own quote, right now, and checks the PC
   * exists. The client's price is never used.
   */
  private async priceTimeLines(
    client: DbClient,
    items: readonly SaleItemInput[],
    at: Date,
    /**
     * 0.42.0: the sale's customer — a member buys the minutes at his level's price for an hour.
     * The minutes inside an offer are part of the offer's one price and are left as they are.
     */
    member: { customerId: string | null | undefined; offerLines: OfferLines } = {
      customerId: null,
      offerLines: new Map(),
    },
  ): Promise<TimeLines> {
    const out: TimeLines = new Map();
    for (const [idx, item] of items.entries()) {
      if (!isTimeItem(item)) continue;
      const forCustomer =
        member.customerId && !member.offerLines.has(idx) ? { customerId: member.customerId } : {};
      if (!item.stationId) {
        // No PC chosen (0.20.8): the rule that applies to every PC, at this moment.
        const quote = await this.sessions.quote(
          { stationId: '', billingMode: 'prepaid', minutes: item.minutes, ...forCustomer },
          at,
        );
        out.set(idx, {
          stationId: null,
          stationCode: null,
          holderName: item.holderName ?? null,
          minutes: item.minutes,
          priceCents: quote.priceCents,
        });
        continue;
      }
      const st = await client.query<{ code: string }>('SELECT code FROM stations WHERE id = $1', [
        item.stationId,
      ]);
      if (!st.rows[0]) throw notFound('PC');
      const quote = await this.sessions.quote(
        {
          stationId: item.stationId,
          billingMode: 'prepaid',
          minutes: item.minutes,
          ...forCustomer,
        },
        at,
      );
      out.set(idx, {
        stationId: item.stationId,
        stationCode: st.rows[0].code,
        holderName: null,
        minutes: item.minutes,
        priceCents: quote.priceCents,
      });
    }
    return out;
  }

  private async fillAndComplete(
    client: DbClient,
    saleId: string,
    given: SuspendSaleRequest,
    givenPayments: CreateSaleRequest['payments'],
    actor: SaleActor,
    fixedPrices?: Map<string, number>,
    staff = false,
    claimPins: ClaimPin[] = [],
    offline = false,
    /** 0.34.0: the till shows the internet access codes of this sale (see `createSaleSchema`). */
    showsAccessCodes = false,
  ): Promise<void> {
    // Commercial installations must have a verified online entitlement before finalizing.
    this.commercialGuard?.();
    // 0.36.0: from here on an offer is its products and its PC time, like any other lines.
    const { items, offerLines } = await this.expandOffers(client, given.items, staff);
    const input: PlainSale = { ...given, items };
    const products = await this.loadProducts(client, productIdsOf(input.items), true);
    assertAccessCodeRules(input.items, products, { offline, showsAccessCodes });
    // A sale on fixed prices (an order from a PC, an offline sale) and a staff purchase take
    // nothing from a membership: the prices were agreed elsewhere.
    const plain = !fixedPrices && !staff;
    const timeLines = await this.priceTimeLines(client, input.items, new Date(), {
      customerId: plain ? input.customerId : null,
      offerLines,
    });
    const membershipLines = await this.planMemberships(client, input, { staff, offline });
    await this.checkMemberWifi(client, input, products, { staff, offline });
    if (!staff && givenPayments.some((p) => p.method === 'staff')) {
      throw badRequest('The staff tender is only for a staff purchase', { code: 'PAYMENT' });
    }
    if (staff && givenPayments.length > 0) {
      throw badRequest('A staff purchase takes no payment', { code: 'STAFF_PAYMENT' });
    }
    // 0.19.0: installments are a way of paying a debt, so they only mean something on pay-later.
    if (givenPayments.some((p) => p.installments && p.method !== 'credit')) {
      throw badRequest('Installments apply to pay-later (on the tab) only', {
        code: 'INSTALLMENTS_CREDIT_ONLY',
      });
    }
    const totals = this.compute(
      input,
      products,
      actor,
      await this.defaultTaxRate(client),
      await this.customerTerms(client, input.customerId),
      fixedPrices,
      timeLines,
      staff,
      offerLines,
      membershipLines,
      givenPayments.some((payment) => payment.method === 'credit' && payment.amountCents > 0),
    );
    // A staff purchase is settled by the server: the whole total on the `staff` tender (nothing
    // when it is free), so the drawer and the customer's tab are never touched.
    const payments: CreateSaleRequest['payments'] = staff
      ? totals.totalCents > 0
        ? [{ method: 'staff', amountCents: totals.totalCents }]
        : []
      : givenPayments;
    if (!staff && payments.length === 0 && totals.totalCents > 0) {
      throw badRequest('A payment is required', { code: 'PAYMENT' });
    }
    let settled: { paidCents: number; changeCents: number };
    try {
      settled = settlePayments(totals.totalCents, payments);
    } catch (err) {
      if (err instanceof SaleMathError) throw badRequest(err.message, { code: 'PAYMENT' });
      throw err;
    }
    const saleItemIds = await this.writeLines(
      client,
      saleId,
      input,
      products,
      totals,
      timeLines,
      offerLines,
      membershipLines,
    );
    // 0.42.0: the membership that was sold belongs to the customer from now on, and today's free
    // internet code of a member is marked as given.
    for (const [idx, planned] of membershipLines) {
      await this.memberships!.applySale(client, {
        customerId: input.customerId!,
        planned,
        saleId,
        saleItemId: saleItemIds.get(idx)!,
        priceCents: totals.lines[idx]!.lineTotalCents,
        actor,
      });
    }
    for (const [idx, item] of input.items.entries()) {
      if (!('productId' in item) || !item.memberWifi) continue;
      await this.memberships!.recordWifi(client, {
        customerId: input.customerId!,
        productId: item.productId,
        saleId,
        saleItemId: saleItemIds.get(idx)!,
        actor,
      });
    }
    // PC time sold: one credit per time line, redeemed at that PC later (0.19.0).
    // The name the minutes belong to: the one typed for the line, else the customer's, else "Klient".
    const customerName = input.customerId
      ? ((
          await client.query<{ name: string }>('SELECT name FROM customers WHERE id = $1', [
            input.customerId,
          ])
        ).rows[0]?.name ?? null)
      : null;
    for (const [idx, time] of timeLines) {
      // 0.36.1: the minutes of an offer sold with one click — no PC, no name — wait at the desk
      // as paid time for any PC. No PIN: the desk gives them when a PC is started or gets more
      // time. They carry the customer's name when the sale has one.
      const atDesk = time.stationId === null && offerLines.has(idx) && !time.holderName;
      const created = await this.timeCredits.create(client, {
        saleId,
        saleItemId: saleItemIds.get(idx)!,
        stationId: time.stationId,
        holderName:
          time.stationId === null
            ? (time.holderName ?? customerName ?? (atDesk ? null : 'Klient'))
            : null,
        customerId: input.customerId,
        minutes: time.minutes,
        priceCents: totals.lines[idx]!.lineTotalCents,
        actor,
        pin: !atDesk,
      });
      if (created.pin !== null) {
        claimPins.push({
          creditId: created.creditId,
          holderName: time.holderName ?? customerName ?? 'Klient',
          minutes: time.minutes,
          pin: created.pin,
        });
      }
    }
    // Stock: aggregate per product (the same product may appear on several lines).
    const perProduct = new Map<string, number>();
    for (const item of input.items) {
      if (!('productId' in item)) continue;
      perProduct.set(item.productId, (perProduct.get(item.productId) ?? 0) + item.quantityMilli);
    }
    let accessCodesSold = 0;
    for (const [productId, qty] of [...perProduct.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const p = products.get(productId)!;
      if (!p.track_stock) continue;
      const internet = p.kind === 'internet_access';
      await applyMovement(client, {
        productId,
        type: 'sale',
        delta: -qty,
        unitCostCents: millsToCents(Number(p.average_cost_mills) || Number(p.purchase_cost_mills)),
        unitCostMills: Number(p.average_cost_mills) || Number(p.purchase_cost_mills),
        reason: null,
        referenceType: 'sale',
        referenceId: saleId,
        actorUserId: actor.userId,
        // An offline sale already left the shelf: the stock may go below zero until it is counted.
        // Internet access never does: there is no code to hand out below zero.
        allowNegative: !internet && (p.allow_negative_stock || offline),
        accessCodes: internet,
      });
      if (internet) {
        // 0.34.0: one code per unit, the oldest unused ones first, tied to the line they were sold on.
        const lineOfEachUnit: number[] = [];
        for (const [i, item] of input.items.entries()) {
          if (!('productId' in item) || item.productId !== productId) continue;
          for (let n = 0; n < item.quantityMilli / 1000; n += 1)
            lineOfEachUnit.push(saleItemIds.get(i)!);
        }
        await takeAccessCodes(client, {
          productId,
          productName: p.name,
          saleId,
          saleItemIds: lineOfEachUnit,
          soldBy: actor.userId,
        });
        accessCodesSold += lineOfEachUnit.length;
      }
    }
    if (offline && fixedPrices) {
      // Punkti 4: the price the cashier saw differs from the price on the server now → flag it.
      const changed = input.items.some((item) => {
        if (!('productId' in item)) return false;
        const p = products.get(item.productId);
        if (!p) return false;
        return (
          fixedPrices.get(item.productId) !== Number(p.promo_price_cents ?? p.selling_price_cents)
        );
      });
      if (changed)
        await client.query('UPDATE sales SET price_changed = true WHERE id = $1', [saleId]);
    }
    const now = new Date();
    const receiptNo = await nextDocumentNumber(client, 'receipt', now);
    // Cash register: the net cash that went into the drawer (cash tendered minus change given).
    const cashTendered = payments
      .filter((p) => p.method === 'cash')
      .reduce((acc, p) => acc + p.amountCents, 0);
    const shiftId = await this.cash.attachTender(client, {
      method: cashTendered > 0 ? 'cash' : (payments[0]?.method ?? 'other'),
      amountCents: cashTendered - settled.changeCents,
      type: 'sale',
      referenceType: 'sale',
      referenceId: saleId,
      reason: receiptNo,
      actorUserId: actor.userId,
    });
    // Tenders share the transaction timestamp; offset by 1 ms each so they list in entry order.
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
          new Date(now.getTime() + i),
          actor.userId,
        ],
      );
    }
    // "Pay later": the credit tenders become one debt on the customer's tab (validated there:
    // feature on, customer active, within the credit limit). The drawer never sees this money.
    const credit = payments.filter((p) => p.method === 'credit');
    if (credit.length) {
      await this.debts.open(client, {
        customerId: input.customerId,
        saleId,
        amountCents: credit.reduce((acc, p) => acc + p.amountCents, 0),
        dueDate: credit.find((p) => p.dueDate)?.dueDate ?? null,
        installmentCount: credit.find((p) => p.installments)?.installments ?? null,
        notes: receiptNo,
        actor,
      });
    }
    // Prepaid balance (0.11.0): taken from the customer's wallet, locked for the transaction.
    const fromWallet = payments
      .filter((p) => p.method === 'wallet')
      .reduce((acc, p) => acc + p.amountCents, 0);
    if (fromWallet > 0) {
      await this.wallet.spend(client, {
        customerId: input.customerId,
        amountCents: fromWallet,
        referenceType: 'sale',
        referenceId: saleId,
        note: receiptNo,
        actor,
      });
    }
    await client.query(
      `UPDATE sales SET status = 'completed', receipt_no = $2, subtotal_cents = $3, discount_cents = $4, tax_cents = $5,
              total_cents = $6, paid_cents = $7, change_cents = $8, discount_authorized_by = $9, completed_at = $10,
              shift_id = $11
        WHERE id = $1`,
      [
        saleId,
        receiptNo,
        totals.subtotalCents,
        totals.discountCents,
        totals.taxCents,
        totals.totalCents,
        settled.paidCents,
        settled.changeCents,
        totals.cashierDiscount ? actor.userId : null,
        now,
        shiftId,
      ],
    );
    // Queue product usage in the same transaction as the finalized sale (commercial opt-in only).
    await captureCompletedSale(client, saleId, commercialCaptureEnabled());
    await recordAudit(client, actor, {
      action: 'sale.completed',
      entityType: 'sale',
      entityId: saleId,
      details: {
        receiptNo,
        totalCents: totals.totalCents,
        discountCents: totals.discountCents,
        items: input.items.length,
        // 0.19.0: off-inventory lines are typed at the till — the audit keeps how many and what.
        freeItems: input.items.flatMap((i) =>
          'productId' in i || isTimeItem(i) || isMembershipItem(i)
            ? []
            : [{ description: i.description, unitPriceCents: i.unitPriceCents }],
        ),
        // 0.19.0: PC time sold at the till — each line's station and minutes.
        timeItems: input.items.flatMap((i) =>
          isTimeItem(i) ? [{ stationId: i.stationId, minutes: i.minutes }] : [],
        ),
        methods: [...new Set(payments.map((p) => p.method))],
        // 0.34.0: how many internet access codes left with this sale (the codes are on its lines).
        ...(accessCodesSold > 0 ? { accessCodes: accessCodesSold } : {}),
        // 0.42.0: what the customer's membership took off, and what it gave.
        ...(totals.memberProductDiscountCents > 0
          ? { memberProductDiscountCents: totals.memberProductDiscountCents }
          : {}),
        ...(membershipLines.size > 0
          ? { membership: [...membershipLines.values()][0]!.type.name }
          : {}),
        ...(input.items.some(isMemberWifiItem) ? { memberWifi: true } : {}),
      },
    });
  }

  /**
   * 0.42.0: the membership lines of a sale, checked and dated before anything is written. One a
   * sale, to the sale's customer; never offline (the customer row is on the server) and never on
   * a staff purchase.
   */
  private async planMemberships(
    client: DbClient,
    input: PlainSale,
    opts: { staff: boolean; offline: boolean },
  ): Promise<MembershipLines> {
    const lines: MembershipLines = new Map();
    for (const [idx, item] of input.items.entries()) {
      if (!isMembershipItem(item)) continue;
      if (opts.staff)
        throw badRequest('A staff purchase takes stock items only', { code: 'STAFF_ITEMS' });
      if (opts.offline)
        throw badRequest('An offline sale takes product lines only', { code: 'OFFLINE_ITEMS' });
      if (!this.memberships) throw conflict('Memberships are not available');
      if (lines.size > 0)
        throw badRequest('One membership a sale', { code: 'MEMBERSHIP_ONE_PER_SALE' });
      const planned = await this.memberships.planSale(client, {
        customerId: input.customerId,
        typeId: item.membershipTypeId,
      });
      // The receipt speaks the business language (as the customer display and the PCs do).
      const word =
        (await this.settings.get('locale.default_language')) === 'sq' ? 'Anëtarësi' : 'Membership';
      lines.set(idx, {
        ...planned,
        description: `${word} ${planned.type.name} → ${receiptDay(planned.period.endsOn)}`,
      });
    }
    return lines;
  }

  /**
   * 0.42.0: a line marked as the member's free internet code must be exactly that — one unit of
   * the package his level gives, once a day (`MembershipsService.assertWifiFree`).
   */
  private async checkMemberWifi(
    client: DbClient,
    input: PlainSale,
    products: Map<string, ProductForSale>,
    opts: { staff: boolean; offline: boolean },
  ): Promise<void> {
    const free = input.items.filter(isMemberWifiItem);
    if (free.length === 0) return;
    if (opts.staff)
      throw badRequest('A staff purchase takes stock items only', { code: 'STAFF_ITEMS' });
    if (opts.offline || !this.memberships)
      throw badRequest('The free internet code needs the server', { code: 'OFFLINE_ITEMS' });
    if (free.length > 1)
      throw conflict('One free internet code a day', { code: 'MEMBER_WIFI_USED' });
    const item = free[0]!;
    if (!('productId' in item)) return;
    const p = products.get(item.productId)!;
    if (p.kind !== 'internet_access')
      throw badRequest(`${p.name} is not an internet access package`, {
        code: 'MEMBER_WIFI_NOT_INTERNET',
      });
    if (item.quantityMilli !== 1000 || (item.addonIds?.length ?? 0) > 0)
      throw badRequest('The free internet code is one unit', {
        code: 'MEMBER_WIFI_ONE',
        field: 'quantityMilli',
      });
    await this.memberships.assertWifiFree(client, input.customerId, item.productId);
  }
}

/**
 * 0.34.0: what a sale with an internet access package must look like before anything is written.
 * Whole units only (one code each); never offline (the code comes from the server, the customer
 * would leave without one); and only from a till that shows the codes it is given.
 */
function assertAccessCodeRules(
  items: readonly SaleItemInput[],
  products: Map<string, ProductForSale>,
  opts: { offline: boolean; showsAccessCodes: boolean },
): void {
  for (const item of items) {
    if (!('productId' in item)) continue;
    const p = products.get(item.productId);
    if (!p || p.kind !== 'internet_access') continue;
    const details = { productId: p.id, productName: p.name };
    if (opts.offline) {
      throw badRequest(`${p.name} cannot be sold offline: its code comes from the server`, {
        code: 'OFFLINE_ACCESS_CODES',
        ...details,
      });
    }
    if (!opts.showsAccessCodes) {
      throw conflict(
        `${p.name} hands out an internet access code, and this program cannot show it. Update the program, or sell it from the Admin till.`,
        { code: 'ACCESS_CODES_NOT_SHOWN', ...details },
      );
    }
    if (item.quantityMilli % 1000 !== 0) {
      throw badRequest(`${p.name} is sold by the piece: one code each`, {
        code: 'ACCESS_CODES_WHOLE',
        field: 'quantityMilli',
        ...details,
      });
    }
  }
}
