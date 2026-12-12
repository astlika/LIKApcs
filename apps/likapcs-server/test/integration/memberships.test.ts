/**
 * 0.42.0 — memberships and customer cards.
 *
 * The owner defines levels (Standard, VIP …): what one costs, how long it lasts and what it gives —
 * a price of its own for an hour at a PC, a percentage off products at the till, one free internet
 * code a day. A level is sold at the till as a line of a sale, or set by hand in the customer
 * form. Every customer has a card number (the barcode) that finds him.
 *
 * The tests hold the rules about money: who gets which price, when, and that nobody gets it twice.
 * The Node clock is faked for the PC prices; "today" of a membership is the database's own day.
 */
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  addDays,
  isCustomerCardNumber,
  membershipEndDate,
  type BackupSummary,
  type CashStatusResponse,
  type CustomerMembershipEntry,
  type CustomerSummary,
  type InternetAccessLoadResult,
  type LoginResponse,
  type MembershipTypeSummary,
  type Paginated,
  type PaySessionsQuote,
  type PaySessionsResponse,
  type ProductSummary,
  type SaleDetail,
  type SessionMutationResponse,
  type SessionQuoteResponse,
  type SessionSummary,
  type StationSummary,
} from '@likapcs/shared';
import {
  OWNER,
  authHeader,
  createTestContext,
  login,
  runSetup,
  type TestContext,
} from '../helpers.js';

interface ErrorBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
}

const T0 = new Date(Math.floor(Date.now() / 60_000) * 60_000);

