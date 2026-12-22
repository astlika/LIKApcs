import type { DebtCustomerGroup, DebtReminderSettings } from '@likapcs/shared';

/** Date-only arithmetic avoids local DST and UTC-midnight off-by-one errors. */
export function daysUntil(due: string, today: string): number {
  return Math.round(
    (Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000,
  );
}
export function reminderRows(
  rows: DebtCustomerGroup[],
  config: DebtReminderSettings,
  today: string,
) {
  const selected = new Map(config.customerIds.map((id, index) => [id, index]));
  return rows
    .filter((row) => {
      if (!row.oldestDue || row.totalCents <= 0) return false;
      if (config.scope === 'selected' && !selected.has(row.customerId)) return false;
      const days = daysUntil(row.oldestDue, today);
      return (
        Number.isFinite(days) && days <= config.daysBefore && (config.showOverdue || days >= 0)
      );
    })
    .sort((a, b) => {
      if (config.order === 'manual')
        return (
          (selected.get(a.customerId) ?? 999999) - (selected.get(b.customerId) ?? 999999) ||
          a.name.localeCompare(b.name)
        );
      if (config.order === 'amount')
        return b.totalCents - a.totalCents || a.name.localeCompare(b.name);
      if (config.order === 'name') return a.name.localeCompare(b.name);
      return a.oldestDue!.localeCompare(b.oldestDue!) || a.name.localeCompare(b.name);
    });
}
