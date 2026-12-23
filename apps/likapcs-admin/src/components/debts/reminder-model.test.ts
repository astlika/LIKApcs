import { describe, expect, it } from 'vitest';
import { DEFAULT_DEBT_REMINDER, debtReminderSchema, type DebtCustomerGroup } from '@likapcs/shared';
import { daysUntil, reminderRows } from './reminder-model';
const row = (id: string, name: string, due: string, total: number): DebtCustomerGroup => ({
  customerId: id,
  name,
  code: null,
  phone: null,
  totalCents: total,
  count: 1,
  oldestDue: due,
});
const rows = [
  row('b', 'B', '2026-06-12', 100),
  row('a', 'A', '2026-06-09', 300),
  row('c', 'C', '2026-07-01', 200),
];
describe('debt reminders', () => {
  it('uses calendar days, including across months and leap days', () => {
    expect(daysUntil('2024-03-01', '2024-02-28')).toBe(2);
    expect(daysUntil('2026-06-09', '2026-06-10')).toBe(-1);
  });
  it('filters overdue, dates, selected customers and sorts predictably', () => {
    expect(
      reminderRows(rows, { ...DEFAULT_DEBT_REMINDER, daysBefore: 5 }, '2026-06-10').map(
        (x) => x.customerId,
      ),
    ).toEqual(['a', 'b']);
    expect(
      reminderRows(
        rows,
        { ...DEFAULT_DEBT_REMINDER, daysBefore: 5, showOverdue: false },
        '2026-06-10',
      ).map((x) => x.customerId),
    ).toEqual(['b']);
    expect(
      reminderRows(
        rows,
        { ...DEFAULT_DEBT_REMINDER, scope: 'selected', customerIds: ['b', 'a'], order: 'manual' },
        '2026-06-10',
      ).map((x) => x.customerId),
    ).toEqual(['b', 'a']);
    expect(
      reminderRows(rows, { ...DEFAULT_DEBT_REMINDER, order: 'amount' }, '2026-06-10').map(
        (x) => x.customerId,
      ),
    ).toEqual(['a', 'c', 'b']);
  });
  it('defaults off and rejects invalid settings', () => {
    expect(DEFAULT_DEBT_REMINDER.stations || DEFAULT_DEBT_REMINDER.pos).toBe(false);
    expect(debtReminderSchema.safeParse({ ...DEFAULT_DEBT_REMINDER, daysBefore: -1 }).success).toBe(
      false,
    );
    expect(
      debtReminderSchema.safeParse({ ...DEFAULT_DEBT_REMINDER, customerIds: ['not-a-uuid'] })
        .success,
    ).toBe(false);
  });
});

it('upgrades old saved settings without losing the existing page choices', () => {
  const old = {
    stations: true,
    pos: true,
    scope: 'all',
    customerIds: [],
    order: 'due',
    daysBefore: 30,
    showOverdue: true,
    showName: true,
    showAmount: true,
    showDue: true,
    motion: true,
    speed: 45,
    fontSize: 14,
    color: 'auto',
  };
  const upgraded = debtReminderSchema.parse(old);
  expect(upgraded.stations).toBe(true);
  expect(upgraded.cash ?? upgraded.pos).toBe(true);
  expect(upgraded.maxItems).toBe(0);
  expect(upgraded.pauseOnHover).toBe(true);
  expect(upgraded.direction).toBe('right');
});

it('supports new filters, exclusions, order and limits without changing saved balances', () => {
  const today = '2026-06-10';
  expect(
    reminderRows(
      rows,
      { ...DEFAULT_DEBT_REMINDER, scope: 'except', customerIds: ['a'], unlimitedDays: true },
      today,
    ).map((x) => x.customerId),
  ).toEqual(['b', 'c']);
  expect(
    reminderRows(
      rows,
      { ...DEFAULT_DEBT_REMINDER, debtFilter: 'overdue', showOverdue: true },
      today,
    ).map((x) => x.customerId),
  ).toEqual(['a']);
  expect(
    reminderRows(
      rows,
      {
        ...DEFAULT_DEBT_REMINDER,
        debtFilter: 'upcoming',
        unlimitedDays: true,
        order: 'amount_low',
        maxItems: 1,
      },
      today,
    ).map((x) => x.customerId),
  ).toEqual(['b']);
  expect(
    reminderRows(
      rows,
      {
        ...DEFAULT_DEBT_REMINDER,
        unlimitedDays: true,
        minDebtCents: 200,
        maxOverdueDays: 0,
        order: 'name_desc',
      },
      today,
    ).map((x) => x.customerId),
  ).toEqual(['c', 'a']);
  expect(
    reminderRows(
      rows,
      { ...DEFAULT_DEBT_REMINDER, unlimitedDays: true, maxOverdueDays: 1 },
      '2026-06-15',
    ).some((x) => x.customerId === 'a'),
  ).toBe(false);
});
