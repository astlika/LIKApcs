import { isoDate, patchOf, salePaymentInputSchema } from './common.js';
import { z } from 'zod';
import { BILLING_MODES } from './stations.js';
import type { BillingMode } from './stations.js';
// ─── Phase 3: pricing & gaming sessions ─────────────────────────────────────

const clockTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM');
const weekdays = z.array(z.number().int().min(1).max(7)).min(1).max(7);

/** One rung of the price ladder (0.44.0): the TOTAL bill for up to `upToMinutes` chargeable minutes. */
export const pricingTierSchema = z.object({
  upToMinutes: z.number().int().min(1).max(1440),
  priceCents: z.number().int().min(0).max(100_000_000),
});

const pricingRuleObject = z.object({
  name: z.string().trim().min(1).max(80),
  stationId: z.string().uuid().nullable().default(null),
  /** 0.44.0: the group this rule targets (null: not a group rule). A PC-specific rule still wins over it. */
  groupId: z.string().uuid().nullable().default(null),
  /** 0.44.0: flat per-hour rate, or the ladder defined by `tiers`. */
  rateMode: z.enum(['flat', 'ladder']).default('flat'),
  tiers: z.array(pricingTierSchema).max(24).default([]),
  daysOfWeek: weekdays.default([1, 2, 3, 4, 5, 6, 7]),
  startTime: clockTime.nullable().default(null),
  endTime: clockTime.nullable().default(null),
  rateCentsPerHour: z.number().int().min(0).max(1_000_000),
  billingIncrementMinutes: z.number().int().min(1).max(120).default(1),
  minimumChargeCents: z.number().int().min(0).max(1_000_000).default(0),
  minimumMinutes: z.number().int().min(0).max(600).default(0),
  /** 0.36.0: a session no longer than this is free; past it the whole time is charged (0 = off). */
  freeMinutes: z.number().int().min(0).max(60).default(0),
  roundingMode: z.enum(['up', 'down', 'nearest']).default('up'),
  roundingIncrementCents: z.number().int().min(1).max(1000).default(1),
  isHappyHour: z.boolean().default(false),
  priority: z.number().int().min(-100).max(100).default(0),
  isActive: z.boolean().default(true),
  validFrom: isoDate.nullable().default(null),
  validTo: isoDate.nullable().default(null),
});
export const pricingRuleSchema = pricingRuleObject
  .refine((r) => (r.startTime === null) === (r.endTime === null), {
    message: 'startTime and endTime must be given together',
    path: ['endTime'],
  })
  .refine((r) => r.rateMode !== 'ladder' || r.tiers.length > 0, {
    message: 'a ladder rule needs at least one price point',
    path: ['tiers'],
  })
  .refine(
    (r) =>
      r.tiers.every(
        (t, i) =>
          i === 0 ||
          (t.upToMinutes > r.tiers[i - 1]!.upToMinutes &&
            t.priceCents >= r.tiers[i - 1]!.priceCents),
      ),
    {
      message: 'tiers must ascend in minutes and prices must not decrease',
      path: ['tiers'],
    },
  );
export type PricingRuleInput = z.infer<typeof pricingRuleSchema>;
export const updatePricingRuleSchema = patchOf(pricingRuleObject);
export type UpdatePricingRuleInput = z.infer<typeof updatePricingRuleSchema>;

export interface PricingRuleSummary {
  id: string;
  name: string;
  stationId: string | null;
  stationCode: string | null;
  groupId: string | null;
  groupName: string | null;
  rateMode: 'flat' | 'ladder';
  tiers: { upToMinutes: number; priceCents: number }[];
  daysOfWeek: number[];
  startTime: string | null;
  endTime: string | null;
  rateCentsPerHour: number;
  billingIncrementMinutes: number;
  minimumChargeCents: number;
  minimumMinutes: number;
  freeMinutes: number;
  roundingMode: 'up' | 'down' | 'nearest';
  roundingIncrementCents: number;
  isHappyHour: boolean;
  priority: number;
  isActive: boolean;
  validFrom: string | null;
  validTo: string | null;
  createdAt: string;
  updatedAt: string;
}

