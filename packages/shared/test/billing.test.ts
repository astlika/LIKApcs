import { describe, expect, it } from 'vitest';
import {
  billableSeconds,
  chargeableMinutes,
  isValidPriceLadder,
  localClock,
  priceForSeconds,
  quotePrepaidMinutes,
  unpaidTimeDueCents,
  ruleAppliesAt,
  selectPricingRule,
  type PricingRuleLike,
  type PricingTerms,
} from '../src/billing.js';

const perMinute: PricingTerms = {
  rateCentsPerHour: 150, // 1.50 €/h
  billingIncrementMinutes: 1,
  minimumMinutes: 0,
  minimumChargeCents: 0,
  roundingMode: 'up',
  roundingIncrementCents: 1,
};

describe('billableSeconds', () => {
  it('subtracts completed pauses and a pause still running at the end', () => {
    const startedAt = '2026-10-09T10:00:00Z';
    expect(
      billableSeconds({ startedAt, endedAt: '2026-10-09T11:00:00Z', totalPausedSeconds: 0 }),
    ).toBe(3600);
    expect(
      billableSeconds({ startedAt, endedAt: '2026-10-09T11:00:00Z', totalPausedSeconds: 600 }),
    ).toBe(3000);
    expect(
      billableSeconds({
        startedAt,
        endedAt: '2026-10-09T11:00:00Z',
        totalPausedSeconds: 600,
        pausedAt: '2026-10-09T10:50:00Z',
      }),
    ).toBe(2400);
  });
  it('never goes negative and ignores a pause stamped before the start', () => {
    expect(
      billableSeconds({
        startedAt: '2026-10-09T10:00:00Z',
        endedAt: '2026-10-09T10:00:30Z',
        totalPausedSeconds: 60,
      }),
    ).toBe(0);
    expect(
      billableSeconds({
        startedAt: '2026-10-09T10:00:00Z',
        endedAt: '2026-10-09T10:10:00Z',
        totalPausedSeconds: 0,
        pausedAt: '2026-10-09T09:00:00Z',
      }),
    ).toBe(0);
  });
});

describe('chargeableMinutes / priceForSeconds', () => {
  it('charges per started minute by default', () => {
    expect(chargeableMinutes(0, perMinute)).toBe(0);
    expect(chargeableMinutes(1, perMinute)).toBe(1);
    expect(chargeableMinutes(60, perMinute)).toBe(1);
    expect(chargeableMinutes(61, perMinute)).toBe(2);
    expect(priceForSeconds(3600, perMinute)).toBe(150);
    expect(priceForSeconds(1800, perMinute)).toBe(75);
    expect(priceForSeconds(60, perMinute)).toBe(3); // 150/60 = 2.5 → half up → 3
  });
  it('applies billing increments, minimum minutes and minimum charge', () => {
    const terms: PricingTerms = {
      ...perMinute,
      rateCentsPerHour: 200,
      billingIncrementMinutes: 15,
      minimumMinutes: 30,
      minimumChargeCents: 120,
    };
    expect(chargeableMinutes(5 * 60, terms)).toBe(30); // minimum 30 minutes
    expect(chargeableMinutes(31 * 60, terms)).toBe(45); // next 15-minute block
    expect(priceForSeconds(31 * 60, terms)).toBe(150); // 45 min × 2.00 €/h
    expect(priceForSeconds(60, terms)).toBe(120); // 30 min = 1.00 € but minimum charge 1.20 €
  });
  it('rounds the final amount to the configured increment', () => {
    const terms: PricingTerms = { ...perMinute, rateCentsPerHour: 170, roundingIncrementCents: 10 };
    // 23 minutes × 1.70 €/h = 65.166… → 65 cents → up to the next 10 cents
    expect(priceForSeconds(23 * 60, { ...terms, roundingMode: 'up' })).toBe(70);
    expect(priceForSeconds(23 * 60, { ...terms, roundingMode: 'down' })).toBe(60);
    expect(priceForSeconds(23 * 60, { ...terms, roundingMode: 'nearest' })).toBe(70);
    expect(priceForSeconds(23 * 60, { ...terms, roundingIncrementCents: 50 })).toBe(100);
  });
  it('never uses floating point for the rate × minutes product', () => {
    // 0.1 + 0.2 style trap: 1 cent/hour × 3 minutes = 0.05 cents → 0; 7 cents/h × 51 min = 5.95 → 6
    expect(priceForSeconds(180, { ...perMinute, rateCentsPerHour: 1 })).toBe(0);
    expect(priceForSeconds(51 * 60, { ...perMinute, rateCentsPerHour: 7 })).toBe(6);
    expect(quotePrepaidMinutes(90, perMinute)).toBe(225);
  });
  it('rejects invalid inputs loudly', () => {
    expect(() => priceForSeconds(-1, perMinute)).toThrow(RangeError);
    expect(() => priceForSeconds(1.5, perMinute)).toThrow(RangeError);
    expect(() => priceForSeconds(60, { ...perMinute, rateCentsPerHour: 1.5 })).toThrow(RangeError);
  });
});

