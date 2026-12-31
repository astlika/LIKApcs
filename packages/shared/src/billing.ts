/**
 * Gaming-session billing — pure integer arithmetic shared by the server (authoritative) and the
 * Admin app (quotes shown before confirming). No floating point anywhere: cents, seconds, minutes.
 *
 * Pricing rule evaluation uses the business time zone (settings `locale.timezone`), not the clock
 * of whichever machine runs the code.
 */
import { divRound, roundToIncrement, type Cents } from './money.js';

export type RoundingMode = 'up' | 'down' | 'nearest';

/** The subset of a pricing rule that determines a price (snapshotted on the session). */
export interface PricingTerms {
  rateCentsPerHour: Cents;
  /** Time is charged in blocks of this many minutes (1 = per minute). */
  billingIncrementMinutes: number;
  /** A session is never charged for less than this many minutes. */
  minimumMinutes: number;
  /** …nor for less than this amount. */
  minimumChargeCents: Cents;
  roundingMode: RoundingMode;
  /** Final amount is rounded to this increment (1 = cent, 10 = 10 cents, 50 = half euro). */
  roundingIncrementCents: Cents;
  /**
   * 0.36.0: a session that lasts no longer than this many minutes costs nothing ("up to 3 minutes
   * free"); one second more and the whole time is charged, from the first minute. 0 or absent = off.
   * It applies to time that is measured (open time, or pay-at-the-end stopped early), never to a
   * number of minutes that is bought: see `priceForSeconds` and `quotePrepaidMinutes`.
   */
  freeMinutes?: number;
  /**
   * 0.44.0 (ladder mode): cumulative price points, ascending by `upToMinutes`. The price for a
   * given number of chargeable minutes is the first breakpoint that covers it (the TOTAL bill at
   * that kile). Past the last breakpoint the rule's hourly rate is added per extra minute on top
   * of its total. Absent/empty = flat per-hour pricing.
   */
  tiers?: PriceLadderTier[];
}

export interface PriceLadderTier {
  upToMinutes: number;
  priceCents: number;
}

/** Validate a ladder: ascending, unique breakpoints, monotonic prices, bounded sizes. */
export function isValidPriceLadder(tiers: readonly PriceLadderTier[]): boolean {
  if (!Array.isArray(tiers) || tiers.length === 0 || tiers.length > 24) return false;
  let prevMinutes = 0;
  let prevCents = -1;
  for (const t of tiers) {
    if (
      !Number.isInteger(t.upToMinutes) ||
      !Number.isInteger(t.priceCents) ||
      t.upToMinutes <= prevMinutes ||
      t.upToMinutes > 24 * 60 ||
      t.priceCents < 0 ||
      t.priceCents < prevCents
    ) {
      return false;
    }
    prevMinutes = t.upToMinutes;
    prevCents = t.priceCents;
  }
  return true;
}

export const DEFAULT_PRICING_TERMS: PricingTerms = {
  rateCentsPerHour: 0,
  billingIncrementMinutes: 1,
  minimumMinutes: 0,
  minimumChargeCents: 0,
  roundingMode: 'up',
  roundingIncrementCents: 1,
  freeMinutes: 0,
};

function assertNonNegativeInt(value: unknown, label: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) {
    throw new RangeError(`${label} must be a non-negative integer`);
  }
}

/**
 * Seconds that count towards the bill: wall-clock time minus completed pauses minus the pause that
 * may still be running at `endedAt`.
 */
export function billableSeconds(input: {
  startedAt: Date | string | number;
  endedAt: Date | string | number;
  totalPausedSeconds: number;
  pausedAt?: Date | string | number | null;
}): number {
  const start = new Date(input.startedAt).getTime();
  const end = new Date(input.endedAt).getTime();
  assertNonNegativeInt(input.totalPausedSeconds, 'totalPausedSeconds');
  let paused = input.totalPausedSeconds;
  if (input.pausedAt) {
    // The pause still running at `endedAt` counts up to `endedAt` only.
    const pausedAt = Math.max(start, new Date(input.pausedAt).getTime());
    if (pausedAt < end) paused += Math.floor((end - pausedAt) / 1000);
  }
  const seconds = Math.floor((end - start) / 1000) - paused;
  return Math.max(0, seconds);
}

/** Minutes actually charged: rounded up to the billing increment, at least `minimumMinutes`. */
export function chargeableMinutes(seconds: number, terms: PricingTerms): number {
  assertNonNegativeInt(seconds, 'seconds');
  const increment = Math.max(1, Math.trunc(terms.billingIncrementMinutes));
  const rawMinutes = Math.ceil(seconds / 60);
  const blocks = Math.ceil(rawMinutes / increment);
  return Math.max(terms.minimumMinutes, blocks * increment);
}