export const gamingPackageSchema = z.object({
  name: z.string().trim().min(1).max(80),
  durationMinutes: z
    .number()
    .int()
    .min(1)
    .max(24 * 60),
  priceCents: z.number().int().min(0).max(1_000_000),
  stationIds: z.array(z.string().uuid()).nullable().default(null),
  /** 0.44.0: the group this package is sold on (in addition to any explicit PC list). */
  groupId: z.string().uuid().nullable().default(null),
  daysOfWeek: weekdays.default([1, 2, 3, 4, 5, 6, 7]),
  startTime: clockTime.nullable().default(null),
  endTime: clockTime.nullable().default(null),
  isPromotional: z.boolean().default(false),
  validFrom: isoDate.nullable().default(null),
  validTo: isoDate.nullable().default(null),
  isActive: z.boolean().default(true),
  sortOrder: z.number().int().min(0).max(1000).default(0),
});
export type GamingPackageInput = z.infer<typeof gamingPackageSchema>;
export const updateGamingPackageSchema = patchOf(gamingPackageSchema);
export type UpdateGamingPackageInput = z.infer<typeof updateGamingPackageSchema>;

export interface GamingPackageSummary {
  id: string;
  name: string;
  durationMinutes: number;
  priceCents: number;
  stationIds: string[] | null;
  /** 0.44.0: the group the package is sold on (null: not a group package). */
  groupId: string | null;
  groupName: string | null;
  daysOfWeek: number[];
  startTime: string | null;
  endTime: string | null;
  isPromotional: boolean;
  validFrom: string | null;
  validTo: string | null;
  isActive: boolean;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export const PAYMENT_METHODS = ['cash', 'card', 'bank_transfer', 'other'] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const SESSION_STATUSES = ['active', 'paused', 'completed', 'cancelled', 'expired'] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];
export const SESSION_END_REASONS = [
  'expired',
  'stopped_by_staff',
  'cancelled',
  'transferred',
  'server_recovery',
] as const;
export type SessionEndReason = (typeof SESSION_END_REASONS)[number];

/** Prepaid: either a package or a number of minutes priced by the current rule. */
const sessionQuoteShape = {
  stationId: z.string().uuid(),
  billingMode: z.enum(BILLING_MODES),
  packageId: z.string().uuid().optional(),
  minutes: z
    .number()
    .int()
    .min(1)
    .max(24 * 60)
    .optional(),
  /**
   * 0.42.0: who the time is for. A member pays his level's own price for an hour (never more
   * than the price of the moment); a package costs him its own price or its minutes at his
   * price, whichever is lower.
   */
  customerId: z.string().uuid().optional(),
} as const;
export const sessionQuoteSchema = z
  .object(sessionQuoteShape)
  .refine((q) => q.billingMode === 'postpaid' || Boolean(q.packageId) !== Boolean(q.minutes), {
    message: 'prepaid / end-pay sessions need either a package or a number of minutes',
    path: ['minutes'],
  });
export type SessionQuoteRequest = z.infer<typeof sessionQuoteSchema>;

/**
 * How a session bill is paid. Either the full `payments` array (same shape as a POS sale: cash
 * with change, card, split, `credit` = pay later) or the older single `paymentMethod`, which the
 * server turns into one exact tender. When both are present `payments` wins.
 */
const sessionTenders = {
  paymentMethod: z.enum(PAYMENT_METHODS).default('cash'),
  /**
   * Tenders for the bill. An empty list is "nothing handed over": valid only when nothing is due
   * (a waived collect, a fully discounted end) — a non-zero bill with `[]` is refused (`PAYMENT`).
   */
  payments: z.lazy(() => z.array(salePaymentInputSchema).max(5)).optional(),
};

