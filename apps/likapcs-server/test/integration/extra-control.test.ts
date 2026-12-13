import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import type { LoginResponse, StationSummary } from '@likapcs/shared';
import { authHeader, createTestContext, runSetup, type TestContext } from '../helpers.js';

describe('CS2 command and maintenance safety', () => {
  let ctx: TestContext;
  let owner: LoginResponse;
  let station: StationSummary;
  const messages: Array<Record<string, unknown>> = [];
  beforeAll(async () => {
    ctx = await createTestContext();
    owner = await runSetup(ctx.app);
    station = (
      await ctx.app.inject({
        method: 'POST',
        url: '/api/v1/stations',
        headers: authHeader(owner.token),
        payload: { number: 1, name: 'PC 1' },
      })
    ).json();
    const deviceId = randomUUID();
    const socket = {
      readyState: 1,
      OPEN: 1,
      close: () => undefined,
      send: (raw: string, cb?: (err?: Error) => void) => {
        const message = JSON.parse(raw) as Record<string, unknown>;
        messages.push(message);
        cb?.();
        if (message.type === 'server.command')
          queueMicrotask(() =>
            ctx.app.hub.resolveAck(deviceId, String(message.commandId), { ok: true }),
          );
      },
    };
    ctx.app.hub.attachDevice({
      deviceId,
      stationId: station.id,
      machineId: 'test',
      appVersion: '0.42.2',
      ip: null,
      socket: socket as unknown as WebSocket,
      connectedAt: new Date(),
      lastHeartbeatAt: new Date(),
      lastMetrics: null,
      lastMetricsAt: null,
      locked: null,
      seq: 0,
      pending: new Map(),
    });
  });
  afterAll(async () => {
    await ctx.close();
  });
  it('without a session grants temporary maintenance, sends fixed CS2 command and creates no billable time', async () => {
    const r = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/stations/${station.id}/command`,
      headers: authHeader(owner.token),
      payload: { command: 'game.cs2' },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json()).toMatchObject({ ok: true, command: 'game.cs2' });
    const command = messages.find((m) => m.command === 'game.cs2');
    expect(command).toMatchObject({ payload: { maintenance: { until: expect.any(String) } } });
    expect(await ctx.app.services.stations.maintenanceOf(station.id)).not.toBeNull();
    const live = await ctx.pool.query(
      "SELECT id FROM gaming_sessions WHERE station_id=$1 AND status IN ('active','paused')",
      [station.id],
    );
    expect(live.rowCount).toBe(0);
  });
  it('does not unlock or launch through a paused session', async () => {
    const start = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/sessions',
      headers: authHeader(owner.token),
      payload: { stationId: station.id, billingMode: 'postpaid' },
    });
    expect(start.statusCode).toBe(201);
    const id = start.json().session.id as string;
    expect(
      (
        await ctx.app.inject({
          method: 'POST',
          url: `/api/v1/sessions/${id}/pause`,
          headers: authHeader(owner.token),
          payload: {},
        })
      ).statusCode,
    ).toBe(200);
    const before = messages.filter((m) => m.command === 'game.cs2').length;
    const r = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/stations/${station.id}/command`,
      headers: authHeader(owner.token),
      payload: { command: 'game.cs2' },
    });
    expect(r.statusCode).toBe(409);
    expect(messages.filter((m) => m.command === 'game.cs2')).toHaveLength(before);
  });
});
