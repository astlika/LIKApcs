/**
 * Memberships (0.42.0) — the arithmetic the server decides with and the Admin previews with.
 *
 * A level (Standard, Premium, VIP — whatever the owner defines) is paid once and lasts a number
 * of days, months or years. While it lasts the customer pays the level's own price for an hour at
 * a PC, gets a percentage off products at the till and one free internet code a day. Every
 * customer has a card: a number of digits, drawn as a barcode (`code128.ts`).
 */
import { percentOf, type BasisPoints, type Cents } from './money.js';

// ─── The number on the card ──────────────────────────────────────────────────────

/** A card number is ten digits: this prefix, seven random digits and a check digit (Luhn). */
export const CUSTOMER_CARD_PREFIX = '20';
export const CUSTOMER_CARD_LENGTH = 10;

/** The Luhn check digit of a string of digits (the digit that goes after it). */
export function luhnCheckDigit(payload: string): number {
  if (!/^\d+$/.test(payload)) throw new TypeError('Only digits have a check digit');
  let total = 0;
  for (let i = 1; i <= payload.length; i += 1) {
    let digit = Number(payload[payload.length - i]);
    if (i % 2 === 1) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    total += digit;
  }
  return (10 - (total % 10)) % 10;
}

/** The card number made of seven digits of one's choosing (tests; the database makes real ones). */
export function customerCardNumber(sevenDigits: string): string {
  if (!/^\d{7}$/.test(sevenDigits)) throw new TypeError('Seven digits are needed');
  const payload = CUSTOMER_CARD_PREFIX + sevenDigits;
  return payload + String(luhnCheckDigit(payload));
}

/**
 * Whether what a scanner typed has the shape of a customer card. It says nothing about whether
 * such a customer exists — only that the code is worth asking the server about as a card, and is
 * not the barcode of a product (EAN-8 / UPC-A / EAN-13 have 8, 12 and 13 digits).
 */
export function isCustomerCardNumber(code: string): boolean {
  if (code.length !== CUSTOMER_CARD_LENGTH || !/^\d+$/.test(code)) return false;
  if (!code.startsWith(CUSTOMER_CARD_PREFIX)) return false;
  return luhnCheckDigit(code.slice(0, -1)) === Number(code[code.length - 1]);
}

/** `2012345678` → `2012 345 678`: easier to read out and to compare with the screen. */
export function formatCardNumber(cardNumber: string): string {
  if (cardNumber.length !== CUSTOMER_CARD_LENGTH) return cardNumber;
  return `${cardNumber.slice(0, 4)} ${cardNumber.slice(4, 7)} ${cardNumber.slice(7)}`;
}

// ─── How long a membership lasts ─────────────────────────────────────────────────

export const MEMBERSHIP_DURATION_UNITS = ['day', 'month', 'year'] as const;
export type MembershipDurationUnit = (typeof MEMBERSHIP_DURATION_UNITS)[number];

/** The most one payment may last, per unit (ten years). */
export const MEMBERSHIP_DURATION_MAX: Record<MembershipDurationUnit, number> = {
  day: 3660,
  month: 120,
  year: 10,
};

const DAY_MS = 86_400_000;
const parseDay = (day: string): number => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!m) throw new TypeError(`Not a date: ${day}`);
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
};
const formatDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);

/** `day` moved by a number of days (calendar dates, `YYYY-MM-DD`; no time zone is involved). */
export function addDays(day: string, days: number): string {
  return formatDay(parseDay(day) + days * DAY_MS);
}

/** Whole days from `from` to `to` (negative when `to` is earlier). */
export function daysBetween(from: string, to: string): number {
  return Math.round((parseDay(to) - parseDay(from)) / DAY_MS);
}

/**
 * The last day of a membership that starts on `startsOn` — that day counts, and so does the last.
 *
 * Days are counted: 28 days from the 12th end on the 8th of the next month. Months and years go
 * by the calendar: one month from 12 December ends on 11 January, so the next one starts on the
 * 12th again. A start on a day the last month does not have (31 January + 1 month) ends on that
 * month's last day.
 */
export function membershipEndDate(
  startsOn: string,
  count: number,
  unit: MembershipDurationUnit,
): string {
  if (!Number.isInteger(count) || count < 1)
    throw new RangeError('The duration must be at least 1');
  if (unit === 'day') return addDays(startsOn, count - 1);
  const start = new Date(parseDay(startsOn));
  const months = unit === 'year' ? count * 12 : count;
  const day = start.getUTCDate();
  const first = Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + months, 1);
  const lastOfMonth = new Date(
    Date.UTC(new Date(first).getUTCFullYear(), new Date(first).getUTCMonth() + 1, 0),
  ).getUTCDate();
  // The month has no such day: its last day is the last day of the membership.
  if (day > lastOfMonth) return formatDay(first + (lastOfMonth - 1) * DAY_MS);
  return formatDay(first + (day - 1) * DAY_MS - DAY_MS);
}

/** What a customer holds now, as far as a new period is concerned. */
export interface CurrentMembership {
  typeId: string | null;
  /** The last valid day; null = no end (or no membership at all when `typeId` is null). */
  until: string | null;
}

export interface MembershipPeriod {
  startsOn: string;
  endsOn: string;
  /** The same level, still valid: the new period starts the day after the current one ends. */
  renewal: boolean;
  /** Another level that is still valid is given up for this one (it starts today). */
  replaces: boolean;
}

/**
 * The period a level bought today covers. The same level bought again before it runs out is added
 * to the end (nothing is lost by renewing early); anything else starts today. Null: the customer
 * holds this very level with no end — there is nothing to add to it.
 */
export function membershipPeriod(input: {
  today: string;
  current: CurrentMembership;
  typeId: string;
  durationCount: number;
  durationUnit: MembershipDurationUnit;
}): MembershipPeriod | null {
  const { today, current } = input;
  const held = current.typeId !== null && (current.until === null || current.until >= today);
  if (held && current.typeId === input.typeId) {
    if (current.until === null) return null;
    const startsOn = addDays(current.until, 1);
    return {
      startsOn,
      endsOn: membershipEndDate(startsOn, input.durationCount, input.durationUnit),
      renewal: true,
      replaces: false,
    };
  }
  return {
    startsOn: today,
    endsOn: membershipEndDate(today, input.durationCount, input.durationUnit),
    renewal: false,
    replaces: held,
  };
}

/** Whether a membership with this last day counts on `today` (null = no end). */
export function membershipValidOn(until: string | null, today: string): boolean {
  return until === null || until >= today;
}

// ─── What a member pays ──────────────────────────────────────────────────────────

/**
 * The price of an hour at a PC for a member: the level's own price, never more than what everyone
 * pays at that moment (a happy hour that is cheaper than the card stays cheaper).
 */
export function memberRateCentsPerHour(normalRate: Cents, memberRate: Cents | null): Cents {
  if (memberRate === null || memberRate >= normalRate) return normalRate;
  return memberRate;
}

/** A member's discount on one product line: the percentage of what the line costs, tax included. */
export function memberLineDiscountCents(lineGrossCents: Cents, discountBp: BasisPoints): Cents {
  if (discountBp <= 0 || lineGrossCents <= 0) return 0;
  return Math.min(lineGrossCents, percentOf(lineGrossCents, discountBp));
}
