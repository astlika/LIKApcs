import { z } from 'zod';
import { ALL_ROLE_CODES } from '../permissions.js';
import { LANGUAGES } from '../settings.js';
// ─── Common ────────────────────────────────────────────────────────────────────
export const uuidSchema = z.string().uuid();

export const paginationQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(25),
});
export type PaginationQuery = z.infer<typeof paginationQuerySchema>;

export interface Paginated<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}

export interface ApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
    /** Fastify request id — shown in 5xx toasts so support can find the exact error in the log. */
    requestId?: string;
  };
}

// ─── System / setup ────────────────────────────────────────────────────────────
export interface HealthResponse {
  status: 'ok' | 'degraded';
  version: string;
  schemaVersion: number;
  database: 'ok' | 'error';
  time: string;
  /** Stable id of this installation (also broadcast by LAN discovery); null for external databases. */
  installationId: string | null;
  /** Business name — lets a client PC show *which* server answered a typed-in address. */
  name: string;
}

/** `GET /system/network` — what staff need to connect a gaming PC by hand. */
export interface NetworkInfoResponse {
  port: number;
  discoveryPort: number;
  discoveryEnabled: boolean;
  /** IPv4 addresses of this machine (first = most likely LAN address). */
  addresses: string[];
  installationId: string | null;
}

export interface SetupStatusResponse {
  needsSetup: boolean;
  businessName: string;
  defaultLanguage: 'en' | 'sq';
}

/**
 * Passwords / PINs: at least 4 characters (the owner asked for short cashier PINs). Brute force is
 * contained by the login rate limit (10/min per IP) and the account lock after repeated failures.
 */
export const PASSWORD_MIN_LENGTH = 4;
export const passwordSchema = z
  .string()
  .min(PASSWORD_MIN_LENGTH, `Password must be at least ${PASSWORD_MIN_LENGTH} characters`)
  .max(128);

export const usernameSchema = z
  .string()
  .trim()
  .min(3)
  .max(32)
  .regex(/^[a-zA-Z0-9._-]+$/, 'Only letters, digits, dot, underscore and dash are allowed');

export const setupRequestSchema = z.object({
  businessName: z.string().trim().min(1).max(120),
  language: z.enum(LANGUAGES).default('en'),
  owner: z.object({
    fullName: z.string().trim().min(1).max(120),
    username: usernameSchema,
    password: passwordSchema,
  }),
});
export type SetupRequest = z.infer<typeof setupRequestSchema>;

// ─── Auth ──────────────────────────────────────────────────────────────────────
export const loginRequestSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(128),
  /**
   * "Stay signed in on this PC": the server issues a long-lived session (LIKAPCS_REMEMBER_DAYS,
   * default 30 days) instead of the default shift-length session (LIKAPCS_SESSION_HOURS).
   */
  rememberMe: z.boolean().optional().default(false),
});
export type LoginRequest = z.infer<typeof loginRequestSchema>;

/** Phone (PWA) login, 0.28.0: username + e-mail + password, all three must match. */
export const phoneLoginSchema = loginRequestSchema.extend({
  email: z.string().trim().email().max(200),
});
export type PhoneLoginRequest = z.infer<typeof phoneLoginSchema>;

export interface UserSummary {
  id: string;
  username: string;
  fullName: string;
  email: string | null;
  phone: string | null;
  isActive: boolean;
  mustChangePassword: boolean;
  roles: string[];
  lastLoginAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuthenticatedUser extends UserSummary {
  permissions: string[];
}

export interface LoginResponse {
  token: string;
  expiresAt: string;
  user: AuthenticatedUser;
}

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: passwordSchema,
});
export type ChangePasswordRequest = z.infer<typeof changePasswordSchema>;

/** 0.29.4: display preferences of one account, used by the phone app. Stored per user. */
export const USER_THEMES = ['dark', 'light', 'system'] as const;
export const USER_TEXT_SIZES = ['normal', 'large'] as const;
/** Phone language: `sq` (default) or `en`. Saved per account, like the look. */
export const USER_LANGUAGES = ['sq', 'en'] as const;
export const userPreferencesSchema = z.object({
  theme: z.enum(USER_THEMES).default('dark'),
  textSize: z.enum(USER_TEXT_SIZES).default('normal'),
  language: z.enum(USER_LANGUAGES).default('sq'),
  /** 0.32.0: the stations board layout the account last picked (View ▼). */
  stationsView: z.enum(['grid', 'list', 'compact', 'detailed']).default('grid'),
});
export type UserPreferences = z.infer<typeof userPreferencesSchema>;
export const userPreferencesPatchSchema = z.object({
  theme: z.enum(USER_THEMES).optional(),
  textSize: z.enum(USER_TEXT_SIZES).optional(),
  language: z.enum(USER_LANGUAGES).optional(),
  stationsView: z.enum(['grid', 'list', 'compact', 'detailed']).optional(),
});
export type UserPreferencesPatch = z.infer<typeof userPreferencesPatchSchema>;