export const startSessionSchema = z.object(sessionQuoteShape).extend({
  customerName: z.string().trim().max(80).optional(),
  /** 0.33.0: the name the PC shows for this session (default: the customer's name). */
  pcLabel: z.string().trim().max(60).optional(),
  /** Prepaid only: how the customer pays now. */
  ...sessionTenders,
  notes: z.string().trim().max(500).optional(),
  /** Idempotency key: a retried request never starts a second session. */
  clientRequestId: z.string().min(8).max(64).optional(),
  /** Approving a customer's request: it is marked approved in the same transaction (once). */
  requestId: z.string().uuid().optional(),
  /** 0.19.0: start with minutes from a time credit sold for this PC (prepaid, minutes only). */
  creditId: z.string().uuid().optional(),
  /**
   * 0.32.0: the staff confirmed starting on a PC that a reservation keeps (see reservation_conflict).
   * 0.33.4: this starts the session for someone else; the booking keeps its PC (it is not used up).
   */
  ignoreReservation: z.boolean().optional(),
  /**
   * 0.33.4: the booked customer arrived — this start uses up the PC's hold of that reservation, at
   * any time before the booking's window ends (early arrivals too). `409 reservation_mismatch` when
   * the reservation does not keep this PC.
   */
  reservationId: z.string().uuid().optional(),
});
export type StartSessionRequest = z.infer<typeof startSessionSchema>;

/** 0.33.0: change or clear the name a running session shows on its PC (null: back to the customer or the PC's own name). */
export const renameSessionPcSchema = z.object({
  pcLabel: z.string().trim().min(1).max(60).nullable(),
});
export type RenameSessionPcRequest = z.infer<typeof renameSessionPcSchema>;

/** 0.44.0: move a running session to another PC, keeping the same session (minutes, bill, customer). */
export const transferSessionSchema = z.object({
  toStationId: z.string().uuid(),
});
export type TransferSessionRequest = z.infer<typeof transferSessionSchema>;

export const extendSessionSchema = z
  .object({
    packageId: z.string().uuid().optional(),
    minutes: z
      .number()
      .int()
      .min(1)
      .max(24 * 60)
      .optional(),
    ...sessionTenders,
    clientRequestId: z.string().min(8).max(64).optional(),
    /** Approving a customer's extension request (see startSessionSchema.requestId). */
    requestId: z.string().uuid().optional(),
    /** 0.19.0: extend with minutes from a time credit sold for this PC (minutes only). */
    creditId: z.string().uuid().optional(),
    /**
     * 0.36.0: a paid session takes the minutes now and pays them at the end — nothing is taken
     * here, the amount joins the PC's bill (`SessionSummary.dueCents`) and waits at the desk when
     * the session ends. A pay-at-the-end session always works like this.
     */
    later: z.boolean().optional(),
    /**
     * 0.36.0: the registered customer of this session, set or changed here (pay later and the
     * balance need one). The session keeps it.
     */
    customerId: z.string().uuid().optional(),
  })
  .refine((e) => Boolean(e.packageId) !== Boolean(e.minutes), {
    message: 'either a package or a number of minutes',
    path: ['minutes'],
  });
export type ExtendSessionRequest = z.infer<typeof extendSessionSchema>;

/**
 * 0.36.0: set, change or clear who sits at a session — the registered customer (`customerId`) or
 * a name typed by hand (`customerName`). Both null clears it. For a running session and for an
 * ended one whose bill still waits. The products on its bill follow the customer.
 */
export const sessionCustomerSchema = z
  .object({
    customerId: z.string().uuid().nullable(),
    customerName: z.string().trim().max(80).nullable().optional(),
  })
  .refine((c) => !(c.customerId && c.customerName), {
    message: 'either a registered customer or a typed name',
    path: ['customerName'],
  });
export type SessionCustomerRequest = z.infer<typeof sessionCustomerSchema>;

/**
 * 0.36.0 — payment for one or several PCs on ONE receipt, at any time: while the sessions run or
 * after they ended. Each PC pays what it owes right now — time that is not paid yet and the
 * products on its bill.
 *
 * - A paid (prepaid) session: the minutes added "to pay at the end", and its products. It runs on.
 * - A pay-at-the-end session that runs: the whole reserved amount; from then on it is a paid
 *   session and runs until its time is up.
 * - An open-time session that runs: with `stopOpen` (the default) it is stopped and billed in
 *   full; without, the time so far is paid and the session runs on — the rest is owed later.
 * - An ended session whose bill waits: the bill.
 *
 * A session with nothing to pay is left out (see `skipped`); when nothing at all is owed the
 * request is refused (409 `nothing_due`).
 */