describe('pricing rule selection', () => {
  const base = { ...perMinute, isActive: true, validFrom: null, validTo: null, priority: 0 };
  const allDay: PricingRuleLike = {
    ...base,
    id: 'all-day',
    stationId: null,
    daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
    startTime: null,
    endTime: null,
  };
  const happyHour: PricingRuleLike = {
    ...base,
    id: 'happy',
    stationId: null,
    rateCentsPerHour: 100,
    daysOfWeek: [1, 2, 3, 4, 5],
    startTime: '14:00',
    endTime: '17:00',
    priority: 10,
  };
  const nightOwl: PricingRuleLike = {
    ...base,
    id: 'night',
    stationId: null,
    rateCentsPerHour: 80,
    daysOfWeek: [5, 6], // Friday and Saturday nights
    startTime: '22:00',
    endTime: '02:00',
    priority: 5,
  };
  const vipStation: PricingRuleLike = {
    ...base,
    id: 'vip',
    stationId: 'st-vip',
    rateCentsPerHour: 300,
    daysOfWeek: [1, 2, 3, 4, 5, 6, 7],
    startTime: null,
    endTime: null,
  };
  const rules = [allDay, happyHour, nightOwl, vipStation];
  const tz = 'Europe/Belgrade';

  it('computes the local clock in the business time zone', () => {
    // 2026-10-09 is a Friday; 20:30 UTC = 22:30 CEST
    const clock = localClock('2026-10-09T20:30:00Z', tz);
    expect(clock).toEqual({ date: '2026-10-09', minutesOfDay: 22 * 60 + 30, isoWeekday: 5 });
  });
  it('prefers station-specific rules, then priority', () => {
    const friday15 = localClock('2026-10-09T13:00:00Z', tz); // 15:00 local, Friday
    expect(selectPricingRule(rules, 'st-1', friday15)?.id).toBe('happy');
    expect(selectPricingRule(rules, 'st-vip', friday15)?.id).toBe('vip');
    const sunday15 = localClock('2026-10-11T13:00:00Z', tz);
    expect(selectPricingRule(rules, 'st-1', sunday15)?.id).toBe('all-day');
  });
  it('handles windows that cross midnight on the correct weekday', () => {
    expect(ruleAppliesAt(nightOwl, localClock('2026-10-09T21:00:00Z', tz))).toBe(true); // Fri 23:00
    expect(ruleAppliesAt(nightOwl, localClock('2026-10-09T23:30:00Z', tz))).toBe(true); // Sat 01:30 (Friday night)
    expect(ruleAppliesAt(nightOwl, localClock('2026-10-11T23:30:00Z', tz))).toBe(false); // Mon 01:30 (Sunday night)
    expect(ruleAppliesAt(nightOwl, localClock('2026-10-10T12:00:00Z', tz))).toBe(false); // Sat 14:00
  });
  it('respects validity dates and inactive rules', () => {
    const limited = { ...happyHour, validFrom: '2026-11-01', validTo: null };
    expect(ruleAppliesAt(limited, localClock('2026-10-09T13:00:00Z', tz))).toBe(false);
    expect(
      ruleAppliesAt({ ...happyHour, isActive: false }, localClock('2026-10-09T13:00:00Z', tz)),
    ).toBe(false);
    expect(selectPricingRule([], 'st-1', localClock(Date.now(), tz))).toBeNull();
  });

  it('prefers station rules over group rules, group rules over global, then priority', () => {
    const vipStation = { ...vipStationRule(), stationId: 'st-vip' };
    const groupRule = { ...baseRule('grp'), groupId: 'grp-vip', priority: 50 };
    const globalRule = baseRule('global');
    const friday15 = localClock('2026-10-09T13:00:00Z', tz);
    // A group rule beats the global one, for a station in that group only.
    expect(selectPricingRule([globalRule, groupRule], 'st-1', friday15, 'grp-vip')?.id).toBe('grp');
    expect(selectPricingRule([globalRule, groupRule], 'st-1', friday15, 'grp-other')?.id).toBe(
      'global',
    );
    // A station rule beats the group rule.
    expect(selectPricingRule([groupRule, vipStation], 'st-vip', friday15, 'grp-vip')?.id).toBe(
      'vip',
    );
    // A station in no group ignores group rules entirely.
    expect(selectPricingRule([groupRule], 'st-1', friday15, null)?.id).toBeUndefined();
    // Order of definition breaks ties within the same specificity.
    const earlier = { ...baseRule('earlier'), priority: 0 };
    const later = { ...baseRule('later'), priority: 0 };
    expect(selectPricingRule([earlier, later], 'st-1', friday15, null)?.id).toBe('later');

    function baseRule(id: string): PricingRuleLike {
      return {
        ...allDay,
        id,
        stationId: null,
      };
    }
    function vipStationRule(): PricingRuleLike {
      return {
        ...allDay,
        id: 'vip',
        stationId: null,
      };
    }
  });
});

