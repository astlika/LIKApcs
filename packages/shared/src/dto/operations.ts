import { z } from 'zod';
import { AD_THEMES, CLIENT_ADS_CAPTIONS, CLIENT_ADS_GRIDS, CLIENT_ADS_IMAGE_FITS, CLIENT_ADS_LAYOUTS, CLIENT_ADS_STYLES } from '../settings.js';
import { BACKUP_FILE_FORMATS, REFUND_METHODS } from './sales.js';
import { STATION_BADGES } from './stations.js';
import { isoDate } from './common.js';
import { paginationQuerySchema, uuidSchema } from './common.js';
import type { AdTheme, ClientAdsGrid } from '../settings.js';
import type { BackupContents, BackupSummary, CustomerSummary, RestoreResult, SaleDetail, SaleStatus } from './sales.js';
import type { ClientAdsCaption, ClientAdsImageFit, ClientAdsLayout, ClientAdsStyle } from '../settings.js';
import type { ClientAdsFeed, ClientDisplayConfig } from '../protocol.js';
import type { PaymentMethod } from './sessions.js';
// ─── Backup file with progress (0.38.0) ──────────────────────────────────────

/** The steps of a long backup or restore, in the order they are shown to the owner. */
export const BACKUP_JOB_PHASES = [
  'starting',
  // making a backup
  'database',
  'files',
  'packing',
  'verifying',
  'encrypting',
  'finishing',
  // restoring one
  'checking',
  'decrypting',
  'unpacking',
  'upgrading',
  'safety_copy',
  'restoring_database',
  'checking_references',
  'restoring_files',
] as const;
export type BackupJobPhase = (typeof BACKUP_JOB_PHASES)[number];

/** Result of «Backup file»: the archive, what it holds, and whether it was read back whole. */
export interface BackupFileResult {
  backup: BackupSummary;
  contents: BackupContents;
  /** True once the finished archive was read back and every table and file matched. */
  verified: boolean;
  /** Folder on the main PC where the archive is kept as well. */
  directory: string;
}

/**
 * A long backup or restore running on the server. Read with `GET /backups/jobs/:id`, which needs
 * no sign-in (the id is the key) and never touches the database, so it answers while a restore
 * holds every table.
 */
export interface BackupJobStatus {
  id: string;
  kind: 'backup' | 'restore';
  state: 'running' | 'succeeded' | 'failed';
  /** 0–100; never goes backwards. 100 only when `state` is `succeeded`. */
  percent: number;
  phase: BackupJobPhase;
  /** Position inside the phase (table 12 of 71, file 120 of 243); null when it is not counted. */
  current: number | null;
  total: number | null;
  startedAt: string;
  finishedAt: string | null;
  error: { code: string; message: string } | null;
  backup: BackupFileResult | null;
  restore: RestoreResult | null;
}

export interface BackupJobStarted {
  jobId: string;
}

/**
 * «Backup file»: an optional password of its own for this one file, and (0.41.0) how the file is
 * written. Without `format` the packed archive is made, as before.
 */
export const backupFileSchema = z.object({
  password: z.string().min(4).max(200).optional(),
  format: z.enum(BACKUP_FILE_FORMATS).default('archive'),
});
export type BackupFileRequest = z.infer<typeof backupFileSchema>;

/** Restore on a fresh installation (no user yet): the uploaded archive and, if it has one, its password. */
export const freshRestoreSchema = z.object({
  backupId: z.string().uuid(),
  archivePassword: z.string().min(1).max(200).optional(),
});
export type FreshRestoreRequest = z.infer<typeof freshRestoreSchema>;

/** An archive that was just uploaded: its row in the list and what it holds. */
export interface BackupUploadResult {
  backup: BackupSummary;
  contents: BackupContents;
}

/** A short-lived key that lets a plain link download one archive (a link cannot send the sign-in). */
export interface BackupDownloadTicket {
  ticket: string;
  expiresAt: string;
}

export const backupUploadQuerySchema = z.object({
  fileName: z
    .string()
    .trim()
    .min(1)
    .max(160)
    .regex(
      /^[A-Za-z0-9._-]+$/,
      'file name may only contain letters, digits, dot, dash, underscore',
    ),
});

/** Sets or changes the backup password. The owner's own password is re-checked (like restore). */
export const backupEncryptionSchema = z.object({
  /** New backup password (at least 8 characters). */
  archivePassword: z.string().min(8).max(200),
  /** The acting user's own account password. */
  password: z.string().min(1).max(200),
  confirm: z.literal(true),
});
export type BackupEncryptionRequest = z.infer<typeof backupEncryptionSchema>;

// ═══════════════════════════════════════════════════════════════════════════════
// Phase 7: updates dashboard
// ═══════════════════════════════════════════════════════════════════════════════

export const UPDATE_COMPONENTS = ['admin', 'client', 'server'] as const;
export type UpdateComponent = (typeof UPDATE_COMPONENTS)[number];
export const UPDATE_STATUSES = [
  'pending',
  'downloading',
  'downloaded',
  'installing',
  'succeeded',
  'failed',
  'rolled_back',
] as const;
export type UpdateStatus = (typeof UPDATE_STATUSES)[number];