/** The free minutes of the terms as a whole number (0 = none). */
export function freeMinutesOf(terms: PricingTerms): number {
  const free = Math.trunc(Number(terms.freeMinutes ?? 0));
  return Number.isFinite(free) && free > 0 ? free : 0;
}

/**
 * Price for a measured duration in seconds under the given terms. Inside the free minutes
 * (0.36.0) the price is 0; past them the whole duration is charged.
 */
export function priceForSeconds(seconds: number, terms: PricingTerms): Cents {
  const minutes = chargeableMinutes(seconds, terms);
  const free = freeMinutesOf(terms);
  if (free > 0 && seconds <= free * 60) return 0;
  return priceForChargeableMinutes(minutes, terms);
}

/** Price for an already-rounded number of minutes (used for prepaid quotes). */
export function priceForChargeableMinutes(minutes: number, terms: PricingTerms): Cents {
  assertNonNegativeInt(minutes, 'minutes');
  assertNonNegativeInt(terms.rateCentsPerHour, 'rateCentsPerHour');
  const tiers = Array.isArray(terms.tiers)
    ? [...terms.tiers].sort((a, b) => a.upToMinutes - b.upToMinutes)
    : null;
  if (tiers && tiers.length > 0 && isValidPriceLadder(tiers)) {
    let coveredMinutes = 0;
    let coveredPrice = 0;
    for (const tier of tiers) {
      if (minutes <= tier.upToMinutes) {
        return Math.max(tier.priceCents, terms.minimumChargeCents);
      }
      coveredMinutes = tier.upToMinutes;
      coveredPrice = tier.priceCents;
    }
    // Past the last breakpoint: the hourly rate is added per extra minute on top of its total.
    const extra = minutes - coveredMinutes;
    const raw =
      coveredPrice + Number(divRound(BigInt(terms.rateCentsPerHour) * BigInt(extra), 60n));
    const rounded = roundToIncrement(raw, terms.roundingIncrementCents, terms.roundingMode);
    return Math.max(rounded, terms.minimumChargeCents);
  }
  const raw = Number(divRound(BigInt(terms.rateCentsPerHour) * BigInt(minutes), 60n));
  const rounded = roundToIncrement(raw, terms.roundingIncrementCents, terms.roundingMode);
  return Math.max(rounded, terms.minimumChargeCents);
}

/**
 * Prepaid quote: the customer buys `minutes`; the billing increment and minimums still apply.
 * The free minutes do not: bought minutes are never free (a "+2 minutes" extension would be).
 */
export function quotePrepaidMinutes(minutes: number, terms: PricingTerms): Cents {
  assertNonNegativeInt(minutes, 'minutes');
  return priceForChargeableMinutes(chargeableMinutes(minutes * 60, terms), terms);
}

/**
 * 0.36.0 — what is owed for time that was added to a paid session "to pay at the end".
 *
 * The paid part comes first and is never given back; the unpaid minutes are the last
 * `unpaidSeconds` of the `plannedSeconds`. A session that runs out owes all of `unpaidCents`. One
 * that is stopped earlier owes only the time used beyond the paid part, at the session's terms and
 * never more than `unpaidCents` — nothing when it stopped inside the paid time.
 */
export function unpaidTimeDueCents(input: {
  usedSeconds: number;
  plannedSeconds: number;
  unpaidSeconds: number;
  unpaidCents: Cents;
  terms: PricingTerms;
}): Cents {
  if (input.unpaidCents <= 0) return 0;
  const paidSeconds = Math.max(0, input.plannedSeconds - input.unpaidSeconds);
  const beyond = Math.max(0, Math.trunc(input.usedSeconds) - paidSeconds);
  if (beyond <= 0) return 0;
  if (beyond >= input.unpaidSeconds) return input.unpaidCents;
  // The free minutes and the minimums belong to the session as a whole — the paid part already
  // met them — not to minutes added to it later.
  const price = priceForSeconds(beyond, {
    ...input.terms,
    freeMinutes: 0,
    minimumMinutes: 0,
    minimumChargeCents: 0,
  });
  return Math.min(price, input.unpaidCents);
}

// ─── Rule selection ──────────────────────────────────────────────────────────

export interface PricingRuleLike extends PricingTerms {
  id: string;
  stationId: string | null;
  /** 0.44.0: the group the rule targets (null: every PC). A station rule still wins over it. */
  groupId?: string | null;
  /** ISO weekdays, 1 = Monday … 7 = Sunday. */
  daysOfWeek: number[];
  /** 'HH:MM' or null for the whole day. */
  startTime: string | null;
  endTime: string | null;
  priority: number;
  isActive: boolean;
  /** 'YYYY-MM-DD' or null. */
  validFrom: string | null;
  validTo: string | null;
}

