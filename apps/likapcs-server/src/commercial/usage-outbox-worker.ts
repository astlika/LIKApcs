/** A single explicit drain pass. The caller is responsible for scheduling and lifecycle. */
export interface UsageOutboxDatabase {
  query(text: string, values?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
}
export interface UsageEventSender {
  submitEvent(event: {
    eventId: string;
    eventType: 'PRODUCT_UNIT' | 'GAMING_SESSION';
    quantity: number;
  }): Promise<unknown>;
}

/**
 * At-least-once transport with a persistent event id. Multiple workers may transmit the
 * same row; central idempotence on eventId is required. Never wrap the HTTP call in the
 * source business transaction. A network error leaves the event pending with the same ID.
 */
export async function drainUsageOutbox(
  db: UsageOutboxDatabase,
  sender: UsageEventSender,
  limit = 50,
): Promise<{ delivered: number; failed: number }> {
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)
    throw new RangeError('Invalid batch size');
  const pending = await db.query(
    `SELECT event_id::text, event_type, quantity::text FROM commercial_usage_outbox
     WHERE delivered_at IS NULL AND next_attempt_at <= now() ORDER BY occurred_at, event_id LIMIT $1`,
    [limit],
  );
  let delivered = 0;
  let failed = 0;
  for (const row of pending.rows) {
    const id = row.event_id;
    const type = row.event_type;
    const quantity = Number(row.quantity);
    if (
      typeof id !== 'string' ||
      (type !== 'PRODUCT_UNIT' && type !== 'GAMING_SESSION') ||
      !Number.isSafeInteger(quantity) ||
      quantity < 1 ||
      (type === 'GAMING_SESSION' && quantity !== 1)
    ) {
      throw new Error('Invalid persisted usage event');
    }
    try {
      await sender.submitEvent({ eventId: id, eventType: type, quantity });
    } catch {
      await db.query(
        `UPDATE commercial_usage_outbox SET attempt_count = attempt_count + 1,
          next_attempt_at = now() + interval '15 seconds' WHERE event_id = $1 AND delivered_at IS NULL`,
        [id],
      );
      failed++;
      continue;
    }
    // If marking succeeds but the server returned a duplicate, this is still an acknowledgement.
    // If this update fails, retry later with the same event ID, never a newly generated one.
    await db.query(
      'UPDATE commercial_usage_outbox SET delivered_at = now() WHERE event_id = $1 AND delivered_at IS NULL',
      [id],
    );
    delivered++;
  }
  return { delivered, failed };
}
