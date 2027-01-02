/**
 * 0.44.0 — PC→PC session move. A running session keeps its id, its minutes, its bill and its
 * customer when it is moved to another PC; the events and the audit log record both sides.
 */
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from 'vitest';
import type {
  ApiErrorBody,
  LoginResponse,
  PricingRuleSummary,
  SessionEventSummary,
  SessionMutationResponse,
  SessionSummary,
  StationSummary,
} from '@likapcs/shared';
import { authHeader, createTestContext, runSetup, type TestContext } from '../helpers.js';

const T0 = new Date(Math.floor(Date.now() / 60_000) * 60_000);

describe('session transfer (PC→PC move)', () => {
  let ctx: TestContext;
  let owner: LoginResponse;
  let first: StationSummary;
  let second: StationSummary;
  let third: StationSummary;
  let fourth: StationSummary;
  let isDeviceOnline: MockInstance<(deviceId: string) => boolean>;

  const H = () => authHeader(owner.token);

  const post = <T>(url: string, payload?: Record<string, unknown>) =>
    ctx.app.inject({ method: 'POST', url: `/api/v1${url}`, headers: H(), payload }).then((r) => ({
      status: r.statusCode,
      body: r.json<T>(),
    }));
  const get = <T>(url: string) =>
    ctx.app.inject({ method: 'GET', url: `/api/v1${url}`, headers: H() }).then((r) => r.json<T>());

  beforeAll(async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(T0);
    ctx = await createTestContext();
    owner = await runSetup(ctx.app);
    first = (await post<StationSummary>('/stations', { number: 31, name: 'Move 1' })).body;
    second = (await post<StationSummary>('/stations', { number: 32, name: 'Move 2' })).body;
    third = (await post<StationSummary>('/stations', { number: 33, name: 'Move 3' })).body;
    fourth = (await post<StationSummary>('/stations', { number: 34, name: 'Move 4' })).body;
    // The PCs the sessions move *onto* must have an approved device the server counts online.
    for (const [n, st] of [
      [32, second],
      [33, third],
      [34, fourth],
    ] as const) {
      await ctx.pool.query(
        `INSERT INTO station_devices (station_id, machine_id, hostname, app_version, status, approved_at)
         VALUES ($1, $2, 'test-pc', '0.44.0', 'approved', now())`,
        [st.id, `machine-${n}`],
      );
    }
    isDeviceOnline = vi.spyOn(ctx.app.hub, 'isDeviceOnline').mockReturnValue(true);
    expect((await post('/cash/shifts/open', { openingCents: 5000 })).status).toBe(201);
    const rule = await post<PricingRuleSummary>('/pricing/rules', {
      name: 'Standard',
      rateCentsPerHour: 150,
      billingIncrementMinutes: 1,
    });
    expect(rule.status).toBe(201);
  }, 30_000);

  afterEach(() => vi.setSystemTime(T0));
  afterAll(async () => {
    isDeviceOnline.mockRestore();
    await ctx.close();
    vi.useRealTimers();
  });

  it('moves a running prepaid session: same id, same minutes, products and bill stay', async () => {
    const started = await post<SessionMutationResponse>('/sessions', {
      stationId: first.id,
      billingMode: 'prepaid',
      minutes: 60,
      paymentMethod: 'cash',
      customerName: 'Transfer walk-in',
    });
    expect(started.status).toBe(201);
    const sessionId = started.body.session.id;
    const endsAtBefore = started.body.session.endsAt;
    expect(endsAtBefore).not.toBeNull();

    // Ten minutes pass: the move must keep the *remaining* time, not restart it.
    vi.setSystemTime(new Date(T0.getTime() + 10 * 60_000));
    const moved = await post<SessionMutationResponse>(`/sessions/${sessionId}/transfer`, {
      toStationId: second.id,
    });
    expect(moved.status).toBe(200);
    expect(moved.body.session.id).toBe(sessionId);
    expect(moved.body.session.stationId).toBe(second.id);
    expect(moved.body.session.customerName).toBe('Transfer walk-in');
    // The clock did not restart: the expiry instant is untouched (same session, new PC).
    expect(Date.parse(moved.body.session.endsAt!)).toBe(Date.parse(endsAtBefore!));
    // The bill is untouched by the move.
    expect(moved.body.session.dueCents).toBe(started.body.session.dueCents);
    expect(moved.body.session.openOrdersCents).toBe(started.body.session.openOrdersCents);

    // Both PCs see the truth: the old one has no live session, the new one has exactly this one.
    const all = await get<{ items: SessionSummary[]; total: number }>(
      `/sessions?stationId=${second.id}&status=active`,
    );
    expect(all.items.map((s) => s.id)).toContain(sessionId);
    const gone = await get<{ items: SessionSummary[]; total: number }>(
      `/sessions?stationId=${first.id}&status=active`,
    );
    expect(gone.items.map((s) => s.id)).not.toContain(sessionId);

    // Events and audit tell both sides of the story.
    const events = await get<SessionEventSummary[]>(`/sessions/${sessionId}/events`);
    const types = events.map((e) => e.eventType);
    expect(types).toContain('transferred_out');
    expect(types).toContain('transferred_in');
    const audit = await ctx.pool.query(
      `SELECT 1 FROM audit_logs WHERE action = 'session.transfer' AND entity_id = $1`,
      [sessionId],
    );
    expect(audit.rowCount).toBe(1);

    // And the session cannot be moved twice onto the same PC, nor onto a busy one below.
    const same = await post(`/sessions/${sessionId}/transfer`, { toStationId: second.id });
    expect(same.status).toBe(400);

    // Free the PCs again for the following tests.
    const stopped = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/sessions/${sessionId}/end`,
      headers: H(),
      payload: { paymentMethod: 'cash' },
    });
    expect([200, 201]).toContain(stopped.statusCode);
  });

  it('refuses to move a session onto a PC that already has one running', async () => {
    const onA = await post<SessionMutationResponse>('/sessions', {
      stationId: first.id,
      billingMode: 'prepaid',
      minutes: 30,
      paymentMethod: 'cash',
    });
    const onB = await post<SessionMutationResponse>('/sessions', {
      stationId: second.id,
      billingMode: 'prepaid',
      minutes: 30,
      paymentMethod: 'cash',
    });
    expect(onA.status).toBe(201);
    expect(onB.status).toBe(201);
    const refused = await post(`/sessions/${onA.body.session.id}/transfer`, {
      toStationId: second.id,
    });
    expect(refused.status).toBe(409);

    // After the busy PC frees up, the move works.
    const stop = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/sessions/${onB.body.session.id}/end`,
      headers: H(),
      payload: { paymentMethod: 'cash' },
    });
    expect([200, 201]).toContain(stop.statusCode);
    const moved = await post<SessionMutationResponse>(`/sessions/${onA.body.session.id}/transfer`, {
      toStationId: second.id,
    });
    expect(moved.status).toBe(200);
    expect(moved.body.session.stationId).toBe(second.id);
  });

  it('refuses to move a session that is no longer running', async () => {
    const started = await post<SessionMutationResponse>('/sessions', {
      stationId: first.id,
      billingMode: 'postpaid',
    });
    expect(started.status).toBe(201);
    const stop = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/sessions/${started.body.session.id}/end`,
      headers: H(),
      payload: { paymentMethod: 'cash' },
    });
    expect([200, 201]).toContain(stop.statusCode);
    const refused = await post(`/sessions/${started.body.session.id}/transfer`, {
      toStationId: third.id,
    });
    expect(refused.status).toBe(409);
  });

  it('refuses to move onto a PC whose agent is offline, and writes nothing', async () => {
    const started = await post<SessionMutationResponse>('/sessions', {
      stationId: first.id,
      billingMode: 'prepaid',
      minutes: 30,
      paymentMethod: 'cash',
    });
    expect(started.status).toBe(201);
    // Count only this move: other steps (start/end) also ask whether the PC is online.
    isDeviceOnline.mockClear();
    isDeviceOnline.mockReturnValueOnce(false);
    const refused = await post<ApiErrorBody>(`/sessions/${started.body.session.id}/transfer`, {
      toStationId: fourth.id,
    });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: { code: 'target_offline' } });
    const still = await get<SessionSummary>(`/sessions/${started.body.session.id}`);
    expect(still.stationId).toBe(first.id);
    expect(isDeviceOnline).toHaveBeenCalledTimes(1);
    isDeviceOnline.mockClear();
    // The session ends cleanly on the PC it never left.
    const stop = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/sessions/${started.body.session.id}/end`,
      headers: H(),
      payload: { paymentMethod: 'cash' },
    });
    expect([200, 201]).toContain(stop.statusCode);
  });

  it('refuses to move a session onto a PC a booking keeps', async () => {
    // The booking opens its window now (starts 8 minutes ahead, reminder 10 → window open).
    const reserved = await post<{ id: string }>('/reservations', {
      stationIds: [fourth.id],
      startsAt: new Date(Date.now() + 8 * 60_000).toISOString(),
      customerName: 'Dritan Booking',
    });
    expect(reserved.status).toBe(201);
    const started = await post<SessionMutationResponse>('/sessions', {
      stationId: first.id,
      billingMode: 'prepaid',
      minutes: 30,
      paymentMethod: 'cash',
    });
    expect(started.status).toBe(201);
    const refused = await post<ApiErrorBody>(`/sessions/${started.body.session.id}/transfer`, {
      toStationId: fourth.id,
    });
    expect(refused.status).toBe(409);
    expect(refused.body).toMatchObject({ error: { code: 'reservation_conflict' } });
    // And the session is untouched.
    const still = await get<SessionSummary>(`/sessions/${started.body.session.id}`);
    expect(still.stationId).toBe(first.id);
    // Free the PC for the following tests.
    const stop = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/sessions/${started.body.session.id}/end`,
      headers: H(),
      payload: { paymentMethod: 'cash' },
    });
    expect([200, 201]).toContain(stop.statusCode);
  });

  it('keeps a paused session paused and shifts nothing', async () => {
    const started = await post<SessionMutationResponse>('/sessions', {
      stationId: first.id,
      billingMode: 'prepaid',
      minutes: 45,
      paymentMethod: 'cash',
    });
    expect(started.status).toBe(201);
    const paused = await post<SessionMutationResponse>(
      `/sessions/${started.body.session.id}/pause`,
      {},
    );
    expect(paused.status).toBe(200);
    expect(paused.body.session.status).toBe('paused');
    const moved = await post<SessionMutationResponse>(
      `/sessions/${started.body.session.id}/transfer`,
      { toStationId: third.id },
    );
    expect(moved.status).toBe(200);
    expect(moved.body.session.status).toBe('paused');
    expect(moved.body.session.stationId).toBe(third.id);
    expect(Date.parse(moved.body.session.endsAt!)).toBe(Date.parse(paused.body.session.endsAt!));
  });
});
