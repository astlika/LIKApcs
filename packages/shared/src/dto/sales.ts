import { z } from 'zod';
import { MEMBERSHIP_DURATION_MAX, MEMBERSHIP_DURATION_UNITS } from '../memberships.js';
import { PAYMENT_METHODS } from './sessions.js';
import { SALE_PAYMENT_METHODS, patchOf, salePaymentInputSchema } from './common.js';
import { isoDate } from './common.js';
import { paginationQuerySchema, uuidSchema } from './common.js';
import type { DebtStatus } from './operations.js';
import type { MembershipDurationUnit } from '../memberships.js';
import type { Paginated } from './common.js';
import type { PaymentMethod, SessionSummary } from './sessions.js';
// ─── Sales ────────────────────────────────────────────────────────────────────

export const SALE_STATUSES = [
  'suspended',
  'completed',
  'partially_refunded',
  'refunded',
  'void',
] as const;
export type SaleStatus = (typeof SALE_STATUSES)[number];
/**
 * Methods money can actually be handed back with — and `wallet` (0.11.0): the refund / debt
 * repayment is settled against the customer's prepaid balance instead of the drawer.
 */
export const REFUND_METHODS = ['cash', 'card', 'bank_transfer', 'other', 'wallet'] as const;

/** A catalogue product: stock, tax and price come from the product row. */
export const productSaleItemSchema = z.object({
  productId: z.string().uuid(),
  quantityMilli: z.number().int().min(1).max(1_000_000_000),
  /** Price displayed at the till. If supplied, an online sale refuses a changed price. */
  expectedPriceCents: z.number().int().min(0).max(100_000_000).optional(),
  discountCents: z.number().int().min(0).max(100_000_000).default(0),
  /** 0.19.1: extras chosen for this line (ids from the product's `addons`). Each adds its price. */
  addonIds: z.array(z.string().uuid()).max(20).default([]),
  /**
   * 0.42.0: the member's free internet code of the day. The sale's customer must hold a level
   * that gives this very package, one unit, once a day — then the line costs nothing
   * (`409 MEMBER_WIFI_*` otherwise). Every other unit of the package is sold on a line of its own.
   */
  memberWifi: z.boolean().optional(),
});

/** 0.19.1: the extras of a product (Toast → cheese +0.50). Replaces the whole list on save. */
export const productAddonsSchema = z.object({
  addons: z
    .array(
      z.object({
        name: z.string().trim().min(1).max(60),
        priceCents: z.number().int().min(0).max(100_000_000),
      }),
    )
    .max(30),
});
export interface ProductAddonSummary {
  id: string;
  name: string;
  priceCents: number;
}

/**
 * 0.19.0: an off-inventory line ("free item") — a service or any sale without a product row:
 * a name and a price typed at the till. No stock moves, no cost is booked (COGS 0), and the line
 * is priced like the default-tax products (price includes tax).
 */
export const freeSaleItemSchema = z.object({
  description: z.string().trim().min(1).max(120),
  unitPriceCents: z.number().int().min(0).max(100_000_00),
  quantityMilli: z.number().int().min(1).max(1_000_000_000),
  discountCents: z.number().int().min(0).max(100_000_000).default(0),
});

/**
 * 0.19.0: prepaid PC time sold at the till — "PC 3 · 60 min". The price is the station's own
 * quote (the server prices it); the line creates a time credit that the desk redeems at that PC.
 */
export const timeSaleItemSchema = z.object({
  /** Optional since 0.20.8: without a PC the minutes belong to `holderName` and any PC can use them. */
  stationId: z.string().uuid().optional(),
  /** The name the PIN belongs to: the customer's, or a generic one such as "Klient". */
  holderName: z.string().trim().min(1).max(80).optional(),
  minutes: z
    .number()
    .int()
    .min(1)
    .max(24 * 60),
  discountCents: z.number().int().min(0).max(100_000_000).default(0),
});

/**
 * 0.36.0: an offer sold at the till — "Coca-Cola + 60 min" at one price (see `offers.ts`). The
 * server puts the offer's products and its PC time on the sale as lines of their own (stock, tax
 * and the time credit work as for any line) and shares the offer's price among them.
 * With PC time: `stationId` is the PC that gets the minutes — it starts, or its running session
 * gets them, as soon as the sale is paid. Without a PC and with a `holderName` the minutes belong
 * to that name and a PIN starts them at any PC, as with `timeSaleItemSchema`.
 * 0.36.1: with neither (the till sells an offer with one click) the minutes wait at the desk as
 * paid time for any PC — no PIN — and are given when a PC is started or gets more time.
 */
export const offerSaleItemSchema = z.object({
  offerId: z.string().uuid(),
  stationId: z.string().uuid().optional(),
  holderName: z.string().trim().min(1).max(80).optional(),
});

/**
 * 0.42.0: a membership sold at the till — the level's price, one per sale, to the sale's customer
 * (a sale with this line needs one). Paid, it gives the customer the level from today, or adds
 * its duration to the end of the same level when that is still valid. A refund of the line takes
 * it back.
 */
export const membershipSaleItemSchema = z.object({
  membershipTypeId: z.string().uuid(),
  discountCents: z.number().int().min(0).max(100_000_000).default(0),
});

export const saleItemInputSchema = z.union([
  productSaleItemSchema,
  freeSaleItemSchema,
  timeSaleItemSchema,
  offerSaleItemSchema,
  membershipSaleItemSchema,
]);
export type MembershipSaleItemInput = z.infer<typeof membershipSaleItemSchema>;
export type ProductSaleItemInput = z.infer<typeof productSaleItemSchema>;
export type FreeSaleItemInput = z.infer<typeof freeSaleItemSchema>;
export type TimeSaleItemInput = z.infer<typeof timeSaleItemSchema>;
export type OfferSaleItemInput = z.infer<typeof offerSaleItemSchema>;
export type SaleItemInput = z.infer<typeof saleItemInputSchema>;

/** 0.19.0: an open prepaid-time credit at a PC (see `GET /time-credits`). */
export interface TimeCreditSummary {
  id: string;
  /** null: the minutes can be used at any PC (0.20.8). */
  stationId: string | null;
  stationCode: string | null;
  holderName: string | null;
  /**
   * 0.36.1: the offer these minutes were sold with ("Coca-Cola + 60 min"), so the desk knows
   * them when a PC is started; null for PC time sold on its own.
   */
  offerName?: string | null;
  minutesTotal: number;
  minutesRemaining: number;
  saleId: string;
  createdAt: string;
}

/** A PIN printed once on the sale, so the customer can start the minutes at any PC. */
export interface ClaimPin {
  creditId: string;
  holderName: string;
  minutes: number;
  pin: string;
}

/** The PC side: the name and the PIN the customer types (0.20.8). */
export const timeClaimSchema = z.object({
  name: z.string().trim().min(1).max(80),
  pin: z.string().regex(/^\d{4}$/),
});
export type TimeClaimRequest = z.infer<typeof timeClaimSchema>;


const saleBody = {
  items: z.array(saleItemInputSchema).min(1).max(200),
  discountCents: z.number().int().min(0).max(100_000_000).default(0),
  customerId: z.string().uuid().nullable().default(null),
  notes: z.string().trim().max(500).optional(),
  clientRequestId: z.string().trim().min(8).max(80).optional(),
};
/**
 * Punkti 4, shtresa 1 (0.28.0): a POS sale made while this PC was offline. The PC numbers it
 * itself (`localNumber`, e.g. `PC2-000001`); the server gives the official receipt number when
 * it syncs. `unitPrices` are the prices the cashier saw. Only product lines, no customer tab,
 * no pay-later: those need the live server.
 */
export const offlineSaleSchema = z
  .object({
    deviceCode: z.string().regex(/^PC[1-9]\d{0,2}$/),
    localNumber: z.string().regex(/^PC[1-9]\d{0,2}-\d{6}$/),
    createdAt: z.string().datetime({ offset: true }),
    unitPrices: z
      .array(
        z.object({
          productId: z.string().uuid(),
          unitPriceCents: z.number().int().min(0).max(100_000_000),
        }),
      )
      .min(1)
      .max(200),
  })
  .refine((o) => o.localNumber.startsWith(`${o.deviceCode}-`), {
    message: 'localNumber must start with deviceCode',
    path: ['localNumber'],
  });
export type OfflineSaleInput = z.infer<typeof offlineSaleSchema>;

export const createSaleSchema = z.object({
  ...saleBody,
  /** Punkti 4: present only for a sale made offline (see `offlineSaleSchema`). */
  offline: offlineSaleSchema.optional(),
  /**
   * Staff purchase (0.20.7): the items are priced at their purchase cost, the PC time is free,
   * nothing is taken in money, and the stock goes out. The server sets the payment itself, so
   * `payments` must be empty for a staff purchase.
   */
  staff: z.boolean().default(false),
  payments: z.array(salePaymentInputSchema).max(10),
  /**
   * 0.34.0: this till shows the internet access codes of the sale it just made (`items[].accessCodes`).
   * A sale with an internet access product is refused without it, so a program that cannot show a
   * code never takes one out of the stock.
   */
  accessCodes: z.boolean().default(false),
});
export type CreateSaleRequest = z.infer<typeof createSaleSchema>;