describe('free minutes (0.36.0)', () => {
  const terms = {
    rateCentsPerHour: 120,
    billingIncrementMinutes: 1,
    minimumMinutes: 0,
    minimumChargeCents: 50,
    roundingMode: 'up' as const,
    roundingIncrementCents: 1,
    freeMinutes: 3,
  };

  it('costs nothing up to the free minutes and the whole time one second later', () => {
    expect(priceForSeconds(0, terms)).toBe(0);
    expect(priceForSeconds(179, terms)).toBe(0);
    expect(priceForSeconds(180, terms)).toBe(0);
    // 181 s is 4 started minutes at 2 cents a minute: 8 cents, lifted to the minimum charge.
    expect(priceForSeconds(181, terms)).toBe(50);
    expect(priceForSeconds(3600, terms)).toBe(120);
  });

  it('changes nothing when it is off or absent', () => {
    const { freeMinutes: _off, ...plain } = terms;
    expect(priceForSeconds(0, plain)).toBe(50);
    expect(priceForSeconds(60, plain)).toBe(50);
    expect(priceForSeconds(60, { ...terms, freeMinutes: 0 })).toBe(50);
  });

  it('never makes bought minutes free', () => {
    expect(quotePrepaidMinutes(2, terms)).toBe(50);
    expect(quotePrepaidMinutes(60, terms)).toBe(120);
  });
});