// ─── Users & roles ─────────────────────────────────────────────────────────────
export const createUserSchema = z.object({
  username: usernameSchema,
  fullName: z.string().trim().min(1).max(120),
  password: passwordSchema,
  email: z.string().trim().email().max(120).nullish(),
  phone: z.string().trim().max(40).nullish(),
  roles: z.array(z.enum(ALL_ROLE_CODES as [string, ...string[]])).min(1),
  mustChangePassword: z.boolean().default(true),
});
export type CreateUserRequest = z.infer<typeof createUserSchema>;

export const updateUserSchema = z.object({
  fullName: z.string().trim().min(1).max(120).optional(),
  email: z.string().trim().email().max(120).nullish(),
  phone: z.string().trim().max(40).nullish(),
  roles: z
    .array(z.enum(ALL_ROLE_CODES as [string, ...string[]]))
    .min(1)
    .optional(),
  isActive: z.boolean().optional(),
});
export type UpdateUserRequest = z.infer<typeof updateUserSchema>;

export const resetPasswordSchema = z.object({
  newPassword: passwordSchema,
  mustChangePassword: z.boolean().default(true),
});
export type ResetPasswordRequest = z.infer<typeof resetPasswordSchema>;

export interface RoleSummary {
  id: string;
  code: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  rank: number;
  permissions: string[];
}

export interface PermissionSummary {
  code: string;
  category: string;
  description: string;
}

/** Full replacement of a role's permission set (PUT /roles/:id/permissions). */
export const updateRolePermissionsSchema = z.object({
  permissions: z.array(z.string().trim().min(1).max(64)).max(200),
});
export type UpdateRolePermissionsRequest = z.infer<typeof updateRolePermissionsSchema>;

/** `YYYY-MM-DD` calendar date (orders, expenses, validity windows). */
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');

/**
 * Tenders a sale can be settled with. `credit` = "pay later": the amount becomes a customer debt
 * (`customer_debts`) with a due date; it needs a customer on the sale and the `debts.give` permission.
 */
export const SALE_PAYMENT_METHODS = [
  'cash',
  'card',
  'bank_transfer',
  'other',
  'credit',
  'wallet',
  'staff',
] as const;
export type SalePaymentMethod = (typeof SALE_PAYMENT_METHODS)[number];

export const salePaymentInputSchema = z.object({
  method: z.enum(SALE_PAYMENT_METHODS),
  amountCents: z.number().int().min(1).max(100_000_000),
  reference: z.string().trim().max(80).optional(),
  /** `credit` only: when the customer promised to pay (defaults to `pos.credit_default_days`). */
  dueDate: isoDate.optional(),
  /** `credit` only (0.19.0): pay the debt in this many parts — no dates are scheduled. */
  installments: z.number().int().min(2).max(24).optional(),
});
export type SalePaymentInput = z.infer<typeof salePaymentInputSchema>;

/**
 * 0.45.0 — building an object PATCH from an input schema.
 *
 * In zod 3, `.partial()` made every field `optional`, which bypassed the fields' `.default()` —
 * an absent key stayed absent. In zod 4 the default short-circuits first, so `parse({})` yields
 * `{ status: 'active', isEnabled: true, … }` and a PATCH silently replaced every defaulted field
 * (a station being re-enabled by an unrelated edit, a customer losing his discount). `patchOf`
 * keeps the "absent stays absent" contract: it unwraps optional/nullable/default/prefault layers,
 * remembers whether `null` was a legal value, drops the defaults and re-wraps once.
 */
export function patchOf<Shape extends z.ZodRawShape>(
  schema: z.ZodObject<Shape>,
): z.ZodType<Partial<z.output<typeof schema>>> {
  const shape = schema.shape as unknown as Record<string, z.ZodTypeAny>;
  const out: Record<string, z.ZodOptional<z.ZodTypeAny>> = {};
  for (const key of Object.keys(shape)) {
    let cur = shape[key]!;
    let nullable = false;
    // Peel optional / nullable / default / prefault layers; the innermost type remains.
    for (;;) {
      if (cur instanceof z.ZodNullable) {
        nullable = true;
        cur = cur.unwrap() as z.ZodTypeAny;
        continue;
      }
      if (
        cur instanceof z.ZodOptional ||
        cur instanceof z.ZodDefault ||
        // zod 4: `.prefault()` parses-then-defaults — also an input-side fallback, never wanted in a patch.
        (typeof z.ZodPrefault === 'function' && cur instanceof z.ZodPrefault)
      ) {
        cur = cur.unwrap() as z.ZodTypeAny;
        continue;
      }
      break;
    }
    let rebuilt = cur;
    if (nullable) rebuilt = rebuilt.nullable();
    out[key] = rebuilt.optional();
  }
  return z.object(out) as unknown as z.ZodType<Partial<z.output<typeof schema>>>;
}
