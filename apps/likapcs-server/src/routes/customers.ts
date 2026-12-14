/**
 * Customers (`customers.view` / `customers.manage`) and, since 0.11.0, their account:
 *
 *   GET  /customers/:id/statement   every receipt / repayment / wallet entry, newest first
 *   GET  /customers/:id/wallet      balance ledger (running balance after each entry)
 *   POST /customers/:id/wallet/topup     cash in → balance up          (`wallet.topup`)
 *   POST /customers/:id/wallet/withdraw  balance down → cash out       (`wallet.refund`)
 *
 * 0.42.0 — the card and the membership:
 *
 *   GET  /customers/card/:code           the customer a scanned card belongs to (404: nobody)
 *   POST /customers/:id/card             a new card number (the old card stops working)
 *   GET  /customers/:id/memberships      every time the customer got a level, newest first
 *   POST /customers/:id/membership/wifi  today's free internet code of a member    (`pos.sell`)
 */
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  PERMISSIONS,
  createSaleSchema,
  customerListQuerySchema,
  customerPatchSchema,
  customerSchema,
  paginationQuerySchema,
  statementQuerySchema,
  uuidSchema,
  walletTopUpSchema,
  walletWithdrawSchema,
} from '@likapcs/shared';
import { conflict, notFound } from '../errors.js';
import { announceSale } from './announce.js';

export const customerRoutes: FastifyPluginAsync = async (app) => {
  const { services } = app;
  const idParams = z.object({ id: uuidSchema });
  const actorOf = (request: FastifyRequest) => ({
    userId: request.auth!.user.id,
    label: request.auth!.user.username,
    ip: request.ip,
  });
  const walletActorOf = (request: FastifyRequest) => ({
    ...actorOf(request),
    permissions: request.auth!.permissions,
  });
  const view = { preHandler: app.requirePermission(PERMISSIONS.CUSTOMERS_VIEW) };
  const manage = { preHandler: app.requirePermission(PERMISSIONS.CUSTOMERS_MANAGE) };
  const topUp = { preHandler: app.requirePermission(PERMISSIONS.WALLET_TOPUP) };
  const refund = { preHandler: app.requirePermission(PERMISSIONS.WALLET_REFUND) };

  app.get('/customers', view, async (request) =>
    services.customers.list(customerListQuerySchema.parse(request.query)),
  );
  // 0.42.0: a card was scanned. The number on the card, or the customer code.
  app.get('/customers/card/:code', view, async (request) => {
    const { code } = z.object({ code: z.string().trim().min(1).max(64) }).parse(request.params);
    const customer = await services.customers.byCard(code);
    if (!customer) throw notFound('Customer card');
    return customer;
  });
  app.get('/customers/:id', view, async (request) => {
    const customer = await services.customers.detail(idParams.parse(request.params).id);
    if (!customer) throw notFound('Customer');
    return customer;
  });
  app.post('/customers/:id/card', manage, async (request) =>
    services.customers.renewCard(idParams.parse(request.params).id, actorOf(request)),
  );
  app.get('/customers/:id/memberships', view, async (request) => {
    const id = idParams.parse(request.params).id;
    if (!(await services.customers.get(id))) throw notFound('Customer');
    return { items: await services.memberships.history(id) };
  });
  /**
   * 0.42.0: today's free internet code of a member, with one press. It is a sale like any other —
   * one line, the package his level gives, at 0.00 — so the code is taken from the stock, stays
   * on a receipt and can be printed again. The answer is that sale (`items[0].accessCodes`).
   * `409 MEMBER_WIFI_*`: no such membership, or today's code was given already.
   */
  app.post(
    '/customers/:id/membership/wifi',
    { preHandler: app.requirePermission(PERMISSIONS.POS_SELL) },
    async (request, reply) => {
      const id = idParams.parse(request.params).id;
      const body = z
        .object({ clientRequestId: z.string().min(8).max(64).optional() })
        .parse(request.body ?? {});
      const customer = await services.customers.get(id);
      if (!customer) throw notFound('Customer');
      const productId = customer.member?.wifiProductId;
      if (!productId)
        throw conflict('Free internet is for customers whose membership gives it', {
          code: 'MEMBER_WIFI_NOT_MEMBER',
        });
      const sale = await services.sales.create(
        createSaleSchema.parse({
          items: [{ productId, quantityMilli: 1000, memberWifi: true }],
          customerId: id,
          payments: [],
          accessCodes: true,
          ...(body.clientRequestId ? { clientRequestId: body.clientRequestId } : {}),
        }),
        { ...actorOf(request), permissions: request.auth!.permissions },
      );
      await announceSale(app, sale.id);
      return reply.code(201).send(sale);
    },
  );
  // 0.42.0: a level set by hand (no sale) is for whoever sets the prices.
  const writeOptions = (request: FastifyRequest) => ({
    mayGiveLevels: request.auth!.permissions.has(PERMISSIONS.PRICING_MANAGE),
  });
  app.post('/customers', manage, async (request, reply) =>
    reply
      .code(201)
      .send(
        await services.customers.create(
          customerSchema.parse(request.body),
          actorOf(request),
          writeOptions(request),
        ),
      ),
  );
  app.patch('/customers/:id', manage, async (request) =>
    services.customers.update(
      idParams.parse(request.params).id,
      customerPatchSchema.parse(request.body),
      actorOf(request),
      writeOptions(request),
    ),
  );
  app.delete('/customers/:id', manage, async (request) =>
    services.customers.archive(idParams.parse(request.params).id, actorOf(request)),
  );

  // ─── Account (0.11.0) ────────────────────────────────────────────────────────
  app.get('/customers/:id/statement', view, async (request) =>
    services.statements.get(
      idParams.parse(request.params).id,
      statementQuerySchema.parse(request.query),
    ),
  );
  app.get('/customers/:id/wallet', view, async (request) => {
    const id = idParams.parse(request.params).id;
    const customer = await services.customers.get(id);
    if (!customer) throw notFound('Customer');
    const query = paginationQuerySchema.parse(request.query);
    const { items, total } = await services.wallet.entries(id, query);
    return { customer, items, total, page: query.page, pageSize: query.pageSize };
  });
  app.post('/customers/:id/wallet/topup', topUp, async (request, reply) =>
    reply
      .code(201)
      .send(
        await services.wallet.topUp(
          idParams.parse(request.params).id,
          walletTopUpSchema.parse(request.body),
          walletActorOf(request),
        ),
      ),
  );
  app.post('/customers/:id/wallet/withdraw', refund, async (request, reply) =>
    reply
      .code(201)
      .send(
        await services.wallet.withdraw(
          idParams.parse(request.params).id,
          walletWithdrawSchema.parse(request.body),
          walletActorOf(request),
        ),
      ),
  );
};