export const paySessionsSchema = z.object({
  sessionIds: z.array(z.string().uuid()).min(1).max(100),
  stopOpen: z.boolean().default(true),
  /** Who pays (pay later and the balance need a registered customer). Goes on the receipt. */
  customerId: z.string().uuid().nullable().default(null),
  /** Comes off the time of the bill (`pos.discount`); spread over the PCs by their share. */
  discountCents: z.number().int().min(0).max(1_000_000).default(0),
  ...sessionTenders,
  /**
   * The `asOf` of the quote the desk showed (`POST /sessions/pay/quote`): running time is priced
   * at that instant, so the amount shown is the amount billed while the money is counted. The
   * server bounds it (never the future, never more than `SESSION_STOP_CLOCK_GRACE_SECONDS` back).
   */
  asOf: z.string().datetime().optional(),
  /** Idempotency key: a retried request never takes the money twice. */
  clientRequestId: z.string().min(8).max(64).optional(),
});
export type PaySessionsRequest = z.infer<typeof paySessionsSchema>;

/** `GET /sessions/open-bills?customerId=` — what a customer has on the PCs and has not paid. */
export interface CustomerOpenBills {
  customerId: string;
  bills: {
    session: SessionSummary;
    /**
     * The products on this bill, oldest first. Since 0.40.0 one row per time a product was put on
     * the bill (the same drink taken twice is two rows), each with that moment in `addedAt`.
     */
    items: {
      name: string;
      quantityMilli: number;
      lineTotalCents: number;
      creditLineTotalCents?: number;
      addedAt: string;
    }[];
    /** Product subtotal if the receipt creates debt. */
    creditOrdersCents?: number;
  }[];
  /** Time and products still to pay on these PCs. */
  totalCents: number;
}

export const paySessionsQuoteSchema = z.object({
  sessionIds: z.array(z.string().uuid()).min(1).max(100),
  stopOpen: z.boolean().default(true),
  /**
   * 0.42.0: who pays, as `paySessionsSchema.customerId`. ONE PC that has no customer of its own
   * takes the payer as its customer — so a card shown only at the desk still gets the member
   * price. The quote shows the amounts that payment would take.
   */
  customerId: z.string().uuid().nullable().default(null),
});

/** `POST /sessions/pay/quote` — the lines `pay` would put on the receipt right now. */
export interface PaySessionsQuote {
  /** Send this back as `asOf` with the payment. */
  asOf: string;
  bills: (PaySessionsBill & {
    customerId: string | null;
    customerName: string | null;
    billingMode: BillingMode;
    /**
     * The products on this PC's bill, oldest first. `addedAt` (0.40.0) is the moment each one was
     * put on the bill — added by the desk, or accepted by it when the customer sent it from the PC.
     */
    items: {
      name: string;
      quantityMilli: number;
      lineTotalCents: number;
      creditLineTotalCents?: number;
      addedAt: string;
    }[];
    /** Product subtotal if the receipt creates debt. */
    creditOrdersCents?: number;
    /** 0.42.0: the member price this PC's time is counted at; null / absent = the normal price. */
    member?: SessionMemberRate | null;
  })[];
  skipped: PaySessionsResponse['skipped'];
  timeCents: number;
  ordersCents: number;
  totalCents: number;
}

/** One PC on the receipt of `POST /sessions/pay`. */
export interface PaySessionsBill {
  sessionId: string;
  stationId: string;
  stationCode: string;
  stationName: string;
  /** Time paid on this receipt, after this PC's share of the discount. */
  timeCents: number;
  discountCents: number;
  ordersCents: number;
  /** An open-time session that was stopped by this payment. */
  stopped: boolean;
  /** The session runs on after the payment. */
  running: boolean;
}

export interface PaySessionsResponse {
  /**
   * The one receipt. null when nothing had to be paid: open-time sessions that owed nothing were
   * stopped, and there is no receipt of 0.00.
   */
  payment: SessionPaymentSummary | null;
  bills: PaySessionsBill[];
  /** Sessions that owed nothing (or were cancelled) and are not on the receipt. */
  skipped: { sessionId: string; reason: 'nothing_due' | 'cancelled' | 'not_found' }[];
  totalCents: number;
}

/**
 * 0.20.11: take minutes off a running prepaid or pay-at-the-end session. No money moves: a prepaid
 * session keeps what was paid, a pay-at-the-end session gets a smaller reservation.
 */
