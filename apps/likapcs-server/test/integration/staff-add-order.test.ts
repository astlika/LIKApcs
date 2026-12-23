/**
 * The desk adds products to a PC's bill (`POST /sessions/:id/orders`, 0.27.1).
 * Unbilled session (running, or ended but not yet collected): the lines join the session's receipt
 * and are paid with it. Billed session (prepaid, or collected): the products are paid at once as a
 * POS sale. Out-of-stock products are refused; the owner/manager can write an order off.
 * The clock is faked (Date only): 150 cents per hour, 30 minutes = 75 cents.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type {
  LoginResponse,
  PricingRuleSummary,
  ProductSummary,
  SessionMutationResponse,
  SessionSummary,
  StationOrder,
  StationSummary,
} from '@likapcs/shared';
import { authHeader, createTestContext, runSetup, type TestContext } from '../helpers.js';

const T0 = new Date(Math.floor(Date.now() / 60_000) * 60_000);

describe('the desk adds products to a PC bill', () => {
  let ctx: TestContext;
  let owner: LoginResponse;
  const H = () => authHeader(owner.token);

  const call = <T>(method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>) =>
    ctx.app.inject({ method, url: `/api/v1${url}`, headers: H(), payload }).then((r) => ({
      status: r.statusCode,
      body: r.json<T>(),
    }));
  const q = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    ctx.pool.query<T>(sql, params).then((r) => r.rows);

  const makeStation = async (number: number) =>
    (await call<StationSummary>('POST', '/stations', { number, name: `Arena ${number}` })).body;

  let cola: ProductSummary;
  let empty: ProductSummary;

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    ctx = await createTestContext();
    owner = await runSetup(ctx.app);
    expect((await call('POST', '/cash/shifts/open', { openingCents: 5000 })).status).toBe(201);
    expect(
      (
        await call<PricingRuleSummary>('POST', '/pricing/rules', {
          name: 'Standard',
          rateCentsPerHour: 150,
          billingIncrementMinutes: 1,
        })
      ).status,
    ).toBe(201);
    cola = (
      await call<ProductSummary>('POST', '/products', {
        name: 'Cola',
        sellingPriceCents: 200,
        trackStock: false,
      })
    ).body;
    // Tracked stock with nothing in it: it cannot be sold.
    empty = (
      await call<ProductSummary>('POST', '/products', {
        name: 'Chips (empty)',
        sellingPriceCents: 150,
        trackStock: true,
      })
    ).body;
  }, 30_000);

  afterAll(async () => {
    await ctx.close();
    vi.useRealTimers();
  });

  it('adds to a pay-later session; the lines join the receipt when it is collected', async () => {
    const station = await makeStation(1);
    const started = await call<SessionMutationResponse>('POST', '/sessions', {
      stationId: station.id,
      billingMode: 'endpay',
      minutes: 60,
    });
    const sid = started.body.session.id;

    const added = await call<StationOrder>('POST', `/sessions/${sid}/orders`, {
      items: [{ productId: cola.id, quantity: 2 }],
    });
    expect(added.status).toBe(201);
    expect(added.body).toMatchObject({
      status: 'accepted',
      settlement: 'on_bill',
      sessionId: sid,
      totalCents: 400,
    });

    const during = await call<SessionSummary>('GET', `/sessions/${sid}`);
    expect(during.body.openOrdersCents).toBe(400);
    expect(during.body.openOrdersCount).toBe(1);

    // 30 minutes later: time 75 + two colas 400 = 475, one cash receipt.
    vi.setSystemTime(new Date(T0.getTime() + 30 * 60_000));
    expect((await call('POST', `/sessions/${sid}/end`, {})).status).toBe(200);
    const collected = await call<SessionMutationResponse>('POST', `/sessions/${sid}/collect`, {
      payments: [{ method: 'cash', amountCents: 475 }],
    });
    expect(collected.status).toBe(200);

    const order = await call<StationOrder>('GET', `/orders/${added.body.id}`);
    expect(order.body.status).toBe('billed');
    const sale = await q<{ total_cents: string }>(
      'SELECT total_cents::text FROM sales WHERE id = $1',
      [order.body.saleId],
    );
    expect(Number(sale[0]!.total_cents)).toBe(475);
    const lines = await q<{ quantity_milli: string; line_total_cents: string }>(
      'SELECT quantity_milli::text, line_total_cents::text FROM sale_items WHERE sale_id = $1 AND product_id = $2',
      [order.body.saleId, cola.id],
    );
    expect(lines).toEqual([{ quantity_milli: '2000', line_total_cents: '400' }]);
  });

  it('on a prepaid session the products wait on the bill, or are sold at once with a payment', async () => {
    const station = await makeStation(2);
    const started = await call<SessionMutationResponse>('POST', '/sessions', {
      stationId: station.id,
      billingMode: 'prepaid',
      minutes: 60,
      payments: [{ method: 'card', amountCents: 150 }],
    });
    const sid = started.body.session.id;
    const salesBefore = Number(
      (await q<{ n: string }>('SELECT count(*)::text AS n FROM sales'))[0]!.n,
    );

    // 0.28.0: the paid time is not touched; the products go on the bill and are paid later.
    const onBill = await call<StationOrder>('POST', `/sessions/${sid}/orders`, {
      items: [{ productId: cola.id, quantity: 2 }],
    });
    expect(onBill.status).toBe(201);
    expect(onBill.body).toMatchObject({ status: 'accepted', totalCents: 400 });
    expect(Number((await q<{ n: string }>('SELECT count(*)::text AS n FROM sales'))[0]!.n)).toBe(
      salesBefore,
    );

    const paid = await call<StationOrder>('POST', `/sessions/${sid}/orders`, {
      items: [{ productId: cola.id, quantity: 2 }],
      payments: [{ method: 'card', amountCents: 400 }],
    });
    expect(paid.status).toBe(201);
    expect(paid.body).toMatchObject({ status: 'paid', totalCents: 400 });
    expect(paid.body.saleId).toBeTruthy();

    const salesAfter = Number(
      (await q<{ n: string }>('SELECT count(*)::text AS n FROM sales'))[0]!.n,
    );
    expect(salesAfter - salesBefore).toBe(1);
    const during = await call<SessionSummary>('GET', `/sessions/${sid}`);
    expect(during.body.openOrdersCents).toBe(400);
  });

  it('on a running (unbilled) session, paying now sells the lines at once and they stay on the PC', async () => {
    const station = await makeStation(5);
    const started = await call<SessionMutationResponse>('POST', '/sessions', {
      stationId: station.id,
      billingMode: 'endpay',
      minutes: 60,
    });
    const sid = started.body.session.id;

    const short = await call<{ error: { code: string } }>('POST', `/sessions/${sid}/orders`, {
      items: [{ productId: cola.id, quantity: 2 }],
      payments: [{ method: 'cash', amountCents: 100 }],
    });
    expect(short.status).toBe(400);

    const paid = await call<StationOrder>('POST', `/sessions/${sid}/orders`, {
      items: [{ productId: cola.id, quantity: 2 }],
      payments: [{ method: 'cash', amountCents: 400 }],
    });
    expect(paid.status).toBe(201);
    expect(paid.body).toMatchObject({ status: 'paid', totalCents: 400, sessionId: sid });
    expect(paid.body.saleId).toBeTruthy();

    const during = await call<SessionSummary>('GET', `/sessions/${sid}`);
    expect(during.body.openOrdersCents).toBe(0);
    // The session's own bill (time) is still open: it is not paid by this order.
    expect(during.body.billedAt).toBeNull();
  });

  it('refuses a product with no stock', async () => {
    const station = await makeStation(3);
    const started = await call<SessionMutationResponse>('POST', '/sessions', {
      stationId: station.id,
      billingMode: 'endpay',
      minutes: 60,
    });
    const res = await call<{ error: { code: string } }>(
      'POST',
      `/sessions/${started.body.session.id}/orders`,
      { items: [{ productId: empty.id, quantity: 1 }] },
    );
    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('out_of_stock');
  });

  it('the owner or manager can write off a bill item, and the bill goes back', async () => {
    const station = await makeStation(4);
    const started = await call<SessionMutationResponse>('POST', '/sessions', {
      stationId: station.id,
      billingMode: 'endpay',
      minutes: 60,
    });
    const sid = started.body.session.id;
    const added = await call<StationOrder>('POST', `/sessions/${sid}/orders`, {
      items: [{ productId: cola.id, quantity: 1 }],
    });
    expect(added.status).toBe(201);

    const voided = await call<StationOrder>('POST', `/orders/${added.body.id}/void`, {
      reason: 'Gabim i kasieres',
    });
    expect(voided.status).toBe(200);
    expect(voided.body.status).toBe('void');
    const after = await call<SessionSummary>('GET', `/sessions/${sid}`);
    expect(after.body.openOrdersCents).toBe(0);
  });
  it('uses frozen regular prices for a PC product when a session receipt creates debt', async () => {
    vi.setSystemTime(T0);
    const product = (
      await call<ProductSummary>('POST', '/products', {
        name: 'PC credit price',
        sellingPriceCents: 200,
        trackStock: false,
      })
    ).body;
    const customer = (await call<{ id: string }>('POST', '/customers', { name: 'Credit PC' })).body;
    const discount = await call<{ id: string }>('POST', '/discounts', {
      productId: product.id,
      priceCents: 125,
      startsAt: new Date(T0.getTime() - 60_000).toISOString(),
    });
    expect(discount.status).toBe(201);
    // Policy remains disabled at the public API until every checkout UI supports it.
    await ctx.pool.query('UPDATE product_discounts SET allow_on_credit = false WHERE id = $1', [
      discount.body.id,
    ]);
    const station = await makeStation(88);
    const started = await call<SessionMutationResponse>('POST', '/sessions', {
      stationId: station.id,
      billingMode: 'postpaid',
      customerId: customer.id,
    });
    expect(started.status).toBe(201);
    const sid = started.body.session.id;
    const order = await call<StationOrder>('POST', `/sessions/${sid}/orders`, {
      items: [{ productId: product.id, quantity: 1 }],
    });
    expect(order.body.totalCents).toBe(125);
    const quote = await call<{
      bills: {
        ordersCents: number;
        creditOrdersCents: number;
        items: { lineTotalCents: number; creditLineTotalCents: number }[];
      }[];
    }>('POST', '/sessions/pay/quote', { sessionIds: [sid], customerId: customer.id });
    expect(quote.status).toBe(200);
    expect(quote.body.bills[0]).toMatchObject({
      ordersCents: 125,
      creditOrdersCents: 200,
      items: [{ lineTotalCents: 125, creditLineTotalCents: 200 }],
    });
    const summary = await call<SessionSummary>('GET', `/sessions/${sid}`);
    expect(summary.body).toMatchObject({ openOrdersCents: 125, openOrdersCreditCents: 200 });

    const cashBefore = await q<{ expected: string }>(
      'SELECT COALESCE(sum(amount_cents), 0)::text AS expected FROM cash_movements WHERE shift_id = (SELECT id FROM cash_shifts WHERE closed_at IS NULL LIMIT 1)',
    );
    const short = await call('POST', '/sessions/pay', {
      sessionIds: [sid],
      customerId: customer.id,
      payments: [
        { method: 'cash', amountCents: 100 },
        { method: 'credit', amountCents: 25 },
      ],
    });
    expect(short.status).toBe(400);
    const paid = await call<{
      payment: { saleId: string; totalCents: number; creditCents: number };
      totalCents: number;
      bills: { ordersCents: number }[];
    }>('POST', '/sessions/pay', {
      sessionIds: [sid],
      customerId: customer.id,
      payments: [
        { method: 'cash', amountCents: 100 },
        { method: 'credit', amountCents: 100 },
      ],
    });
    expect(paid.status).toBe(200);
    expect(paid.body.payment).toMatchObject({ totalCents: 200, creditCents: 100 });
    expect(paid.body.bills[0]?.ordersCents).toBe(200);
    const lines = await q<{ unit_price_cents: string; line_total_cents: string }>(
      'SELECT unit_price_cents::text, line_total_cents::text FROM sale_items WHERE sale_id = $1 AND product_id = $2',
      [paid.body.payment.saleId, product.id],
    );
    expect(lines).toEqual([{ unit_price_cents: '200', line_total_cents: '200' }]);
    const debt = await q<{ amount: string }>(
      'SELECT amount_cents::text AS amount FROM customer_debts WHERE sale_id = $1',
      [paid.body.payment.saleId],
    );
    expect(debt).toEqual([{ amount: '100' }]);
    const chargedOrder = await call<StationOrder>('GET', `/orders/${order.body.id}`);
    expect(chargedOrder.body.totalCents).toBe(200);
    expect(chargedOrder.body.items[0]).toMatchObject({ unitPriceCents: 200, lineTotalCents: 200 });
    const stored = await q<{ quoted: string; paid: string }>(
      'SELECT unit_price_cents::text AS quoted, paid_unit_price_cents::text AS paid FROM station_order_items WHERE order_id = $1',
      [order.body.id],
    );
    expect(stored).toEqual([{ quoted: '125', paid: '200' }]);

    const cashAfter = await q<{ expected: string }>(
      'SELECT COALESCE(sum(amount_cents), 0)::text AS expected FROM cash_movements WHERE shift_id = (SELECT id FROM cash_shifts WHERE closed_at IS NULL LIMIT 1)',
    );
    expect(Number(cashAfter[0]!.expected) - Number(cashBefore[0]!.expected)).toBe(100);

    // The separate immediate-order checkout uses the same frozen terms, and cash keeps the promo.
    const next = await call<SessionMutationResponse>('POST', '/sessions', {
      stationId: station.id,
      billingMode: 'postpaid',
      customerId: customer.id,
    });
    expect(next.status).toBe(201);
    const immediate = await call<StationOrder>('POST', `/sessions/${next.body.session.id}/orders`, {
      items: [{ productId: product.id, quantity: 1 }],
      payments: [
        { method: 'cash', amountCents: 100 },
        { method: 'credit', amountCents: 100 },
      ],
    });
    expect(immediate.status).toBe(201);
    expect(immediate.body.totalCents).toBe(200);
    expect(immediate.body.items[0]).toMatchObject({ unitPriceCents: 200, lineTotalCents: 200 });
    const immediateSale = await q<{ total: string }>(
      'SELECT total_cents::text AS total FROM sales WHERE id = $1',
      [immediate.body.saleId],
    );
    expect(immediateSale).toEqual([{ total: '200' }]);
    const cashOrder = await call<StationOrder>('POST', `/sessions/${next.body.session.id}/orders`, {
      items: [{ productId: product.id, quantity: 1 }],
      payments: [{ method: 'cash', amountCents: 125 }],
    });
    expect(cashOrder.status).toBe(201);
    const cashSale = await q<{ total: string }>(
      'SELECT total_cents::text AS total FROM sales WHERE id = $1',
      [cashOrder.body.saleId],
    );
    expect(cashSale).toEqual([{ total: '125' }]);

    const station2 = await makeStation(89);
    const waiting = await call<SessionMutationResponse>('POST', '/sessions', {
      stationId: station2.id,
      billingMode: 'postpaid',
      customerId: customer.id,
    });
    const waitingId = waiting.body.session.id;
    const waitingOrder = await call<StationOrder>('POST', `/sessions/${waitingId}/orders`, {
      items: [{ productId: product.id, quantity: 1 }],
    });
    expect(waitingOrder.status).toBe(201);
    expect((await call('POST', `/sessions/${waitingId}/end`, { parkForDesk: true })).status).toBe(
      200,
    );
    const collected = await call<SessionMutationResponse>(
      'POST',
      `/sessions/${waitingId}/collect`,
      {
        payments: [
          { method: 'cash', amountCents: 100 },
          { method: 'credit', amountCents: 100 },
        ],
      },
    );
    expect(collected.status).toBe(200);
    expect(collected.body.payment).toMatchObject({ totalCents: 200, creditCents: 100 });
    const collectedOrder = await call<StationOrder>('GET', `/orders/${waitingOrder.body.id}`);
    expect(collectedOrder.body).toMatchObject({
      totalCents: 200,
      items: [{ lineTotalCents: 200 }],
    });

    // Bulk collection creates separate receipts; only the receipt with debt is repriced.
    for (let index = 0; index < 2; index++) {
      const batch = await call<SessionMutationResponse>('POST', '/sessions', {
        stationId: station2.id,
        billingMode: 'postpaid',
        customerId: customer.id,
      });
      const batchId = batch.body.session.id;
      expect(
        (
          await call('POST', `/sessions/${batchId}/orders`, {
            items: [{ productId: product.id, quantity: 1 }],
          })
        ).status,
      ).toBe(201);
      expect((await call('POST', `/sessions/${batchId}/end`, { parkForDesk: true })).status).toBe(
        200,
      );
    }
    const tooLittle = await call('POST', `/stations/${station2.id}/collect-all`, {
      payments: [
        { method: 'credit', amountCents: 50 },
        { method: 'cash', amountCents: 200 },
      ],
    });
    expect(tooLittle.status).toBe(400);
    const batchPaid = await call<{ totalCents: number; collected: { totalCents: number }[] }>(
      'POST',
      `/stations/${station2.id}/collect-all`,
      {
        payments: [
          { method: 'credit', amountCents: 50 },
          { method: 'cash', amountCents: 275 },
        ],
      },
    );
    expect(batchPaid.status).toBe(200);
    expect(batchPaid.body.totalCents).toBe(325);
    expect(batchPaid.body.collected.map((receipt) => receipt.totalCents).sort()).toEqual([
      125, 200,
    ]);
  });
});
