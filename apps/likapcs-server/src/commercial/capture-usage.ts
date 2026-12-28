import type { DbClient } from '../db/pool.js';
import { enqueueUsage } from './usage-outbox.js';

/** Commercial event capture is intentionally opt-in until online gating and delivery are ready. */
export function commercialCaptureEnabled(): boolean {
  return process.env.LIKAAPPS_COMMERCIAL_ENABLED === 'true';
}

/** Must execute inside the exact transaction that finalizes this sale. */
export async function captureCompletedSale(
  client: DbClient,
  saleId: string,
  enabled: boolean,
): Promise<void> {
  if (!enabled) return;
  const lines = await client.query<{ id: string; quantity_milli: string }>(
    `SELECT i.id::text, i.quantity_milli::text FROM sale_items i
     JOIN sales s ON s.id = i.sale_id
     WHERE s.id = $1 AND s.status = 'completed' AND i.product_id IS NOT NULL
     ORDER BY i.id`,
    [saleId],
  );
  for (const line of lines.rows) {
    await enqueueUsage(client, {
      kind: 'sale_item',
      id: line.id,
      quantityMilli: BigInt(line.quantity_milli),
    });
  }
}

/** Must execute inside the exact transaction that inserts a new gaming session. */
export async function captureNewSession(
  client: DbClient,
  sessionId: string,
  enabled: boolean,
): Promise<void> {
  if (enabled) await enqueueUsage(client, { kind: 'gaming_session', id: sessionId });
}