export const removeSessionTimeSchema = z.object({
  minutes: z
    .number()
    .int()
    .min(1)
    .max(24 * 60),
  clientRequestId: z.string().min(8).max(64).optional(),
});
export type RemoveSessionTimeRequest = z.infer<typeof removeSessionTimeSchema>;

/** Takes the same minutes off several running sessions at once (one outcome per session). */
export const bulkRemoveTimeSchema = z.object({
  sessionIds: z.array(z.string().uuid()).min(1).max(60),
  minutes: z
    .number()
    .int()
    .min(1)
    .max(24 * 60),
});
export type BulkRemoveTimeRequest = z.infer<typeof bulkRemoveTimeSchema>;

/**
 * Payment for several PCs at once (0.23.0). `fixed`: each bill becomes exactly `amountCents`
 * (a discount of the difference; a fixed amount above the bill is refused). `discount`: `amountCents`
 * comes off each bill. Prepaid sessions are paid at the start and are refused.
 */
export const bulkSettleSchema = z.object({
  sessionIds: z.array(z.string().uuid()).min(1).max(60),
  mode: z.enum(['fixed', 'discount']),
  amountCents: z.number().int().min(0).max(1_000_000),
  /** 0.27.0: how a change to an already paid bill is given back (or taken in). Unpaid bills ignore it. */
  method: z.enum(['cash', 'card', 'bank_transfer', 'other']).default('cash'),
});
export type BulkSettleRequest = z.infer<typeof bulkSettleSchema>;

/**
 * 0.27.0 — change the price of a bill that is already paid (prepaid time, or a collected bill).
 * `fixed`: the bill becomes exactly `amountCents`. `discount`: `amountCents` comes off the bill.
 * A lower price gives the difference back from the drawer (or the card terminal); a higher one
 * takes the difference in.
 */
export const adjustPriceSchema = z.object({
  mode: z.enum(['fixed', 'discount']),
  amountCents: z.number().int().min(0).max(1_000_000),
  method: z.enum(['cash', 'card', 'bank_transfer', 'other']).default('cash'),
  reason: z.string().trim().min(2).max(200).default('Ndryshim i çmimit'),
});
export type AdjustPriceRequest = z.infer<typeof adjustPriceSchema>;

export interface AdjustPriceResult {
  session: SessionSummary;
  adjustment: {
    previousCents: number;
    newCents: number;
    /** Negative: money given back. Positive: money taken in. */
    deltaCents: number;
    method: 'cash' | 'card' | 'bank_transfer' | 'other';
    refundNo: string | null;
  };
}

/** The session that paid for a sale (for the Sales page), or null when the sale has no PC time. */
export interface SaleSessionLink {
  sessionId: string;
  stationCode: string;
  billingMode: BillingMode;
  finalPriceCents: number | null;
  /** What the customer has paid for this sale (net of refunds). */
  paidCents: number;
}

export interface BulkSettleResult {
  settled: number;
  failed: number;
  results: {
    sessionId: string;
    ok: boolean;
    error: string | null;
    /** The amount the customer pays for this session (cents), when settled. */
    finalCents: number | null;
  }[];
}

export interface BulkRemoveTimeResult {
  removed: number;
  failed: number;
  results: { sessionId: string; ok: boolean; error: string | null }[];
}

/** 0.18.0: free minutes for a running session (`sessions.gift`) — no sale, no money, full audit. */
export const sessionGiftSchema = z.object({
  minutes: z.number().int().min(1).max(600),
  reason: z.string().trim().max(200).optional(),
});
export type SessionGiftRequest = z.infer<typeof sessionGiftSchema>;

/**
 * 0.18.0: "+ minutes" for every selected PC in one click (gift, or paid with one tender).
 * 0.18.1: `payments` is ONE tender step for the whole batch — the server splits it across the
 * prepaid bills (`allocatePayments`); end-pay sessions add their time to the bill at the end and
 * take nothing now; gift takes nothing at all.
 */
/**
 * 0.19.4: "Ndalo" for every selected PC in one step. Each running session is stopped and nothing is
 * charged now (see `endSessionSchema.parkForDesk`); one failing session does not stop the others.
 */
