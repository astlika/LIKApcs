import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { billableUnits, enqueueUsage } from '../../src/commercial/usage-outbox.ts';

test('rounds each sale line upward using exact thousandths', () => {
  for (const [milli, units] of [
    [500n, 1],
    [1000n, 1],
    [1500n, 2],
    [2000n, 2],
    [5000n, 5],
    [11000n, 11],
  ]) {
    assert.equal(billableUnits(milli), units);
  }
  assert.equal(billableUnits(500n) + billableUnits(500n), 2);
  assert.throws(() => billableUnits(0n), RangeError);
  assert.throws(() => billableUnits(1.5), RangeError);
  assert.throws(() => billableUnits(BigInt(Number.MAX_SAFE_INTEGER) * 1000n + 1n), RangeError);
});

test('SQL queue is atomic with source, idempotent, and rejects conflicting duplicates', async () => {
  if (!process.env.PGLITE_MODULE) throw new Error('Set PGLITE_MODULE to PGlite dist/index.js');
  const { PGlite } = await import(process.env.PGLITE_MODULE);
  const db = new PGlite();
  try {
    await db.exec(
      await readFile(
        new URL('../../../../database/migrations/0075_commercial_outbox.sql', import.meta.url),
        'utf8',
      ),
    );
    await db.exec('CREATE TABLE mock_business_sale (id text PRIMARY KEY)');
    await db.exec('BEGIN');
    await db.query('INSERT INTO mock_business_sale(id) VALUES ($1)', ['rollback-sale']);
    await enqueueUsage(db, { kind: 'sale_item', id: 'sale-line-rollback', quantityMilli: 1500n });
    await db.exec('ROLLBACK');
    assert.equal((await db.query('SELECT * FROM mock_business_sale')).rows.length, 0);
    assert.equal((await db.query('SELECT * FROM commercial_usage_outbox')).rows.length, 0);
    await db.exec('BEGIN');
    await db.query('INSERT INTO mock_business_sale(id) VALUES ($1)', ['sale-1']);
    const first = await enqueueUsage(db, { kind: 'sale_item', id: 'line-1', quantityMilli: 1500n });
    assert.equal(
      await enqueueUsage(db, { kind: 'sale_item', id: 'line-1', quantityMilli: 1500n }),
      first,
    );
    const session = await enqueueUsage(db, { kind: 'gaming_session', id: 'session-1' });
    assert.notEqual(first, session);
    await db.exec('COMMIT');
    const rows = (
      await db.query(
        'SELECT event_type, quantity::text FROM commercial_usage_outbox ORDER BY event_type',
      )
    ).rows;
    assert.deepEqual(rows, [
      { event_type: 'GAMING_SESSION', quantity: '1' },
      { event_type: 'PRODUCT_UNIT', quantity: '2' },
    ]);
    await assert.rejects(
      enqueueUsage(db, { kind: 'sale_item', id: 'line-1', quantityMilli: 2500n }),
      /Conflicting/,
    );
    assert.equal((await db.query('SELECT * FROM commercial_usage_outbox')).rows.length, 2);
    await assert.rejects(
      db.query(
        "INSERT INTO commercial_usage_outbox(event_id,event_type,source_kind,source_id,quantity) VALUES ('00000000-0000-0000-0000-000000000001','GAMING_SESSION','gaming_session','s',2)",
      ),
    );
  } finally {
    await db.close();
  }
});

test('worker retries a failed send with the original event ID and acknowledges a duplicate', async () => {
  if (!process.env.PGLITE_MODULE) throw new Error('Set PGLITE_MODULE to PGlite dist/index.js');
  const { PGlite } = await import(process.env.PGLITE_MODULE);
  const { drainUsageOutbox } = await import('../../src/commercial/usage-outbox-worker.ts');
  const db = new PGlite();
  try {
    await db.exec(
      await readFile(
        new URL('../../../../database/migrations/0075_commercial_outbox.sql', import.meta.url),
        'utf8',
      ),
    );
    const id = await enqueueUsage(db, {
      kind: 'sale_item',
      id: 'worker-line-1',
      quantityMilli: 1500n,
    });
    const sent = [];
    const sender = {
      submitEvent: async (event) => {
        sent.push(event);
        if (sent.length === 1) throw new Error('simulated lost response');
        return { duplicate: true };
      },
    };
    assert.deepEqual(await drainUsageOutbox(db, sender), { delivered: 0, failed: 1 });
    assert.deepEqual(await drainUsageOutbox(db, sender), { delivered: 0, failed: 0 });
    const first = (
      await db.query('SELECT delivered_at, attempt_count FROM commercial_usage_outbox')
    ).rows[0];
    assert.equal(first.delivered_at, null);
    assert.equal(first.attempt_count, 1);
    await db.exec(
      "UPDATE commercial_usage_outbox SET next_attempt_at = now() - interval '1 second'",
    );
    assert.deepEqual(await drainUsageOutbox(db, sender), { delivered: 1, failed: 0 });
    assert.deepEqual(sent, [
      { eventId: id, eventType: 'PRODUCT_UNIT', quantity: 2 },
      { eventId: id, eventType: 'PRODUCT_UNIT', quantity: 2 },
    ]);
    assert.notEqual(
      (await db.query('SELECT delivered_at FROM commercial_usage_outbox')).rows[0].delivered_at,
      null,
    );
    assert.deepEqual(await drainUsageOutbox(db, sender), { delivered: 0, failed: 0 });
  } finally {
    await db.close();
  }
});

