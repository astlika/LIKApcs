import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  PERMISSIONS,
  membershipTypePatchSchema,
  membershipTypeSchema,
  memberCardDesignSchema,
  uuidSchema,
} from '@likapcs/shared';
import { forbidden, unauthorized } from '../errors.js';
import { recordAudit } from '../services/audit.js';

/**
 * Membership levels (0.42.0): Standard, Premium, VIP — whatever the owner defines. Whoever sees
 * the customers or sells at the till sees the levels (the till sells them). A level is a price
 * list — what it costs, the price of an hour for its members, the percentage off products — so
 * making, changing and deleting one needs `pricing.manage`, like the prices of the PCs (a cashier
 * has `customers.manage` and must not be able to set them).
 *
 * A level is sold with `POST /sales` (a `membershipTypeId` item) and set by hand with the
 * customer form (`membershipTypeId` of `POST / PATCH /customers`).
 */
export const membershipRoutes: FastifyPluginAsync = async (app) => {
  const { services } = app;
  const idParams = z.object({ id: uuidSchema });
  const actorOf = (request: FastifyRequest) => ({
    userId: request.auth!.user.id,
    label: request.auth!.user.username,
    ip: request.ip,
  });
  const view = {
    preHandler: async (request: FastifyRequest) => {
      if (!request.auth) throw unauthorized();
      const { permissions } = request.auth;
      if (
        !permissions.has(PERMISSIONS.CUSTOMERS_VIEW) &&
        !permissions.has(PERMISSIONS.POS_SELL) &&
        !permissions.has(PERMISSIONS.STATIONS_CONTROL)
      )
        throw forbidden(`Missing permission: ${PERMISSIONS.CUSTOMERS_VIEW}`);
    },
  };
  const manage = { preHandler: app.requirePermission(PERMISSIONS.PRICING_MANAGE) };

  /** `?active=true`: only the levels that are on sale (what the till offers). */
  app.get('/membership-types', view, async (request) => {
    const { active } = z
      .object({ active: z.enum(['true', 'false']).optional() })
      .parse(request.query);
    return { items: await services.memberships.listTypes({ activeOnly: active === 'true' }) };
  });
  // Level overrides contain artwork only, never customer information. Missing format = global.
  app.get('/membership-types/:id/card-design', view, async (request) => {
    const { id } = idParams.parse(request.params);
    await services.memberships.getType(id);
    const result = await app.pool.query<{ physical: unknown; phone: unknown }>(
      'SELECT physical, phone FROM membership_card_designs WHERE type_id = $1',
      [id],
    );
    return result.rows[0] ?? { physical: null, phone: null };
  });
  app.patch(
    '/membership-types/:id/card-design',
    { preHandler: app.requirePermission(PERMISSIONS.SETTINGS_MANAGE) },
    async (request) => {
      const { id } = idParams.parse(request.params);
      const payload = z
        .object({
          format: z.enum(['physical', 'phone']),
          design: memberCardDesignSchema.nullable(),
        })
        .strict()
        .parse(request.body);
      await services.memberships.getType(id);
      // The selected column is an enum, not user-controlled SQL.
      const column = payload.format === 'physical' ? 'physical' : 'phone';
      await app.pool.query(
        `INSERT INTO membership_card_designs (type_id, ${column}) VALUES ($1, $2::jsonb)
      ON CONFLICT (type_id) DO UPDATE SET ${column} = EXCLUDED.${column}, updated_at = now()`,
        [id, payload.design === null ? null : JSON.stringify(payload.design)],
      );
      await recordAudit(app.pool, actorOf(request), {
        action: 'membership.card_design',
        entityType: 'membership_type',
        entityId: id,
        details: { format: payload.format, reset: payload.design === null },
      });
      return { ok: true };
    },
  );
  app.post('/membership-types', manage, async (request, reply) =>
    reply
      .code(201)
      .send(
        await services.memberships.createType(
          membershipTypeSchema.parse(request.body),
          actorOf(request),
        ),
      ),
  );
  app.patch('/membership-types/:id', manage, async (request) =>
    services.memberships.updateType(
      idParams.parse(request.params).id,
      membershipTypePatchSchema.parse(request.body),
      actorOf(request),
    ),
  );
  app.delete('/membership-types/:id', manage, async (request, reply) => {
    await services.memberships.deleteType(idParams.parse(request.params).id, actorOf(request));
    return reply.code(204).send();
  });
};