export const bulkEndSessionsSchema = z.object({
  sessionIds: z.array(z.string().uuid()).min(1).max(100),
});
export type BulkEndSessionsRequest = z.infer<typeof bulkEndSessionsSchema>;

export interface BulkEndSessionsResult {
  ended: number;
  failed: number;
  results: {
    sessionId: string;
    stationId: string | null;
    ok: boolean;
    error: string | null;
  }[];
}

export const bulkMinutesSchema = z
  .object({
    stationIds: z.array(z.string().uuid()).min(1).max(60),
    packageId: z.string().uuid().optional(),
    minutes: z
      .number()
      .int()
      .min(1)
      .max(24 * 60)
      .optional(),
    gift: z.boolean().default(false),
    reason: z.string().trim().max(200).optional(),
    /** Paid mode: how the batch is paid at the desk (cash / card / bank transfer / other). */
    paymentMethod: z.enum(PAYMENT_METHODS).default('cash'),
    /**
     * Paid mode: the tenders for the whole batch (see above). Takes precedence over paymentMethod.
     * 0.36.0: `credit` (pay later) and `wallet` are allowed with `customerId`.
     */
    payments: z.lazy(() => z.array(salePaymentInputSchema).max(5)).optional(),
    /**
     * 0.36.0: nothing is paid now — every paid session takes the minutes on its bill, to pay at
     * the end (see `extendSessionSchema.later`).
     */
    later: z.boolean().default(false),
    /** 0.36.0: who pays the batch (needed for pay later and the balance). The sessions keep their own customers. */
    customerId: z.string().uuid().optional(),
  })
  .refine((e) => Boolean(e.packageId) !== Boolean(e.minutes), {
    message: 'either a package or a number of minutes',
    path: ['minutes'],
  })
  .refine(
    (e) =>
      Boolean(e.customerId) ||
      !(e.payments ?? []).some((p) => p.method === 'credit' || p.method === 'wallet'),
    { message: 'pay later and the balance need a customer', path: ['customerId'] },
  )
  .refine((e) => !(e.payments ?? []).some((p) => p.method === 'staff'), {
    message: 'a staff purchase cannot pay PC time',
    path: ['payments'],
  });
export type BulkMinutesRequest = z.infer<typeof bulkMinutesSchema>;

export interface BulkMinutesApplied {
  stationId: string;
  code: string;
  minutes: number;
  /** Paid now for this PC. */
  priceCents: number;
  /** 0.36.0: put on this PC's bill, to pay at the end. */
  laterCents?: number;
}
export interface BulkMinutesSkipped {
  stationId: string;
  code: string;
  reason: 'no_active_session' | 'not_extendable' | 'error';
  detail?: string | null;
}
export interface BulkMinutesResult {
  applied: BulkMinutesApplied[];
  skipped: BulkMinutesSkipped[];
  totalCents: number;
}

/** 0.18.0: the debts page groups by customer — one row, click for the invoices. */
export interface DebtCustomerGroup {
  customerId: string;
  name: string;
  code: string | null;
  phone: string | null;
  totalCents: number;
  count: number;
  oldestDue: string | null;
}

/** How far back staff may "stop the clock" before the end request actually arrives. */
export const SESSION_STOP_CLOCK_GRACE_SECONDS = 10 * 60;

export const endSessionSchema = z.object({
  /** Postpaid only: discount applied by staff with the pos.discount permission. */
  discountCents: z.number().int().min(0).max(1_000_000).default(0),
  /**
   * Postpaid only: how many seconds before this request staff stopped the clock (opened the
   * checkout), so the amount quoted to the customer is the amount billed while the money is
   * counted. A duration rather than a timestamp so Admin/Server clock skew cannot shift it. The
   * server bounds it: never before the start, ignored while paused, never more than
   * `SESSION_STOP_CLOCK_GRACE_SECONDS`.
   */
  stoppedSecondsAgo: z.number().int().min(0).max(86_400).optional(),
  /**
   * 0.19.4: bulk stop — the time is priced now, nothing is charged, and the bill waits at the desk
   * (postpaid and pay-at-the-end) or the open orders stay open (prepaid). Used by `/sessions/bulk-end`.
   */
  parkForDesk: z.boolean().optional(),
  /** Attach the customer at checkout (a walk-in session that ends with "pay later"). */
  customerId: z.string().uuid().optional(),
  ...sessionTenders,
  notes: z.string().trim().max(500).optional(),
});
export type EndSessionRequest = z.infer<typeof endSessionSchema>;

