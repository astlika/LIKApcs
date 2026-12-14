import { describe, expect, it } from 'vitest';
import {
  addDays,
  customerCardNumber,
  daysBetween,
  formatCardNumber,
  isCustomerCardNumber,
  luhnCheckDigit,
  memberLineDiscountCents,
  memberRateCentsPerHour,
  membershipEndDate,
  membershipPeriod,
  membershipValidOn,
} from '../src/memberships.js';
import { membershipSaleItemSchema, membershipTypeSchema, saleItemInputSchema } from '../src/dto.js';

describe('the number on a customer card', () => {
  it('ends in a Luhn check digit', () => {
    // Known Luhn numbers: 79927398713, 4539 1488 0343 6467.
    expect(luhnCheckDigit('7992739871')).toBe(3);
    expect(luhnCheckDigit('453914880343646')).toBe(7);
    expect(customerCardNumber('0000000')).toBe('2000000006');
    expect(customerCardNumber('1234567')).toBe('2012345670');
  });

  it('is told apart from product barcodes and from mistyped numbers', () => {
    expect(isCustomerCardNumber('2012345670')).toBe(true);
    expect(isCustomerCardNumber('2000000006')).toBe(true);
    // One digit wrong, two digits swapped: the check digit catches it.
    expect(isCustomerCardNumber('2012345671')).toBe(false);
    expect(isCustomerCardNumber('2012354670')).toBe(false);
    // Another prefix, another length (EAN-8, UPC-A, EAN-13), not digits.
    expect(isCustomerCardNumber('3012345670')).toBe(false);
    expect(isCustomerCardNumber('20123457')).toBe(false);
    expect(isCustomerCardNumber('201234567890')).toBe(false);
    expect(isCustomerCardNumber('5449000000996')).toBe(false);
    expect(isCustomerCardNumber('C-000001')).toBe(false);
    expect(isCustomerCardNumber('20 1234567')).toBe(false);
    expect(isCustomerCardNumber('')).toBe(false);
  });

  it('is shown in groups', () => {
    expect(formatCardNumber('2012345670')).toBe('2012 345 670');
    expect(formatCardNumber('123')).toBe('123');
  });
});

describe('how long a membership lasts', () => {
  it('counts days, the first and the last included', () => {
    expect(membershipEndDate('2026-12-12', 1, 'day')).toBe('2026-12-12');
    expect(membershipEndDate('2026-12-12', 28, 'day')).toBe('2027-01-08');
    expect(membershipEndDate('2026-12-12', 30, 'day')).toBe('2027-01-10');
    expect(daysBetween('2026-12-12', '2027-01-08')).toBe(27);
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
  });

  it('goes by the calendar for months and years', () => {
    expect(membershipEndDate('2026-12-12', 1, 'month')).toBe('2027-01-11');
    expect(membershipEndDate('2026-12-12', 2, 'month')).toBe('2027-02-11');
    expect(membershipEndDate('2026-12-12', 3, 'month')).toBe('2027-03-11');
    expect(membershipEndDate('2026-12-12', 12, 'month')).toBe('2027-12-11');
    expect(membershipEndDate('2026-12-12', 1, 'year')).toBe('2027-12-11');
    expect(membershipEndDate('2026-12-12', 2, 'year')).toBe('2028-12-11');
    // The first of a month: the whole month.
    expect(membershipEndDate('2027-03-01', 1, 'month')).toBe('2027-03-31');
    expect(membershipEndDate('2027-02-01', 1, 'month')).toBe('2027-02-28');
    expect(membershipEndDate('2027-01-01', 1, 'year')).toBe('2027-12-31');
  });

  it('ends on the last day of a month that has no such day', () => {
    expect(membershipEndDate('2027-01-31', 1, 'month')).toBe('2027-02-28');
    expect(membershipEndDate('2027-01-30', 1, 'month')).toBe('2027-02-28');
    expect(membershipEndDate('2027-01-29', 1, 'month')).toBe('2027-02-28');
    expect(membershipEndDate('2027-01-28', 1, 'month')).toBe('2027-02-27');
    expect(membershipEndDate('2028-01-31', 1, 'month')).toBe('2028-02-29');
    expect(membershipEndDate('2027-08-31', 1, 'month')).toBe('2027-09-30');
    expect(membershipEndDate('2028-02-29', 1, 'year')).toBe('2029-02-28');
  });

  it('renewed early is added to the end, so no day is lost', () => {
    const base = { typeId: 'vip', durationCount: 1, durationUnit: 'month' as const };
    // No membership: from today.
    expect(
      membershipPeriod({ ...base, today: '2026-12-12', current: { typeId: null, until: null } }),
    ).toEqual({ startsOn: '2026-12-12', endsOn: '2027-01-11', renewal: false, replaces: false });
    // The same level, valid until the 20th: the new month starts on the 21st.
    expect(
      membershipPeriod({
        ...base,
        today: '2026-12-12',
        current: { typeId: 'vip', until: '2026-12-20' },
      }),
    ).toEqual({ startsOn: '2026-12-21', endsOn: '2027-01-20', renewal: true, replaces: false });
    // Its last day is today: still valid, so the new one starts tomorrow.
    expect(
      membershipPeriod({
        ...base,
        today: '2026-12-12',
        current: { typeId: 'vip', until: '2026-12-12' },
      })?.startsOn,
    ).toBe('2026-12-13');
    // Run out yesterday: from today.
    expect(
      membershipPeriod({
        ...base,
        today: '2026-12-12',
        current: { typeId: 'vip', until: '2026-12-11' },
      }),
    ).toEqual({ startsOn: '2026-12-12', endsOn: '2027-01-11', renewal: false, replaces: false });
  });

  it('another level starts today and takes the place of the one that is held', () => {
    expect(
      membershipPeriod({
        today: '2026-12-12',
        current: { typeId: 'standard', until: '2026-12-30' },
        typeId: 'vip',
        durationCount: 28,
        durationUnit: 'day',
      }),
    ).toEqual({ startsOn: '2026-12-12', endsOn: '2027-01-08', renewal: false, replaces: true });
    // A level with no end is held: another one still replaces it; the same one cannot be added to.
    expect(
      membershipPeriod({
        today: '2026-12-12',
        current: { typeId: 'standard', until: null },
        typeId: 'vip',
        durationCount: 1,
        durationUnit: 'year',
      })?.replaces,
    ).toBe(true);
    expect(
      membershipPeriod({
        today: '2026-12-12',
        current: { typeId: 'vip', until: null },
        typeId: 'vip',
        durationCount: 1,
        durationUnit: 'year',
      }),
    ).toBeNull();
  });

  it('is valid up to and including its last day', () => {
    expect(membershipValidOn('2026-12-12', '2026-12-12')).toBe(true);
    expect(membershipValidOn('2026-12-11', '2026-12-12')).toBe(false);
    expect(membershipValidOn(null, '2026-12-12')).toBe(true);
  });
});

