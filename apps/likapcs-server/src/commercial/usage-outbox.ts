import { randomUUID } from 'node:crypto';

/** Caller MUST pass the same database client and transaction as the original business operation. */
export interface TransactionClient {
  query(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: Array<{ event_id: string; event_type: string; quantity: string }> }>;
}
export type UsageSource =
  { kind: 'sale_item'; id: string; quantityMilli: bigint } | { kind: 'gaming_session'; id: string };

/** Per-sale-line policy: exact whole quantity, otherwise round that line upward. */
export function billableUnits(quantityMilli: bigint): number {
  if (typeof quantityMilli !== 'bigint' || quantityMilli <= 0n)
    throw new RangeError('Invalid product quantity');
  const units = (quantityMilli + 999n) / 1000n;
  if (units > BigInt(Number.MAX_SAFE_INTEGER)) throw new RangeError('Product quantity too large');
  return Number(units);
}

/** Queue the event atomically with its source transaction, without any network I/O. */
export async function enqueueUsage(
  client: TransactionClient,
  source: UsageSource,
): Promise<string> {
  if (!source || (source.kind !== 'sale_item' && source.kind !== 'gaming_session'))
    throw new Error('Invalid source kind');
  if (typeof source.id !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(source.id))
    throw new Error('Invalid source ID');
  const type = source.kind === 'sale_item' ? 'PRODUCT_UNIT' : 'GAMING_SESSION';
  const quantity = source.kind === 'sale_item' ? billableUnits(source.quantityMilli) : 1;
  const created = await client.query(
    `INSERT INTO commercial_usage_outbox (event_id, event_type, source_kind, source_id, quantity)
     VALUES ($1, $2, $3, $4, $5) ON CONFLICT (source_kind, source_id) DO NOTHING
     RETURNING event_id::text, event_type, quantity::text`,
    [randomUUID(), type, source.kind, source.id, quantity],
  );
  const existing =
    created.rows[0] ??
    (
      await client.query(
        `SELECT event_id::text, event_type, quantity::text FROM commercial_usage_outbox
     WHERE source_kind = $1 AND source_id = $2`,
        [source.kind, source.id],
      )
    ).rows[0];
  if (!existing || existing.event_type !== type || existing.quantity !== String(quantity)) {
    throw new Error('Conflicting commercial usage source');
  }
  return existing.event_id;
}
