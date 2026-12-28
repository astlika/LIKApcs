import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  authHeader,
  createTestContext,
  runSetup,
  login,
  OWNER,
  type TestContext,
} from '../helpers.js';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { LoginResponse } from '@likapcs/shared';

describe('membership card design overrides', () => {
  let ctx: TestContext;
  let owner: LoginResponse;
  let id: string;
  let backupDir: string;
  beforeAll(async () => {
    backupDir = await fs.mkdtemp(path.join(os.tmpdir(), 'likapcs-card-design-'));
    ctx = await createTestContext({ backupDir });
    owner = await runSetup(ctx.app);
    const created = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/membership-types',
      headers: authHeader(owner.token),
      payload: { name: 'Gold' },
    });
    expect(created.statusCode).toBe(201);
    id = created.json().id as string;
  });
  afterAll(async () => {
    await ctx.close();
    await fs.rm(backupDir, { recursive: true, force: true });
  });
  it('keeps formats separate, validates values and supports falling back to the global design', async () => {
    const url = `/api/v1/membership-types/${id}/card-design`;
    const get = () => ctx.app.inject({ method: 'GET', url, headers: authHeader(owner.token) });
    const patch = (payload: Record<string, unknown>) =>
      ctx.app.inject({ method: 'PATCH', url, headers: authHeader(owner.token), payload });
    expect((await get()).json()).toEqual({ physical: null, phone: null });
    const cashier = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/users',
      headers: authHeader(owner.token),
      payload: {
        username: 'cashier',
        password: 'Cashier123',
        fullName: 'Cashier',
        roles: ['cashier'],
        mustChangePassword: false,
      },
    });
    expect(cashier.statusCode).toBe(201);
    const user = await login(ctx.app, 'cashier', 'Cashier123');
    expect(
      (await ctx.app.inject({ method: 'GET', url, headers: authHeader(user.token) })).statusCode,
    ).toBe(200);
    expect(
      (
        await ctx.app.inject({
          method: 'PATCH',
          url,
          headers: authHeader(user.token),
          payload: { format: 'phone', design: null },
        })
      ).statusCode,
    ).toBe(403);

    const physical = {
      template: 'minimal',
      accent: '#112233',
      positions: { name: { x: 20, y: 25, scale: 1.2 } },
    };
    const phone = { template: 'aurora', accent: '#334455' };
    expect((await patch({ format: 'physical', design: physical })).statusCode).toBe(200);
    expect((await patch({ format: 'phone', design: phone })).statusCode).toBe(200);
    expect((await get()).json()).toEqual({ physical, phone });
    expect(
      (
        await patch({
          format: 'physical',
          design: { ...physical, positions: { name: { x: 10, y: 90, scale: 1 } } },
        })
      ).statusCode,
    ).toBe(400);
    expect((await patch({ format: 'physical', design: null })).statusCode).toBe(200);
    expect((await get()).json()).toEqual({ physical: null, phone });
    const backup = await ctx.app.inject({
      method: 'POST',
      url: '/api/v1/backups',
      headers: authHeader(owner.token),
      payload: {},
    });
    expect(backup.statusCode).toBe(201);
    expect((await patch({ format: 'phone', design: null })).statusCode).toBe(200);
    const restored = await ctx.app.inject({
      method: 'POST',
      url: `/api/v1/backups/${backup.json().id}/restore`,
      headers: authHeader(owner.token),
      payload: { password: OWNER.password, confirm: true },
    });
    expect(restored.statusCode).toBe(200);
    expect((await get()).json()).toEqual({ physical: null, phone });
    expect((await ctx.app.inject({ method: 'GET', url })).statusCode).toBe(401);
    expect(
      (
        await ctx.app.inject({
          method: 'DELETE',
          url: `/api/v1/membership-types/${id}`,
          headers: authHeader(owner.token),
        })
      ).statusCode,
    ).toBe(204);
    expect(
      (await ctx.pool.query('SELECT 1 FROM membership_card_designs WHERE type_id=$1', [id]))
        .rowCount,
    ).toBe(0);
  });
});