/** A release known to the server (from the GitHub update manifests). */
export interface ApplicationVersionSummary {
  component: UpdateComponent;
  version: string;
  channel: 'stable' | 'beta';
  releasedAt: string | null;
  releaseNotes: string | null;
  downloadUrl: string | null;
  /** Detached minisign signature of the installer, as published in the manifest. */
  signed: boolean;
  isLatest: boolean;
}

export type ClientVersionState = 'current' | 'outdated' | 'newer' | 'unknown';

export interface ClientUpdateRow {
  deviceId: string;
  stationId: string | null;
  stationCode: string | null;
  stationName: string | null;
  hostname: string | null;
  appVersion: string | null;
  online: boolean;
  lastSeenAt: string | null;
  state: ClientVersionState;
  lastUpdate: {
    status: UpdateStatus;
    toVersion: string;
    startedAt: string;
    finishedAt: string | null;
    errorMessage: string | null;
  } | null;
}

export interface UpdateHistoryEntry {
  id: string;
  component: UpdateComponent;
  deviceId: string | null;
  stationCode: string | null;
  fromVersion: string | null;
  toVersion: string;
  status: UpdateStatus;
  initiatedByName: string | null;
  /** Client runs: what started them (`command` = pushed from Admin, `incompatible` = forced). */
  trigger: string | null;
  startedAt: string;
  finishedAt: string | null;
  errorMessage: string | null;
}

export interface UpdateCheckState {
  checkedAt: string | null;
  ok: boolean | null;
  error: string | null;
  /** Where the manifests are fetched from (for the dashboard's "source" line). */
  feedUrl: string;
}

export interface UpdatesOverview {
  server: { version: string; schemaVersion: number; startedAt: string };
  /**
   * Version every client should run: always the server's. The main PC (server + Admin) is updated
   * first; clients are then pushed to the same version (a client may not be newer than its server).
   */
  targetVersion: string;
  latest: {
    admin: ApplicationVersionSummary | null;
    client: ApplicationVersionSummary | null;
    /** The release feed carries a newer main-PC installer than the running server. */
    serverUpdateAvailable: boolean;
  };
  check: UpdateCheckState;
  policy: {
    channel: 'stable' | 'beta';
    checkOnStartup: boolean;
    autoDownload: boolean;
    clientPolicy: 'manual' | 'idle_only' | 'maintenance_window';
    maintenanceWindow: string;
  };
  clients: ClientUpdateRow[];
  counts: { clients: number; online: number; outdated: number; updating: number };
  history: UpdateHistoryEntry[];
}

export const updateEventSchema = z.object({
  component: z.enum(['admin', 'server']),
  fromVersion: z.string().trim().max(40).nullable().optional(),
  toVersion: z.string().trim().min(1).max(40),
  status: z.enum(UPDATE_STATUSES),
  error: z.string().trim().max(500).nullable().optional(),
});
export type UpdateEventRequest = z.infer<typeof updateEventSchema>;

// ═══════════════════════════════════════════════════════════════════════════════
// Phase 7: invoices & printing
// ═══════════════════════════════════════════════════════════════════════════════

export const INVOICE_STATUSES = ['issued', 'void'] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

export const createInvoiceSchema = z.object({
  saleId: uuidSchema,
  customerId: uuidSchema.nullable().optional(),
  billingName: z.string().trim().min(1).max(200),
  billingTaxId: z.string().trim().max(60).nullable().optional(),
  billingAddress: z.string().trim().max(500).nullable().optional(),
  billingEmail: z.string().trim().email().max(200).nullable().optional().or(z.literal('')),
  notes: z.string().trim().max(1000).nullable().optional(),
  /** Overrides `printing.invoice_due_days` for this invoice. */
  dueDays: z.number().int().min(0).max(365).optional(),
});
export type CreateInvoiceRequest = z.infer<typeof createInvoiceSchema>;

export const voidInvoiceSchema = z.object({ reason: z.string().trim().min(3).max(500) });
export type VoidInvoiceRequest = z.infer<typeof voidInvoiceSchema>;