describe('what a member pays', () => {
  it('pays the price of his level for an hour, never more than everyone else', () => {
    expect(memberRateCentsPerHour(100, 70)).toBe(70);
    expect(memberRateCentsPerHour(100, null)).toBe(100);
    // A happy hour cheaper than the card stays cheaper.
    expect(memberRateCentsPerHour(50, 70)).toBe(50);
    expect(memberRateCentsPerHour(70, 70)).toBe(70);
    expect(memberRateCentsPerHour(100, 0)).toBe(0);
  });

  it('gets a percentage off a product line', () => {
    expect(memberLineDiscountCents(1000, 500)).toBe(50);
    expect(memberLineDiscountCents(1000, 1000)).toBe(100);
    expect(memberLineDiscountCents(150, 500)).toBe(8); // 7.5 → 8
    expect(memberLineDiscountCents(1000, 0)).toBe(0);
    expect(memberLineDiscountCents(0, 500)).toBe(0);
    expect(memberLineDiscountCents(1000, 10_000)).toBe(1000);
  });
});

describe('membership requests', () => {
  it('a level has a name, a price, a duration and what it gives', () => {
    const parsed = membershipTypeSchema.parse({ name: ' VIP ' });
    expect(parsed).toEqual({
      name: 'VIP',
      color: '#6366f1',
      priceCents: 0,
      durationCount: 1,
      durationUnit: 'month',
      pcRateCentsPerHour: null,
      productDiscountBp: 0,
      wifiProductId: null,
      isActive: true,
      sortOrder: 0,
    });
    expect(membershipTypeSchema.safeParse({ name: '' }).success).toBe(false);
    expect(membershipTypeSchema.safeParse({ name: 'x', color: 'red' }).success).toBe(false);
    expect(membershipTypeSchema.safeParse({ name: 'x', productDiscountBp: 10_001 }).success).toBe(
      false,
    );
    // Ten years at most, whatever the unit.
    expect(
      membershipTypeSchema.safeParse({ name: 'x', durationCount: 11, durationUnit: 'year' })
        .success,
    ).toBe(false);
    expect(
      membershipTypeSchema.safeParse({ name: 'x', durationCount: 121, durationUnit: 'month' })
        .success,
    ).toBe(false);
    expect(
      membershipTypeSchema.safeParse({ name: 'x', durationCount: 365, durationUnit: 'day' })
        .success,
    ).toBe(true);
  });

  it('a membership is a sale item of its own', () => {
    const id = '3d76112d-14fb-49ca-8c04-1f196bf45bbe';
    expect(saleItemInputSchema.parse({ membershipTypeId: id })).toEqual({
      membershipTypeId: id,
      discountCents: 0,
    });
    expect(membershipSaleItemSchema.safeParse({ membershipTypeId: 'vip' }).success).toBe(false);
    // The other kinds are still read as what they are.
    expect(saleItemInputSchema.parse({ productId: id, quantityMilli: 1000 })).toMatchObject({
      productId: id,
      addonIds: [],
    });
    expect(
      saleItemInputSchema.parse({ productId: id, quantityMilli: 1000, memberWifi: true }),
    ).toMatchObject({ memberWifi: true });
    expect(saleItemInputSchema.parse({ minutes: 60 })).toMatchObject({ minutes: 60 });
    expect(saleItemInputSchema.parse({ offerId: id })).toMatchObject({ offerId: id });
  });
});