test('capture connects only completed product lines and new sessions atomically', async () => {
  if (!process.env.PGLITE_MODULE) throw new Error('Set PGLITE_MODULE to PGlite dist/index.js');
  const { PGlite } = await import(process.env.PGLITE_MODULE);
  const { captureCompletedSale, captureNewSession } =
    await import('../../src/commercial/capture-usage.ts');
  const db = new PGlite();
  try {
    await db.exec(
      await readFile(
        new URL('../../../../database/migrations/0075_commercial_outbox.sql', import.meta.url),
        'utf8',
      ),
    );
    await db.exec(
      'CREATE TABLE sales (id text PRIMARY KEY, status text); CREATE TABLE sale_items (id bigint PRIMARY KEY, sale_id text, product_id text, quantity_milli bigint, line_total_cents bigint)',
    );
    await db.exec(
      "INSERT INTO sales VALUES ('sale-1', 'draft'); INSERT INTO sale_items VALUES (1,'sale-1','product-a',500,0),(2,'sale-1','product-b',1500,200),(3,'sale-1',NULL,1000,100)",
    );
    await captureCompletedSale(db, 'sale-1', true);
    assert.equal((await db.query('SELECT * FROM commercial_usage_outbox')).rows.length, 0);
    await db.exec('BEGIN');
    await db.exec("UPDATE sales SET status='completed' WHERE id='sale-1'");
    await captureCompletedSale(db, 'sale-1', true);
    await captureNewSession(db, 'session-1', true);
    assert.equal((await db.query('SELECT * FROM commercial_usage_outbox')).rows.length, 3);
    await db.exec('ROLLBACK');
    assert.equal((await db.query('SELECT * FROM commercial_usage_outbox')).rows.length, 0);
    assert.equal(
      (await db.query("SELECT status FROM sales WHERE id='sale-1'")).rows[0].status,
      'draft',
    );
    await db.exec('BEGIN');
    await db.exec("UPDATE sales SET status='completed' WHERE id='sale-1'");
    await captureCompletedSale(db, 'sale-1', true);
    await captureCompletedSale(db, 'sale-1', true);
    await captureNewSession(db, 'session-1', true);
    await captureNewSession(db, 'session-1', true);
    await db.exec('COMMIT');
    assert.deepEqual(
      (
        await db.query(
          'SELECT source_kind, source_id, quantity::text FROM commercial_usage_outbox ORDER BY source_kind, source_id',
        )
      ).rows,
      [
        { source_kind: 'gaming_session', source_id: 'session-1', quantity: '1' },
        { source_kind: 'sale_item', source_id: '1', quantity: '1' },
        { source_kind: 'sale_item', source_id: '2', quantity: '2' },
      ],
    );
    await captureNewSession(db, 'session-disabled', false);
    assert.equal((await db.query('SELECT * FROM commercial_usage_outbox')).rows.length, 3);
  } finally {
    await db.close();
  }
});

test('outbox worker and HTTP mock retry a lost response using the same event id', async () => {
  if (!process.env.PGLITE_MODULE) throw new Error('Set PGLITE_MODULE to PGlite dist/index.js');
  const { PGlite } = await import(process.env.PGLITE_MODULE);
  const { drainUsageOutbox } = await import('../../src/commercial/usage-outbox-worker.ts');
  const { ManagementClient } = await import('../../src/commercial/management-client.ts');
  const { generateKeyPairSync } = await import('node:crypto');
  const { createServer } = await import('node:http');
  const key = generateKeyPairSync('ed25519').publicKey.export({ format: 'pem', type: 'spki' });
  const events = new Map();
  const seen = [];
  const server = createServer(async (req, res) => {
    let data = '';
    for await (const chunk of req) data += chunk;
    const body = JSON.parse(data);
    seen.push(body.eventId);
    if (!events.has(body.eventId)) {
      events.set(body.eventId, body);
      req.socket.destroy();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ duplicate: true, event: events.get(body.eventId) }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const db = new PGlite();
  try {
    await db.exec(
      await readFile(
        new URL('../../../../database/migrations/0075_commercial_outbox.sql', import.meta.url),
        'utf8',
      ),
    );
    const id = await enqueueUsage(db, { kind: 'gaming_session', id: 'session-network-test' });
    const client = new ManagementClient({
      url: `http://127.0.0.1:${server.address().port}`,
      licenseKey: 'test-license',
      installationToken: 'test-installation',
      trustedPublicKeyPem: key,
      allowInsecureLoopback: true,
    });
    assert.deepEqual(await drainUsageOutbox(db, client), { delivered: 0, failed: 1 });
    await db.exec("UPDATE commercial_usage_outbox SET next_attempt_at=now() - interval '1 second'");
    assert.deepEqual(await drainUsageOutbox(db, client), { delivered: 1, failed: 0 });
    assert.deepEqual(seen, [id, id]);
    assert.equal(events.size, 1);
  } finally {
    await db.close();
    await new Promise((resolve) => server.close(resolve));
  }
});