export interface SessionQuoteResponse {
  billingMode: BillingMode;
  /** Prepaid / end pay: minutes booked. Postpaid: null. */
  minutes: number | null;
  /** Prepaid: amount due now. End pay: amount due when the time ends. Postpaid: 0. */
  priceCents: number;
  rule: { id: string; name: string; rateCentsPerHour: number } | null;
  /**
   * The package the time is sold as. 0.42.0 — `priceCents` is the package's own price: for a
   * member the quote's `priceCents` is lower when the package's minutes cost less at his price.
   */
  package: { id: string; name: string; priceCents?: number } | null;
  terms: {
    rateCentsPerHour: number;
    billingIncrementMinutes: number;
    minimumMinutes: number;
    minimumChargeCents: number;
    roundingMode: 'up' | 'down' | 'nearest';
    roundingIncrementCents: number;
    freeMinutes?: number;
  };
  /**
   * 0.42.0: the customer is a member and the time is priced at his level's price for an hour.
   * `terms.rateCentsPerHour` already is that price; `normalRateCentsPerHour` is what everyone
   * else pays right now. Null / absent: the normal price (no customer, no membership, a level
   * without a price of its own, or a normal price that is already lower). With a package the
   * member pays the lower of the two: the package's price or its minutes at his price.
   */
  member?: SessionMemberRate | null;
}

/** 0.42.0: the member price a quote or a session is priced at. */
export interface SessionMemberRate {
  typeId: string;
  typeName: string;
  rateCentsPerHour: number;
  normalRateCentsPerHour: number;
}

export const SESSION_PAUSED_BY = ['staff', 'customer', 'grace'] as const;
export type SessionPausedBy = (typeof SESSION_PAUSED_BY)[number];

export interface SessionSummary {
  id: string;
  stationId: string;
  stationCode: string;
  stationName: string;
  customerId: string | null;
  customerName: string | null;
  /** 0.33.0: the name shown for the PC during this session only (null: the PC's own name). */
  pcLabel: string | null;
  billingMode: BillingMode;
  status: SessionStatus;
  ruleName: string | null;
  packageName: string | null;
  rateCentsPerHour: number;
  /** Pricing terms frozen at start — lets the Admin tick the live price with the shared formula. */
  terms: SessionQuoteResponse['terms'];
  /**
   * 0.42.0: this session is priced at a member's price for an hour (its customer holds a level
   * with a price of its own). Null / absent: the normal price.
   */
  memberRate?: SessionMemberRate | null;
  plannedSeconds: number | null;
  startedAt: string;
  endsAt: string | null;
  pausedAt: string | null;
  /** Who paused it (`paused` only): staff in LIKApcs, the customer at the PC, or the server
   * after the PC went offline (`grace`). */
  pausedBy: SessionPausedBy | null;
  /** Customer pauses end by themselves at this instant (`sessions.pause_max_minutes`); null = no limit / not a customer pause. */
  autoResumeAt: string | null;
  totalPausedSeconds: number;
  endedAt: string | null;
  endReason: SessionEndReason | null;
  /** Live sessions: seconds billed so far (server clock). Ended: final billable seconds. */
  billableSeconds: number;
  /** Live sessions: price so far (postpaid) or paid amount (prepaid). Ended: final price. */
  currentPriceCents: number;
  quotedPriceCents: number | null;
  discountCents: number;
  finalPriceCents: number | null;
  saleId: string | null;
  receiptNo: string | null;
  billedAt: string | null;
  createdByName: string | null;
  notes: string | null;
  /** Accepted "on the bill" orders still open on this session: settled together with it (0.10.0). */
  openOrdersCents: number;
  /** Accepted products at their credit-eligible prices. */
  openOrdersCreditCents?: number;
  openOrdersCount: number;
  /**
   * 0.36.0: time that is still to pay on this session right now (the products on the bill come on
   * top: `openOrdersCents`). Paid session: the minutes added "to pay at the end". Pay at the end:
   * the reserved amount while it runs, the amount fixed at the end afterwards. Open time: the
   * running amount minus `advanceCents`. 0 once the bill is paid.
   */
  dueCents: number;
  /** 0.36.0: open time only — what was already paid for the time while the session runs on. */
  advanceCents: number;
  /**
   * 0.36.0: a paid session — how many of its last seconds were added "to pay at the end". With
   * `dueCents` and `unpaidTimeDueCents` the desk shows what stopping it right now would cost.
   */
  unpaidSeconds: number;
  /**
   * End pay (0.14.0): the session has ended but the bill has not been collected yet — it sits in
   * the "awaiting payment" strip until `POST /sessions/:id/collect`. `finalPriceCents` is the
   * amount due for the time (open orders on the bill come on top, see `openOrdersCents`).
   */
  awaitingPayment: boolean;
  createdAt: string;
}

