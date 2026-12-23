import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { LoginResponse, ProductSummary, SaleDetail } from '@likapcs/shared';
import { authHeader, createTestContext, runSetup, type TestContext } from '../helpers.js';

describe('product promotion credit policy', () => {
  let ctx: TestContext;
  let owner: LoginResponse;
  const call = async <T>(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) => {
    const res = await ctx.app.inject({
      method,
      url: `/api/v1${url}`,
      headers: authHeader(owner.token),
      payload: payload as Record<string, unknown> | undefined,
    });
    return { status: res.statusCode, body: res.body ? res.json<T>() : (null as T) };
  };
  beforeAll(async () => {
    ctx = await createTestContext();
    owner = await runSetup(ctx.app);
    await call('POST', '/cash/shifts/open', { openingCents: 0 });
  });
  afterAll(async () => ctx.close());
  it('persists terms and prices cash, credit and mixed sales separately', async () => {
    const product = (
      await call<ProductSummary>('POST', '/products', {
        name: 'Credit promotion',
        sellingPriceCents: 200,
        purchaseCostCents: 80,
        initialStockMilli: 10000,
      })
    ).body;
    const customer = (await call<{ id: string }>('POST', '/customers', { name: 'Credit customer' }))
      .body;
    const data = {
      productId: product.id,
      priceCents: 125,
      startsAt: new Date(Date.now() - 60_000).toISOString(),
      endsAt: null,
      allowOnCredit: false,
    };
    // The incomplete feature is unavailable through the public API, even to older/custom clients.
    expect((await call('POST', '/discounts', data)).status).toBe(400);
    const discount = await call<{ id: string }>('POST', '/discounts', {
      ...data,
      allowOnCredit: true,
    });
    expect(discount.status).toBe(201);
    expect((await call('PATCH', `/discounts/${discount.body.id}`, data)).status).toBe(400);
    // Seed the unfinished policy directly only to test the in-progress POS pricing logic.
    await ctx.pool.query('UPDATE product_discounts SET allow_on_credit = false WHERE id = $1', [
      discount.body.id,
    ]);
    expect((await call<ProductSummary>('GET', `/products/${product.id}`)).body).toMatchObject({
      promoPriceCents: 125,
      promoAllowOnCredit: false,
    });
    // Older editors omit the new field: an existing restriction must not be reset.
    const { allowOnCredit: _, ...legacy } = data;
    expect((await call('PATCH', `/discounts/${discount.body.id}`, legacy)).status).toBe(200);
    expect(
      (
        await call<{ items: { allowOnCredit: boolean }[] }>(
          'GET',
          `/discounts?productId=${product.id}`,
        )
      ).body.items[0]?.allowOnCredit,
    ).toBe(false);
    const sale = (payments: object[]) =>
      call<SaleDetail>('POST', '/sales', {
        items: [{ productId: product.id, quantityMilli: 1000 }],
        customerId: customer.id,
        payments,
      });
    const cash = await sale([{ method: 'cash', amountCents: 125 }]);
    expect(cash.status).toBe(201);
    expect(cash.body.totalCents).toBe(125);
    const credit = await sale([{ method: 'credit', amountCents: 200 }]);
    expect(credit.status).toBe(201);
    expect(credit.body.totalCents).toBe(200);
    const mixed = await sale([
      { method: 'cash', amountCents: 100 },
      { method: 'credit', amountCents: 100 },
    ]);
    expect(mixed.status).toBe(201);
    expect(mixed.body.totalCents).toBe(200);
    expect(
      (
        await sale([
          { method: 'cash', amountCents: 100 },
          { method: 'credit', amountCents: 25 },
        ])
      ).status,
    ).toBe(400);
    expect(
      (await call('PATCH', `/discounts/${discount.body.id}`, { ...data, allowOnCredit: true }))
        .status,
    ).toBe(200);
    const allowed = await sale([{ method: 'credit', amountCents: 125 }]);
    expect(allowed.status).toBe(201);
    expect(allowed.body.totalCents).toBe(125);
  });
});
