import { z } from 'zod';
import { paginationQuerySchema, patchOf, usernameSchema, uuidSchema } from './common.js';
import type { ClientMetrics, HardwareInfo, WidgetReportPayload } from '../protocol.js';
import type { SessionPausedBy } from './sessions.js';
import type { StationLook } from '../client-look.js';
import type { WakeIssue } from '../wake.js';
// ─── Station groups (0.44.0) ───────────────────────────────────────────────────
/** A managed, price-able grouping of PCs (e.g. "Fixed", "VIP"). The old free-text zone migrated into these. */
export const STATION_GROUP_ICONS = ['tag', 'vip', 'star', 'lock', 'gamepad'] as const;
export type StationGroupIcon = (typeof STATION_GROUP_ICONS)[number];

export const stationGroupSchema = z.object({
  name: z.string().trim().min(1).max(60),
  color: z
    .string()
    .regex(/^#[0-9a-fA-F]{6}$/)
    .default('#f59e0b'),
  icon: z.enum(STATION_GROUP_ICONS).default('tag'),
  sortOrder: z.number().int().min(0).max(9999).default(0),
});
export type StationGroupInput = z.infer<typeof stationGroupSchema>;
export const updateStationGroupSchema = patchOf(stationGroupSchema);
export type UpdateStationGroupRequest = z.infer<typeof updateStationGroupSchema>;

export interface StationGroupSummary {
  id: string;
  name: string;
  color: string;
  icon: StationGroupIcon;
  sortOrder: number;
  stationCount: number;
  createdAt: string;
  updatedAt: string;
}

// ─── Stations & devices ────────────────────────────────────────────────────────
export const STATION_STATUSES = [
  'disabled',
  'offline',
  'available',
  'occupied',
  'paused',
  'locked',
  /** Unlocked by a staff member for maintenance (no customer session, no billing). */
  'maintenance',
  'updating',
  'error',
] as const;
export type StationStatus = (typeof STATION_STATUSES)[number];

export const createStationSchema = z.object({
  number: z.number().int().min(1).max(999),
  name: z.string().trim().min(1).max(60),
  /** @deprecated 0.44.0 — free-text zone (replaced by `groupId`); still accepted, ignored by the UI. */
  zone: z.string().trim().max(60).nullish(),
  /** 0.44.0: the managed group this PC belongs to (null: no group). */
  groupId: z.string().uuid().nullable().optional(),
  notes: z.string().trim().max(500).nullish(),
  isEnabled: z.boolean().default(true),
});
export type CreateStationRequest = z.infer<typeof createStationSchema>;

export const updateStationSchema = patchOf(createStationSchema);
export type UpdateStationRequest = z.infer<typeof updateStationSchema>;

/** Archive PC / delete station (0.17.0): the reason is mandatory — it goes to the audit log. */
export const stationReasonSchema = z.object({
  reason: z.string().trim().min(3).max(300),
});
export type StationReasonRequest = z.infer<typeof stationReasonSchema>;

export interface StationDeviceSummary {
  id: string;
  stationId: string | null;
  machineId: string;
  hostname: string | null;
  osInfo: string | null;
  appVersion: string | null;
  status: 'pending' | 'approved' | 'revoked' | 'rejected';
  registeredAt: string;
  approvedAt: string | null;
  lastSeenAt: string | null;
  lastIp: string | null;
  online: boolean;
  /** CPU / GPU / RAM / OS as reported by the client at connection time; null until it connects. */
  hardware: HardwareInfo | null;
  /** Latest heartbeat load (`at` = when it was received); only meaningful while online. */
  metrics: (ClientMetrics & { at: string }) | null;
  /**
   * End Task (0.17.0): the last "close the programs" run on this PC since its session started
   * (cleared by the next session start) — the button shows as pressed while this is set.
   */
  tasksEnded: StationTasksEnded | null;
  /** 0.17.1: last self-check of the countdown widget on the PC (null = none reported yet). */
  widget: WidgetReportPayload | null;
}

export interface StationTasksEnded {
  at: string;
  /** `pending` until the PC reports back; then what happened. */
  status: 'pending' | 'done' | 'failed';
  /** Programs that were running and got closed. */
  closed: string[];
  /** Listed programs that were not running. */
  notRunning: string[];
  /** Programs the PC could not close (`exe · error`). */
  failed: string[];
  /** Whether the staff pressed the button (`manual`) or the session end triggered it (`auto`). */
  trigger: 'manual' | 'auto';
}

export interface StationSummary {
  id: string;
  number: number;
  code: string;
  name: string;
  /** @deprecated 0.44.0 — free-text zone; use `group` instead. */
  zone: string | null;
  /** 0.44.0: the managed group of this PC (null: none). */
  group: StationGroupSummary | null;
  notes: string | null;
  isEnabled: boolean;
  status: StationStatus;
  device: StationDeviceSummary | null;
  activeSession: ActiveSessionSummary | null;
  /** Present while a staff unlock (maintenance) grant is in force. */
  maintenance: StationMaintenance | null;
  /** A customer's request for time waiting for staff (0.9.0); at most one per station. */
  pendingRequest: StationPendingRequest | null;
  /** Orders from the PC (0.10.0): how many wait for an answer and what is still on the bill. */
  orders: StationOrdersSummary;
  /** End pay (0.14.0): ended sessions of this PC whose bill still waits at the desk. */
  awaitingPayment: { count: number; amountCents: number };
  /** Archive PC (0.17.0): set once the station left the floor; it keeps its money history. */
  archived: StationArchive | null;
  /** 0.32.0: manual badges set by staff (V.I.P, tournament, premium, birthday). */
  badges: StationBadge[];
  /**
   * 0.32.0: the reservation that keeps this PC now; null otherwise. 0.33.4: only from the booking's
   * reminder time (`startsAt - remindMinutes`) until its tolerance ends — a booking for later does
   * not mark the PC.
   */
  reservation: StationReservationHold | null;
  /** 0.32.0: money the customer tied to this PC owes: the running session's, else the last session's. */
  debt: { cents: number; customerName: string | null };
  /** 0.20.0: this PC's own look overrides (null = house setting). */
  look: StationLook;
  /** 0.20.0: this PC's lock-screen wallpaper (a server path under /api/v1), or null. */
  wallpaperUrl: string | null;
  /** 0.23.0: this PC's Windows desktop wallpaper (a server path under /api/v1), or null. */
  desktopWallpaperUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Why and when a station was taken off the floor (kept on the row and in the audit log). */
export interface StationArchive {
  at: string;
  reason: string | null;
  byName: string | null;
}

export interface StationOrdersSummary {
  /** Orders staff have not answered yet. */
  pending: number;
  /** Accepted "on the bill" orders not yet settled (count / amount). */
  openCount: number;
  openCents: number;
  /** 0.32.0: the open products of this PC, merged by name (largest amount first, at most 12). */
  items: StationOrderLine[];
}

/** 0.32.0: one product line of a PC's open bill. */
export interface StationOrderLine {
  name: string;
  quantityMilli: number;
  amountCents: number;
}

/** 0.32.0: the reservation that holds a PC (see StationSummary.reservation). */
export interface StationReservationHold {
  reservationId: string;
  customerName: string;
  /** Booked start (ISO). */
  startsAt: string;
  /** startsAt + tolerance: after this moment the hold is released. */
  windowEndsAt: string;
  toleranceMinutes: number;
}

export const STATION_BADGES = ['vip', 'tournament', 'premium', 'birthday'] as const;
export type StationBadge = (typeof STATION_BADGES)[number];

export interface StationMaintenance {
  until: string;
  byUserId: string | null;
  byName: string | null;
}

export interface StationPendingRequest {
  id: string;
  kind: 'start' | 'extend';
  customerId: string;
  customerName: string;
  /** Package duration or the quick duration asked for. */
  durationMinutes: number;
  /** Quick duration (null when a package was asked for). */
  minutes: number | null;
  packageId: string | null;
  packageName: string | null;
  requestedAt: string;
}

/** Staff unlock at the station PC (device-token authenticated, see POST /client/staff-unlock). */
export const staffUnlockSchema = z.object({
  username: usernameSchema,
  password: z.string().min(1).max(128),
  /** Defaults to the `stations.maintenance_minutes` setting. */
  minutes: z.number().int().min(1).max(480).optional(),
});
export type StaffUnlockInput = z.infer<typeof staffUnlockSchema>;

export interface StaffUnlockResponse {
  until: string;
  byName: string;
  minutes: number;
}

/**
 * How a session is billed:
 *   prepaid   fixed time, paid when it starts (extensions are paid too).
 *   postpaid  open time, billed when staff stop it.
 *   endpay    "pay at the end" (0.14.0): fixed time like prepaid, nothing paid at the start; when
 *             the time runs out the PC locks and the bill waits at the desk until staff collect it
 *             (ended early → the used time, capped at the reserved amount).
 */
export const BILLING_MODES = ['prepaid', 'postpaid', 'endpay'] as const;
export type BillingMode = (typeof BILLING_MODES)[number];

/** Populated from Phase 3 onwards; shape fixed now so clients and UI can rely on it. */
export interface ActiveSessionSummary {
  id: string;
  customerName: string | null;
  /** 0.33.0: the name shown for the PC during this session only (null: the PC's own name). */
  pcLabel: string | null;
  billingMode: BillingMode;
  status: 'active' | 'paused';
  startedAt: string;
  endsAt: string | null;
  pausedAt: string | null;
  pausedBy: SessionPausedBy | null;
  elapsedSeconds: number;
  remainingSeconds: number | null;
  currentPriceCents: number;
  /** 0.36.0: the registered customer of the session (null: a typed name or nobody). */
  customerId: string | null;
  /** 0.36.0: time still to pay right now (see `SessionSummary.dueCents`); products come on top. */
  dueCents: number;
}

export const registerDeviceSchema = z.object({
  machineId: z.string().trim().min(8).max(128),
  hostname: z.string().trim().min(1).max(120),
  osInfo: z.string().trim().max(200).optional(),
  appVersion: z.string().trim().min(1).max(32),
  /** Random secret generated by the client; required to collect the token once approved. */
  registrationSecret: z.string().min(32).max(256),
});
export type RegisterDeviceRequest = z.infer<typeof registerDeviceSchema>;

export interface RegisterDeviceResponse {
  registrationId: string;
  status: 'pending' | 'approved' | 'revoked' | 'rejected';
}

export interface RegistrationPollResponse {
  status: 'pending' | 'approved' | 'revoked' | 'rejected';
  /** Only present once, immediately after approval. */
  deviceToken?: string;
  station?: { id: string; number: number; code: string; name: string };
}

export const approveDeviceSchema = z.object({
  stationId: uuidSchema,
});
export type ApproveDeviceRequest = z.infer<typeof approveDeviceSchema>;

// ─── Audit log ─────────────────────────────────────────────────────────────────
export const auditQuerySchema = paginationQuerySchema.extend({
  action: z.string().trim().max(80).optional(),
  actorUserId: uuidSchema.optional(),
  entityType: z.string().trim().max(60).optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  search: z.string().trim().max(120).optional(),
});
export type AuditQuery = z.infer<typeof auditQuerySchema>;

export interface AuditLogEntry {
  id: number;
  occurredAt: string;
  actorUserId: string | null;
  actorDeviceId: string | null;
  actorLabel: string | null;
  action: string;
  entityType: string | null;
  entityId: string | null;
  details: Record<string, unknown>;
  ipAddress: string | null;
  severity: 'info' | 'warning' | 'critical';
}

// ─── Dashboard ─────────────────────────────────────────────────────────────────
export interface DashboardSummary {
  date: string; // YYYY-MM-DD (business time zone)
  revenue: {
    totalCents: number;
    productSalesCents: number;
    gamingCents: number;
    refundsCents: number;
  };
  /** 0.32.0: product units sold today (gross, before refunds). */
  productUnitsSold: number;
  purchasesCents: number;
  expensesCents: number;
  costOfGoodsSoldCents: number;
  grossProfitCents: number;
  operatingProfitCents: number;
  cashRegisterBalanceCents: number | null;
  stations: {
    total: number;
    enabled: number;
    online: number;
    available: number;
    occupied: number;
    paused: number;
    offline: number;
    activeSessions: number;
  };
  pendingDevices: number;
  lowStockProducts: number;
  recentAudit: AuditLogEntry[];
}

export interface SystemInfoResponse {
  serverVersion: string;
  schemaVersion: number;
  protocolVersion: number;
  startedAt: string;
  time: string;
  database: { ok: boolean; latencyMs: number };
  counts: { users: number; stations: number; devicesOnline: number; adminConnections: number };
}

// ─── Station commands (Admin → Server → Client) ────────────────────────────────
/** Commands staff can send directly; session.* commands are issued by the session service. */
export const DIRECT_STATION_COMMANDS = [
  'lock',
  'unlock',
  'message.show',
  'power.restart',
  'power.shutdown',
  'update.apply',
  'wol.configure',
  'tasks.end',
  'volume.set',
  'game.cs2',
] as const;
export type DirectStationCommand = (typeof DIRECT_STATION_COMMANDS)[number];

export const stationCommandSchema = z.discriminatedUnion('command', [
  z.object({ command: z.literal('lock') }),
  z.object({ command: z.literal('unlock') }),
  z.object({
    command: z.literal('message.show'),
    text: z.string().trim().min(1).max(300),
    durationSeconds: z.number().int().min(3).max(600).default(20),
  }),
  z.object({ command: z.literal('power.restart') }),
  z.object({ command: z.literal('power.shutdown') }),
  z.object({ command: z.literal('update.apply') }),
  z.object({ command: z.literal('wol.configure') }),
  /** The list of programs comes from the settings on the server, never from the request. */
  z.object({ command: z.literal('tasks.end') }),
  z.object({ command: z.literal('volume.set'), level: z.number().int().min(0).max(100) }),
  z.object({ command: z.literal('game.cs2') }),
]);
export type StationCommandRequest = z.infer<typeof stationCommandSchema>;

/** `POST /stations/:id/wake` — one magic-packet burst for an offline PC (0.7.0). */
export interface StationWakeResponse {
  stationId: string;
  code: string;
  mac: string;
  /** Where the packets went (broadcasts of every server interface, the limited broadcast, last IP). */
  targets: string[];
  /** Readiness problems the server knows about (the packets were still sent). */
  warnings: WakeIssue[];
}
export interface StationWakeAllResponse {
  sent: StationWakeResponse[];
  skipped: {
    stationId: string;
    code: string;
    reason: 'online' | 'no_mac' | 'no_device' | 'send_failed';
  }[];
}

export interface StationCommandResponse {
  commandId: string;
  command: DirectStationCommand;
  ok: boolean;
  error?: string;
}

export interface ClientUpdatePushResponse {
  /** Online devices running a version older than the server's. */
  outdated: number;
  sent: number;
  results: { deviceId: string; stationId: string; ok: boolean; error?: string }[];
}