/**
 * `POST /sales/sync` (0.28.0): the offline sales of one PC. Each sale is checked on its own
 * (the server reads `sales` as raw items), so one malformed sale is reported as `failed` and
 * never blocks the others.
 */
export const syncSalesEnvelopeSchema = z.object({
  sales: z.array(z.unknown()).min(1).max(50),
});
export const syncSaleItemSchema = createSaleSchema.refine(
  (s) => s.offline !== undefined && s.clientRequestId !== undefined,
  { message: 'an offline sale needs an offline block and a clientRequestId' },
);
export type SyncSalesRequest = z.infer<typeof syncSalesEnvelopeSchema>;

export interface SyncSaleResult {
  clientRequestId: string;
  localNumber: string;
  /** created: new sale · duplicate: already synced earlier (nothing written) · failed: see error */
  status: 'created' | 'duplicate' | 'failed';
  saleId: string | null;
  receiptNo: string | null;
  priceChanged: boolean;
  error: { code: string; message: string } | null;
}
export interface SyncSalesResponse {
  results: SyncSaleResult[];
}

/** `POST /staff-purchases` (0.28.0): stock items taken by staff at their purchase cost. */
export const staffPurchaseSchema = z.object({
  items: z
    .array(
      z.object({
        productId: uuidSchema,
        quantityMilli: z.number().int().positive().max(1_000_000_000),
      }),
    )
    .min(1)
    .max(200),
});
export type StaffPurchaseRequest = z.infer<typeof staffPurchaseSchema>;

export interface StaffPurchaseSummary {
  id: string;
  totalCostCents: number;
  expenseId: string;
}
export const suspendSaleSchema = z.object(saleBody);
export type SuspendSaleRequest = z.infer<typeof suspendSaleSchema>;

export const refundSchema = z.object({
  items: z
    .array(
      z.object({ saleItemId: z.number().int().min(1), quantityMilli: z.number().int().min(1) }),
    )
    .min(1)
    .max(200),
  reason: z.string().trim().min(2).max(200),
  restock: z.boolean().default(true),
  method: z.enum(REFUND_METHODS).default('cash'),
});
export type RefundRequest = z.infer<typeof refundSchema>;

export const saleListQuerySchema = z.object({
  status: z.enum(SALE_STATUSES).optional(),
  source: z.enum(['retail', 'gaming', 'mixed']).optional(),
  cashierId: z.string().uuid().optional(),
  customerId: z.string().uuid().optional(),
  /** `time` (0.20.8): sales with prepaid PC time; `refund`: sales with a refund. */
  kind: z.enum(['time', 'refund']).optional(),
  /** `staff`: only staff purchases (0.20.7). */
  tender: z.enum(['staff']).optional(),
  q: z.string().trim().max(40).optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
export type SaleListQuery = z.infer<typeof saleListQuerySchema>;

export interface SaleItemSummary {
  id: number;
  lineNo: number;
  productId: string | null;
  gamingSessionId: string | null;
  description: string;
  sku: string | null;
  quantityMilli: number;
  unitPriceCents: number;
  discountCents: number;
  taxRateBp: number;
  taxCents: number;
  lineTotalCents: number;
  refundedMilli: number;
  /** 0.19.1: the extras chosen on a product line (ids of the product's extras at the time). */
  addonIds: string[];
  /**
   * 0.34.0: the internet access codes handed out on this line, one per unit sold, in the order
   * they were taken. Empty on every other line. They stay with the sale: a reprint shows them again.
   */
  accessCodes: string[];
  /**
   * 0.36.0: the offer this line was sold in. The lines of one offer share `group` (1, 2, … within
   * the sale) and together cost the offer's price; a receipt shows them as one row
   * (`receiptRows`). `id` is null once the offer itself was deleted — the name stays.
   */
  offer?: SaleItemOffer | null;
  /**
   * 0.40.0: when this product was put on a PC's bill (added by the desk, or accepted by it when
   * the customer sent it from the PC). The bill is paid later, so the time of the sale is not the
   * time of the product. Null / absent on every other line — PC time, and products sold at the
   * till, where the time of the sale is the time of the product.
   */
  addedAt?: string | null;
}

export interface SaleItemOffer {
  id: string | null;
  name: string;
  group: number;
}

/**
 * 0.36.0: what happened to the PC minutes of an offer right after the sale was paid.
 * `started`: the PC was free and runs with the minutes · `extended`: the running session got them
 * · `kept`: the minutes stay paid for that PC (the desk starts them at Stations) — `reason` says
 * why they could not be given at once.
 */
export interface OfferStartResult {
  stationId: string;
  stationCode: string;
  minutes: number;
  result: 'started' | 'extended' | 'kept';
  reason: string | null;
}

export interface SalePaymentSummary {
  id: string;
  kind: 'sale' | 'refund';
  method: string;
  amountCents: number;
  reference: string | null;
  receivedAt: string;
}

export interface RefundSummary {
  id: string;
  refundNo: string | null;
  totalCents: number;
  reason: string;
  restock: boolean;
  method: string;
  createdByName: string | null;
  createdAt: string;
  items: { saleItemId: number; quantityMilli: number; amountCents: number }[];
}

export interface SaleSummary {
  id: string;
  receiptNo: string | null;
  /** Punkti 4: the PC's own number when the sale was made offline (e.g. PC2-000001). */
  localNumber: string | null;
  /** Punkti 4: the price the cashier saw differed from the server's price at sync time. */
  priceChanged: boolean;
  status: SaleStatus;
  source: 'retail' | 'gaming' | 'mixed';
  customerId: string | null;
  customerName: string | null;
  cashierUserId: string;
  cashierName: string | null;
  subtotalCents: number;
  discountCents: number;
  taxCents: number;
  totalCents: number;
  paidCents: number;
  changeCents: number;
  refundedCents: number;
  itemCount: number;
  notes: string | null;
  /** Live (non-void) invoice issued for this sale, if any. */
  invoiceId: string | null;
  invoiceNo: string | null;
  createdAt: string;
  completedAt: string | null;
}

export interface SaleDetail extends SaleSummary {
  /** Only on the response that completed a sale with prepaid PC time: the PINs to print (0.20.8). */
  claimPins?: ClaimPin[];
  /** Only on the response that completed a sale with an offer for a PC (0.36.0). */
  offerStarts?: OfferStartResult[];
  items: SaleItemSummary[];
  payments: SalePaymentSummary[];
  refunds: RefundSummary[];
  /** Present when (part of) the sale was put on the customer's tab ("pay later"). */
  debt: {
    id: string;
    amountCents: number;
    remainingCents: number;
    dueDate: string;
    status: DebtStatus;
  } | null;
}

export interface SalesListResponse {
  items: SaleSummary[];
  total: number;
  page: number;
  pageSize: number;
  /** Totals over the whole filtered set (not just the page). */
  summary: {
    count: number;
    totalCents: number;
    refundedCents: number;
    /** PC minutes sold on these sales, and how many of them are used (0.20.8). */
    minutesSold: number;
    minutesUsed: number;
  };
}

/** Everything needed to render a receipt (business header from settings + the sale). */
export interface ReceiptData {
  /** PC time sold without a PC (0.20.8): name + PIN, given once with the sale. */
  claimPins?: ClaimPin[];
  business: {
    name: string;
    legalName: string;
    address: string;
    city: string;
    phone: string;
    taxId: string;
    footer: string;
  };
  sale: SaleDetail;
  currency: string;
  widthMm: 58 | 80;
  /** `pos.auto_print_receipt`: the POS opens the print dialog as soon as the receipt appears. */
  autoPrint: boolean;
  /** `pos.auto_finish_seconds`: how long the "sale completed" screen waits before the next sale. */
  autoFinishSeconds: number;
  printedAt: string;
  isReprint: boolean;
}

// ─── Phase 6: cash register, expenses, customers & reports ──────────────────

export const CASH_MOVEMENT_TYPES = [
  'opening',
  'sale',
  'refund',
  'deposit',
  'withdrawal',
  'expense',
  'supplier_payment',
  'wallet_topup',
  'wallet_refund',
  'customer_payment',
  'correction',
] as const;
export type CashMovementType = (typeof CASH_MOVEMENT_TYPES)[number];

export interface CashRegisterSummary {
  id: string;
  name: string;
  isActive: boolean;
  /** Id of the currently open shift on this register, if any. */
  openShiftId: string | null;
}

export interface CashMovementSummary {
  id: number;
  shiftId: string;
  type: CashMovementType;
  /** Positive = into the drawer, negative = out of the drawer. */
  amountCents: number;
  reason: string | null;
  referenceType: string | null;
  referenceId: string | null;
  createdBy: { id: string; name: string } | null;
  createdAt: string;
}

export interface CashShiftTotals {
  openingCents: number;
  cashSalesCents: number;
  cashRefundsCents: number;
  depositsCents: number;
  withdrawalsCents: number;
  expensesCents: number;
  /** Cash received for customer debts ("pay later" repayments). */
  debtPaymentsCents: number;
  /** Cash taken in advance onto customer balances (0.11.0) / paid back out of them. */
  walletTopUpsCents: number;
  walletRefundsCents: number;
  otherCents: number;
  /** opening + Σ movements (what should be in the drawer right now / at close). */
  expectedCashCents: number;
  salesCount: number;
  refundsCount: number;
  /** All tenders of sales completed during the shift, by method (not only cash). */
  salesByMethod: { method: string; amountCents: number; count: number }[];
  /** Sales completed during the shift by source (retail / gaming / mixed). */
  salesBySource: { source: string; amountCents: number; count: number }[];
}

export interface CashShiftSummary {
  id: string;
  registerId: string;
  registerName: string;
  status: 'open' | 'closed';
  openedBy: { id: string; name: string };
  openedAt: string;
  openingCents: number;
  closedBy: { id: string; name: string } | null;
  closedAt: string | null;
  expectedCashCents: number | null;
  countedCashCents: number | null;
  differenceCents: number | null;
  notes: string | null;
}

export interface CashShiftDetail extends CashShiftSummary {
  totals: CashShiftTotals;
  movements: CashMovementSummary[];
}

export interface CashStatusResponse {
  registers: CashRegisterSummary[];
  /** The open shift of the default register (first active register), with live totals. */
  current: CashShiftDetail | null;
  requireOpenShift: boolean;
  /** Closing differences above this (absolute, cents) are flagged in the UI and audit log. */
  differenceWarningCents: number;
}

/**
 * 0.37.0: `GET /cash/status?brief=true` — whether a shift is open, without its totals and its
 * list of movements. What the top bar asks every half minute (the full answer carries every
 * movement of the shift, which is hundreds of kB on a busy day).
 */
export interface CashStatusBrief {
  registers: CashRegisterSummary[];
  current: CashShiftSummary | null;
  requireOpenShift: boolean;
  differenceWarningCents: number;
}

export const openShiftSchema = z.object({
  registerId: z.string().uuid().optional(),
  openingCents: z.number().int().min(0).max(1_000_000_000),
  notes: z.string().trim().max(500).optional(),
});
export type OpenShiftRequest = z.infer<typeof openShiftSchema>;

export const closeShiftSchema = z.object({
  countedCashCents: z.number().int().min(0).max(1_000_000_000),
  notes: z.string().trim().max(500).optional(),
});
export type CloseShiftRequest = z.infer<typeof closeShiftSchema>;

export const cashMovementSchema = z.object({
  type: z.enum(['deposit', 'withdrawal']),
  amountCents: z.number().int().min(1).max(1_000_000_000),
  reason: z.string().trim().min(1).max(200),
});
export type CashMovementRequest = z.infer<typeof cashMovementSchema>;

export const cashShiftListQuerySchema = paginationQuerySchema.extend({
  registerId: z.string().uuid().optional(),
  status: z.enum(['open', 'closed']).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
});
export type CashShiftListQuery = z.infer<typeof cashShiftListQuerySchema>;

// Expenses

export interface ExpenseCategorySummary {
  code: string;
  nameEn: string;
  nameSq: string;
  isSystem: boolean;
  isActive: boolean;
}

export const expenseCategorySchema = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(40)
    .regex(/^[a-z0-9_]+$/, 'lowercase letters, digits and _ only'),
  nameEn: z.string().trim().min(1).max(80),
  nameSq: z.string().trim().min(1).max(80),
});
export type ExpenseCategoryRequest = z.infer<typeof expenseCategorySchema>;

