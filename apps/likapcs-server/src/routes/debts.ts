/**
 * Customer debts ("pay later"). Permissions reuse the existing ones on purpose — no new role
 * setup is needed to use the feature:
 *   customers.view    see the ledger and the overview
 *   pos.sell          take a repayment at the counter (it is a cash-drawer operation)
 *   customers.manage  agree a new due date
 *   debts.write_off   forgive a debt (owner / admin / manager by default)
 */
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  PERMISSIONS,
  debtListQuerySchema,
  debtReminderSchema,
  debtPaymentSchema,
  debtRescheduleSchema,
  debtWriteOffSchema,
  uuidSchema,
} from '@likapcs/shared';
import { notFound } from '../errors.js';

export const debtRoutes: FastifyPluginAsync = async (app) => {
  const { services } = app;
  // 0.34.0: a debt paid, rescheduled or written off is announced to the admins who see live tracking.
  const noticed = <T>(
    action: 'paid' | 'rescheduled' | 'written_off',
    amountCents: number | null,
    p: Promise<T>,
  ): Promise<T> =>
    p.then((r) => {
      app.hub.broadcastToAdminsWith(PERMISSIONS.LIVE_VIEW, 'debt.changed', {
        action,
        customerName: null,
        amountCents,
        at: new Date().toISOString(),
      });
      return r;
    });
  const idParams = z.object({ id: uuidSchema });
  const actorOf = (request: FastifyRequest) => ({
    userId: request.auth!.user.id,
    label: request.auth!.user.username,
    ip: request.ip,
  });
  const view = { preHandler: app.requirePermission(PERMISSIONS.CUSTOMERS_VIEW) };
  const collect = { preHandler: app.requirePermission(PERMISSIONS.POS_SELL) };
  const manage = { preHandler: app.requirePermission(PERMISSIONS.CUSTOMERS_MANAGE) };
  const writeOff = { preHandler: app.requirePermission(PERMISSIONS.DEBTS_WRITE_OFF) };

  app.get('/debts', view, async (request) =>
    services.debts.list(debtListQuerySchema.parse(request.query)),
  );
  app.get('/debts/reminder-settings', view, async () =>
    debtReminderSchema.parse(await services.settings.get('debt.reminder')),
  );
  app.get('/debts/overview', view, async () => services.debts.overview());
  /** 0.18.0: one row per customer for the grouped debts page. */
  app.get('/debts/by-customer', view, async (request) => {
    const { q, filter } = z
      .object({
        q: z.string().trim().max(120).optional(),
        filter: z.enum(['open', 'overdue', 'due_today', 'rescheduled']).default('open'),
      })
      .parse(request.query);
    return services.debts.byCustomer(q, filter);
  });
  app.get('/debts/:id', view, async (request) => {
    const debt = await services.debts.get(idParams.parse(request.params).id);
    if (!debt) throw notFound('Debt');
    return debt;
  });
  app.post('/debts/:id/pay', collect, async (request) =>
    noticed(
      'paid',
      debtPaymentSchema.parse(request.body).amountCents,
      services.debts.pay(
        idParams.parse(request.params).id,
        debtPaymentSchema.parse(request.body),
        actorOf(request),
      ),
    ),
  );
  app.post('/customers/:id/debts/pay', collect, async (request) =>
    noticed(
      'paid',
      debtPaymentSchema.parse(request.body).amountCents,
      services.debts.payCustomer(
        idParams.parse(request.params).id,
        debtPaymentSchema.parse(request.body),
        actorOf(request),
      ),
    ),
  );
  app.post('/debts/:id/reschedule', manage, async (request) =>
    noticed(
      'rescheduled',
      null,
      services.debts.reschedule(
        idParams.parse(request.params).id,
        debtRescheduleSchema.parse(request.body),
        actorOf(request),
      ),
    ),
  );
  app.post('/customers/:id/debts/reschedule', manage, async (request) =>
    noticed(
      'rescheduled',
      null,
      services.debts.rescheduleCustomer(
        idParams.parse(request.params).id,
        debtRescheduleSchema.parse(request.body),
        actorOf(request),
      ),
    ),
  );
  app.post('/debts/:id/write-off', writeOff, async (request) =>
    noticed(
      'written_off',
      null,
      services.debts.writeOff(
        idParams.parse(request.params).id,
        debtWriteOffSchema.parse(request.body),
        actorOf(request),
      ),
    ),
  );
};