describe('unpaidTimeDueCents (0.36.0)', () => {
  const terms = {
    rateCentsPerHour: 120,
    billingIncrementMinutes: 1,
    minimumMinutes: 0,
    minimumChargeCents: 0,
    roundingMode: 'up' as const,
    roundingIncrementCents: 1,
    freeMinutes: 3,
  };
  // One paid hour, one more hour added to pay at the end (120 cents).
  const bill = { plannedSeconds: 7200, unpaidSeconds: 3600, unpaidCents: 120, terms };

  it('owes everything when the time ran out', () => {
    expect(unpaidTimeDueCents({ ...bill, usedSeconds: 7200 })).toBe(120);
    expect(unpaidTimeDueCents({ ...bill, usedSeconds: 9000 })).toBe(120);
  });

  it('owes nothing when stopped inside the paid time', () => {
    expect(unpaidTimeDueCents({ ...bill, usedSeconds: 1800 })).toBe(0);
    expect(unpaidTimeDueCents({ ...bill, usedSeconds: 3600 })).toBe(0);
  });

  it('owes the time used beyond the paid part, without free minutes', () => {
    // 2 minutes into the added hour: 4 cents — the free minutes belong to the start only.
    expect(unpaidTimeDueCents({ ...bill, usedSeconds: 3720 })).toBe(4);
    expect(unpaidTimeDueCents({ ...bill, usedSeconds: 5400 })).toBe(60);
  });

  it('leaves the minimums to the paid part', () => {
    const withMinimum = {
      ...bill,
      terms: { ...terms, minimumChargeCents: 500, minimumMinutes: 30 },
    };
    expect(unpaidTimeDueCents({ ...withMinimum, usedSeconds: 3720 })).toBe(4);
  });

  it('never owes more than was added, and nothing when nothing was added', () => {
    const dear = { ...bill, terms: { ...terms, rateCentsPerHour: 6000 } };
    expect(unpaidTimeDueCents({ ...dear, usedSeconds: 3720 })).toBe(120);
    expect(
      unpaidTimeDueCents({ ...bill, unpaidCents: 0, unpaidSeconds: 0, usedSeconds: 7200 }),
    ).toBe(0);
  });
});

describe('price ladder (0.44.0)', () => {
  const ladder: PricingTerms = {
    ...perMinute,
    rateCentsPerHour: 120, // 1.20 €/h past the last breakpoint
    tiers: [
      { upToMinutes: 6, priceCents: 10 },
      { upToMinutes: 15, priceCents: 25 },
      { upToMinutes: 30, priceCents: 45 },
      { upToMinutes: 60, priceCents: 80 },
    ],
  };

  it('validates ladders', () => {
    expect(isValidPriceLadder(ladder.tiers!)).toBe(true);
    expect(isValidPriceLadder([])).toBe(false);
    expect(
      isValidPriceLadder([
        { upToMinutes: 6, priceCents: 10 },
        { upToMinutes: 6, priceCents: 12 },
      ]),
    ).toBe(false);
    expect(
      isValidPriceLadder([
        { upToMinutes: 6, priceCents: 10 },
        { upToMinutes: 15, priceCents: 5 },
      ]),
    ).toBe(false);
  });

  it('charges the breakpoint covering the elapsed minutes', () => {
    expect(priceForSeconds(1, ladder)).toBe(10); // up to 6 min → 0.10
    expect(priceForSeconds(6 * 60, ladder)).toBe(10);
    expect(priceForSeconds(6 * 60 + 1, ladder)).toBe(25); // 6 min 1 s → next kile
    expect(priceForSeconds(15 * 60, ladder)).toBe(25);
    expect(priceForSeconds(30 * 60, ladder)).toBe(45);
    expect(priceForSeconds(60 * 60, ladder)).toBe(80);
  });

  it('past the last breakpoint, adds the hourly rate on top of its total', () => {
    // 61 min → 80 + 1 minute at 1.20 €/h (2c) = 82
    expect(priceForSeconds(61 * 60, ladder)).toBe(82);
    // 90 min → 80 + 30 minutes at 1.20 €/h (60c) = 140
    expect(priceForSeconds(90 * 60, ladder)).toBe(140);
  });

  it('respects the minimum charge and the billing increment', () => {
    const withMinimum: PricingTerms = { ...ladder, minimumChargeCents: 15 };
    expect(priceForSeconds(1, withMinimum)).toBe(15);
    const increment: PricingTerms = { ...ladder, billingIncrementMinutes: 5 };
    // 7 minutes -> charged as 10 (blocks of 5) -> kile 10 -> 25c
    expect(priceForSeconds(7 * 60, increment)).toBe(25);
  });

  it('free minutes still come first, and prepaid quotes use the table', () => {
    const withFree: PricingTerms = { ...ladder, freeMinutes: 3 };
    expect(priceForSeconds(3 * 60, withFree)).toBe(0);
    expect(priceForSeconds(4 * 60, withFree)).toBe(10);
    // A prepaid quote for 15 minutes at a ladder PC is the table value, not rate*15/60.
    expect(quotePrepaidMinutes(15, ladder)).toBe(25);
    expect(quotePrepaidMinutes(61, ladder)).toBe(82);
  });
});