export interface ExpenseSummary {
  id: string;
  expenseDate: string;
  categoryCode: string;
  categoryName: { en: string; sq: string };
  amountCents: number;
  paymentMethod: PaymentMethod;
  description: string;
  supplierId: string | null;
  supplierName: string | null;
  /** Set when the expense was paid from the cash drawer during a shift. */
  shiftId: string | null;
  createdBy: { id: string; name: string } | null;
  createdAt: string;
  voidedAt: string | null;
  voidReason: string | null;
}

export const createExpenseSchema = z.object({
  expenseDate: isoDate,
  categoryCode: z.string().trim().min(1).max(40),
  amountCents: z.number().int().min(1).max(1_000_000_000),
  paymentMethod: z.enum(PAYMENT_METHODS),
  description: z.string().trim().min(1).max(300),
  supplierId: z.string().uuid().nullable().optional(),
  /** Cash expenses: take the money from the open cash drawer (records a cash movement). */
  fromDrawer: z.boolean().default(true),
});
export type CreateExpenseRequest = z.infer<typeof createExpenseSchema>;

export const voidExpenseSchema = z.object({
  reason: z.string().trim().min(1).max(300),
});

export const expenseListQuerySchema = paginationQuerySchema.extend({
  from: isoDate.optional(),
  to: isoDate.optional(),
  categoryCode: z.string().trim().max(40).optional(),
  paymentMethod: z.enum(PAYMENT_METHODS).optional(),
  includeVoided: z.coerce.boolean().default(false),
  q: z.string().trim().max(120).optional(),
});
export type ExpenseListQuery = z.infer<typeof expenseListQuerySchema>;

export interface ExpenseListResponse extends Paginated<ExpenseSummary> {
  totalCents: number;
}

/**
 * Stock purchases: goods received into stock. They are not spending when they arrive (their cost
 * counts in profit when they are sold), so the Expenses page lists them for information only.
 */
const stockPurchaseFilters = {
  from: isoDate.optional(),
  to: isoDate.optional(),
  supplierId: uuidSchema.optional(),
  q: z.string().trim().max(120).optional(),
};
export const stockPurchaseListQuerySchema = paginationQuerySchema.extend(stockPurchaseFilters);
export type StockPurchaseListQuery = z.infer<typeof stockPurchaseListQuerySchema>;
export const stockPurchaseExportQuerySchema = z.object(stockPurchaseFilters);
export type StockPurchaseExportQuery = z.infer<typeof stockPurchaseExportQuerySchema>;

export interface StockPurchaseRow {
  receiptId: string;
  receivedAt: string;
  purchaseId: string;
  purchaseRef: string;
  supplierId: string;
  supplierName: string;
  productId: string;
  productName: string;
  quantityMilli: number;
  unitCostMills: number;
  amountCents: number;
  deliveryNoteNo: string | null;
}

export interface StockPurchaseListResponse extends Paginated<StockPurchaseRow> {
  totalCents: number;
}

// Customers

export const CUSTOMER_STATUSES = ['active', 'blocked', 'archived'] as const;
export type CustomerStatus = (typeof CUSTOMER_STATUSES)[number];