export interface LocalClock {
  /** 'YYYY-MM-DD' in the business time zone. */
  date: string;
  /** Minutes since local midnight. */
  minutesOfDay: number;
  /** ISO weekday 1–7. */
  isoWeekday: number;
}

const WEEKDAYS: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

/** 0.37.0: one formatter per time zone, kept (the session clock asks every second). */
const clockFormatters = new Map<string, Intl.DateTimeFormat>();
function clockFormatter(timeZone: string): Intl.DateTimeFormat {
  let formatter = clockFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      weekday: 'short',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    clockFormatters.set(timeZone, formatter);
  }
  return formatter;
}

/** Local date/time components of `at` in `timeZone` (IANA name), computed with Intl only. */
export function localClock(at: Date | string | number, timeZone: string): LocalClock {
  const date = new Date(at);
  const parts = clockFormatter(timeZone).formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const hour = Number(get('hour')) % 24;
  return {
    date: `${get('year')}-${get('month')}-${get('day')}`,
    minutesOfDay: hour * 60 + Number(get('minute')),
    isoWeekday: WEEKDAYS[get('weekday')] ?? 1,
  };
}

export function parseClockMinutes(value: string | null): number | null {
  if (!value) return null;
  const match = /^(\d{1,2}):(\d{2})/.exec(value);
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h > 24 || m > 59) return null;
  return h * 60 + m;
}

/** Does the rule's weekday / time window / validity cover the given local instant? */
export function ruleAppliesAt(rule: PricingRuleLike, clock: LocalClock): boolean {
  if (!rule.isActive) return false;
  if (rule.validFrom && clock.date < rule.validFrom) return false;
  if (rule.validTo && clock.date > rule.validTo) return false;
  const start = parseClockMinutes(rule.startTime);
  const end = parseClockMinutes(rule.endTime);
  if (start === null || end === null || start === end) {
    return rule.daysOfWeek.includes(clock.isoWeekday);
  }
  if (start < end) {
    return (
      rule.daysOfWeek.includes(clock.isoWeekday) &&
      clock.minutesOfDay >= start &&
      clock.minutesOfDay < end
    );
  }
  // Window crosses midnight (e.g. 22:00–02:00): the evening part belongs to the rule's weekday,
  // the part after midnight to the following calendar day.
  if (clock.minutesOfDay >= start) return rule.daysOfWeek.includes(clock.isoWeekday);
  if (clock.minutesOfDay < end) {
    const previous = clock.isoWeekday === 1 ? 7 : clock.isoWeekday - 1;
    return rule.daysOfWeek.includes(previous);
  }
  return false;
}

/**
 * Pick the rule for a station at an instant: station-specific rules beat group rules, group rules
 * beat global ones, then the highest priority wins, then the most recently defined (last in the
 * list) — deterministic. `groupId` is the group of `stationId` (null: the station is in no group).
 */
export function selectPricingRule<R extends PricingRuleLike>(
  rules: readonly R[],
  stationId: string,
  clock: LocalClock,
  groupId: string | null = null,
): R | null {
  const specificity = (rule: R, gid: string | null) =>
    rule.stationId !== null && rule.stationId === stationId
      ? 2
      : rule.groupId !== null && rule.groupId !== undefined && rule.groupId === gid
        ? 1
        : rule.stationId === null && (rule.groupId === null || rule.groupId === undefined)
          ? 0
          : -1;
  let best: R | null = null;
  let bestIndex = -1;
  rules.forEach((rule, index) => {
    if (rule.stationId !== null && rule.stationId !== stationId) return;
    if (rule.groupId !== null && rule.groupId !== undefined && rule.groupId !== groupId) return;
    if (!ruleAppliesAt(rule, clock)) return;
    if (!best) {
      best = rule;
      bestIndex = index;
      return;
    }
    const specific = specificity(rule, groupId) - specificity(best, groupId);
    if (
      specific > 0 ||
      (specific === 0 && rule.priority > best.priority) ||
      (specific === 0 && rule.priority === best.priority && index > bestIndex)
    ) {
      best = rule;
      bestIndex = index;
    }
  });
  return best;
}

export function termsOf(rule: PricingTerms): PricingTerms {
  const tiers = Array.isArray(rule.tiers) ? rule.tiers.map((t) => ({ ...t })) : undefined;
  return {
    rateCentsPerHour: rule.rateCentsPerHour,
    billingIncrementMinutes: rule.billingIncrementMinutes,
    minimumMinutes: rule.minimumMinutes,
    minimumChargeCents: rule.minimumChargeCents,
    roundingMode: rule.roundingMode,
    roundingIncrementCents: rule.roundingIncrementCents,
    freeMinutes: freeMinutesOf(rule),
    ...(tiers && tiers.length > 0 ? { tiers } : {}),
  };
}