describe('memberships and customer cards', () => {
  let ctx: TestContext;
  let backupDir: string;
  let owner: LoginResponse;
  let cashier: LoginResponse;
  let today: string;
  let cola: ProductSummary;
  let wifi: ProductSummary;
  let pcs: StationSummary[];
  let standard: MembershipTypeSummary;
  let vip: MembershipTypeSummary;
  let arben: CustomerSummary;
  let besa: CustomerSummary;
  let plain: CustomerSummary;

  const call = <T>(
    token: string,
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    payload?: Record<string, unknown>,
  ) =>
    ctx.app
      .inject({ method, url: `/api/v1${url}`, headers: authHeader(token), payload })
      .then((r) => ({
        status: r.statusCode,
        body: (r.statusCode === 204 ? null : r.json()) as T & ErrorBody,
      }));
  const api = <T>(
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
    url: string,
    payload?: Record<string, unknown>,
  ) => call<T>(owner.token, method, url, payload);
  const customer = async (id: string) =>
    (await api<CustomerSummary>('GET', `/customers/${id}`)).body;
  const history = async (id: string) =>
    (await api<{ items: CustomerMembershipEntry[] }>('GET', `/customers/${id}/memberships`)).body
      .items;
  const drawer = async () =>
    (await api<CashStatusResponse>('GET', '/cash/status')).body.current!.totals.expectedCashCents;
  const sell = (
    items: Record<string, unknown>[],
    amountCents: number,
    extra: Record<string, unknown> = {},
    token = cashier.token,
  ) =>
    call<SaleDetail>(token, 'POST', '/sales', {
      items,
      payments: amountCents > 0 ? [{ method: 'cash', amountCents }] : [],
      accessCodes: true,
      ...extra,
    });
  const newCustomer = async (name: string, extra: Record<string, unknown> = {}) =>
    (await api<CustomerSummary>('POST', '/customers', { name, ...extra })).body;
  const at = (date: Date) => vi.setSystemTime(date);
  const plusMinutes = (minutes: number) => new Date(T0.getTime() + minutes * 60_000);
  /** A PC nothing runs on (each test ends what it started). */
  const session = async (id: string) => (await api<SessionSummary>('GET', `/sessions/${id}`)).body;
  const start = (body: Record<string, unknown>) =>
    api<SessionMutationResponse>('POST', '/sessions', body);
  const receiptDay = (day: string) => day.split('-').reverse().join('.');

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    at(T0);
    backupDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'likapcs-memberships-'));
    ctx = await createTestContext({ backupDir });
    owner = await runSetup(ctx.app);
    expect(
      (
        await api('POST', '/users', {
          username: 'kasa',
          fullName: 'Kasa Cashier',
          password: 'Cashier123',
          roles: ['cashier'],
          mustChangePassword: false,
        })
      ).status,
    ).toBe(201);
    cashier = await login(ctx.app, 'kasa', 'Cashier123');
    expect((await api('POST', '/cash/shifts/open', { openingCents: 5000 })).status).toBe(201);
    today = (await ctx.pool.query<{ d: string }>(`SELECT to_char(shop_today(), 'YYYY-MM-DD') AS d`))
      .rows[0]!.d;
    cola = (
      await api<ProductSummary>('POST', '/products', {
        name: 'Cola',
        sellingPriceCents: 150,
        initialStockMilli: 500_000,
      })
    ).body;
    const loaded = await api<InternetAccessLoadResult>('POST', '/internet-access/load', {
      package: { name: 'WiFi 2h', sellingPriceCents: 100 },
      codes: Array.from({ length: 12 }, (_, i) => `W2-${String(i + 1).padStart(3, '0')}`),
    });
    expect(loaded.status).toBe(201);
    wifi = loaded.body.package.product;
    pcs = [];
    for (const number of [1, 2, 3]) {
      pcs.push(
        (await api<StationSummary>('POST', '/stations', { number, name: `PC ${number}` })).body,
      );
    }
    // 1.00 an hour everywhere, by the minute; PC 3 has a cheaper price of its own (0.60).
    expect(
      (await api('POST', '/pricing/rules', { name: 'Normal', rateCentsPerHour: 100 })).status,
    ).toBe(201);
    expect(
      (
        await api('POST', '/pricing/rules', {
          name: 'Cheap corner',
          rateCentsPerHour: 60,
          stationId: pcs[2]!.id,
        })
      ).status,
    ).toBe(201);
    arben = await newCustomer('Arben Gashi');
    besa = await newCustomer('Besa Krasniqi');
    plain = await newCustomer('Pa Kartelë');
  }, 60_000);

  afterEach(() => at(T0));
  afterAll(async () => {
    await ctx.close();
    vi.useRealTimers();
    await fsp.rm(backupDir, { recursive: true, force: true });
  });

  // ─── Levels ──────────────────────────────────────────────────────────────────

  it('the owner defines the levels; the till sees them, only a manager changes them', async () => {
    const created = await api<MembershipTypeSummary>('POST', '/membership-types', {
      name: 'Standard',
      color: '#22C55E',
      priceCents: 1000,
      durationCount: 28,
      durationUnit: 'day',
      pcRateCentsPerHour: 70,
      productDiscountBp: 500,
    });
    expect(created.status).toBe(201);
    standard = created.body;
    expect(standard).toMatchObject({
      name: 'Standard',
      color: '#22c55e',
      priceCents: 1000,
      durationCount: 28,
      durationUnit: 'day',
      pcRateCentsPerHour: 70,
      productDiscountBp: 500,
      wifiProductId: null,
      wifiProductName: null,
      isActive: true,
      activeMembers: 0,
    });

    // The free package must be an internet access package.
    const notWifi = await api('POST', '/membership-types', {
      name: 'Wrong',
      wifiProductId: cola.id,
    });
    expect(notWifi.status).toBe(400);
    expect(notWifi.body.error.details).toMatchObject({ code: 'MEMBER_WIFI_NOT_INTERNET' });

    vip = (
      await api<MembershipTypeSummary>('POST', '/membership-types', {
        name: 'VIP',
        priceCents: 2500,
        durationCount: 1,
        durationUnit: 'month',
        pcRateCentsPerHour: 50,
        productDiscountBp: 1000,
        wifiProductId: wifi.id,
        sortOrder: 1,
      })
    ).body;
    expect(vip).toMatchObject({ wifiProductId: wifi.id, wifiProductName: 'WiFi 2h' });

    // Two levels with one name could not be told apart.
    const twin = await api('POST', '/membership-types', { name: ' standard ' });
    expect(twin.status).toBe(409);
    expect(twin.body.error.details).toMatchObject({ code: 'MEMBERSHIP_NAME_TAKEN' });
    // Ten years at most, whatever the unit.
    expect(
      (
        await api('POST', '/membership-types', {
          name: 'Forever',
          durationCount: 11,
          durationUnit: 'year',
        })
      ).status,
    ).toBe(400);
    expect((await api('PATCH', `/membership-types/${vip.id}`, { durationCount: 121 })).status).toBe(
      400,
    );

    const list = await call<{ items: MembershipTypeSummary[] }>(
      cashier.token,
      'GET',
      '/membership-types',
    );
    expect(list.status).toBe(200);
    expect(list.body.items.map((t) => t.name)).toEqual(['Standard', 'VIP']);
    expect((await call(cashier.token, 'POST', '/membership-types', { name: 'Mine' })).status).toBe(
      403,
    );
    expect(
      (await call(cashier.token, 'PATCH', `/membership-types/${vip.id}`, { priceCents: 1 })).status,
    ).toBe(403);
    expect((await call(cashier.token, 'DELETE', `/membership-types/${vip.id}`)).status).toBe(403);

    // A level nobody ever held can be deleted.
    const spare = await api<MembershipTypeSummary>('POST', '/membership-types', { name: 'Spare' });
    expect((await api('DELETE', `/membership-types/${spare.body.id}`)).status).toBe(204);
    expect((await api('GET', '/membership-types')).body).toMatchObject({
      items: [{ name: 'Standard' }, { name: 'VIP' }],
    });
  });

  // ─── The card ────────────────────────────────────────────────────────────────

  it('every customer has a card number that finds him; a lost card gets a new one', async () => {
    for (const c of [arben, besa, plain]) expect(isCustomerCardNumber(c.cardNumber)).toBe(true);
    expect(new Set([arben, besa, plain].map((c) => c.cardNumber)).size).toBe(3);
    expect(arben).toMatchObject({ member: null, membershipExpired: false, membershipTypeId: null });

    const byCard = await call<CustomerSummary>(
      cashier.token,
      'GET',
      `/customers/card/${arben.cardNumber}`,
    );
    expect(byCard.status).toBe(200);
    expect(byCard.body.id).toBe(arben.id);
    // The customer code works too (typed by hand, or an older card).
    expect(
      (await api<CustomerSummary>('GET', `/customers/card/${besa.code.toLowerCase()}`)).body.id,
    ).toBe(besa.id);
    expect((await api('GET', '/customers/card/2000000006')).status).toBe(404);
    // The list finds a customer by the number typed with spaces, as it is printed.
    const typed = `${arben.cardNumber.slice(0, 2)} ${arben.cardNumber.slice(2, 6)} ${arben.cardNumber.slice(6)}`;
    const found = await api<Paginated<CustomerSummary>>(
      'GET',
      `/customers?q=${encodeURIComponent(typed)}`,
    );
    expect(found.body.items.map((c) => c.id)).toEqual([arben.id]);

    const lost = await newCustomer('Humbi Kartelën');
    const renewed = await api<CustomerSummary>('POST', `/customers/${lost.id}/card`);
    expect(renewed.status).toBe(200);
    expect(renewed.body.cardNumber).not.toBe(lost.cardNumber);
    expect(isCustomerCardNumber(renewed.body.cardNumber)).toBe(true);
    expect((await api('GET', `/customers/card/${lost.cardNumber}`)).status).toBe(404);
    expect(
      (await api<CustomerSummary>('GET', `/customers/card/${renewed.body.cardNumber}`)).body.id,
    ).toBe(lost.id);
    // Whoever registers customers hands out a new card too.
    const again = await call<CustomerSummary>(cashier.token, 'POST', `/customers/${lost.id}/card`);
    expect(again.status).toBe(200);
    expect(again.body.cardNumber).not.toBe(renewed.body.cardNumber);
    // An archived customer's card finds nobody.
    await api('PATCH', `/customers/${lost.id}`, { status: 'archived' });
    expect((await api('GET', `/customers/card/${again.body.cardNumber}`)).status).toBe(404);
  });

  // ─── Sold at the till ────────────────────────────────────────────────────────

  it('a membership is sold to a customer: paid once, valid to the last day of its time', async () => {
    const before = await drawer();
    const nobody = await sell([{ membershipTypeId: standard.id }], 1000);
    expect(nobody.status).toBe(409);
    expect(nobody.body.error.details).toMatchObject({ code: 'MEMBERSHIP_NEEDS_CUSTOMER' });
    expect(await drawer()).toBe(before);

    const sale = await sell([{ membershipTypeId: standard.id }], 2000, { customerId: arben.id });
    expect(sale.status).toBe(201);
    const until = addDays(today, 27); // 28 days, the first and the last one counted
    expect(sale.body).toMatchObject({ totalCents: 1000, changeCents: 1000, customerId: arben.id });
    expect(sale.body.items).toHaveLength(1);
    expect(sale.body.items[0]).toMatchObject({
      description: `Membership Standard → ${receiptDay(until)}`,
      productId: null,
      quantityMilli: 1000,
      unitPriceCents: 1000,
      lineTotalCents: 1000,
    });
    expect(await drawer()).toBe(before + 1000);

    arben = await customer(arben.id);
    expect(arben).toMatchObject({
      membership: 'Standard',
      membershipUntil: until,
      membershipSince: today,
      membershipTypeId: standard.id,
      membershipExpired: false,
      member: {
        typeId: standard.id,
        name: 'Standard',
        color: '#22c55e',
        until,
        daysLeft: 28,
        pcRateCentsPerHour: 70,
        productDiscountBp: 500,
        wifiProductId: null,
        wifiUsedToday: null,
      },
    });
    expect(await history(arben.id)).toMatchObject([
      {
        typeName: 'Standard',
        startsOn: today,
        endsOn: until,
        priceCents: 1000,
        source: 'sale',
        saleId: sale.body.id,
        receiptNo: sale.body.receiptNo,
        cancelledAt: null,
      },
    ]);
    expect(
      (await api<{ items: MembershipTypeSummary[] }>('GET', '/membership-types')).body.items[0],
    ).toMatchObject({ name: 'Standard', activeMembers: 1 });
    // A level somebody holds is not deleted: it is taken off sale.
    const del = await api('DELETE', `/membership-types/${standard.id}`);
    expect(del.status).toBe(409);
    expect(del.body.error.details).toMatchObject({ code: 'MEMBERSHIP_TYPE_IN_USE' });
  });

  it('the same level again is added to its end; another level starts today; a refund takes it back', async () => {
    const first = arben.membershipUntil!;
    const again = await sell([{ membershipTypeId: standard.id }], 1000, { customerId: arben.id });
    expect(again.status).toBe(201);
    const extended = addDays(first, 28);
    expect(again.body.items[0]!.description).toBe(`Membership Standard → ${receiptDay(extended)}`);
    arben = await customer(arben.id);
    expect(arben).toMatchObject({ membershipUntil: extended, membershipSince: today });
    expect(arben.member).toMatchObject({ name: 'Standard', daysLeft: 56 });

    // An upgrade: VIP from today for a month; what was left of Standard is not carried over.
    const upgrade = await sell([{ membershipTypeId: vip.id }], 2500, { customerId: arben.id });
    expect(upgrade.status).toBe(201);
    const vipUntil = membershipEndDate(today, 1, 'month');
    arben = await customer(arben.id);
    expect(arben).toMatchObject({
      membership: 'VIP',
      membershipUntil: vipUntil,
      membershipSince: today,
    });
    expect(arben.member).toMatchObject({
      name: 'VIP',
      pcRateCentsPerHour: 50,
      productDiscountBp: 1000,
    });
    expect((await history(arben.id)).map((h) => [h.typeName, h.endsOn])).toEqual([
      ['VIP', vipUntil],
      ['Standard', extended],
      ['Standard', first],
    ]);

    // The upgrade is refunded: the customer is back where he was, the money back out.
    const before = await drawer();
    const refund = await api<SaleDetail>('POST', `/sales/${upgrade.body.id}/refund`, {
      items: [{ saleItemId: upgrade.body.items[0]!.id, quantityMilli: 1000 }],
      reason: 'bought by mistake',
    });
    expect(refund.status).toBe(200);
    expect(refund.body.status).toBe('refunded');
    expect(await drawer()).toBe(before - 2500);
    arben = await customer(arben.id);
    expect(arben).toMatchObject({
      membership: 'Standard',
      membershipTypeId: standard.id,
      membershipUntil: extended,
      membershipSince: today,
    });
    const rows = await history(arben.id);
    expect(rows[0]!.cancelledAt).not.toBeNull();
    expect(rows.slice(1).every((h) => h.cancelledAt === null)).toBe(true);
  });

  it('refuses what cannot be a membership sale, and writes nothing', async () => {
    const before = {
      drawer: await drawer(),
      until: arben.membershipUntil,
      rows: (await history(arben.id)).length,
    };
    const two = await sell(
      [{ membershipTypeId: standard.id }, { membershipTypeId: vip.id }],
      3500,
      {
        customerId: arben.id,
      },
    );
    expect(two.status).toBe(400);
    expect(two.body.error.details).toMatchObject({ code: 'MEMBERSHIP_ONE_PER_SALE' });

    const parked = await call(cashier.token, 'POST', '/sales/suspend', {
      items: [{ membershipTypeId: standard.id }],
      customerId: arben.id,
    });
    expect(parked.status).toBe(409);
    expect(parked.body.error.details).toMatchObject({ code: 'MEMBERSHIP_NOT_PARKABLE' });

    const staff = await sell([{ membershipTypeId: standard.id }], 0, {
      customerId: arben.id,
      staff: true,
    });
    expect(staff.status).toBe(400);

    // Taken off sale: not sold any more, but whoever holds it keeps it.
    expect(
      (await api('PATCH', `/membership-types/${standard.id}`, { isActive: false })).status,
    ).toBe(200);
    const off = await sell([{ membershipTypeId: standard.id }], 1000, { customerId: besa.id });
    expect(off.status).toBe(409);
    expect(off.body.error.details).toMatchObject({ code: 'MEMBERSHIP_TYPE_INACTIVE' });
    expect((await customer(arben.id)).member).toMatchObject({ name: 'Standard' });
    expect(
      (
        await call<{ items: MembershipTypeSummary[] }>(
          cashier.token,
          'GET',
          '/membership-types?active=true',
        )
      ).body.items.map((t) => t.name),
    ).toEqual(['VIP']);
    expect(
      (await api('PATCH', `/membership-types/${standard.id}`, { isActive: true })).status,
    ).toBe(200);

    // Underpaid: no sale, no membership.
    const short = await sell([{ membershipTypeId: vip.id }], 2499, { customerId: besa.id });
    expect(short.status).toBe(400);
    expect((await customer(besa.id)).member).toBeNull();

    expect(await drawer()).toBe(before.drawer);
    expect((await customer(arben.id)).membershipUntil).toBe(before.until);
    expect(await history(arben.id)).toHaveLength(before.rows);
  });

  // ─── Set by hand ─────────────────────────────────────────────────────────────

  it('a level set in the customer form: from today, for its own time or to the date given', async () => {
    // No date: the level's own duration.
    const set = await api<CustomerSummary>('PATCH', `/customers/${besa.id}`, {
      membershipTypeId: vip.id,
    });
    expect(set.status).toBe(200);
    const month = membershipEndDate(today, 1, 'month');
    expect(set.body).toMatchObject({
      membership: 'VIP',
      membershipUntil: month,
      membershipSince: today,
    });
    expect(set.body.member).toMatchObject({
      name: 'VIP',
      wifiProductId: wifi.id,
      wifiUsedToday: false,
    });
    // The same level with another date: that date. The same again: nothing new in the history.
    const longer = addDays(today, 90);
    const moved = await api<CustomerSummary>('PATCH', `/customers/${besa.id}`, {
      membershipTypeId: vip.id,
      membershipUntil: longer,
    });
    expect(moved.body.membershipUntil).toBe(longer);
    await api('PATCH', `/customers/${besa.id}`, {
      membershipTypeId: vip.id,
      membershipUntil: longer,
    });
    await api('PATCH', `/customers/${besa.id}`, { phone: '044 111 222' });
    expect(
      (await history(besa.id)).map((h) => [h.typeName, h.source, h.endsOn, h.priceCents]),
    ).toEqual([
      ['VIP', 'manual', longer, 0],
      ['VIP', 'manual', month, 0],
    ]);
    // No end at all.
    const forever = await api<CustomerSummary>('PATCH', `/customers/${besa.id}`, {
      membershipTypeId: vip.id,
      membershipUntil: null,
    });
    expect(forever.body.member).toMatchObject({ until: null, daysLeft: null });
    // …and then there is nothing to sell him of the same level.
    const more = await sell([{ membershipTypeId: vip.id }], 2500, { customerId: besa.id });
    expect(more.status).toBe(409);
    expect(more.body.error.details).toMatchObject({ code: 'MEMBERSHIP_NO_END' });
    besa = (
      await api<CustomerSummary>('PATCH', `/customers/${besa.id}`, {
        membershipTypeId: vip.id,
        membershipUntil: longer,
      })
    ).body;

    // A program that does not know the levels retypes the label: the level's name stays.
    const retyped = await api<CustomerSummary>('PATCH', `/customers/${besa.id}`, {
      membership: 'Gold',
    });
    expect(retyped.body).toMatchObject({ membership: 'VIP', membershipTypeId: vip.id });

    // A new customer with a level; taken away again, nothing of it is left.
    const fresh = await newCustomer('I Ri', { membershipTypeId: standard.id });
    expect(fresh).toMatchObject({ membership: 'Standard', membershipUntil: addDays(today, 27) });
    const none = await api<CustomerSummary>('PATCH', `/customers/${fresh.id}`, {
      membershipTypeId: null,
    });
    expect(none.body).toMatchObject({
      membership: null,
      membershipUntil: null,
      membershipTypeId: null,
      membershipSince: null,
      member: null,
      membershipExpired: false,
    });
    // The old free-text label still works for a customer without a level.
    const label = await api<CustomerSummary>('PATCH', `/customers/${fresh.id}`, {
      membership: 'Mik i shtëpisë',
      membershipUntil: longer,
    });
    expect(label.body).toMatchObject({
      membership: 'Mik i shtëpisë',
      membershipUntil: longer,
      member: null,
    });
  });

  it('a cashier sells a level but never gives one by hand', async () => {
    const refused = (res: { status: number; body: unknown }) => {
      expect(res.status).toBe(403);
      expect((res.body as ErrorBody).error.details).toMatchObject({
        code: 'MEMBERSHIP_BY_HAND',
      });
    };
    // Give, change, prolong, take away: all refused, and nothing is written.
    refused(
      await call(cashier.token, 'POST', '/customers', {
        name: 'Falas',
        membershipTypeId: vip.id,
      }),
    );
    refused(
      await call(cashier.token, 'PATCH', `/customers/${plain.id}`, {
        membershipTypeId: vip.id,
      }),
    );
    refused(
      await call(cashier.token, 'PATCH', `/customers/${besa.id}`, {
        membershipTypeId: standard.id,
      }),
    );
    refused(
      await call(cashier.token, 'PATCH', `/customers/${besa.id}`, {
        membershipUntil: addDays(today, 900),
      }),
    );
    refused(
      await call(cashier.token, 'PATCH', `/customers/${besa.id}`, { membershipTypeId: null }),
    );
    expect((await customer(plain.id)).member).toBeNull();
    expect(await customer(besa.id)).toMatchObject({
      membershipTypeId: vip.id,
      membershipUntil: besa.membershipUntil,
    });
    const rowsBefore = (await history(besa.id)).length;

    // The form sends back what it was given: saving a phone number is not a change of level.
    const phone = await call<CustomerSummary>(cashier.token, 'PATCH', `/customers/${besa.id}`, {
      phone: '044 333 444',
      membership: besa.membership,
      membershipTypeId: vip.id,
      membershipUntil: besa.membershipUntil,
    });
    expect(phone.status).toBe(200);
    expect(phone.body).toMatchObject({ phone: '044 333 444', membershipTypeId: vip.id });
    expect((await history(besa.id)).length).toBe(rowsBefore);
    // A customer without a level: the free label and its date stay the cashier's to type.
    const walkIn = await call<CustomerSummary>(cashier.token, 'POST', '/customers', {
      name: 'Pa Nivel',
      membership: 'Student',
      membershipUntil: addDays(today, 30),
    });
    expect(walkIn.status).toBe(201);
    expect(walkIn.body).toMatchObject({ membership: 'Student', member: null });
    const relabel = await call<CustomerSummary>(
      cashier.token,
      'PATCH',
      `/customers/${walkIn.body.id}`,
      { membershipTypeId: null, membership: 'Mik', membershipUntil: addDays(today, 60) },
    );
    expect(relabel.status).toBe(200);
    expect(relabel.body).toMatchObject({ membership: 'Mik', membershipUntil: addDays(today, 60) });
  });

  it('a membership that ran out gives nothing, and says so', async () => {
    const old = await newCustomer('Skaduar');
    const yesterday = addDays(today, -1);
    const set = await api<CustomerSummary>('PATCH', `/customers/${old.id}`, {
      membershipTypeId: vip.id,
      membershipUntil: yesterday,
    });
    expect(set.body).toMatchObject({
      membership: 'VIP',
      membershipUntil: yesterday,
      membershipTypeId: vip.id,
      member: null,
      membershipExpired: true,
    });
    const sale = await sell([{ productId: cola.id, quantityMilli: 2000 }], 300, {
      customerId: old.id,
    });
    expect(sale.body.totalCents).toBe(300);
    const quote = await api<SessionQuoteResponse>('POST', '/sessions/quote', {
      stationId: pcs[0]!.id,
      billingMode: 'prepaid',
      minutes: 60,
      customerId: old.id,
    });
    expect(quote.body).toMatchObject({ priceCents: 100, member: null });
    const free = await api('POST', `/customers/${old.id}/membership/wifi`);
    expect(free.status).toBe(409);
    expect(free.body.error.details).toMatchObject({ code: 'MEMBER_WIFI_NOT_MEMBER' });
    // The last day itself still counts.
    const lastDay = await api<CustomerSummary>('PATCH', `/customers/${old.id}`, {
      membershipTypeId: vip.id,
      membershipUntil: today,
    });
    expect(lastDay.body.member).toMatchObject({ name: 'VIP', daysLeft: 1 });
    // Bought again after it ran out: from today, not from the old end.
    await api('PATCH', `/customers/${old.id}`, {
      membershipTypeId: vip.id,
      membershipUntil: yesterday,
    });
    const renewed = await sell([{ membershipTypeId: vip.id }], 2500, { customerId: old.id });
    expect(renewed.status).toBe(201);
    expect((await customer(old.id)).membershipUntil).toBe(membershipEndDate(today, 1, 'month'));
  });

  // ─── Products at the till ────────────────────────────────────────────────────

  it("takes the level's percentage off the products at the till, line by line", async () => {
    // Arben holds Standard: 5 % off products.
    const sale = await sell(
      [
        { productId: cola.id, quantityMilli: 2000 }, // 3.00 → 0.15 off
        { description: 'Printim', unitPriceCents: 200, quantityMilli: 1000 }, // not a product
      ],
      485,
      { customerId: arben.id },
    );
    expect(sale.status).toBe(201);
    expect(sale.body).toMatchObject({ subtotalCents: 485, discountCents: 0, totalCents: 485 });
    expect(sale.body.items.map((i) => [i.discountCents, i.lineTotalCents])).toEqual([
      [15, 285],
      [0, 200],
    ]);
    // Nobody else gets it; nor does a member whose sale has no customer on it.
    expect(
      (await sell([{ productId: cola.id, quantityMilli: 2000 }], 300, { customerId: plain.id }))
        .body.totalCents,
    ).toBe(300);
    expect((await sell([{ productId: cola.id, quantityMilli: 2000 }], 300)).body.totalCents).toBe(
      300,
    );

    // What the cashier types wins: on that line, or — typed on the sale — everywhere.
    const typedLine = await call<SaleDetail>(owner.token, 'POST', '/sales', {
      items: [
        { productId: cola.id, quantityMilli: 2000, discountCents: 100 },
        { productId: cola.id, quantityMilli: 1000 },
      ],
      customerId: arben.id,
      payments: [{ method: 'cash', amountCents: 342 }],
    });
    expect(typedLine.status).toBe(201);
    expect(typedLine.body.items.map((i) => [i.discountCents, i.lineTotalCents])).toEqual([
      [100, 200],
      [8, 142], // 5 % of 1.50, rounded to the cent
    ]);
    const typedSale = await call<SaleDetail>(owner.token, 'POST', '/sales', {
      items: [{ productId: cola.id, quantityMilli: 2000 }],
      customerId: arben.id,
      discountCents: 50,
      payments: [{ method: 'cash', amountCents: 250 }],
    });
    expect(typedSale.body).toMatchObject({ discountCents: 50, totalCents: 250 });
    expect(typedSale.body.items[0]).toMatchObject({ discountCents: 0, lineTotalCents: 300 });

    // The membership bought on the same sale counts from the next one (and is never discounted).
    const mixed = await sell(
      [{ membershipTypeId: vip.id }, { productId: cola.id, quantityMilli: 1000 }],
      2650,
      { customerId: plain.id },
    );
    expect(mixed.status).toBe(201);
    expect(mixed.body.items.map((i) => i.lineTotalCents)).toEqual([2500, 150]);
    const next = await sell([{ productId: cola.id, quantityMilli: 1000 }], 135, {
      customerId: plain.id,
    });
    expect(next.body.totalCents).toBe(135); // VIP: 10 %
    await api('POST', `/sales/${mixed.body.id}/refund`, {
      items: [{ saleItemId: mixed.body.items[0]!.id, quantityMilli: 1000 }],
      reason: 'test',
    });
    expect((await customer(plain.id)).member).toBeNull();
  });

  it("the customer's own discount and the level's are never added up", async () => {
    // 20 % of his own, and Standard (5 % on products): the level's rule decides.
    const both = await newCustomer('Dy Zbritje', {
      discountBp: 2000,
      membershipTypeId: standard.id,
    });
    const withLevel = await sell([{ productId: cola.id, quantityMilli: 2000 }], 285, {
      customerId: both.id,
    });
    expect(withLevel.body).toMatchObject({ discountCents: 0, totalCents: 285 });
    // A level that gives no product discount leaves the customer's own in place.
    const timeOnly = (
      await api<MembershipTypeSummary>('POST', '/membership-types', {
        name: 'Vetëm PC',
        priceCents: 500,
        pcRateCentsPerHour: 80,
      })
    ).body;
    await api('PATCH', `/customers/${both.id}`, { membershipTypeId: timeOnly.id });
    const own = await sell([{ productId: cola.id, quantityMilli: 2000 }], 240, {
      customerId: both.id,
    });
    expect(own.body).toMatchObject({ discountCents: 60, totalCents: 240 });
  });

  // ─── Free internet ───────────────────────────────────────────────────────────

  it('one free internet code a day for a member whose level gives it', async () => {
    const before = await drawer();
    const stock = (await api<ProductSummary>('GET', `/products/${wifi.id}`)).body.stockMilli;
    // Besa holds VIP (set by hand): WiFi 2h free, one code a day.
    const first = await call<SaleDetail>(
      cashier.token,
      'POST',
      `/customers/${besa.id}/membership/wifi`,
    );
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ totalCents: 0, customerId: besa.id });
    expect(first.body.items).toHaveLength(1);
    expect(first.body.items[0]).toMatchObject({
      productId: wifi.id,
      quantityMilli: 1000,
      unitPriceCents: 0,
      lineTotalCents: 0,
      accessCodes: ['W2-001'],
    });
    expect((await api<ProductSummary>('GET', `/products/${wifi.id}`)).body.stockMilli).toBe(
      stock - 1000,
    );
    expect((await customer(besa.id)).member).toMatchObject({ wifiUsedToday: true });

    const second = await call(cashier.token, 'POST', `/customers/${besa.id}/membership/wifi`);
    expect(second.status).toBe(409);
    expect(second.body.error.details).toMatchObject({ code: 'MEMBER_WIFI_USED' });
    // Nor as a line of an ordinary sale.
    const line = await sell([{ productId: wifi.id, quantityMilli: 1000, memberWifi: true }], 0, {
      customerId: besa.id,
    });
    expect(line.status).toBe(409);
    expect(line.body.error.details).toMatchObject({ code: 'MEMBER_WIFI_USED' });
    // A second code the same day is sold to him like any product of the till: he pays for it,
    // with the 10 % of his level off (1.00 → 0.90).
    const paid = await sell([{ productId: wifi.id, quantityMilli: 1000 }], 90, {
      customerId: besa.id,
    });
    expect(paid.status).toBe(201);
    expect(paid.body.totalCents).toBe(90);
    expect(paid.body.items[0]!.accessCodes).toEqual(['W2-002']);
    expect((await api<ProductSummary>('GET', `/products/${wifi.id}`)).body.stockMilli).toBe(
      stock - 2000,
    );
    expect(await drawer()).toBe(before + 90);
  });

  it('the free code as a line of a sale; refused for anyone and anything else', async () => {
    const member = await newCustomer('Me WiFi', { membershipTypeId: vip.id });
    // Standard gives no internet; a customer without a level neither; nor a sale without a customer.
    for (const customerId of [arben.id, plain.id, undefined]) {
      const res = await sell([{ productId: wifi.id, quantityMilli: 1000, memberWifi: true }], 0, {
        ...(customerId ? { customerId } : {}),
      });
      expect(res.status).toBe(409);
      expect(res.body.error.details).toMatchObject({ code: 'MEMBER_WIFI_NOT_MEMBER' });
    }
    // Only the package of the level, one unit, nothing else marked free.
    const cola0 = await sell([{ productId: cola.id, quantityMilli: 1000, memberWifi: true }], 0, {
      customerId: member.id,
    });
    expect(cola0.status).toBe(400);
    expect(cola0.body.error.details).toMatchObject({ code: 'MEMBER_WIFI_NOT_INTERNET' });
    const other = (
      await api<InternetAccessLoadResult>('POST', '/internet-access/load', {
        package: { name: 'WiFi 1 ditë', sellingPriceCents: 300 },
        codes: ['D-001', 'D-002'],
      })
    ).body.package.product;
    const wrong = await sell([{ productId: other.id, quantityMilli: 1000, memberWifi: true }], 0, {
      customerId: member.id,
    });
    expect(wrong.status).toBe(409);
    expect(wrong.body.error.details).toMatchObject({ code: 'MEMBER_WIFI_OTHER_PRODUCT' });
    const twoUnits = await sell(
      [{ productId: wifi.id, quantityMilli: 2000, memberWifi: true }],
      0,
      {
        customerId: member.id,
      },
    );
    expect(twoUnits.status).toBe(400);
    expect(twoUnits.body.error.details).toMatchObject({ code: 'MEMBER_WIFI_ONE' });
    const twice = await sell(
      [
        { productId: wifi.id, quantityMilli: 1000, memberWifi: true },
        { productId: wifi.id, quantityMilli: 1000, memberWifi: true },
      ],
      0,
      { customerId: member.id },
    );
    expect(twice.status).toBe(409);
    expect((await customer(member.id)).member).toMatchObject({ wifiUsedToday: false });

    // With a cola on the same receipt: the cola at the member's price, the code free.
    const sale = await sell(
      [
        { productId: cola.id, quantityMilli: 1000 },
        { productId: wifi.id, quantityMilli: 1000, memberWifi: true },
      ],
      135,
      { customerId: member.id },
    );
    expect(sale.status).toBe(201);
    expect(sale.body.totalCents).toBe(135);
    expect(sale.body.items[1]).toMatchObject({ lineTotalCents: 0, discountCents: 0 });
    expect(sale.body.items[1]!.accessCodes).toHaveLength(1);
    expect((await customer(member.id)).member).toMatchObject({ wifiUsedToday: true });
    // The day is the shop's day: yesterday's code does not count against today.
    await ctx.pool.query(`UPDATE membership_wifi_grants SET day = day - 1 WHERE customer_id = $1`, [
      member.id,
    ]);
    expect((await customer(member.id)).member).toMatchObject({ wifiUsedToday: false });
    expect((await api('POST', `/customers/${member.id}/membership/wifi`)).status).toBe(201);
  });

  // ─── The PCs ─────────────────────────────────────────────────────────────────

  it('quotes an hour at the member price — never more than the price of the moment', async () => {
    const quote = (body: Record<string, unknown>) =>
      api<SessionQuoteResponse>('POST', '/sessions/quote', {
        stationId: pcs[0]!.id,
        billingMode: 'prepaid',
        minutes: 60,
        ...body,
      });
    expect((await quote({})).body).toMatchObject({ priceCents: 100, member: null });
    expect((await quote({ customerId: plain.id })).body).toMatchObject({
      priceCents: 100,
      member: null,
    });
    // Arben: Standard, 0.70 an hour.
    const member = await quote({ customerId: arben.id });
    expect(member.body).toMatchObject({
      priceCents: 70,
      terms: { rateCentsPerHour: 70 },
      rule: { name: 'Normal', rateCentsPerHour: 100 },
      member: {
        typeId: standard.id,
        typeName: 'Standard',
        rateCentsPerHour: 70,
        normalRateCentsPerHour: 100,
      },
    });
    expect((await quote({ customerId: arben.id, minutes: 30 })).body.priceCents).toBe(35);
    expect((await quote({ customerId: arben.id, minutes: 90 })).body.priceCents).toBe(105);
    // PC 3 costs 0.60 for everyone: cheaper than his 0.70, so that is what he pays.
    const cheap = await quote({ customerId: arben.id, stationId: pcs[2]!.id });
    expect(cheap.body).toMatchObject({ priceCents: 60, member: null });
    // Besa (VIP, 0.50) is below it there too.
    expect((await quote({ customerId: besa.id, stationId: pcs[2]!.id })).body).toMatchObject({
      priceCents: 50,
      member: { rateCentsPerHour: 50, normalRateCentsPerHour: 60 },
    });
    // PC time bought at the till, with no PC: the same price.
    const till = await call<{ priceCents: number; member: unknown }>(
      cashier.token,
      'GET',
      `/sales/time-quote?minutes=60&customerId=${arben.id}`,
    );
    expect(till.body).toMatchObject({ priceCents: 70, member: { typeName: 'Standard' } });
    expect(
      (await call<{ priceCents: number }>(cashier.token, 'GET', '/sales/time-quote?minutes=60'))
        .body,
    ).toMatchObject({ priceCents: 100, member: null });
  });

  it('a package never costs a member more than its minutes at his price', async () => {
    const quote = (body: Record<string, unknown>) =>
      api<SessionQuoteResponse>('POST', '/sessions/quote', {
        stationId: pcs[0]!.id,
        billingMode: 'prepaid',
        ...body,
      });
    // "3 orë" for 2.50: three hours cost everyone else 3.00, Arben 2.10 and Besa 1.50.
    const three = await api<{ id: string }>('POST', '/pricing/packages', {
      name: '3 orë',
      durationMinutes: 180,
      priceCents: 250,
    });
    expect(three.status).toBe(201);
    const packageId = three.body.id;
    for (const customerId of [undefined, plain.id]) {
      expect(
        (await quote({ packageId, ...(customerId ? { customerId } : {}) })).body,
      ).toMatchObject({
        priceCents: 250,
        minutes: 180,
        package: { name: '3 orë', priceCents: 250 },
        member: null,
      });
    }
    expect((await quote({ packageId, customerId: arben.id })).body).toMatchObject({
      priceCents: 210,
      minutes: 180,
      package: { name: '3 orë', priceCents: 250 },
      member: { typeName: 'Standard', rateCentsPerHour: 70, normalRateCentsPerHour: 100 },
    });
    expect((await quote({ packageId, customerId: besa.id })).body.priceCents).toBe(150);
    // A package that is cheaper than his own price stays cheaper: "5 orë" for 3.00 against
    // Arben's 3.50 — and Besa's 2.50 is lower still.
    const five = await api<{ id: string }>('POST', '/pricing/packages', {
      name: '5 orë',
      durationMinutes: 300,
      priceCents: 300,
    });
    expect((await quote({ packageId: five.body.id, customerId: arben.id })).body).toMatchObject({
      priceCents: 300,
      package: { priceCents: 300 },
    });
    expect((await quote({ packageId: five.body.id, customerId: besa.id })).body.priceCents).toBe(
      250,
    );

    // Paid at the start: the sale is the lower amount, the PC gets the package's whole time.
    const before = await drawer();
    const paid = await start({
      stationId: pcs[0]!.id,
      billingMode: 'prepaid',
      packageId,
      customerId: arben.id,
      payments: [{ method: 'cash', amountCents: 210 }],
    });
    expect(paid.status).toBe(201);
    expect(paid.body.payment).toMatchObject({ totalCents: 210 });
    expect(paid.body.session).toMatchObject({
      packageName: '3 orë',
      plannedSeconds: 180 * 60,
      quotedPriceCents: 210,
      memberRate: { typeName: 'Standard' },
    });
    expect(await drawer()).toBe(before + 210);
    // The same package added to the running time costs him the same.
    const more = await api<SessionMutationResponse>(
      'POST',
      `/sessions/${paid.body.session.id}/extend`,
      { packageId, paymentMethod: 'cash' },
    );
    expect(more.body.payment).toMatchObject({ totalCents: 210 });
    expect(more.body.session.plannedSeconds).toBe(360 * 60);
    at(plusMinutes(361));
    await ctx.app.services.sessions.tick(new Date());
    expect((await session(paid.body.session.id)).status).toBe('expired');
    at(T0);

    // Pay at the end, nobody on the PC: the package's own price waits. The card shown later
    // brings it down to his price; taken off again, what was said is not raised.
    const later = await start({ stationId: pcs[0]!.id, billingMode: 'endpay', packageId });
    const id = later.body.session.id;
    expect(later.body.session).toMatchObject({ dueCents: 250, memberRate: null });
    const put = await api<SessionSummary>('PATCH', `/sessions/${id}/customer`, {
      customerId: arben.id,
    });
    expect(put.body).toMatchObject({ dueCents: 210, quotedPriceCents: 210, packageName: '3 orë' });
    const off = await api<SessionSummary>('PATCH', `/sessions/${id}/customer`, {
      customerId: null,
    });
    expect(off.body).toMatchObject({ dueCents: 210, memberRate: null });
    await api('POST', `/sessions/${id}/cancel`, { reason: 'test' });

    // The cheaper package is not touched by a card shown later.
    const cheap = await start({
      stationId: pcs[0]!.id,
      billingMode: 'endpay',
      packageId: five.body.id,
    });
    const kept = await api<SessionSummary>('PATCH', `/sessions/${cheap.body.session.id}/customer`, {
      customerId: arben.id,
    });
    expect(kept.body).toMatchObject({ dueCents: 300, memberRate: { typeName: 'Standard' } });
    await api('POST', `/sessions/${cheap.body.session.id}/cancel`, { reason: 'test' });

    // The gaming PC of a signed-in member lists the packages at what they cost him.
    const options = (customerId: string | null) =>
      ctx.app.services.requests.options(
        { id: 'none', station: { id: pcs[0]!.id } } as never,
        customerId,
      );
    const prices = async (customerId: string | null) =>
      Object.fromEntries((await options(customerId)).packages.map((p) => [p.name, p.priceCents]));
    expect(await prices(null)).toEqual({ '3 orë': 250, '5 orë': 300 });
    expect(await prices(plain.id)).toEqual({ '3 orë': 250, '5 orë': 300 });
    expect(await prices(arben.id)).toEqual({ '3 orë': 210, '5 orë': 300 });
    expect(await prices(besa.id)).toEqual({ '3 orë': 150, '5 orë': 250 });
    // The packages go again: the tests after this one sell time by the minute.
    for (const pkg of [packageId, five.body.id]) {
      expect((await api('PATCH', `/pricing/packages/${pkg}`, { isActive: false })).status).toBe(
        200,
      );
    }
  });

  it('a paid session of a member: the start and every added minute at his price', async () => {
    const before = await drawer();
    const started = await start({
      stationId: pcs[0]!.id,
      billingMode: 'prepaid',
      minutes: 60,
      customerId: arben.id,
      payments: [{ method: 'cash', amountCents: 100 }],
    });
    expect(started.status).toBe(201);
    expect(started.body.payment).toMatchObject({ totalCents: 70, changeCents: 30 });
    expect(started.body.session).toMatchObject({
      rateCentsPerHour: 70,
      quotedPriceCents: 70,
      memberRate: {
        typeId: standard.id,
        typeName: 'Standard',
        rateCentsPerHour: 70,
        normalRateCentsPerHour: 100,
      },
    });
    const id = started.body.session.id;
    const more = await api<SessionMutationResponse>('POST', `/sessions/${id}/extend`, {
      minutes: 30,
      paymentMethod: 'cash',
    });
    expect(more.body.payment).toMatchObject({ totalCents: 35 });
    // Minutes "to pay at the end" too.
    const later = await api<SessionMutationResponse>('POST', `/sessions/${id}/extend`, {
      minutes: 60,
      later: true,
    });
    expect(later.status).toBe(200);
    expect(later.body.session.dueCents).toBe(70);
    expect(await drawer()).toBe(before + 105);
    at(plusMinutes(150));
    const ended = await api<SessionMutationResponse>('POST', `/sessions/${id}/end`, {
      payments: [{ method: 'cash', amountCents: 70 }],
    });
    expect(ended.status).toBe(200);
    expect(ended.body.payment).toMatchObject({ totalCents: 70 });
    expect(await drawer()).toBe(before + 175);
  });

  it('open time of a member is counted at his price', async () => {
    const started = await start({
      stationId: pcs[0]!.id,
      billingMode: 'postpaid',
      customerId: arben.id,
    });
    expect(started.body.session.memberRate).toMatchObject({ rateCentsPerHour: 70 });
    at(plusMinutes(90));
    expect((await session(started.body.session.id)).currentPriceCents).toBe(105);
    const ended = await api<SessionMutationResponse>(
      'POST',
      `/sessions/${started.body.session.id}/end`,
      {
        payments: [{ method: 'cash', amountCents: 105 }],
      },
    );
    expect(ended.status).toBe(200);
    expect(ended.body.payment).toMatchObject({ totalCents: 105 });
    expect(ended.body.session).toMatchObject({ finalPriceCents: 105, status: 'completed' });
  });

  it('a card shown only at the desk: one PC without a customer takes the price of whoever pays', async () => {
    const started = await start({ stationId: pcs[0]!.id, billingMode: 'postpaid' });
    const id = started.body.session.id;
    expect(started.body.session.memberRate).toBeNull();
    at(plusMinutes(60));
    const quoteBody = { sessionIds: [id], stopOpen: true };
    const normal = await api<PaySessionsQuote>('POST', '/sessions/pay/quote', quoteBody);
    expect(normal.body).toMatchObject({ timeCents: 100, totalCents: 100 });
    expect(normal.body.bills[0]!.member ?? null).toBeNull();
    // The card is scanned in the pay window: the quote shows his price …
    const forMember = await api<PaySessionsQuote>('POST', '/sessions/pay/quote', {
      ...quoteBody,
      customerId: arben.id,
    });
    expect(forMember.body).toMatchObject({ timeCents: 70, totalCents: 70 });
    expect(forMember.body.bills[0]!.member).toMatchObject({
      typeName: 'Standard',
      rateCentsPerHour: 70,
      normalRateCentsPerHour: 100,
    });
    // … which changed nothing yet …
    expect(await session(id)).toMatchObject({
      rateCentsPerHour: 100,
      memberRate: null,
      customerId: null,
    });
    // … and the payment takes exactly that.
    const before = await drawer();
    const paid = await api<PaySessionsResponse>('POST', '/sessions/pay', {
      ...quoteBody,
      asOf: forMember.body.asOf,
      customerId: arben.id,
      payments: [{ method: 'cash', amountCents: 70 }],
    });
    expect(paid.status).toBe(200);
    expect(paid.body).toMatchObject({ totalCents: 70, bills: [{ timeCents: 70, stopped: true }] });
    expect(await drawer()).toBe(before + 70);
    expect(await session(id)).toMatchObject({
      status: 'completed',
      finalPriceCents: 70,
      customerId: arben.id,
      memberRate: { typeName: 'Standard' },
    });
  });

  it('several PCs on one receipt: each at the price of its own customer, not of who pays', async () => {
    const mine = await start({
      stationId: pcs[0]!.id,
      billingMode: 'postpaid',
      customerId: arben.id,
    });
    const friend = await start({ stationId: pcs[1]!.id, billingMode: 'postpaid' });
    at(plusMinutes(60));
    const ids = [mine.body.session.id, friend.body.session.id];
    const quote = await api<PaySessionsQuote>('POST', '/sessions/pay/quote', {
      sessionIds: ids,
      stopOpen: true,
      customerId: arben.id,
    });
    const byId = new Map(quote.body.bills.map((b) => [b.sessionId, b]));
    expect(byId.get(ids[0]!)!.timeCents).toBe(70);
    expect(byId.get(ids[1]!)!.timeCents).toBe(100);
    expect(quote.body.totalCents).toBe(170);
    const paid = await api<PaySessionsResponse>('POST', '/sessions/pay', {
      sessionIds: ids,
      stopOpen: true,
      asOf: quote.body.asOf,
      customerId: arben.id,
      payments: [{ method: 'cash', amountCents: 170 }],
    });
    expect(paid.status).toBe(200);
    expect(paid.body.totalCents).toBe(170);
    expect(await session(ids[1]!)).toMatchObject({
      finalPriceCents: 100,
      customerId: null,
      memberRate: null,
    });
  });

  it('a customer put on a running PC changes its price; taken off, the price goes back', async () => {
    // Pay at the end: 60 minutes reserved at 1.00.
    const started = await start({ stationId: pcs[0]!.id, billingMode: 'endpay', minutes: 60 });
    const id = started.body.session.id;
    expect(started.body.session).toMatchObject({ dueCents: 100, memberRate: null });
    const put = await api<SessionSummary>('PATCH', `/sessions/${id}/customer`, {
      customerId: arben.id,
    });
    expect(put.status).toBe(200);
    expect(put.body).toMatchObject({
      customerId: arben.id,
      rateCentsPerHour: 70,
      dueCents: 70,
      quotedPriceCents: 70,
      memberRate: { typeName: 'Standard', normalRateCentsPerHour: 100 },
    });
    // More minutes at his price, on top.
    const more = await api<SessionMutationResponse>('POST', `/sessions/${id}/extend`, {
      minutes: 30,
    });
    expect(more.body.session.dueCents).toBe(105);
    // Another member with a lower price replaces him: his price now.
    const other = await api<SessionSummary>('PATCH', `/sessions/${id}/customer`, {
      customerId: besa.id,
    });
    expect(other.body).toMatchObject({
      rateCentsPerHour: 50,
      dueCents: 75,
      memberRate: { typeName: 'VIP' },
    });
    // Nobody: the price for an hour is the normal one again; what was said so far is not raised.
    const nobody = await api<SessionSummary>('PATCH', `/sessions/${id}/customer`, {
      customerId: null,
    });
    expect(nobody.body).toMatchObject({
      customerId: null,
      rateCentsPerHour: 100,
      memberRate: null,
      dueCents: 75,
    });
    const next = await api<SessionMutationResponse>('POST', `/sessions/${id}/extend`, {
      minutes: 30,
    });
    expect(next.body.session.dueCents).toBe(125);
    await api('POST', `/sessions/${id}/cancel`, { reason: 'test' });

    // Open time: the whole running time follows the price.
    const open = await start({ stationId: pcs[0]!.id, billingMode: 'postpaid' });
    at(plusMinutes(60));
    expect((await session(open.body.session.id)).currentPriceCents).toBe(100);
    await api('PATCH', `/sessions/${open.body.session.id}/customer`, { customerId: arben.id });
    expect((await session(open.body.session.id)).currentPriceCents).toBe(70);
    await api('PATCH', `/sessions/${open.body.session.id}/customer`, { customerId: plain.id });
    expect(await session(open.body.session.id)).toMatchObject({
      currentPriceCents: 100,
      memberRate: null,
    });
    await api('POST', `/sessions/${open.body.session.id}/cancel`, { reason: 'test' });
  });

  it('a bill that waits at the desk takes the member price when the card is shown there', async () => {
    // Pay at the end, the time ran out: 1.00 waits at the desk.
    const started = await start({ stationId: pcs[0]!.id, billingMode: 'endpay', minutes: 60 });
    const id = started.body.session.id;
    at(plusMinutes(61));
    await ctx.app.services.sessions.expire(id);
    expect(await session(id)).toMatchObject({
      status: 'expired',
      awaitingPayment: true,
      dueCents: 100,
    });
    const before = await drawer();
    const collected = await api<SessionMutationResponse>('POST', `/sessions/${id}/collect`, {
      customerId: arben.id,
      payments: [{ method: 'cash', amountCents: 70 }],
    });
    expect(collected.status).toBe(200);
    expect(collected.body.payment).toMatchObject({ totalCents: 70 });
    expect(await drawer()).toBe(before + 70);
    expect(await session(id)).toMatchObject({ finalPriceCents: 70, customerId: arben.id });

    // Open time parked for the desk by a stop, then paid by a member in the pay window.
    const open = await start({ stationId: pcs[0]!.id, billingMode: 'postpaid' });
    at(plusMinutes(61 + 120));
    const parked = await api<SessionMutationResponse>(
      'POST',
      `/sessions/${open.body.session.id}/end`,
      {
        parkForDesk: true,
      },
    );
    expect(parked.body.session).toMatchObject({ awaitingPayment: true, dueCents: 200 });
    const quote = await api<PaySessionsQuote>('POST', '/sessions/pay/quote', {
      sessionIds: [open.body.session.id],
      customerId: besa.id,
    });
    expect(quote.body.totalCents).toBe(100); // VIP: 0.50 an hour
    const paid = await api<PaySessionsResponse>('POST', '/sessions/pay', {
      sessionIds: [open.body.session.id],
      asOf: quote.body.asOf,
      customerId: besa.id,
      payments: [{ method: 'cash', amountCents: 100 }],
    });
    expect(paid.body.totalCents).toBe(100);
  });

  it('a session that started at a member price keeps it, whoever pays', async () => {
    const started = await start({
      stationId: pcs[0]!.id,
      billingMode: 'postpaid',
      customerId: arben.id,
    });
    at(plusMinutes(60));
    // A friend without a card pays: still 0.70 — the member played.
    const ended = await api<SessionMutationResponse>(
      'POST',
      `/sessions/${started.body.session.id}/end`,
      {
        customerId: plain.id,
        payments: [{ method: 'cash', amountCents: 70 }],
      },
    );
    expect(ended.status).toBe(200);
    expect(ended.body.payment).toMatchObject({ totalCents: 70 });
  });

  it('a membership bought while playing counts for the time that is not paid yet', async () => {
    const guest = await newCustomer('Blen Duke Luajtur');
    const started = await start({
      stationId: pcs[0]!.id,
      billingMode: 'postpaid',
      customerId: guest.id,
    });
    at(plusMinutes(60));
    expect((await session(started.body.session.id)).currentPriceCents).toBe(100);
    expect(
      (await sell([{ membershipTypeId: standard.id }], 1000, { customerId: guest.id })).status,
    ).toBe(201);
    const quote = await api<PaySessionsQuote>('POST', '/sessions/pay/quote', {
      sessionIds: [started.body.session.id],
    });
    expect(quote.body.totalCents).toBe(70);
    const ended = await api<SessionMutationResponse>(
      'POST',
      `/sessions/${started.body.session.id}/end`,
      {
        payments: [{ method: 'cash', amountCents: 70 }],
      },
    );
    expect(ended.body.payment).toMatchObject({ totalCents: 70 });
  });

  it('PC time bought at the till by a member costs his price', async () => {
    const sale = await sell([{ minutes: 60, holderName: 'Arben' }], 70, { customerId: arben.id });
    expect(sale.status).toBe(201);
    expect(sale.body.totalCents).toBe(70);
    const normal = await sell([{ minutes: 60, holderName: 'Dikush' }], 100);
    expect(normal.body.totalCents).toBe(100);
    // PC time is not a product: the level's percentage stays off it.
    const withCola = await sell(
      [
        { minutes: 60, holderName: 'Arben' },
        { productId: cola.id, quantityMilli: 1000 },
      ],
      212,
      { customerId: arben.id },
    );
    expect(withCola.body.items.map((i) => i.lineTotalCents)).toEqual([70, 142]);
  });

  it('changing a level changes it for everyone who holds it', async () => {
    const changed = await api<MembershipTypeSummary>('PATCH', `/membership-types/${standard.id}`, {
      name: 'Standard+',
      pcRateCentsPerHour: 80,
      productDiscountBp: 0,
      wifiProductId: wifi.id,
    });
    expect(changed.status).toBe(200);
    arben = await customer(arben.id);
    expect(arben).toMatchObject({ membership: 'Standard+' });
    expect(arben.member).toMatchObject({
      name: 'Standard+',
      pcRateCentsPerHour: 80,
      productDiscountBp: 0,
      wifiProductId: wifi.id,
      wifiUsedToday: false,
    });
    expect(
      (
        await api<SessionQuoteResponse>('POST', '/sessions/quote', {
          stationId: pcs[0]!.id,
          billingMode: 'prepaid',
          minutes: 60,
          customerId: arben.id,
        })
      ).body.priceCents,
    ).toBe(80);
    // No own price for the PCs any more: the normal one.
    await api('PATCH', `/membership-types/${standard.id}`, { pcRateCentsPerHour: null });
    expect(
      (
        await api<SessionQuoteResponse>('POST', '/sessions/quote', {
          stationId: pcs[0]!.id,
          billingMode: 'prepaid',
          minutes: 60,
          customerId: arben.id,
        })
      ).body,
    ).toMatchObject({ priceCents: 100, member: null });
    await api('PATCH', `/membership-types/${standard.id}`, {
      name: 'Standard',
      pcRateCentsPerHour: 70,
      productDiscountBp: 500,
      wifiProductId: null,
    });
  });

  it('the PC of a signed-in member shows and asks his own price', async () => {
    const options = (customerId: string | null) =>
      ctx.app.services.requests.options(
        { id: 'none', station: { id: pcs[0]!.id } } as never,
        customerId,
      );
    await api('PATCH', '/settings', { 'requests.quick_minutes': [30, 60] });
    expect((await options(null)).quickPrices).toEqual({ '30': 50, '60': 100 });
    expect((await options(plain.id)).quickPrices).toEqual({ '30': 50, '60': 100 });
    expect((await options(arben.id)).quickPrices).toEqual({ '30': 35, '60': 70 });
  });

  it('levels, cards, the history and the free codes come back from a backup', async () => {
    const tables = ['membership_types', 'customer_memberships', 'membership_wifi_grants'];
    const rowsOf = async (table: string) =>
      Number(
        (await ctx.pool.query<{ n: string }>(`SELECT count(*)::text AS n FROM ${table}`)).rows[0]!
          .n,
      );
    // What a backup must bring back of a customer: his level, its days and his card. (Not the
    // whole customer: his last sales are listed by the moment they were paid, and under the
    // stopped clock of these tests many were paid in the same instant — in no fixed order.)
    const membershipOf = async (id: string) => {
      const c = await customer(id);
      return {
        membership: c.membership,
        membershipTypeId: c.membershipTypeId,
        membershipSince: c.membershipSince,
        membershipUntil: c.membershipUntil,
        membershipExpired: c.membershipExpired,
        member: c.member,
        cardNumber: c.cardNumber,
      };
    };
    const picture = async () => ({
      rows: Object.fromEntries(
        await Promise.all(tables.map(async (t) => [t, await rowsOf(t)] as const)),
      ),
      levels: (await api<{ items: MembershipTypeSummary[] }>('GET', '/membership-types')).body
        .items,
      arben: await membershipOf(arben.id),
      besa: await membershipOf(besa.id),
      history: await history(arben.id),
    });
    const before = await picture();
    expect(before.rows.membership_types).toBeGreaterThanOrEqual(2);
    expect(before.rows.customer_memberships).toBeGreaterThan(3);
    expect(before.rows.membership_wifi_grants).toBeGreaterThan(0);
    expect(before.arben.member).toMatchObject({ name: 'Standard' });

    const backup = await api<BackupSummary>('POST', '/backups', {});
    expect(backup.status).toBe(201);
    // Things change, and the restore takes them back.
    expect(
      (await api('PATCH', `/membership-types/${vip.id}`, { name: 'VIP 2', priceCents: 1 })).status,
    ).toBe(200);
    expect((await api('POST', `/customers/${arben.id}/card`)).status).toBe(200);
    expect((await api('PATCH', `/customers/${arben.id}`, { membershipTypeId: null })).status).toBe(
      200,
    );
    expect((await customer(arben.id)).member).toBeNull();

    const restored = await api('POST', `/backups/${backup.body.id}/restore`, {
      password: OWNER.password,
      confirm: true,
    });
    expect(restored.status).toBe(200);
    expect(await picture()).toEqual(before);
    // …and it works: the card finds him, his price is his.
    expect(
      (await api<CustomerSummary>('GET', `/customers/card/${before.arben.cardNumber}`)).body.id,
    ).toBe(arben.id);
    expect(
      (
        await api<SessionQuoteResponse>('POST', '/sessions/quote', {
          stationId: pcs[0]!.id,
          billingMode: 'prepaid',
          minutes: 60,
          customerId: arben.id,
        })
      ).body.priceCents,
    ).toBe(70);
    // A customer registered after the restore still gets a card of his own.
    expect(isCustomerCardNumber((await newCustomer('Pas Kthimit')).cardNumber)).toBe(true);
  }, 60_000);

  it('gives a card number to every one of many customers written at once', async () => {
    // Ten digits leave room for ten million numbers; chance alone would repeat some of these.
    await ctx.pool.query(
      `INSERT INTO customers (code, name)
       SELECT 'BULK-' || n, 'Bulk ' || n FROM generate_series(1, 40000) AS n`,
    );
    const r = await ctx.pool.query<{ n: string; d: string; bad: string }>(
      `SELECT count(*)::text AS n, count(DISTINCT card_number)::text AS d,
              count(*) FILTER (WHERE card_number !~ '^20[0-9]{8}$')::text AS bad FROM customers`,
    );
    expect(r.rows[0]!.n).toBe(r.rows[0]!.d);
    expect(r.rows[0]!.bad).toBe('0');
    const sample = await ctx.pool.query<{ card_number: string }>(
      `SELECT card_number FROM customers WHERE code LIKE 'BULK-%' ORDER BY random() LIMIT 300`,
    );
    for (const row of sample.rows) expect(isCustomerCardNumber(row.card_number)).toBe(true);
  }, 120_000);
});