export interface CustomerSummary {
  id: string;
  code: string;
  name: string;
  phone: string | null;
  email: string | null;
  /**
   * The name of the customer's level — of the membership type when one is set (0.42.0), else the
   * free text of older versions (a label that gives nothing).
   */
  membership: string | null;
  /** The last day the membership is valid (`YYYY-MM-DD`); null = no end. */
  membershipUntil: string | null;
  /** 0.42.0: the level (`GET /membership-types`); null = none, or only the old free text. */
  membershipTypeId: string | null;
  /** 0.42.0: the first day of the membership the customer holds now. */
  membershipSince: string | null;
  /**
   * 0.42.0: the membership as it counts TODAY — what the customer gets at the PCs and at the
   * till. Null when there is no level or its last day has passed (`membershipExpired`).
   */
  member: CustomerMembership | null;
  /** 0.42.0: a level is set and its last day has passed. */
  membershipExpired: boolean;
  /**
   * 0.42.0: the number on the customer's card, ten digits (see `isCustomerCardNumber`). Drawn as
   * a Code 128 barcode; a scanner that reads it finds the customer (`GET /customers/card/:code`).
   */
  cardNumber: string;
  /**
   * The customer's own discount on a whole sale. 0.42.0: not applied while the customer holds a
   * level that has a product discount of its own (the two are never added up).
   */
  discountBp: number;
  loyaltyPoints: number;
  walletBalanceCents: number;
  /** Open "pay later" debts (sum of remainders), kept in sync by the debts ledger. */
  balanceDueCents: number;
  /** 0 = no limit. */
  creditLimitCents: number;
  notes: string | null;
  status: CustomerStatus;
  /**
   * Customer login on the gaming PCs (0.9.0): the username they sign in with on the locked
   * screen to request time; null = no login. The PIN/password is stored hashed and never returned.
   */
  loginUsername: string | null;
  /** Staff can switch the login off without clearing the username/PIN. */
  loginEnabled: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

/** 0.42.0: what a membership that is valid today gives its holder. */
export interface CustomerMembership {
  typeId: string;
  name: string;
  /** `#rrggbb` — the level's colour on the card and on its badge. */
  color: string;
  /** The last valid day; null = no end. */
  until: string | null;
  /** Days left including today (1 = today is the last day); null = no end. */
  daysLeft: number | null;
  /** An hour at a PC for this member; null = the normal price. */
  pcRateCentsPerHour: number | null;
  /** Off the products at the till, in basis points; 0 = none. */
  productDiscountBp: number;
  /** The internet package the member gets free, one code a day; null = none. */
  wifiProductId: string | null;
  wifiProductName: string | null;
  /** Whether today's free code was handed out already; null when the level gives none. */
  wifiUsedToday: boolean | null;
}

export interface CustomerDetail extends CustomerSummary {
  stats: {
    salesCount: number;
    salesTotalCents: number;
    sessionsCount: number;
    sessionsMinutes: number;
    lastVisitAt: string | null;
  };
  recentSales: SaleSummary[];
  recentSessions: SessionSummary[];
}

/** Customer PINs are short by design (e.g. `1998`): the server rate-limits and locks them out. */
export const CUSTOMER_LOGIN_MIN_PASSWORD = 4;
export const customerLoginUsernameSchema = z
  .string()
  .trim()
  .min(2)
  .max(32)
  .regex(/^[a-zA-Z0-9._-]+$/, 'Only letters, digits, dot, underscore and dash are allowed');

export const customerSchema = z.object({
  code: z.string().trim().max(32).optional(),
  name: z.string().trim().min(1).max(120),
  phone: z.string().trim().max(40).nullable().optional(),
  email: z.string().trim().email().max(120).nullable().optional().or(z.literal('')),
  membership: z.string().trim().max(40).nullable().optional(),
  membershipUntil: isoDate.nullable().optional(),
  /**
   * 0.42.0: the level set by hand (no sale, no money): the customer holds it from today up to
   * `membershipUntil` — the level's own duration when that is left out, no end when it is null.
   * Null takes the level away. Left out: the level stays as it is.
   */
  membershipTypeId: z.string().uuid().nullable().optional(),
  discountBp: z.number().int().min(0).max(10_000).default(0),
  /** Maximum outstanding debt ("pay later"); 0 = no limit. */
  creditLimitCents: z.number().int().min(0).max(100_000_000).default(0),
  notes: z.string().trim().max(1000).nullable().optional(),
  status: z.enum(CUSTOMER_STATUSES).default('active'),
  /** Login on the gaming PCs: username (null/'' = remove the login) … */
  loginUsername: customerLoginUsernameSchema.nullable().optional().or(z.literal('')),
  /** … and the PIN/password (≥ 4 chars). Required when a username is set for the first time;
   * omit on later edits to keep the current one. Never returned by the API. */
  loginPassword: z.string().min(CUSTOMER_LOGIN_MIN_PASSWORD).max(128).optional(),
  loginEnabled: z.boolean().optional(),
});
export type CustomerRequest = z.infer<typeof customerSchema>;
export const customerPatchSchema = patchOf(customerSchema);
export type CustomerPatch = z.infer<typeof customerPatchSchema>;

export const customerListQuerySchema = paginationQuerySchema.extend({
  q: z.string().trim().max(120).optional(),
  status: z.enum(CUSTOMER_STATUSES).optional(),
});
export type CustomerListQuery = z.infer<typeof customerListQuerySchema>;

// Memberships (0.42.0)

/** A level a customer can hold: what it costs, how long it lasts and what it gives. */
export interface MembershipTypeSummary {
  id: string;
  name: string;
  /** `#rrggbb`. */
  color: string;
  /** What the membership costs, tax included. */
  priceCents: number;
  /** One payment lasts `durationCount` × `durationUnit` (28 days, 1 month, 1 year …). */
  durationCount: number;
  durationUnit: MembershipDurationUnit;
  /** An hour at a PC for a member (never more than the normal price); null = no own price. */
  pcRateCentsPerHour: number | null;
  /** Off the products at the till, in basis points (500 = 5 %); 0 = none. */
  productDiscountBp: number;
  /** The internet package a member gets free, one code a day; null = none. */
  wifiProductId: string | null;
  wifiProductName: string | null;
  /** false: not sold any more — whoever holds it keeps it until it runs out. */
  isActive: boolean;
  sortOrder: number;
  /** Customers who hold this level today. */
  activeMembers: number;
  createdAt: string;
  updatedAt: string;
}

export const membershipTypeSchema = z
  .object({
    name: z.string().trim().min(1).max(40),
    color: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/, '#rrggbb')
      .default('#6366f1'),
    priceCents: z.number().int().min(0).max(100_000_000).default(0),
    durationCount: z.number().int().min(1).max(MEMBERSHIP_DURATION_MAX.day).default(1),
    durationUnit: z.enum(MEMBERSHIP_DURATION_UNITS).default('month'),
    pcRateCentsPerHour: z.number().int().min(0).max(1_000_000).nullable().default(null),
    productDiscountBp: z.number().int().min(0).max(10_000).default(0),
    wifiProductId: z.string().uuid().nullable().default(null),
    isActive: z.boolean().default(true),
    sortOrder: z.number().int().min(0).max(10_000).default(0),
  })
  .refine((t) => t.durationCount <= MEMBERSHIP_DURATION_MAX[t.durationUnit], {
    message: 'a membership lasts ten years at most',
    path: ['durationCount'],
  });
