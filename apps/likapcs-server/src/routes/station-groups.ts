import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  PERMISSIONS,
  stationGroupSchema,
  updateStationGroupSchema,
  uuidSchema,
} from '@likapcs/shared';

export const stationGroupRoutes: FastifyPluginAsync = async (app) => {
  const { services } = app;
  const idParams = z.object({ id: uuidSchema });
  const actorOf = (request: FastifyRequest) => ({
    userId: request.auth!.user.id,
    label: request.auth!.user.username,
    ip: request.ip,
  });

  // ─── Station groups (0.44.0) ────────────────────────────────────────────────
  app.get(
    '/station-groups',
    { preHandler: app.requirePermission(PERMISSIONS.STATIONS_VIEW) },
    async () => services.stationGroups.list(),
  );

  app.post(
    '/station-groups',
    { preHandler: app.requirePermission(PERMISSIONS.STATIONS_MANAGE) },
    async (request, reply) => {
      const body = stationGroupSchema.parse(request.body);
      const group = await services.stationGroups.create(body, actorOf(request));
      return reply.status(201).send(group);
    },
  );

  app.patch(
    '/station-groups/:id',
    { preHandler: app.requirePermission(PERMISSIONS.STATIONS_MANAGE) },
    async (request) => {
      const { id } = idParams.parse(request.params);
      const body = updateStationGroupSchema.parse(request.body);
      return services.stationGroups.update(id, body, actorOf(request));
    },
  );

  app.delete(
    '/station-groups/:id',
    { preHandler: app.requirePermission(PERMISSIONS.STATIONS_MANAGE) },
    async (request, reply) => {
      const { id } = idParams.parse(request.params);
      await services.stationGroups.remove(id, actorOf(request));
      return reply.status(204).send();
    },
  );
};