/** `POST /sessions/:id/collect` — staff take the money for an ended End Pay session. */
export const collectSessionSchema = z.object({
  discountCents: z.number().int().min(0).max(1_000_000).default(0),
  /** Attach / change the customer at the desk (balance or pay later need one). */
  customerId: z.string().uuid().optional(),
  ...sessionTenders,
  notes: z.string().trim().max(500).optional(),
});
export type CollectSessionRequest = z.infer<typeof collectSessionSchema>;

/** 0.21.0 — pay all: the bills waiting at one PC, paid in one tender step (cash by default). */
export const collectStationSchema = z.object({ ...sessionTenders });
export type CollectStationRequest = z.infer<typeof collectStationSchema>;

/** One bill settled by a pay-all step; each keeps its own sale and receipt. */
export interface CollectStationResponse {
  /** The PC the bills were waiting at; null when the step covered every PC (0.19.5). */
  stationId: string | null;
  /** One entry per bill paid; `payment` carries the receipt the desk prints for it. */
  collected: {
    sessionId: string;
    receiptNo: string;
    totalCents: number;
    payment: SessionPaymentSummary | null;
  }[];
  totalCents: number;
}

/** Outcome of the command mirrored to the PC after a session transition. */
export interface ClientAckSummary {
  commandId: string;
  command: string;
  ok: boolean;
  error?: string;
}

/** Money side of a session transition that produced a bill (prepaid start/extend, postpaid end). */
/** 0.34.0: notification payloads (admin socket). Times are ISO strings. */
export interface StaffLoginEvent {
  userId: string;
  username: string;
  fullName: string;
  via: 'phone' | 'web';
  at: string;
}

export interface DebtChangedEvent {
  action: 'paid' | 'rescheduled' | 'written_off';
  customerName: string | null;
  amountCents: number | null;
  at: string;
}

export interface StockLowEvent {
  productId: string;
  name: string;
  stockMilli: number;
  minStockMilli: number;
  at: string;
}

export interface SessionPaymentSummary {
  saleId: string;
  receiptNo: string;
  totalCents: number;
  /** Sum of tenders (cash counted as handed over, before change). */
  paidCents: number;
  changeCents: number;
  /** Part put on the customer's tab ("pay later"), 0 otherwise. */
  creditCents: number;
  dueDate: string | null;
}

export interface SessionMutationResponse {
  session: SessionSummary;
  /** null when no client PC is connected to the station. */
  client: ClientAckSummary | null;
  /** Present when this transition billed something. */
  payment?: SessionPaymentSummary | null;
}

export interface SessionEventSummary {
  id: number;
  eventType: string;
  occurredAt: string;
  actorName: string | null;
  payload: Record<string, unknown>;
}

export const sessionListQuerySchema = z.object({
  status: z.enum(SESSION_STATUSES).optional(),
  stationId: z.string().uuid().optional(),
  customerId: z.string().uuid().optional(),
  /** `true` = only ended End Pay sessions whose bill is still to be collected (0.14.0). */
  awaitingPayment: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .transform((v) => v === true || v === 'true')
    .optional(),
  from: z.string().datetime().optional(),
  to: z.string().datetime().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
export type SessionListQuery = z.infer<typeof sessionListQuerySchema>;