export type MembershipTypeRequest = z.infer<typeof membershipTypeSchema>;
export const membershipTypePatchSchema = patchOf(
  z.object({
    name: z.string().trim().min(1).max(40),
    color: z.string().regex(/^#[0-9a-fA-F]{6}$/, '#rrggbb'),
    priceCents: z.number().int().min(0).max(100_000_000),
    durationCount: z.number().int().min(1).max(MEMBERSHIP_DURATION_MAX.day),
    durationUnit: z.enum(MEMBERSHIP_DURATION_UNITS),
    pcRateCentsPerHour: z.number().int().min(0).max(1_000_000).nullable(),
    productDiscountBp: z.number().int().min(0).max(10_000),
    wifiProductId: z.string().uuid().nullable(),
    isActive: z.boolean(),
    sortOrder: z.number().int().min(0).max(10_000),
  }),
);
export type MembershipTypePatch = z.infer<typeof membershipTypePatchSchema>;

/** One time a customer got a level (`GET /customers/:id/memberships`, newest first). */
export interface CustomerMembershipEntry {
  id: string;
  typeId: string | null;
  /** The level's name as it was then. */
  typeName: string;
  startsOn: string;
  /** The last day; null = no end. */
  endsOn: string | null;
  /** What was paid for it (0 when it was set by hand). */
  priceCents: number;
  source: 'sale' | 'manual';
  saleId: string | null;
  receiptNo: string | null;
  /** The sale was refunded (or the row was taken back): this period no longer counts. */
  cancelledAt: string | null;
  createdByName: string | null;
  createdAt: string;
}

// Session requests (customer login on the PCs, 0.9.0)

export const SESSION_REQUEST_KINDS = ['start', 'extend'] as const;
export type SessionRequestKind = (typeof SESSION_REQUEST_KINDS)[number];
export const SESSION_REQUEST_STATUSES = ['pending', 'approved', 'rejected', 'cancelled'] as const;
export type SessionRequestStatus = (typeof SESSION_REQUEST_STATUSES)[number];

/**
 * A customer's request for time, made on the locked (or their running) PC. Staff answer it in
 * the Admin: approve = the normal start / extend dialog pre-filled (payment stays a staff
 * decision), reject = short reason shown on the PC. Pending requests never expire on their own.
 */
export interface SessionRequest {
  id: string;
  stationId: string;
  stationCode: string;
  stationName: string;
  customerId: string;
  customerName: string;
  customerCode: string;
  /** Open debt of the customer at read time — staff see it next to "pay later". */
  customerBalanceDueCents: number;
  kind: SessionRequestKind;
  minutes: number | null;
  packageId: string | null;
  packageName: string | null;
  /** Minutes the request amounts to (package duration or `minutes`). */
  durationMinutes: number;
  /** `extend`: the session being extended. `start`: the session the approval created (if any). */
  sessionId: string | null;
  status: SessionRequestStatus;
  reason: string | null;
  requestedAt: string;
  decidedAt: string | null;
  decidedByName: string | null;
}

/** `POST /client/customer-login` (device token): the customer signs in on the PC. */
export const customerLoginSchema = z.object({
  username: customerLoginUsernameSchema,
  password: z.string().min(1).max(128),
});
export type CustomerLoginInput = z.infer<typeof customerLoginSchema>;

export interface CustomerLoginResponse {
  /** Short-lived bearer token for the request endpoints (bound to this device). */
  customerToken: string;
  expiresAt: string;
  customer: ClientCustomerInfo;
  /** The customer's pending request on this PC, if one is already waiting. */
  pending: SessionRequest | null;
}

/**
 * What a customer may see about their own account on the PC (0.11.0): the prepaid balance and
 * what they owe. Returned by the login and `GET /client/customer`, pushed as `server.customer`
 * for the customer of the running session.
 */
export interface ClientCustomerInfo {
  id: string;
  name: string;
  code: string;
  /** Prepaid money on the customer's name ("balanca"). */
  walletBalanceCents: number;
  balanceDueCents: number;
}

/** `GET /client/request-options`: what the customer may ask for on this PC right now. */
export interface ClientRequestOptions {
  /** `start` while the PC is locked, `extend` while the customer's prepaid session runs,
   * `none` when nothing can be requested (someone else's session, postpaid, PC disabled). */
  kind: SessionRequestKind | 'none';
  sessionId: string | null;
  quickMinutes: number[];
  packages: { id: string; name: string; durationMinutes: number; priceCents: number }[];
  /** Price of each quick duration under the station's pricing rule (null = no rule). */
  quickPrices: Record<string, number | null>;
  currency: string;
  /** Someone is signed in to LIKApcs right now (the request will be seen promptly). */
  staffOnline: boolean;
}

export const sessionRequestCreateSchema = z
  .object({
    kind: z.enum(SESSION_REQUEST_KINDS),
    minutes: z
      .number()
      .int()
      .min(1)
      .max(24 * 60)
      .optional(),
    packageId: z.string().uuid().optional(),
  })
  .refine((r) => Boolean(r.packageId) !== Boolean(r.minutes), {
    message: 'either a package or a number of minutes',
    path: ['minutes'],
  });
export type SessionRequestCreate = z.infer<typeof sessionRequestCreateSchema>;

export const sessionRequestRejectSchema = z.object({
  reason: z.string().trim().max(120).optional(),
});

export const sessionRequestListQuerySchema = z.object({
  status: z.enum(SESSION_REQUEST_STATUSES).optional(),
  stationId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type SessionRequestListQuery = z.infer<typeof sessionRequestListQuerySchema>;

// Orders from the PC (drinks / snacks ordered from the seat, 0.10.0)

export const ORDER_STATUSES = [
  'pending',
  'accepted',
  'paid',
  'billed',
  'rejected',
  'cancelled',
  'void',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];
/** `pay_now` = a sale is recorded when staff accept; `on_bill` = settled with the session. */
export const ORDER_SETTLEMENTS = ['pay_now', 'on_bill'] as const;
export type OrderSettlement = (typeof ORDER_SETTLEMENTS)[number];
/** Staff default when accepting (`orders.settlement`); `ask` shows both choices. */
export const ORDER_SETTLEMENT_MODES = ['ask', 'pay_now', 'on_bill'] as const;
export type OrderSettlementMode = (typeof ORDER_SETTLEMENT_MODES)[number];
export const ORDER_MAX_LINES = 20;
export const ORDER_MAX_QUANTITY = 20;

export interface OrderItemSummary {
  id: number;
  productId: string;
  name: string;
  quantityMilli: number;
  unitPriceCents: number;
  lineTotalCents: number;
  regularUnitPriceCents?: number;
  promoAllowOnCredit?: boolean;
  imageUrl: string | null;
  /** Quantity verified when the order was prepared (0.13.0); 0 until then. */
  verifiedMilli: number;
  /** `scan` = checked with the barcode scanner, `manual` = confirmed by hand, null = not yet. */
  verification: 'scan' | 'manual' | null;
}

export interface StationOrder {
  id: string;
  number: number;
  stationId: string;
  stationCode: string;
  stationName: string;
  sessionId: string | null;
  customerId: string | null;
  customerName: string | null;
  status: OrderStatus;
  settlement: OrderSettlement | null;
  note: string | null;
  totalCents: number;
  /** Rejection / void reason (shown on the PC when rejected). */
  reason: string | null;
  saleId: string | null;
  receiptNo: string | null;
  items: OrderItemSummary[];
  requestedAt: string;
  decidedAt: string | null;
  decidedByName: string | null;
  settledAt: string | null;
  /** When the desk finished preparing it (scan / manual check, 0.13.0); null = not yet. */
  preparedAt: string | null;
  /**
   * How it came to be (0.40.0): true = the customer sent it from the PC, false = the desk put the
   * products on the PC's bill. Together with `decidedAt` (the moment the desk accepted or added
   * it) this answers "when, and how, did this product come onto the bill".
   */
  fromDevice: boolean;
}

/** `GET /client/menu` (device token): what the customer at this PC can order right now. */
export interface ClientMenu {
  /** Ordering is possible right now (a running session, or the lock screen with `orders.locked_screen`). */
  enabled: boolean;
  /**
   * Why not, otherwise. `no_session` still carries the items (0.14.0): the menu can be browsed
   * from the lock screen even when ordering must wait for a session.
   */
  reason: 'ok' | 'disabled' | 'no_session' | 'empty';
  /** Where the order would go: on the running session's bill, or from the locked PC (desk settles). */
  context: 'session' | 'locked';
  allowNote: boolean;
  currency: string;
  categories: { id: string | null; name: string; color: string | null }[];
  items: ClientMenuItem[];
  /** Someone is signed in to LIKApcs right now (the order will be seen promptly). */
  staffOnline: boolean;
}
export interface ClientMenuItem {
  productId: string;
  name: string;
  categoryId: string | null;
  priceCents: number;
  /** Regular price when `priceCents` is a live promo, otherwise null. */
  oldPriceCents: number | null;
  imageUrl: string | null;
  /** Out of stock items stay visible but cannot be ordered. */
  available: boolean;
}

export const orderCreateSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.string().uuid(),
        quantity: z.number().int().min(1).max(ORDER_MAX_QUANTITY),
        expectedPriceCents: z.number().int().min(0).max(100_000_000).optional(),
      }),
    )
    .min(1)
    .max(ORDER_MAX_LINES),
  note: z.string().trim().max(200).optional(),
});
export type OrderCreate = z.infer<typeof orderCreateSchema>;

/** Staff accept: `pay_now` needs tenders (a sale is recorded); `on_bill` needs a running session. */
export const orderAcceptSchema = z.object({
  settlement: z.enum(ORDER_SETTLEMENTS),
  payments: z.array(salePaymentInputSchema).max(10).optional(),
  /** Attach / confirm the customer the sale is for (`credit` tenders need one). */
  customerId: z.string().uuid().nullable().optional(),
});
export type OrderAccept = z.infer<typeof orderAcceptSchema>;

/** Settle an accepted "on the bill" order at the desk (customer pays before the session ends). */
export const orderPaySchema = z.object({
  payments: z.array(salePaymentInputSchema).min(1).max(10),
  customerId: z.string().uuid().nullable().optional(),
});
export type OrderPay = z.infer<typeof orderPaySchema>;

/**
 * `POST /orders/:id/prepare` (0.13.0): the preparation check of an accepted order — per line the
 * verified quantity and how it was verified. Lines left out are stored as unverified.
 */
export const orderPrepareSchema = z.object({
  items: z
    .array(
      z.object({
        itemId: z.number().int().positive(),
        verifiedMilli: z.number().int().min(0),
        verification: z.enum(['scan', 'manual']),
      }),
    )
    .min(1)
    .max(200),
});
export type OrderPrepare = z.infer<typeof orderPrepareSchema>;

export const orderRejectSchema = z.object({ reason: z.string().trim().max(120).optional() });
export const orderVoidSchema = z.object({ reason: z.string().trim().min(2).max(200) });

/**
 * `POST /sessions/:id/orders` (0.27.1) — the desk adds products to a PC's bill. Unbilled session:
 * the lines go onto its bill (paid with the session). Already billed (prepaid, or collected): the
 * products are paid at once with `payments`, as a POS sale.
 */
export const orderStaffAddSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.string().uuid(),
        quantity: z.number().int().min(1).max(ORDER_MAX_QUANTITY),
        expectedPriceCents: z.number().int().min(0).max(100_000_000).optional(),
      }),
    )
    .min(1)
    .max(30),
  payments: z.array(salePaymentInputSchema).max(10).optional(),
});
export type OrderStaffAdd = z.infer<typeof orderStaffAddSchema>;