export const invoiceListQuerySchema = z.object({
  status: z.enum(INVOICE_STATUSES).optional(),
  customerId: uuidSchema.optional(),
  q: z.string().trim().max(60).optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
export type InvoiceListQuery = z.infer<typeof invoiceListQuerySchema>;

export interface InvoiceSummary {
  id: string;
  invoiceNo: string;
  status: InvoiceStatus;
  saleId: string;
  receiptNo: string | null;
  customerId: string | null;
  billingName: string;
  billingTaxId: string | null;
  billingAddress: string | null;
  billingEmail: string | null;
  notes: string | null;
  issuedAt: string;
  /** ISO date (YYYY-MM-DD) or null = due on issue. */
  dueAt: string | null;
  issuedByName: string | null;
  totalCents: number;
  taxCents: number;
  printCount: number;
  lastPrintedAt: string | null;
  voidedAt: string | null;
  voidedByName: string | null;
  voidReason: string | null;
}

export interface InvoiceDetail extends InvoiceSummary {
  sale: SaleDetail;
}

export interface InvoicesListResponse {
  items: InvoiceSummary[];
  total: number;
  page: number;
  pageSize: number;
  summary: { count: number; totalCents: number };
}

/** Everything needed to render / print an A4 invoice. */
export interface InvoiceData {
  business: {
    name: string;
    legalName: string;
    address: string;
    city: string;
    phone: string;
    email: string;
    website: string;
    taxId: string;
    registrationNo: string;
    bankDetails: string;
    footer: string;
  };
  invoice: InvoiceSummary;
  sale: SaleDetail;
  currency: string;
  printedAt: string;
  isReprint: boolean;
}

// ─── Customer debts ("pay later") ───────────────────────────────────────────────
export const DEBT_STATUSES = ['open', 'partial', 'paid', 'written_off'] as const;
export type DebtStatus = (typeof DEBT_STATUSES)[number];

export interface DebtSummary {
  id: string;
  customerId: string;
  customerCode: string;
  customerName: string;
  customerPhone: string | null;
  /** Sale or session bill that opened the debt (null for debts opened by hand). */
  saleId: string | null;
  receiptNo: string | null;
  amountCents: number;
  paidCents: number;
  remainingCents: number;
  status: DebtStatus;
  /** YYYY-MM-DD */
  dueDate: string;
  /** Days past the due date for open debts (0 when not yet due). */
  overdueDays: number;
  /** What was bought: the item names of the originating sale (null for debts opened by hand). */
  itemsText: string | null;
  /** 0.19.0: planned installments (null = a plain debt). 0.19.8: parts fully paid, and what is left of the next unpaid part. */
  installmentCount: number | null;
  installmentsPaid: number;
  installmentCents: number | null;
  notes: string | null;
  createdByName: string | null;
  createdAt: string;
  settledAt: string | null;
}

export interface DebtPaymentSummary {
  id: string;
  amountCents: number;
  method: PaymentMethod;
  reference: string | null;
  receivedAt: string;
  receivedByName: string | null;
}

/** 0.19.8: one part of an installment plan. */
export interface DebtInstallment {
  seq: number;
  amountCents: number;
  paidCents: number;
  remainingCents: number;
  /** YYYY-MM-DD */
  dueDate: string;
  status: 'open' | 'partial' | 'paid';
  /** Days past the due date while the part is unpaid (0 otherwise). */
  overdueDays: number;
}

export interface DebtDetail extends DebtSummary {
  payments: DebtPaymentSummary[];
  /** Empty for a plain debt. */
  installments: DebtInstallment[];
  writtenOffReason: string | null;
  /** Lines of the originating sale, for the "what was it" question at the counter. */
  items: { description: string; quantityMilli: number; lineTotalCents: number }[];
}

export interface DebtsOverview {
  openCents: number;
  overdueCents: number;
  dueTodayCents: number;
  openCount: number;
  overdueCount: number;
  /** Distinct customers with an open debt. */
  debtors: number;
}

export const DEBT_LIST_FILTERS = [
  'open',
  'overdue',
  'due_today',
  'rescheduled',
  'paid',
  'written_off',
  'all',
] as const;
export const debtListQuerySchema = paginationQuerySchema.extend({
  filter: z.enum(DEBT_LIST_FILTERS).default('open'),
  customerId: uuidSchema.optional(),
  q: z.string().trim().max(120).optional(),
});
export type DebtListQuery = z.infer<typeof debtListQuerySchema>;

export const debtPaymentSchema = z.object({
  amountCents: z.number().int().min(1).max(100_000_000),
  method: z.enum(REFUND_METHODS).default('cash'),
  /** Cash handed over (≥ amount); the response reports the change to give back. */
  tenderedCents: z.number().int().min(0).max(100_000_000).optional(),
  reference: z.string().trim().max(80).optional(),
  notes: z.string().trim().max(300).optional(),
  /** 0.19.8: pay this installment part only (single debt). Omitted = oldest unpaid parts first. */
  installmentSeq: z.number().int().min(1).max(24).optional(),
});
export type DebtPaymentRequest = z.infer<typeof debtPaymentSchema>;

export const debtRescheduleSchema = z.object({
  dueDate: isoDate,
  notes: z.string().trim().max(300).optional(),
});
export type DebtRescheduleRequest = z.infer<typeof debtRescheduleSchema>;

/** `POST /customers/:id/debts/reschedule` — every open debt of the customer gets the new date. */
export interface DebtRescheduleAllResult {
  debts: DebtDetail[];
  count: number;
}

export const debtWriteOffSchema = z.object({ reason: z.string().trim().min(2).max(200) });
export type DebtWriteOffRequest = z.infer<typeof debtWriteOffSchema>;

export interface DebtPaymentResult {
  /** Debts touched by this payment (one, or several for a customer-level payment). */
  debts: DebtDetail[];
  paidCents: number;
  changeCents: number;
  customer: { id: string; name: string; balanceDueCents: number };
}

// ─── Customer wallet & account statement (0.11.0) ──────────────────────────────

/** Error codes the balance tender can fail with (HTTP 409 / 400). */
export const WALLET_ERROR_CODES = {
  /** The balance is lower than the amount — `details.balanceCents` says how much there is. */
  INSUFFICIENT: 'wallet_insufficient',
  /** A balance payment needs a customer on the sale. */
  NEEDS_CUSTOMER: 'wallet_needs_customer',
  /** `wallet.enabled` is off. */
  DISABLED: 'wallet_disabled',
} as const;

export const walletTopUpSchema = z.object({
  amountCents: z.number().int().min(1).max(100_000_000),
  /** Cash handed over (≥ amount); the response reports the change to give back. */
  tenderedCents: z.number().int().min(0).max(100_000_000).optional(),
  note: z.string().trim().max(200).optional(),
});
export type WalletTopUpRequest = z.infer<typeof walletTopUpSchema>;

export const walletWithdrawSchema = z.object({
  amountCents: z.number().int().min(1).max(100_000_000),
  reason: z.string().trim().min(2).max(200),
});
export type WalletWithdrawRequest = z.infer<typeof walletWithdrawSchema>;

export const WALLET_ENTRY_TYPES = [
  'wallet_topup',
  'wallet_payment',
  'wallet_refund',
  'wallet_withdrawal',
] as const;
export type WalletEntryType = (typeof WALLET_ENTRY_TYPES)[number];

/** One line of the customer's balance ledger (newest first). */
export interface WalletEntry {
  id: string;
  type: WalletEntryType;
  /** Signed: top-ups / refunds positive, payments / withdrawals negative. */
  amountCents: number;
  balanceAfterCents: number;
  /** What the money went to / came from: a receipt, a debt payment, a refund. */
  referenceType: 'sale' | 'debt_payment' | 'refund' | 'payment' | null;
  referenceId: string | null;
  receiptNo: string | null;
  note: string | null;
  createdByName: string | null;
  createdAt: string;
}

export interface WalletMutationResult {
  customer: CustomerSummary;
  entry: WalletEntry;
  /** Top-ups: cash to hand back when more was tendered than the amount. */
  changeCents: number;
}

/**
 * `GET /customers/:id/statement` — everything that ever happened on a customer's account,
 * newest first: receipts (POS, session bills, orders) with how each was paid, debt
 * repayments, wallet top-ups / pay-outs and refunds.
 */
export const STATEMENT_FILTERS = ['all', 'receipts', 'unpaid', 'payments', 'wallet'] as const;
export type StatementFilter = (typeof STATEMENT_FILTERS)[number];

export const statementQuerySchema = paginationQuerySchema.extend({
  filter: z.enum(STATEMENT_FILTERS).default('all'),
  from: isoDate.optional(),
  to: isoDate.optional(),
});
export type StatementQuery = z.infer<typeof statementQuerySchema>;

export const STATEMENT_ENTRY_KINDS = [
  'sale',
  'refund',
  'debt_payment',
  'wallet_topup',
  'wallet_withdrawal',
] as const;
export type StatementEntryKind = (typeof STATEMENT_ENTRY_KINDS)[number];

export interface StatementEntry {
  /** `${kind}:${id}` — stable across pages. */
  key: string;
  kind: StatementEntryKind;
  at: string;
  /** Receipt / refund number, when the entry has one. */
  receiptNo: string | null;
  /** Receipts: what was bought (first lines, "PC 01 · 1h 30m" for a session bill). */
  description: string;
  stationCode: string | null;
  /** Session bills: billed play time. */
  durationSeconds: number | null;
  /** The amount of the entry (receipt total, repayment, top-up…), always ≥ 0. */
  amountCents: number;
  /** Receipts: split of the tenders. Repayments: the method used. */
  paid: { cashCents: number; walletCents: number; creditCents: number; otherCents: number };
  /** Receipts settled on credit: the debt's state today. */
  debt: {
    id: string;
    status: 'open' | 'partial' | 'paid' | 'written_off';
    remainingCents: number;
    dueDate: string;
    /** When the debt was fully settled (or written off). */
    settledAt: string | null;
  } | null;
  /** Repayments: the receipts (debts) the money went to. */
  settles: { debtId: string; receiptNo: string | null; amountCents: number }[];
  saleId: string | null;
  sessionId: string | null;
  createdByName: string | null;
  note: string | null;
}

export interface CustomerStatement {
  customer: CustomerSummary;
  /** Over the whole history (not only the filtered page). */
  totals: {
    receiptsCount: number;
    /** Sum of receipt totals net of refunds. */
    spentCents: number;
    paidCashCents: number;
    paidWalletCents: number;
    onCreditCents: number;
    debtPaidCents: number;
    debtOpenCents: number;
    walletTopUpsCents: number;
    playSeconds: number;
    firstVisitAt: string | null;
    lastVisitAt: string | null;
  };
  items: StatementEntry[];
  total: number;
  page: number;
  pageSize: number;
}

// Ads — the customer-screen slideshow (`ads` table, migration 0016)

export const AD_KINDS = ['product', 'custom'] as const;
export type AdKind = (typeof AD_KINDS)[number];

/** Per-slide time on screen; null = the owner's global interval (`client.ads_interval_seconds`). */
export const AD_DURATION_MIN_SECONDS = 3;
export const AD_DURATION_MAX_SECONDS = 120;

const adBadge = z.string().trim().min(1).max(16).nullable().optional();
const adInstant = z.string().datetime({ offset: true }).nullable().optional();
const adClock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'HH:MM');

/**
 * Slide styles (0.10.0) for the single-slide layouts (`card` / `full`): `poster` = picture with
 * the caption along the bottom (the 0.7 look), `hero` = the picture floats sharp over a blurred,
 * zoomed copy of itself with big staggered type, `split` = picture left / text right,
 * `banner` = text first with a huge price (promos).
 */
export const AD_STYLES = CLIENT_ADS_STYLES;
export type AdStyle = ClientAdsStyle;
export const AD_VIDEO_MAX_BYTES = 80 * 1024 * 1024;
export const AD_DAYS_ALL = 127;
/** Bit of a weekday in `daysMask` (Monday = 0 … Sunday = 6). */
export function adDayBit(mondayBasedIndex: number): number {
  return 1 << mondayBasedIndex;
}

/**
 * Create / update body. `product` ads: `productId` (one ad per product) and an optional
 * `promoPriceCents` that must stay below the product's selling price — while the ad is active the
 * POS charges it. `custom` ads: `title` (+ `body`), picture uploaded separately.
 */
export const adInputShape = {
    kind: z.enum(AD_KINDS),
    productId: uuidSchema.nullable().optional(),
    title: z.string().trim().min(1).max(80).nullable().optional(),
    body: z.string().trim().max(300).nullable().optional(),
    promoPriceCents: z.number().int().min(0).max(100_000_000).nullable().optional(),
    badge: adBadge,
    theme: z.enum(AD_THEMES).nullable().optional(),
    /** Slide style (0.10.0); null = the owner's default (`client.ads_style`). */
    style: z.enum(AD_STYLES).nullable().optional(),
    /** Accent colour for the price tag / badge (#RRGGBB); null = theme colour. */
    accent: z
      .string()
      .regex(/^#[0-9a-fA-F]{6}$/, '#RRGGBB')
      .nullable()
      .optional(),
    /** Call-to-action line ("Order from your seat", "Ask at the desk"). */
    cta: z.string().trim().min(1).max(60).nullable().optional(),
    /** Weekday bitmask, bit 0 = Monday … bit 6 = Sunday; 127 = every day. */
    daysMask: z.number().int().min(1).max(127).optional(),
    /** Daily window `HH:MM` (local time), both or neither; may wrap midnight (22:00 → 02:00). */
    timeFrom: adClock.nullable().optional(),
    timeTo: adClock.nullable().optional(),
    /** How often the slide comes round: 1 = normal, 2 = twice, 3 = three times per rotation. */
    weight: z.number().int().min(1).max(3).optional(),
    /** Only these PCs show the slide; null = every PC. */
    stationIds: z.array(uuidSchema).max(500).nullable().optional(),
    /** Video slide: an https:// URL (uploads go through `PUT /ads/:id/video`). */
    videoUrl: z
      .string()
      .trim()
      .url()
      .regex(/^https?:\/\//i, 'http(s) link')
      .max(2000)
      .nullable()
      .optional(),
    durationSeconds: z
      .number()
      .int()
      .min(AD_DURATION_MIN_SECONDS)
      .max(AD_DURATION_MAX_SECONDS)
      .nullable()
      .optional(),
    startsAt: adInstant,
    endsAt: adInstant,
    /** 0.12.0: the album the slide plays in; null = no album (plays first, with the defaults). */
    albumId: uuidSchema.nullable().optional(),
    enabled: z.boolean().default(true),
} as const;
export const adInputSchema = z
  .object(adInputShape)
  .superRefine((v, ctx) => {
    if (v.kind === 'product' && !v.productId)
      ctx.addIssue({ code: 'custom', path: ['productId'], message: 'Choose a product' });
    if (v.kind === 'custom' && !v.title)
      ctx.addIssue({ code: 'custom', path: ['title'], message: 'A title is required' });
    if (v.kind === 'custom' && v.promoPriceCents != null)
      ctx.addIssue({
        code: 'custom',
        path: ['promoPriceCents'],
        message: 'Only product ads carry a promo price',
      });
    if (v.startsAt && v.endsAt && new Date(v.endsAt) <= new Date(v.startsAt))
      ctx.addIssue({ code: 'custom', path: ['endsAt'], message: 'Must end after it starts' });
    if ((v.timeFrom == null) !== (v.timeTo == null))
      ctx.addIssue({ code: 'custom', path: ['timeTo'], message: 'Set both times or neither' });
    if (v.timeFrom && v.timeTo && v.timeFrom === v.timeTo)
      ctx.addIssue({ code: 'custom', path: ['timeTo'], message: 'The window is empty' });
  });
export type AdInput = z.infer<typeof adInputSchema>;
export const adPatchSchema = z
  .object(adInputShape)
  .omit({ kind: true, productId: true })
  .partial()
  .superRefine((v, ctx) => {
    // A patch may carry one of the two times only when it clears both or sets both.
    if ('timeFrom' in v !== 'timeTo' in v)
      ctx.addIssue({ code: 'custom', path: ['timeTo'], message: 'Set both times or neither' });
    if ((v.timeFrom == null) !== (v.timeTo == null))
      ctx.addIssue({ code: 'custom', path: ['timeTo'], message: 'Set both times or neither' });
    if (v.timeFrom && v.timeTo && v.timeFrom === v.timeTo)
      ctx.addIssue({ code: 'custom', path: ['timeTo'], message: 'The window is empty' });
  });
export type AdPatch = z.infer<typeof adPatchSchema>;

export const adReorderSchema = z.object({ ids: z.array(uuidSchema).min(1).max(500) });
export type AdReorderRequest = z.infer<typeof adReorderSchema>;

/** `POST /ads/products/bulk` — one plain product ad (no promo) per chosen product, in that order. */
export const adBulkProductsSchema = z.object({
  productIds: z.array(uuidSchema).min(1).max(500),
  /** 0.12.0: put the new slides straight into this album. */
  albumId: uuidSchema.nullable().optional(),
});
export type AdBulkProductsRequest = z.infer<typeof adBulkProductsSchema>;
/** `POST /ads/products/all` — every active product (optionally only those with a photo). */
export const adAddAllSchema = z.object({
  onlyWithPhoto: z.boolean().default(false),
  albumId: uuidSchema.nullable().optional(),
});
export type AdAddAllRequest = z.infer<typeof adAddAllSchema>;

/**
 * Why an ad is (not) on the screens right now — shown as a status chip in Admin. `unavailable`
 * = the product was archived; being out of stock does not hide an ad (0.7.1), the Admin only
 * flags it.
 */
export const AD_STATES = [
  'live',
  'disabled',
  'scheduled',
  'expired',
  'unavailable',
  'off_hours',
  /** 0.12.0: the slide's album is switched off. */
  'album_off',
  /** 0.19.3: a product slide whose stock is tracked and at zero — hidden from every screen. */
  'out_of_stock',
  /** 0.19.3: a slide in no album — never shown on a screen. */
  'no_album',
] as const;
export type AdState = (typeof AD_STATES)[number];

export interface AdSummary {
  id: string;
  kind: AdKind;
  /** Product ads */
  productId: string | null;
  productName: string | null;
  productSku: string | null;
  productPriceCents: number | null;
  productInStock: boolean | null;
  productActive: boolean | null;
  promoPriceCents: number | null;
  /** Custom ads: title. `body` is the slide text — also allowed under a product's name. */
  title: string | null;
  body: string | null;
  /** Picture: the custom ad's own upload, or the product's photo. Server-relative URL. */
  imageUrl: string | null;
  badge: string | null;
  /** Background preset; null = `midnight`. */
  theme: AdTheme | null;
  /** Seconds on screen; null = the global interval. */
  durationSeconds: number | null;
  startsAt: string | null;
  endsAt: string | null;
  /** 0.10.0 */
  style: AdStyle | null;
  accent: string | null;
  cta: string | null;
  daysMask: number;
  timeFrom: string | null;
  timeTo: string | null;
  weight: number;
  stationIds: string[];
  /** Server-relative URL of the uploaded video, or the external URL; null = picture / text slide. */
  videoUrl: string | null;
  /** 0.12.0: album the slide plays in (`AdAlbumSummary.id`), null = no album. */
  albumId: string | null;
  enabled: boolean;
  sortOrder: number;
  /** `live` = currently part of the client feed (`off_hours` = outside its weekly schedule). */
  state: AdState;
  createdAt: string;
  updatedAt: string;
}

/** `POST /ads/products/all|bulk` — the products that had no ad yet were added. */
export interface AdBulkResult {
  created: number;
  items: AdSummary[];
}

// ─── Albums (0.12.0, `ad_albums`) ───────────────────────────────────────────
// A named group of slides with its own look. The PCs play the albums one after another in
// `sortOrder` (slides without an album first), each completely, then start over. Every look
// field is nullable: null = "as in Settings › Client screen" (the owner's default).

export const AD_ALBUM_NAME_MAX = 60;
const adAlbumLook = {
  layout: z.enum(CLIENT_ADS_LAYOUTS).nullable().optional(),
  /** Grid layout: columns × rows per page. */
  grid: z.enum(CLIENT_ADS_GRIDS).nullable().optional(),
  imageFit: z.enum(CLIENT_ADS_IMAGE_FITS).nullable().optional(),
  caption: z.enum(CLIENT_ADS_CAPTIONS).nullable().optional(),
  /** Default slide style of the album (single-slide layouts). */
  style: z.enum(CLIENT_ADS_STYLES).nullable().optional(),
  /** Seconds per page in this album; null = the owner's interval. */
  intervalSeconds: z
    .number()
    .int()
    .min(AD_DURATION_MIN_SECONDS)
    .max(AD_DURATION_MAX_SECONDS)
    .nullable()
    .optional(),
  /** Shuffle the slides inside the album; null = the owner's setting. */
  shuffle: z.boolean().nullable().optional(),
};
export const adAlbumInputSchema = z.object({
  name: z.string().trim().min(1).max(AD_ALBUM_NAME_MAX),
  ...adAlbumLook,
  /** Off = the whole album leaves the screens (its slides show `album_off`). */
  enabled: z.boolean().default(true),
});
export type AdAlbumInput = z.infer<typeof adAlbumInputSchema>;
export const adAlbumPatchSchema = adAlbumInputSchema.partial();
export type AdAlbumPatch = z.infer<typeof adAlbumPatchSchema>;
/** `PUT /ads/albums/order` — the given albums first, in that order; others keep following. */
export const adAlbumReorderSchema = z.object({ ids: z.array(uuidSchema).min(1).max(100) });
export type AdAlbumReorderRequest = z.infer<typeof adAlbumReorderSchema>;
/** `PUT /ads/album` — move slides into an album (`albumId: null` = out of any album). */
export const adMoveToAlbumSchema = z.object({
  ids: z.array(uuidSchema).min(1).max(500),
  albumId: uuidSchema.nullable(),
});
export type AdMoveToAlbumRequest = z.infer<typeof adMoveToAlbumSchema>;

export interface AdAlbumSummary {
  id: string;
  name: string;
  layout: ClientAdsLayout | null;
  grid: ClientAdsGrid | null;
  imageFit: ClientAdsImageFit | null;
  caption: ClientAdsCaption | null;
  style: ClientAdsStyle | null;
  intervalSeconds: number | null;
  shuffle: boolean | null;
  enabled: boolean;
  sortOrder: number;
  /** Slides in the album / of those, the ones on the screens right now. */
  adCount: number;
  liveCount: number;
  createdAt: string;
  updatedAt: string;
}

// ─── Global search (0.15.0) ──────────────────────────────────────────────────────
export const searchQuerySchema = z.object({
  q: z.string().trim().min(1).max(80),
  /** Per-group cap (the palette shows a handful per kind). */
  limit: z.coerce.number().int().min(1).max(20).default(6),
});
export type SearchQuery = z.infer<typeof searchQuerySchema>;

export type SearchHit =
  | {
      kind: 'sale';
      id: string;
      receiptNo: string;
      status: SaleStatus;
      totalCents: number;
      customerName: string | null;
      completedAt: string | null;
    }
  | {
      kind: 'refund';
      id: string;
      refundNo: string;
      saleId: string;
      receiptNo: string | null;
      totalCents: number;
      createdAt: string;
    }
  | {
      kind: 'invoice';
      id: string;
      invoiceNo: string;
      status: string;
      billingName: string | null;
      issuedAt: string;
      saleId: string | null;
    }
  | {
      kind: 'purchase';
      id: string;
      referenceNo: string;
      status: string;
      supplierName: string | null;
      totalCents: number;
      orderDate: string | null;
    }
  | {
      kind: 'customer';
      id: string;
      code: string;
      name: string;
      phone: string | null;
      loginUsername: string | null;
      balanceDueCents: number;
      walletBalanceCents: number;
    }
  | {
      kind: 'product';
      id: string;
      name: string;
      /** The barcode that matched the query (or the first one). */
      barcode: string | null;
      sellingPriceCents: number;
      stockMilli: number;
      trackStock: boolean;
      isActive: boolean;
    }
  | { kind: 'station'; id: string; code: string; name: string; enabled: boolean };

export type SearchKind = SearchHit['kind'];

export interface SearchResponse {
  q: string;
  /** A document number typed in full (receipt, refund, invoice, purchase) — opened directly on Enter. */
  exact: SearchHit | null;
  /** Grouped, each group capped at `limit`, only the kinds the user may see. */
  hits: SearchHit[];
}

// ─── Import from another program (0.15.0) ───────────────────────────────────────
export const IMPORT_SOURCES = ['likapos_pro'] as const;
export type ImportSource = (typeof IMPORT_SOURCES)[number];
export const IMPORT_ENTITIES = ['products', 'customers', 'debts', 'sales', 'expenses'] as const;
export type ImportEntity = (typeof IMPORT_ENTITIES)[number];

/** What the file contains, per entity — shown on the wizard's preview step. */
export interface ImportEntityPreview {
  /** Rows in the file that can be imported. */
  total: number;
  /** Rows already linked to a LIKApcs record by an earlier run (will be skipped). */
  alreadyImported: number;
  /** Money involved, where it means something (debts open amount, sales total, expenses total). */
  amountCents: number | null;
  /** A few names / numbers so the operator recognises the data. */
  sample: string[];
  /** Earliest / latest date in the rows, when dated. */
  from: string | null;
  to: string | null;
}

export interface ImportAnalysis {
  source: ImportSource;
  /** Store name / export date as recorded in the file, when present. */
  storeName: string | null;
  exportedAt: string | null;
  entities: Record<ImportEntity, ImportEntityPreview>;
  /** Things the operator should know before importing (variants flattened, invalid barcodes, …). */
  warnings: string[];
  /** Parts of the file that are never imported, with their row counts. */
  notImported: { key: string; count: number }[];
}

export const importRunOptionsSchema = z.object({
  entities: z.array(z.enum(IMPORT_ENTITIES)).min(1),
  dryRun: z.boolean().default(false),
  fileName: z.string().trim().max(200).optional(),
});
export type ImportRunOptions = z.infer<typeof importRunOptionsSchema>;

export interface ImportEntityResult {
  created: number;
  skipped: number;
  failed: number;
}

export interface ImportReport {
  dryRun: boolean;
  runId: string | null;
  backupId: string | null;
  results: Record<ImportEntity, ImportEntityResult>;
  /** Pictures queued for download after the import (links in the file). */
  imagesQueued: number;
  warnings: string[];
  durationMs: number;
}

export interface ImportStatus {
  /** Background picture downloads started by the last import on this server process. */
  images: { pending: number; done: number; failed: number };
  lastRun: {
    id: string;
    source: ImportSource;
    fileName: string | null;
    startedAt: string;
    finishedAt: string | null;
    status: 'running' | 'succeeded' | 'failed';
    report: ImportReport | null;
  } | null;
}

// ─── Customer display (0.16.0) ──────────────────────────────────────────────────
/**
 * `GET /ads/feed` — what the counter's customer-facing screen plays while no sale is open: the
 * same live slides / albums a PC gets (no station filter), plus the owner's default look the
 * albums resolve against and the few business facts the screen shows. Any signed-in user may
 * read it (it is what every customer sees anyway).
 */
export interface CustomerDisplayFeed {
  feed: ClientAdsFeed;
  ads: ClientDisplayConfig['ads'];
  businessName: string;
  language: 'en' | 'sq';
  currency: string;
}

/**
 * 0.31.0 — live tracking. One sale as the admin sees it: who sold, what, for how much and what
 * the shop kept. Built on the server from the same lines the reports use.
 */
export interface LiveSale {
  saleId: string;
  receiptNo: string;
  cashierName: string;
  completedAt: string;
  totalCents: number;
  /** Price without VAT minus the cost of the goods (as in the profit report). PC time has no cost. */
  profitCents: number;
  /** A product line with no purchase cost on the sale: the profit is too high by its price. */
  missingCost: boolean;
  onCredit: boolean;
  customerName: string | null;
  /** `isTime`: a PC time line (no product). */
  items: {
    name: string;
    quantityMilli: number;
    lineTotalCents: number;
    profitCents: number;
    isTime: boolean;
  }[];
}

export interface LiveSnapshot {
  generatedAt: string;
  /** Today in the business time zone (YYYY-MM-DD); every "today" figure below uses it. */
  date: string;
  drawer: {
    open: boolean;
    registerName: string | null;
    openedBy: string | null;
    openedAt: string | null;
    openingCents: number | null;
    /** What the drawer should hold right now. */
    expectedCents: number | null;
  };
  totals: {
    turnoverCents: number;
    salesCount: number;
    averageSaleCents: number;
    grossProfitCents: number;
    netProfitCents: number;
    expensesCents: number;
    /** Refunds plus stock losses: what the shop lost today. */
    lossCents: number;
    refundedCents: number;
    stockLossCents: number;
    /** Sales paid "later" today: money the customers owe. */
    debtGivenCents: number;
    /** Debts paid back today. */
    debtCollectedCents: number;
    /** A product without a purchase cost: profit may be too high. */
    incomplete: boolean;
  };
  staff: {
    userId: string;
    name: string;
    onDuty: boolean;
    salesCount: number;
    salesCents: number;
    lastSaleAt: string | null;
    workedMinutes: number;
  }[];
  topProducts: { name: string; quantityMilli: number; amountCents: number; profitCents: number }[];
  feed: LiveSale[];
}

// ─── 0.32.0: station reservations ────────────────────────────────────────────
export const RESERVATION_STATUSES = [
  'scheduled',
  'active',
  'completed',
  'expired',
  'cancelled',
] as const;
export type ReservationStatus = (typeof RESERVATION_STATUSES)[number];

/** held: the PC waits for the customer; checked_in: a session started; released: tolerance passed or cancelled. */
export const RESERVATION_HOLD_STATES = ['held', 'checked_in', 'released'] as const;
export type ReservationHoldState = (typeof RESERVATION_HOLD_STATES)[number];

export interface ReservationStationSummary {
  stationId: string;
  code: string;
  number: number;
  state: ReservationHoldState;
}

export interface ReservationSummary {
  id: string;
  startsAt: string;
  toleranceMinutes: number;
  windowEndsAt: string;
  /** 0.33.4: minutes before `startsAt` the desk is reminded and the PCs are kept for the booking. */
  remindMinutes: number;
  /** 0.33.4: `startsAt - remindMinutes` (ISO): the moment the reminder is due. */
  remindAt: string;
  status: ReservationStatus;
  customerId: string | null;
  customerName: string;
  phone: string | null;
  notes: string | null;
  stations: ReservationStationSummary[];
  createdByName: string | null;
  createdAt: string;
  finishedAt: string | null;
  cancelledAt: string | null;
}

export const createReservationSchema = z.object({
  stationIds: z.array(uuidSchema).min(1).max(24),
  startsAt: z.string().datetime({ offset: true }),
  /** Minutes the customer may be late; defaults to the house setting (reservations.tolerance_minutes). */
  toleranceMinutes: z.number().int().min(1).max(60).optional(),
  /** 0.33.4: minutes before the start the desk is reminded; defaults to reservations.reminder_minutes. */
  remindMinutes: z.number().int().min(0).max(240).optional(),
  customerId: uuidSchema.optional(),
  customerName: z.string().trim().min(1).max(80),
  phone: z.string().trim().max(40).optional(),
  notes: z.string().trim().max(500).optional(),
});
export type CreateReservationRequest = z.infer<typeof createReservationSchema>;

/**
 * Changes a reservation that has not finished yet. 0.32.0: the tolerance. 0.33.4: also the time, the
 * PCs (the PCs still waiting are replaced by `stationIds`; a PC whose customer already sat down
 * stays), the name, the phone, the notes and the reminder. Only the fields given change.
 */
export const updateReservationSchema = z
  .object({
    toleranceMinutes: z.number().int().min(1).max(60).optional(),
    remindMinutes: z.number().int().min(0).max(240).optional(),
    startsAt: z.string().datetime({ offset: true }).optional(),
    stationIds: z.array(uuidSchema).min(1).max(24).optional(),
    customerId: uuidSchema.nullable().optional(),
    customerName: z.string().trim().min(1).max(80).optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    notes: z.string().trim().max(500).nullable().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: 'Nothing to change' });
export type UpdateReservationRequest = z.infer<typeof updateReservationSchema>;

/** 0.33.4: the booked customer sits at PCs that are already running — mark those holds as arrived. */
export const checkInReservationSchema = z.object({
  /** Only these PCs of the booking; all its waiting PCs when omitted. */
  stationIds: z.array(uuidSchema).min(1).max(24).optional(),
});

export const reservationListQuerySchema = z.object({
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
});

export const stationBadgesSchema = z.object({
  badges: z.array(z.enum(STATION_BADGES)).max(STATION_BADGES.length),
});
