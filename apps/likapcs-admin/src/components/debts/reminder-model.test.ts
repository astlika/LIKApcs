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