export const orderListQuerySchema = z.object({
  status: z.enum(ORDER_STATUSES).optional(),
  /** `open` = pending + accepted (the desk's working list). */
  open: z.coerce.boolean().optional(),
  stationId: z.string().uuid().optional(),
  sessionId: z.string().uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export type OrderListQuery = z.infer<typeof orderListQuerySchema>;

/** Products offered on the PC menu — `PUT /catalog/menu` replaces the whole list in order. */
export const clientMenuSetSchema = z.object({
  productIds: z.array(z.string().uuid()).max(500),
});
export type ClientMenuSetRequest = z.infer<typeof clientMenuSetSchema>;

// Reports

export const reportRangeSchema = z.object({
  from: isoDate,
  to: isoDate,
});
export type ReportRange = z.infer<typeof reportRangeSchema>;

export interface ReportBucket {
  key: string;
  label: string | null;
  count: number;
  amountCents: number;
}

export interface SalesReport {
  range: ReportRange;
  sales: {
    count: number;
    grossCents: number;
    discountCents: number;
    taxCents: number;
    netCents: number;
    refundedCents: number;
    refundsCount: number;
    averageCents: number;
  };
  byMethod: ReportBucket[];
  bySource: ReportBucket[];
  byDay: {
    date: string;
    count: number;
    amountCents: number;
    gamingCents: number;
    retailCents: number;
  }[];
  byHour: { hour: number; count: number; amountCents: number }[];
  topProducts: { productId: string; name: string; quantityMilli: number; amountCents: number }[];
  byCategory: ReportBucket[];
  gaming: {
    sessionsCount: number;
    billedMinutes: number;
    amountCents: number;
    byStation: {
      stationId: string;
      code: string;
      name: string;
      sessions: number;
      minutes: number;
      amountCents: number;
    }[];
    byGroup: {
      groupId: string | null;
      name: string;
      color: string;
      sessions: number;
      minutes: number;
      amountCents: number;
    }[];
  };
  expenses: {
    count: number;
    totalCents: number;
    byCategory: ReportBucket[];
  };
  cash: {
    shiftsCount: number;
    differenceCents: number;
    shifts: CashShiftSummary[];
  };
  byEmployee: ReportBucket[];
  generatedAt: string;
}

/**
 * 0.21.0 — the cash book: one row per cash shift that overlaps the range. Money is integer cents;
 * `cashInCents` and `cashOutCents` are magnitudes (every drawer movement except the opening float),
 * so `expectedCashCents = openingCents + cashInCents − cashOutCents`. Counted and difference are
 * null while the shift is open.
 */
export interface CashBookRow {
  shift: CashShiftSummary;
  cashInCents: number;
  cashOutCents: number;
  expectedCashCents: number;
  movements: CashMovementSummary[];
}

export interface CashBookTotals {
  shiftsCount: number;
  openShiftsCount: number;
  openingCents: number;
  cashInCents: number;
  cashOutCents: number;
  expectedCashCents: number;
  /** Closed shifts only: the counted cash and the difference, summed. */
  countedCashCents: number;
  differenceCents: number;
}

export interface CashBookReport {
  from: string;
  to: string;
  rows: CashBookRow[];
  totals: CashBookTotals;
  generatedAt: string;
}

/**
 * Profit & loss on the accrual basis: net sales without VAT − cost of the goods sold − operating
 * expenses − stock losses. Stock bought is not a cost when it is bought; it becomes one when it is
 * sold (cost of goods sold), so buying stock never lowers profit twice. Money is integer cents;
 * margins are basis points (1234 = 12.34 %), null when there is no revenue.
 */
export interface ProfitReport {
  range: ReportRange;
  revenue: {
    /** Sales charged in the range, minus refunds, VAT included (the same figure as the sales report). */
    netSalesCents: number;
    /** VAT inside `netSalesCents`, after refunds. */
    vatCents: number;
    /** `netSalesCents − vatCents`. */
    revenueCents: number;
  };
  /** Cost of the goods sold, less the cost of refunded goods that went back on the shelf. */
  costOfSalesCents: number;
  /** Cost of refunded goods that were NOT put back on the shelf (already inside `costOfSalesCents`). */
  refundedNotRestockedCents: number;
  grossProfitCents: number;
  grossMarginBp: number | null;
  operatingExpensesCents: number;
  expensesByCategory: ReportBucket[];
  /** Stock that disappeared without a sale: damaged, expired, missing, counted short, adjusted down. */
  stockLossCents: number;
  stockLossByType: ReportBucket[];
  netProfitCents: number;
  netMarginBp: number | null;
  /** Stock value that came into the shop in the range (not a cost until sold). */
  stock: { receivedCents: number; openingCents: number; addedCents: number };
  /** Real money: the open drawer's movements (opening float excluded) and supplier payments. */
  cash: {
    drawerInCents: number;
    drawerOutCents: number;
    drawerByType: { type: string; inCents: number; outCents: number }[];
    supplierPaidCents: number;
  };
  /** Owed to suppliers at the end of the range (ordered or received purchases, not yet paid). */
  payables: { supplierBalanceCents: number };
  /** Gaps that make the numbers incomplete. Each should be zero. */
  checks: { productsWithoutCost: number; saleLinesWithoutCost: number; lossesWithoutCost: number };
  generatedAt: string;
}

export const SPENDING_KINDS = [
  'expense',
  'stock_received',
  'stock_opening',
  'stock_added',
  'stock_loss',
  'supplier_payment',
] as const;
export type SpendingKind = (typeof SPENDING_KINDS)[number];
/** Where a spending row lands: `profit` = an operating cost, `stock` = value held in stock, `cash` = paid out, not a cost. */
export const SPENDING_EFFECTS = ['profit', 'stock', 'cash'] as const;
export type SpendingEffect = (typeof SPENDING_EFFECTS)[number];

export interface SpendingRow {
  /** Local calendar date, YYYY-MM-DD (business time zone). */
  date: string;
  kind: SpendingKind;
  effect: SpendingEffect;
  description: string;
  /** Expense category, supplier, or the reason for a stock row. */
  category: string | null;
  method: string | null;
  /** Always positive; `kind` says whether it went out or was booked as stock. */
  amountCents: number;
  reference: string | null;
}

/**
 * 0.30.0 — one-page management summary for a date range (business time zone, both ends inclusive).
 * Every figure is taken from the same source as its detail report, so they always agree:
 *  • turnover  = sales charged in the range, VAT included, after refunds (the sales report figure)
 *  • revenue   = turnover − VAT
 *  • net profit = the profit report's net profit (accrual basis)
 *  • cash      = the drawer: cash in and out of the range, and the counted difference of closed shifts
 */
export interface ReportSummary {
  range: ReportRange;
  turnoverCents: number;
  vatCents: number;
  revenueCents: number;
  salesCount: number;
  averageSaleCents: number;
  refundedCents: number;
  costOfSalesCents: number;
  grossProfitCents: number;
  grossMarginBp: number | null;
  expensesCents: number;
  stockLossCents: number;
  netProfitCents: number;
  netMarginBp: number | null;
  cash: {
    inCents: number;
    outCents: number;
    netCents: number;
    closedShiftsCount: number;
    openShiftsCount: number;
    differenceCents: number;
  };
  daily: { date: string; salesCount: number; turnoverCents: number }[];
  /** Gaps that make the figures incomplete (see the profit report). Each should be zero. */
  checks: ProfitReport['checks'];
  generatedAt: string;
}

/**
 * 0.30.0 — who worked and what they sold, for a date range. Hours come from the cash shifts a
 * person opened: a shift counts from when it opened until it closed (or now, while it is open),
 * clipped to the range. Someone without a shift has no hours here.
 */
export interface StaffReport {
  range: ReportRange;
  /** Who is on duty now: whoever opened an open shift, and whoever acted in it in the last 30 minutes. */
  onDuty: { userId: string; name: string; since: string; registerName: string }[];
  staff: {
    userId: string;
    name: string;
    /** Shifts this person worked in (opened, or sold / moved cash in). */
    shiftsCount: number;
    /**
     * Minutes inside the range. A shift this person opened counts from open to close; in a shift
     * someone else opened, from their first to their last sale or drawer movement there.
     */
    workedMinutes: number;
    salesCount: number;
    salesCents: number;
    /** Sales with a refund, by the cashier who made the sale. */
    refundsCount: number;
    /** Sum of the counted differences of this person's closed shifts (+ over, − short). */
    cashDifferenceCents: number;
    onDutyNow: boolean;
  }[];
  generatedAt: string;
}

export interface SpendingReport {
  range: ReportRange;
  totals: { kind: SpendingKind; count: number; amountCents: number }[];
  /** Most recent rows first, capped at `SPENDING_ROW_LIMIT`; the CSV export has every row. */
  rows: SpendingRow[];
  rowCount: number;
  truncated: boolean;
  generatedAt: string;
}
export const SPENDING_ROW_LIMIT = 500;

export const REPORT_EXPORT_KINDS = [
  'sales',
  'sale_items',
  'expenses',
  'sessions',
  'shifts',
  'cash_book',
  'spending',
] as const;
export type ReportExportKind = (typeof REPORT_EXPORT_KINDS)[number];
export const reportExportQuerySchema = reportRangeSchema.extend({
  kind: z.enum(REPORT_EXPORT_KINDS),
});

// ─── Data file for an AI (0.39.0) ────────────────────────────────────────────

/**
 * «Skedar për AI»: every figure of the business in one JSON file and/or one text file, to hand
 * to an AI and ask it questions. On top the summaries the reports show (so nothing has to be
 * added up from thousands of rows), then every sale, PC session, drawer movement, expense, stock
 * movement … of the period, then the lists as they are now (products, customers, staff, prices).
 * Passwords, keys, internet access codes, pictures and network details are never in it.
 */
export const DATA_EXPORT_FORMATS = ['json', 'txt'] as const;
export type DataExportFormat = (typeof DATA_EXPORT_FORMATS)[number];

/** Parts the owner can leave out to make the file smaller. The summary is always there. */
export const DATA_EXPORT_PARTS = [
  'sales',
  'gaming',
  'cash',
  'stock',
  'purchases',
  'customers',
  'lists',
  'audit',
] as const;
export type DataExportPart = (typeof DATA_EXPORT_PARTS)[number];
/** What a file holds when nothing is chosen: everything but the action log (large, technical). */
export const DATA_EXPORT_DEFAULT_PARTS: readonly DataExportPart[] = DATA_EXPORT_PARTS.filter(
  (part) => part !== 'audit',
);

/** Language of the labels and explanations inside the file. */
export const DATA_EXPORT_LANGUAGES = ['sq', 'en'] as const;
export type DataExportLanguage = (typeof DATA_EXPORT_LANGUAGES)[number];

export const dataExportSchema = z
  .object({
    /** Both ends inclusive, business time zone. Leave both out for the whole history. */
    from: isoDate.optional(),
    to: isoDate.optional(),
    formats: z.array(z.enum(DATA_EXPORT_FORMATS)).min(1).max(DATA_EXPORT_FORMATS.length),
    parts: z.array(z.enum(DATA_EXPORT_PARTS)).max(DATA_EXPORT_PARTS.length).optional(),
    /** Customers appear by their code only: no names, phones, e-mails or notes. */
    hideCustomers: z.boolean().default(false),
    language: z.enum(DATA_EXPORT_LANGUAGES).default('sq'),
  })
  .refine((v) => (v.from === undefined) === (v.to === undefined), {
    message: 'Give both "from" and "to", or neither for the whole history',
    path: ['from'],
  })
  .refine((v) => !v.from || !v.to || v.from <= v.to, {
    message: '"from" must not be after "to"',
    path: ['from'],
  });
export type DataExportRequest = z.infer<typeof dataExportSchema>;

/** Every table of rows the file can hold; `DataExportResult.counts` says how many rows each got. */
export const DATA_EXPORT_SECTIONS = [
  'sales',
  'refunds',
  'sessions',
  'timeCredits',
  'reservations',
  'orders',
  'shifts',
  'cashMovements',
  'expenses',
  'stockMovements',
  'stockCounts',
  'purchases',
  'staffPurchases',
  'debts',
  'customerLedger',
  'invoices',
  'products',
  'offers',
  'pricing',
  'packages',
  'stations',
  'customers',
  'suppliers',
  'users',
  'audit',
] as const;
export type DataExportSection = (typeof DATA_EXPORT_SECTIONS)[number];

export const DATA_EXPORT_PHASES = [
  'starting',
  'counting',
  'summary',
  ...DATA_EXPORT_SECTIONS,
  'finishing',
] as const;
export type DataExportPhase = (typeof DATA_EXPORT_PHASES)[number];

export interface DataExportFile {
  format: DataExportFormat;
  fileName: string;
  sizeBytes: number;
  /** Lower-case hex; a saved copy is compared with it. */
  sha256: string;
}

export interface DataExportResult {
  id: string;
  /** The days the file covers (for the whole history: the first day with any data, and today). */
  from: string;
  to: string;
  wholeHistory: boolean;
  parts: DataExportPart[];
  hideCustomers: boolean;
  language: DataExportLanguage;
  /** Rows written per table; a table that was left out is not listed. */
  counts: Partial<Record<DataExportSection, number>>;
  totalRows: number;
  files: DataExportFile[];
  createdAt: string;
  /** The server deletes its copy of the files at this instant. */
  expiresAt: string;
}

export interface DataExportJobStatus {
  id: string;
  state: 'running' | 'succeeded' | 'failed';
  /** 0–100; never goes backwards. 100 only when `state` is `succeeded`. */
  percent: number;
  phase: DataExportPhase;
  /** Rows written so far out of the rows to write; null while they are being counted. */
  current: number | null;
  total: number | null;
  startedAt: string;
  finishedAt: string | null;
  error: { code: string; message: string } | null;
  result: DataExportResult | null;
}

export interface DataExportJobStarted {
  jobId: string;
}

/** A short-lived key that lets a plain link download one file (a link cannot send the sign-in). */
export interface DataExportTicket {
  ticket: string;
  expiresAt: string;
}

// ─── Phase 7: suppliers & purchases ──────────────────────────────────────────

export const PURCHASE_STATUSES = [
  'draft',
  'ordered',
  'partially_received',
  'received',
  'cancelled',
] as const;
export type PurchaseStatus = (typeof PURCHASE_STATUSES)[number];
export const PURCHASE_PAYMENT_STATUSES = ['unpaid', 'partial', 'paid'] as const;
export type PurchasePaymentStatus = (typeof PURCHASE_PAYMENT_STATUSES)[number];

export interface SupplierSummary {
  id: string;
  name: string;
  businessName: string | null;
  taxId: string | null;
  phone: string | null;
  email: string | null;
  address: string | null;
  contactPerson: string | null;
  notes: string | null;
  isActive: boolean;
  /** Non-cancelled purchases. */
  purchasesCount: number;
  purchasedCents: number;
  /** Σ (total − paid) over non-cancelled purchases. */
  balanceDueCents: number;
  lastPurchaseAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export const supplierSchema = z.object({
  name: z.string().trim().min(1).max(120),
  businessName: z.string().trim().max(160).nullable().optional(),
  taxId: z.string().trim().max(40).nullable().optional(),
  phone: z.string().trim().max(40).nullable().optional(),
  email: z.string().trim().email().max(120).nullable().optional().or(z.literal('')),
  address: z.string().trim().max(240).nullable().optional(),
  contactPerson: z.string().trim().max(120).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
  isActive: z.boolean().optional(),
});
export type SupplierRequest = z.infer<typeof supplierSchema>;
export const supplierPatchSchema = patchOf(supplierSchema);
export type SupplierPatch = z.infer<typeof supplierPatchSchema>;
export const supplierListQuerySchema = z.object({
  q: z.string().trim().max(120).optional(),
  includeInactive: z.coerce.boolean().default(false),
});
export type SupplierListQuery = z.infer<typeof supplierListQuerySchema>;

export const purchaseItemInputSchema = z.object({
  productId: uuidSchema,
  quantityMilli: z.number().int().positive(),
  unitCostCents: z.number().int().min(0),
  /** Exact unit cost in mills (0.125 € = 125); wins over `unitCostCents` when sent. */
  unitCostMills: z.number().int().min(0).max(10_000_000_000).optional(),
  /** Supplier VAT on top of the unit cost; informational for the cost price. */
  taxRateBp: z.number().int().min(0).max(10_000).default(0),
});
export type PurchaseItemInput = z.infer<typeof purchaseItemInputSchema>;

export const purchasePaymentInputSchema = z.object({
  method: z.enum(PAYMENT_METHODS),
  amountCents: z.number().int().positive(),
  reference: z.string().trim().max(80).nullable().optional(),
});
export type PurchasePaymentInput = z.infer<typeof purchasePaymentInputSchema>;

export const createPurchaseSchema = z.object({
  supplierId: uuidSchema,
  supplierInvoiceNo: z.string().trim().max(60).nullable().optional(),
  orderDate: isoDate.optional(),
  expectedDate: isoDate.nullable().optional(),
  items: z.array(purchaseItemInputSchema).min(1).max(500),
  additionalCostsCents: z.number().int().min(0).default(0),
  notes: z.string().trim().max(1000).nullable().optional(),
  /** true → goods are booked into stock immediately (the common "invoice arrives with the goods" case). */
  receiveNow: z.boolean().default(true),
  /** Optional payment recorded together with the purchase. */
  payment: purchasePaymentInputSchema.nullable().optional(),
});
export type CreatePurchaseRequest = z.infer<typeof createPurchaseSchema>;

export const receivePurchaseSchema = z.object({
  /** Omitted → everything still outstanding is received. */
  items: z
    .array(
      z.object({
        purchaseItemId: z.number().int().positive(),
        quantityMilli: z.number().int().positive(),
      }),
    )
    .min(1)
    .optional(),
  deliveryNoteNo: z.string().trim().max(60).nullable().optional(),
  notes: z.string().trim().max(1000).nullable().optional(),
});
export type ReceivePurchaseRequest = z.infer<typeof receivePurchaseSchema>;

export const purchaseListQuerySchema = paginationQuerySchema.extend({
  supplierId: uuidSchema.optional(),
  status: z.enum(PURCHASE_STATUSES).optional(),
  paymentStatus: z.enum(PURCHASE_PAYMENT_STATUSES).optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  q: z.string().trim().max(120).optional(),
});
export type PurchaseListQuery = z.infer<typeof purchaseListQuerySchema>;

export interface PurchaseSummary {
  id: string;
  referenceNo: string;
  supplierId: string;
  supplierName: string;
  supplierInvoiceNo: string | null;
  status: PurchaseStatus;
  paymentStatus: PurchasePaymentStatus;
  orderDate: string;
  expectedDate: string | null;
  subtotalCents: number;
  additionalCostsCents: number;
  taxCents: number;
  totalCents: number;
  paidCents: number;
  itemsCount: number;
  notes: string | null;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PurchaseItemSummary {
  id: number;
  lineNo: number;
  productId: string;
  productName: string;
  sku: string | null;
  description: string;
  quantityOrderedMilli: number;
  quantityReceivedMilli: number;
  quantityReturnedMilli: number;
  unitCostCents: number;
  unitCostMills: number;
  taxRateBp: number;
  lineTotalCents: number;
}

export interface PurchaseReceiptSummary {
  id: string;
  receivedAt: string;
  receivedByName: string | null;
  deliveryNoteNo: string | null;
  notes: string | null;
  items: {
    purchaseItemId: number;
    quantityMilli: number;
    unitCostCents: number;
    unitCostMills?: number;
  }[];
}

export interface PurchasePaymentSummary {
  id: string;
  method: PaymentMethod;
  amountCents: number;
  paidAt: string;
  reference: string | null;
  shiftId: string | null;
  createdByName: string | null;
}

export interface PurchaseDetail extends PurchaseSummary {
  items: PurchaseItemSummary[];
  receipts: PurchaseReceiptSummary[];
  payments: PurchasePaymentSummary[];
}

export interface PurchaseListResponse extends Paginated<PurchaseSummary> {
  summary: { count: number; totalCents: number; paidCents: number; dueCents: number };
}

// ═══════════════════════════════════════════════════════════════════════════════
// Phase 7: backups & restore
// ═══════════════════════════════════════════════════════════════════════════════

export const BACKUP_KINDS = [
  'manual',
  'scheduled',
  'pre_migration',
  'pre_restore',
  'pre_import',
  'pre_reset',
] as const;
export type BackupKind = (typeof BACKUP_KINDS)[number];
export const BACKUP_STATUSES = ['running', 'succeeded', 'failed', 'deleted'] as const;
export type BackupStatus = (typeof BACKUP_STATUSES)[number];

/** Archive format identifier written into every backup's manifest.json. */
export const BACKUP_FORMAT = 'likapcs-backup';
export const BACKUP_FORMAT_VERSION = 1;
export const BACKUP_FILE_EXTENSION = '.likapcs-backup.tar.gz';

/**
 * 0.41.0 — the same backup written as ONE JSON document instead of a packed archive: every table
 * row by row and every uploaded file as base64. Larger than the archive, but it is plain text
 * that any program can open, and a restore reads it without unpacking an archive. Both kinds are
 * restored by the same steps and hold exactly the same data.
 */
export const BACKUP_JSON_FORMAT = 'likapcs-backup-json';
export const BACKUP_JSON_FORMAT_VERSION = 1;
export const BACKUP_JSON_FILE_EXTENSION = '.likapcs-backup.json';
/** How «Backup file» writes the file: the packed archive (`.tar.gz`) or the JSON document. */
export const BACKUP_FILE_FORMATS = ['archive', 'json'] as const;
export type BackupFileFormat = (typeof BACKUP_FILE_FORMATS)[number];

export interface BackupManifest {
  format: typeof BACKUP_FORMAT;
  formatVersion: number;
  createdAt: string;
  serverVersion: string;
  schemaVersion: number;
  businessName: string | null;
  kind: BackupKind;
  /** `sha256` (0.38.0): checksum of the table's CSV, so a restore can prove the table is whole. */
  tables: { name: string; rows: number; bytes: number; sha256?: string }[];
  /**
   * Uploaded files in the archive's `uploads/` folder (product pictures, wallpapers, ad videos).
   * Absent or null in archives taken before this was added.
   */
  uploads?: { files: number; bytes: number } | null;
  /**
   * 0.38.0: every uploaded file with its size and checksum (path relative to `uploads/`, with
   * forward slashes). A backup is read back against this list before it counts as written, and a
   * restore checks it before anything is changed. Absent in older archives.
   */
  files?: { path: string; bytes: number; sha256: string }[];
  /**
   * 0.38.0: the installation the archive was taken on. A restore makes this server that
   * installation, so the gaming PCs that were paired with it connect again by themselves.
   */
  installationId?: string | null;
}

/** What an archive holds, in the numbers shown to the owner (0.38.0). */
export interface BackupContents {
  createdAt: string;
  serverVersion: string;
  schemaVersion: number;
  businessName: string | null;
  tables: number;
  rows: number;
  /** Uploaded files (pictures, wallpapers, videos, voice clips) and their total size. */
  files: number;
  fileBytes: number;
}

export interface BackupSummary {
  id: string;
  kind: BackupKind;
  status: BackupStatus;
  fileName: string | null;
  /** False when the history row exists but the file was removed from the backup directory. */
  fileExists: boolean;
  sizeBytes: number | null;
  sha256: string | null;
  schemaVersion: number | null;
  startedAt: string;
  finishedAt: string | null;
  durationMs: number | null;
  errorMessage: string | null;
  createdByName: string | null;
  /** 0.26.0: the file is encrypted with the backup password (needed to open it on another PC). */
  encrypted: boolean;
  /** 0.41.0: how the file is written, told from its name: the packed archive or the JSON document. */
  format: BackupFileFormat;
  /** 0.26.0: the copy to the external disk (null when no external folder is set). */
  externalCopy: BackupExternalCopy | null;
}

/** Result of the copy to the external disk (0.26.0). `ok` is true only after the copy was verified. */
export interface BackupExternalCopy {
  ok: boolean;
  path: string | null;
  error: string | null;
  at: string;
}

export interface BackupEncryptionStatus {
  enabled: boolean;
  changedAt: string | null;
  /** Older passwords kept on this PC so earlier archives still open here. */
  previousKeys: number;
}

export interface BackupsResponse {
  directory: string;
  schemaVersion: number;
  schedule: { enabled: boolean; time: string; keepCount: number; nextRunAt: string | null };
  items: BackupSummary[];
}

export const backupListQuerySchema = z.object({
  includeDeleted: z.coerce.boolean().default(false),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});
export type BackupListQuery = z.infer<typeof backupListQuerySchema>;

export const restoreBackupSchema = z.object({
  /** The acting administrator's own password — re-confirmed before anything is overwritten. */
  password: z.string().min(1).max(200),
  /** Must be literally true: the UI asks for an explicit acknowledgement. */
  confirm: z.literal(true),
  /** Backup password, only for an encrypted archive that is not opened by a key this PC already has. */
  archivePassword: z.string().min(1).max(200).optional(),
});
export type RestoreBackupRequest = z.infer<typeof restoreBackupSchema>;

/**
 * USB transfer export (0.27.5): writes the whole system to a folder (USB stick) encrypted with a
 * 4-digit code. The owner's own password is re-confirmed first.
 */
export const transferExportSchema = z.object({
  password: z.string().min(1).max(200),
  code: z.string().regex(/^\d{4}$/, 'The code must be exactly 4 digits'),
  targetDir: z.string().trim().min(1).max(500),
});

export type TransferExportRequest = z.infer<typeof transferExportSchema>;

/** Import on a fresh installation (no user yet): the archive id returned by the upload, and the code. */
export const transferRestoreSchema = z.object({
  backupId: z.string().uuid(),
  code: z.string().regex(/^\d{4}$/, 'The code must be exactly 4 digits'),
});

export type TransferRestoreRequest = z.infer<typeof transferRestoreSchema>;

/**
 * Factory reset: erases every business record, user, setting and uploaded picture or video after a
 * safety backup. Needs the signed-in owner's own username and password, and an explicit `confirm`.
 */
export const factoryResetSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(200),
  confirm: z.literal(true),
});
export type FactoryResetRequest = z.infer<typeof factoryResetSchema>;

export interface FactoryResetResult {
  /** The safety backup taken immediately before the erase (it stays in the backup list). */
  preResetBackupId: string;
  tablesErased: number;
}

export interface RestoreResult {
  backupId: string;
  /** Safety copy taken immediately before the restore. */
  preRestoreBackupId: string | null;
  tablesRestored: number;
  rowsRestored: number;
  durationMs: number;
  /** True when the caller's session survived (its user exists in the restored data). */
  sessionKept: boolean;
  /** 0.38.0: uploaded files (pictures, wallpapers, videos) put back, and their total size. */
  filesRestored: number;
  fileBytesRestored: number;
  /**
   * 0.38.0: true when every table and every file was checked against the list inside the archive
   * (row counts and checksums). False for an archive made before 0.38.0, which has no such list:
   * it is restored the same way, only the proof is weaker (row counts and the number of files).
   */
  verified: boolean;
  /** 0.38.0: the LIKApcs version and schema the archive was made with. */
  archiveVersion: string;
  archiveSchemaVersion: number;
  /** 0.38.0: true when the archive was older than this server and was brought up to it first. */
  upgraded: boolean;
  /** 0.38.0: true when this server took over the identity of the installation in the archive. */
  identityAdopted: boolean;
}
