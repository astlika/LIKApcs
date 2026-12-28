/**
 * Orders from the PC (0.10.0) — drinks / snacks a customer orders from their seat.
 *
 * Shape of the feature:
 *   • The owner curates the menu (`products.client_menu`, Admin › PC menu). The PC fetches it
 *     with its device token; prices are the ones the POS charges right now (promo-aware).
 *   • Ordering needs a running session on that PC — the order is bound to it. No customer login
 *     is required (the person at the PC is the paying customer); a signed-in customer is attached
 *     when there is one.
 *   • Staff answer in LIKApcs: accept **pay now** (a real POS sale is recorded through the sales
 *     service — stock, receipt, drawer, exactly as at the counter), accept **on the bill** (the
 *     order waits; when the session ends its lines join the session's receipt — see
 *     `SessionsService.end`), or **reject** with a short reason the PC shows.
 *   • An order on the bill can still be paid at the desk before the session ends (`pay`), or be
 *     written off (`void`) with a reason. Nothing here ever moves money by itself: every cent
 *     goes through `sales` / `payments`.
 *   • Snapshots: name, unit price and line total are frozen on the order so a later price change
 *     cannot alter what the customer agreed to.
 */
import {
  type ClientMenu,
  type ClientMenuItem,
  type OrderAccept,
  type OrderCreate,
  type OrderStaffAdd,
  type OrderListQuery,
  type OrderPay,
  type OrderPrepare,
  type StationOrder,
  type OrderItemSummary,
  ORDER_MAX_QUANTITY,
} from '@likapcs/shared';
import type { ProductKind, ServerOrderUpdate } from '@likapcs/shared';
import { millsToCents } from '@likapcs/shared';
import type { DbClient, DbPool, Queryable } from '../db/pool.js';
import { withTransaction } from '../db/pool.js';
import { AppError, badRequest, conflict, forbidden, notFound } from '../errors.js';
import type { RealtimeHub } from '../realtime/hub.js';
import { recordAudit, type AuditActor } from './audit.js';
import { ACTIVE_PROMO_CREDIT_SQL, ACTIVE_PROMO_SQL } from './ads.js';
import { internetAccessTillOnly } from './catalog.js';
import type { AuthenticatedDevice } from './devices.js';
import { ProductImageStore } from './product-images.js';
import type { SaleActor, SalesService } from './sales.js';
import type { OrderLineForSale, SessionOrdersHook } from './sessions.js';
import type { SettingsService } from './settings.js';
import type { StationsService } from './stations.js';

interface OrderRow {
  id: string;
  number: string | number;
  station_id: string;
  station_code: string;
  station_name: string;
  session_id: string | null;
  customer_id: string | null;
  customer_name: string | null;
  status: StationOrder['status'];
  settlement: StationOrder['settlement'];
  note: string | null;
  total_cents: string | number;
  reason: string | null;
  sale_id: string | null;
  receipt_no: string | null;
  requested_at: Date;
  decided_at: Date | null;
  decided_by_name: string | null;
  settled_at: Date | null;
  prepared_at: Date | null;
  from_device: boolean;
  items: {
    id: number;
    product_id: string;
    name: string;
    quantity_milli: string | number;
    unit_price_cents: string | number;
    regular_unit_price_cents: string | number;
    promo_allow_on_credit: boolean;
    line_total_cents: string | number;
    image_path: string | null;
    verified_milli: string | number;
    verification: 'scan' | 'manual' | null;
  }[];
}

const ORDER_SELECT = `
  SELECT o.id, o.number, o.station_id, s.code AS station_code, s.name AS station_name, o.session_id,
         o.customer_id, c.name AS customer_name, o.status, o.settlement, o.note, o.total_cents, o.reason,
         o.sale_id, sa.receipt_no, o.requested_at, o.decided_at, u.full_name AS decided_by_name, o.settled_at,
         o.prepared_at, (o.device_id IS NOT NULL) AS from_device,
         COALESCE((SELECT json_agg(json_build_object('id', i.id, 'product_id', i.product_id, 'name', i.name,
                            'quantity_milli', i.quantity_milli, 'unit_price_cents', COALESCE(i.paid_unit_price_cents, i.unit_price_cents),
                            'regular_unit_price_cents', i.regular_unit_price_cents, 'promo_allow_on_credit', i.promo_allow_on_credit,
                            'line_total_cents', COALESCE(i.paid_line_total_cents, i.line_total_cents), 'image_path', p.image_path,
                            'verified_milli', i.verified_milli, 'verification', i.verification) ORDER BY i.id)
                     FROM station_order_items i LEFT JOIN products p ON p.id = i.product_id
                    WHERE i.order_id = o.id), '[]'::json) AS items
    FROM station_orders o
    JOIN stations s ON s.id = o.station_id
    LEFT JOIN customers c ON c.id = o.customer_id
    LEFT JOIN sales sa ON sa.id = o.sale_id
    LEFT JOIN users u ON u.id = o.decided_by`;

function mapRow(row: OrderRow): StationOrder {
  const items: OrderItemSummary[] = row.items.map((i) => ({
    id: i.id,
    productId: i.product_id,
    name: i.name,
    quantityMilli: Number(i.quantity_milli),
    unitPriceCents: Number(i.unit_price_cents),
    lineTotalCents: Number(i.line_total_cents),
    regularUnitPriceCents: Number(i.regular_unit_price_cents),
    promoAllowOnCredit: i.promo_allow_on_credit,
    imageUrl: ProductImageStore.urlFor(i.image_path),
    verifiedMilli: Number(i.verified_milli ?? 0),
    verification: i.verification ?? null,
  }));
  return {
    id: row.id,
    number: Number(row.number),
    stationId: row.station_id,
    stationCode: row.station_code,
    stationName: row.station_name,
    sessionId: row.session_id,
    customerId: row.customer_id,
    customerName: row.customer_name,
    status: row.status,
    settlement: row.settlement,
    note: row.note,
    totalCents: Number(row.total_cents),
    reason: row.reason,
    saleId: row.sale_id,
    receiptNo: row.receipt_no,
    items,
    requestedAt: row.requested_at.toISOString(),
    decidedAt: row.decided_at?.toISOString() ?? null,
    decidedByName: row.decided_by_name,
    settledAt: row.settled_at?.toISOString() ?? null,
    preparedAt: row.prepared_at?.toISOString() ?? null,
    fromDevice: row.from_device,
  };
}

/** The slice of an order the PC shows (never the staff-side details). */
export function toPush(order: StationOrder): ServerOrderUpdate['order'] {
  return {
    id: order.id,
    number: order.number,
    status: order.status,
    settlement: order.settlement,
    totalCents: order.totalCents,
    reason: order.reason,
    items: order.items.map((i) => ({
      name: i.name,
      quantity: Math.round(i.quantityMilli / 1000),
      lineTotalCents: i.lineTotalCents,
    })),
    requestedAt: order.requestedAt,
    decidedAt: order.decidedAt,
    preparedAt: order.preparedAt,
  };
}

interface MenuProductRow {
  id: string;
  name: string;
  category_id: string | null;
  category_name: string | null;
  category_color: string | null;
  selling_price_cents: string | number;
  promo_price_cents: string | number | null;
  promo_allow_on_credit: boolean;
  image_path: string | null;
  stock_milli: string | number;
  track_stock: boolean;
  allow_negative_stock: boolean;
  average_cost_cents: string | number;
  purchase_cost_cents: string | number;
  average_cost_mills: string | number;
  purchase_cost_mills: string | number;
  is_active: boolean;
  client_menu: boolean;
  kind: ProductKind;
}

const MENU_SELECT = `
  SELECT p.id, p.name, p.category_id, c.name AS category_name, c.color AS category_color, p.selling_price_cents,
         ${ACTIVE_PROMO_SQL('p')} AS promo_price_cents, ${ACTIVE_PROMO_CREDIT_SQL('p')} AS promo_allow_on_credit, p.image_path, p.stock_milli, p.track_stock,
         p.allow_negative_stock, p.average_cost_cents, p.purchase_cost_cents, p.average_cost_mills, p.purchase_cost_mills,
                p.is_active, p.client_menu, p.kind
    FROM products p LEFT JOIN categories c ON c.id = p.category_id`;

const available = (p: MenuProductRow) =>
  p.is_active && (!p.track_stock || p.allow_negative_stock || Number(p.stock_milli) > 0);

export class OrdersService implements SessionOrdersHook {
  constructor(
    private readonly pool: DbPool,
    private readonly hub: RealtimeHub,
    private readonly settings: SettingsService,
    private readonly stations: StationsService,
    private readonly sales: SalesService,
  ) {}

  // ─── PC side ─────────────────────────────────────────────────────────────────

  /** What the customer at this PC can order right now. */
  async menu(device: AuthenticatedDevice): Promise<ClientMenu> {
    const [enabled, allowNote, currency] = await Promise.all([
      this.settings.get('orders.enabled'),
      this.settings.get('orders.allow_note'),
      this.settings.get('locale.currency'),
    ]);
    const base: ClientMenu = {
      enabled,
      reason: 'ok',
      context: 'session',
      allowNote,
      currency,
      categories: [],
      items: [],
      staffOnline: this.hub.adminCount() > 0,
    };
    if (!enabled) return { ...base, reason: 'disabled' };
    const station = await this.stations.getById(device.station.id);
    if (!station.isEnabled) return { ...base, enabled: false, reason: 'no_session' };
    // Lock screen (0.14.0): the menu is always there to look at; sending needs the switch.
    const lockedOrders = await this.settings.get('orders.locked_screen');
    const context: ClientMenu['context'] = station.activeSession ? 'session' : 'locked';
    const canOrder = context === 'session' || lockedOrders;
    const rows = await this.pool.query<MenuProductRow>(
      `${MENU_SELECT} WHERE p.client_menu AND p.is_active
        ORDER BY c.sort_order NULLS LAST, c.name NULLS LAST, p.client_menu_order, lower(p.name)`,
    );
    if (!rows.rows.length) return { ...base, context, enabled: false, reason: 'empty' };
    base.context = context;
    if (!canOrder) {
      base.enabled = false;
      base.reason = 'no_session';
    }
    const categories = new Map<string, ClientMenu['categories'][number]>();
    const items: ClientMenuItem[] = rows.rows.map((p) => {
      const key = p.category_id ?? '';
      if (!categories.has(key))
        categories.set(key, {
          id: p.category_id,
          name: p.category_name ?? '',
          color: p.category_color,
        });
      const promo = p.promo_price_cents === null ? null : Number(p.promo_price_cents);
      return {
        productId: p.id,
        name: p.name,
        categoryId: p.category_id,
        priceCents: promo ?? Number(p.selling_price_cents),
        oldPriceCents: promo === null ? null : Number(p.selling_price_cents),
        imageUrl: ProductImageStore.urlFor(p.image_path),
        available: available(p),
      };
    });
    return { ...base, categories: [...categories.values()], items };
  }

  /** The customer sends an order (device token; bound to the running session on that PC). */
  async create(
    device: AuthenticatedDevice,
    input: OrderCreate,
    customerId: string | null,
    ip: string | null,
  ): Promise<StationOrder> {
    if (!(await this.settings.get('orders.enabled')))
      throw new AppError(403, 'orders_disabled', 'Orders from the PC are switched off');
    const station = await this.stations.getById(device.station.id);
    if (!station.isEnabled) throw conflict('Station is disabled');
    // No session: allowed from the lock screen when the owner switched it on (0.14.0) — the
    // order then carries no session and is settled at the desk (or put on the bill later).
    const live = station.activeSession;
    if (!live && !(await this.settings.get('orders.locked_screen')))
      throw new AppError(409, 'no_session', 'There is no running session on this PC');
    const allowNote = await this.settings.get('orders.allow_note');
    const note = allowNote && input.note?.trim() ? input.note.trim() : null;

    const id = await withTransaction(this.pool, async (client) => {
      // One open order at a time per product line is not required, but the menu must still
      // offer every product asked for (and have it in stock) at the moment of ordering.
      const ids = [...new Set(input.items.map((i) => i.productId))];
      const rows = await client.query<MenuProductRow>(
        `${MENU_SELECT} WHERE p.id = ANY($1::uuid[]) ORDER BY p.id FOR UPDATE OF p`,
        [ids],
      );
      const byId = new Map(rows.rows.map((p) => [p.id, p]));
      const lines: { product: MenuProductRow; quantityMilli: number }[] = [];
      for (const item of input.items) {
        const product = byId.get(item.productId);
        if (
          !product ||
          !product.client_menu ||
          !product.is_active ||
          product.kind === 'internet_access'
        )
          throw new AppError(409, 'not_on_menu', 'This product is no longer on the menu', {
            productId: item.productId,
          });
        if (!available(product))
          throw new AppError(409, 'out_of_stock', `${product.name} is out of stock`, {
            productId: item.productId,
          });
        if (
          item.expectedPriceCents !== undefined &&
          item.expectedPriceCents !==
            Number(product.promo_price_cents ?? product.selling_price_cents)
        ) {
          throw new AppError(
            409,
            'price_changed',
            'The product price changed; review the current price before ordering',
            { productId: product.id },
          );
        }
        const existing = lines.find((l) => l.product.id === product.id);
        const quantityMilli = Math.min(item.quantity, ORDER_MAX_QUANTITY) * 1000;
        if (existing) existing.quantityMilli += quantityMilli;
        else lines.push({ product, quantityMilli });
      }
      await this.assertStockForBill(client, lines);
      const priced = lines.map((l) => {
        const unit =
          l.product.promo_price_cents === null
            ? Number(l.product.selling_price_cents)
            : Number(l.product.promo_price_cents);
        return { ...l, unit, total: Math.round((unit * l.quantityMilli) / 1000) };
      });
      const total = priced.reduce((acc, l) => acc + l.total, 0);
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO station_orders (station_id, device_id, session_id, customer_id, note, total_cents)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [station.id, device.id, live?.id ?? null, customerId, note, total],
      );
      const orderId = inserted.rows[0]!.id;
      for (const l of priced) {
        await client.query(
          `INSERT INTO station_order_items (order_id, product_id, name, quantity_milli, unit_price_cents, line_total_cents,
             regular_unit_price_cents, promo_allow_on_credit)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            orderId,
            l.product.id,
            l.product.name,
            l.quantityMilli,
            l.unit,
            l.total,
            Number(l.product.selling_price_cents),
            l.product.promo_allow_on_credit,
          ],
        );
      }
      await recordAudit(
        client,
        { deviceId: device.id, label: 'customer', ip },
        {
          action: 'order.create',
          entityType: 'station_order',
          entityId: orderId,
          details: {
            stationId: station.id,
            sessionId: live?.id ?? null,
            lockedScreen: !live,
            lines: priced.length,
            totalCents: total,
          },
        },
      );
      return orderId;
    });
    const order = await this.getById(id);
    await this.announceOne(order);
    return order;
  }

  /**
   * What the PC lists (newest first): the orders of the running session plus the recent ones
   * sent from its lock screen (no session, last 12 hours — 0.14.0), so an answer is never lost.
   */
  /**
   * The PC's own orders: the running session's, plus — on the lock screen (0.14.0) — the
   * station's session-less orders. Of those, open ones (pending / accepted) stay for 12 h; closed
   * ones only for a short while, long enough for "Paid" / "Rejected" to be seen by the person who
   * ordered, short enough that the next guest at the PC does not read the previous one's history.
   */
  async listForDevice(device: AuthenticatedDevice): Promise<StationOrder[]> {
    const station = await this.stations.getById(device.station.id);
    const r = await this.pool.query<OrderRow>(
      `${ORDER_SELECT}
        WHERE ($1::uuid IS NOT NULL AND o.session_id = $1)
           OR (o.station_id = $2 AND o.session_id IS NULL
               AND ((o.status IN ('pending', 'accepted') AND o.requested_at > now() - interval '12 hours')
                 OR COALESCE(o.decided_at, o.requested_at) > now() - interval '15 minutes'))
        ORDER BY o.requested_at DESC LIMIT 30`,
      [station.activeSession?.id ?? null, station.id],
    );
    return r.rows.map(mapRow);
  }

  async getForDevice(device: AuthenticatedDevice, id: string): Promise<StationOrder> {
    const order = await this.getById(id);
    if (order.stationId !== device.station.id) throw notFound('Order');
    return order;
  }

  /** The customer takes a pending order back. */
  async cancelFromDevice(device: AuthenticatedDevice, id: string): Promise<StationOrder> {
    const changed = await withTransaction(this.pool, async (client) => {
      const row = await this.lock(client, id);
      if (row.station_id !== device.station.id) throw notFound('Order');
      if (row.status !== 'pending') return false;
      await client.query(
        `UPDATE station_orders SET status = 'cancelled', decided_at = now() WHERE id = $1`,
        [id],
      );
      await recordAudit(
        client,
        { deviceId: device.id, label: 'customer' },
        {
          action: 'order.cancel',
          entityType: 'station_order',
          entityId: id,
          details: { by: 'customer' },
        },
      );
      return true;
    });
    const order = await this.getById(id);
    if (changed) await this.announceOne(order);
    return order;
  }

  // ─── Reads ───────────────────────────────────────────────────────────────────

  async getById(id: string, db: Queryable = this.pool): Promise<StationOrder> {
    const r = await db.query<OrderRow>(`${ORDER_SELECT} WHERE o.id = $1`, [id]);
    if (!r.rows[0]) throw notFound('Order');
    return mapRow(r.rows[0]);
  }

  async list(query: OrderListQuery): Promise<StationOrder[]> {
    const where: string[] = [];
    const values: unknown[] = [];
    if (query.status) {
      values.push(query.status);
      where.push(`o.status = $${values.length}`);
    } else if (query.open) where.push(`o.status IN ('pending', 'accepted')`);
    if (query.stationId) {
      values.push(query.stationId);
      where.push(`o.station_id = $${values.length}`);
    }
    if (query.sessionId) {
      values.push(query.sessionId);
      where.push(`o.session_id = $${values.length}`);
    }
    values.push(query.limit);
    const r = await this.pool.query<OrderRow>(
      `${ORDER_SELECT} ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY (o.status = 'pending') DESC, o.requested_at DESC LIMIT $${values.length}`,
      values,
    );
    return r.rows.map(mapRow);
  }

  // ─── Staff decisions ─────────────────────────────────────────────────────────

  /**
   * Accept. `pay_now` records a POS sale at once (tenders required unless the order is free);
   * `on_bill` parks it on the running session's bill.
   */
  async accept(id: string, input: OrderAccept, actor: SaleActor): Promise<StationOrder> {
    await withTransaction(this.pool, async (client) => {
      const row = await this.lock(client, id);
      if (row.status !== 'pending') throw conflict(`Order is already ${row.status}`);
      const customerId = input.customerId === undefined ? row.customer_id : input.customerId;
      if (input.settlement === 'on_bill') {
        // The order's own session — or, for an order sent from the lock screen, the session that
        // has started on that PC since (the order is attached to it, 0.14.0).
        const live = row.session_id
          ? await client.query<{ id: string }>(
              `SELECT id FROM gaming_sessions WHERE id = $1 AND status IN ('active', 'paused')`,
              [row.session_id],
            )
          : await client.query<{ id: string }>(
              `SELECT id FROM gaming_sessions WHERE station_id = $1 AND status IN ('active', 'paused')
                ORDER BY started_at DESC LIMIT 1`,
              [row.station_id],
            );
        const sessionId = live.rows[0]?.id;
        if (!sessionId)
          throw conflict(
            row.session_id
              ? 'The session has ended — take the payment now instead'
              : 'No session is running on this PC yet — take the payment now instead',
            { code: 'session_ended' },
          );
        // 0.33.4: the order joins the bill only when the stock still covers it.
        const stock = await client.query<MenuProductRow>(
          `${MENU_SELECT} WHERE p.id = ANY($1::uuid[]) ORDER BY p.id FOR UPDATE OF p`,
          [[...new Set(row.items.map((i) => i.product_id))]],
        );
        const stockById = new Map(stock.rows.map((p) => [p.id, p]));
        const perProduct = new Map<string, { product: MenuProductRow; quantityMilli: number }>();
        for (const item of row.items) {
          const product = stockById.get(item.product_id);
          if (!product) continue;
          const line = perProduct.get(product.id) ?? { product, quantityMilli: 0 };
          line.quantityMilli += Number(item.quantity_milli);
          perProduct.set(product.id, line);
        }
        await this.assertStockForBill(client, [...perProduct.values()], id);
        await client.query(
          `UPDATE station_orders SET status = 'accepted', settlement = 'on_bill', customer_id = $2,
                  session_id = $4, decided_at = now(), decided_by = $3 WHERE id = $1`,
          [id, customerId, actor.userId, sessionId],
        );
        await recordAudit(client, actor, {
          action: 'order.accept',
          entityType: 'station_order',
          entityId: id,
          details: { settlement: 'on_bill', totalCents: Number(row.total_cents) },
        });
        return;
      }
      await this.sellInTransaction(client, row, input.payments ?? [], customerId, actor, 'accept');
    });
    const order = await this.getById(id);
    await this.announceOne(order);
    return order;
  }

  /**
   * 0.27.1 — the desk adds products to a PC's bill (any active product, not only the PC menu).
   * Unbilled session (running, or ended but not yet collected): the lines are accepted "on the bill"
   * and join the session's receipt when it is paid. Billed session (prepaid, or already collected):
   * the products are sold at once with `payments`, as a POS sale, and do not touch the session.
   */
  async addToSession(
    sessionId: string,
    input: OrderStaffAdd,
    actor: SaleActor,
  ): Promise<StationOrder> {
    if (!actor.permissions.has('pos.sell')) throw forbidden('Missing permission: pos.sell');
    const id = await withTransaction(this.pool, async (client) => {
      const sess = await client.query<{
        station_id: string;
        status: string;
        billed_at: Date | null;
        customer_id: string | null;
        billing_mode: string;
      }>(
        'SELECT station_id, status, billed_at, customer_id, billing_mode FROM gaming_sessions WHERE id = $1 FOR UPDATE',
        [sessionId],
      );
      const s = sess.rows[0];
      if (!s) throw notFound('Session');
      if (s.status === 'cancelled') throw conflict('Session was cancelled');
      // 0.28.0: a prepaid PC's time is paid at the start; while it runs, the products added to it
      // go on its bill (paid later, the time stays paid). Everything else as before: a billed
      // session is sold at once, an unbilled one takes the products on its bill.
      const live = s.status === 'active' || s.status === 'paused';
      const onBill = s.billing_mode === 'prepaid' ? live : s.billed_at === null;

      const ids = [...new Set(input.items.map((i) => i.productId))];
      const rows = await client.query<MenuProductRow>(
        `${MENU_SELECT} WHERE p.id = ANY($1::uuid[]) ORDER BY p.id FOR UPDATE OF p`,
        [ids],
      );
      const byId = new Map(rows.rows.map((p) => [p.id, p]));
      const lines: { product: MenuProductRow; quantityMilli: number }[] = [];
      for (const item of input.items) {
        const product = byId.get(item.productId);
        if (!product || !product.is_active)
          throw new AppError(409, 'not_available', 'This product is not available', {
            productId: item.productId,
          });
        // 0.34.0: a PC's bill is paid later, and an internet code is only handed over on payment.
        if (product.kind === 'internet_access')
          throw internetAccessTillOnly(product.id, product.name);
        if (!available(product))
          throw new AppError(409, 'out_of_stock', `${product.name} is out of stock`, {
            productId: item.productId,
          });
        if (
          item.expectedPriceCents !== undefined &&
          item.expectedPriceCents !==
            Number(product.promo_price_cents ?? product.selling_price_cents)
        ) {
          throw new AppError(
            409,
            'price_changed',
            'The product price changed; review the current price before ordering',
            { productId: product.id },
          );
        }
        const existing = lines.find((l) => l.product.id === product.id);
        const quantityMilli = item.quantity * 1000;
        if (existing) existing.quantityMilli += quantityMilli;
        else lines.push({ product, quantityMilli });
      }
      const priced = lines.map((l) => {
        const unit =
          l.product.promo_price_cents === null
            ? Number(l.product.selling_price_cents)
            : Number(l.product.promo_price_cents);
        return { ...l, unit, total: Math.round((unit * l.quantityMilli) / 1000) };
      });
      const total = priced.reduce((acc, l) => acc + l.total, 0);
      const payments = input.payments ?? [];
      // 0.27.3: payment given on an unbilled session = paid now at the till (the lines still show
      // on the PC); no payment = the lines join the PC's bill as before.
      const payNow = !onBill || payments.length > 0;
      // 0.33.4: on the bill the stock moves only when the bill is paid, so the quantity is checked
      // here (a sale paid now is checked by the sale itself).
      if (!payNow) await this.assertStockForBill(client, lines);

      const inserted = !onBill
        ? await client.query<{ id: string }>(
            `INSERT INTO station_orders (station_id, device_id, session_id, customer_id, total_cents)
             VALUES ($1, NULL, $2, $3, $4) RETURNING id`,
            [s.station_id, sessionId, s.customer_id, total],
          )
        : await client.query<{ id: string }>(
            `INSERT INTO station_orders (station_id, device_id, session_id, customer_id, total_cents,
                    status, settlement, decided_at, decided_by)
             VALUES ($1, NULL, $2, $3, $4, 'accepted', 'on_bill', now(), $5) RETURNING id`,
            [s.station_id, sessionId, s.customer_id, total, actor.userId],
          );
      const orderId = inserted.rows[0]!.id;
      for (const l of priced) {
        await client.query(
          `INSERT INTO station_order_items (order_id, product_id, name, quantity_milli, unit_price_cents, line_total_cents,
             regular_unit_price_cents, promo_allow_on_credit)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [
            orderId,
            l.product.id,
            l.product.name,
            l.quantityMilli,
            l.unit,
            l.total,
            Number(l.product.selling_price_cents),
            l.product.promo_allow_on_credit,
          ],
        );
      }
      if (payNow) {
        // A POS sale now (stock, receipt and drawer as at the counter).
        const row = await this.lock(client, orderId);
        await this.sellInTransaction(
          client,
          row,
          payments,
          s.customer_id,
          actor,
          !onBill ? 'accept' : 'pay',
        );
      }
      await recordAudit(client, actor, {
        action: 'order.staff_add',
        entityType: 'station_order',
        entityId: orderId,
        details: {
          sessionId,
          settlement: payNow ? 'pay_now' : 'on_bill',
          lines: priced.length,
          totalCents: total,
        },
      });
      return orderId;
    });
    const order = await this.getById(id);
    await this.announceOne(order);
    return order;
  }

  /** An accepted "on the bill" order is paid at the desk before the session ends. */
  async pay(id: string, input: OrderPay, actor: SaleActor): Promise<StationOrder> {
    await withTransaction(this.pool, async (client) => {
      const row = await this.lock(client, id);
      if (row.status !== 'accepted') throw conflict(`Order is ${row.status}, not on the bill`);
      const customerId = input.customerId === undefined ? row.customer_id : input.customerId;
      await this.sellInTransaction(client, row, input.payments, customerId, actor, 'pay');
    });
    const order = await this.getById(id);
    await this.announceOne(order);
    return order;
  }

  /**
   * The preparation check (0.13.0): after accepting, the desk scans every line (exact quantity,
   * right product) or confirms it by hand. Stored per line for the audit trail; the PC is told the
   * order is on its way. Repeating it overwrites the previous check (a second pass after a fix).
   */
  async prepare(id: string, input: OrderPrepare, actor: AuditActor): Promise<StationOrder> {
    await withTransaction(this.pool, async (client) => {
      const row = await this.lock(client, id);
      if (!['accepted', 'paid', 'billed'].includes(row.status))
        throw conflict(`Order is ${row.status} — only accepted orders are prepared`, {
          code: 'not_accepted',
        });
      // Exactly once: the verification record and the "on its way" push are not repeatable.
      if (row.prepared_at)
        throw conflict('Order was already prepared', { code: 'already_prepared' });
      const known = new Map(row.items.map((i) => [i.id, i]));
      for (const line of input.items) {
        if (!known.has(line.itemId)) throw notFound('Order line');
      }
      const seen = new Set<number>();
      for (const line of input.items) {
        if (seen.has(line.itemId)) throw badRequest('Duplicate order line', { code: 'DUPLICATE' });
        seen.add(line.itemId);
        await client.query(
          `UPDATE station_order_items SET verified_milli = $2, verification = $3 WHERE id = $1 AND order_id = $4`,
          [line.itemId, line.verifiedMilli, line.verification, id],
        );
      }
      await client.query(
        `UPDATE station_orders SET prepared_at = now(), prepared_by = $2 WHERE id = $1`,
        [id, actor.userId ?? null],
      );
      const scanned = input.items.filter((i) => i.verification === 'scan').length;
      await recordAudit(client, actor, {
        action: 'order.prepare',
        entityType: 'station_order',
        entityId: id,
        details: {
          lines: input.items.length,
          scanned,
          manual: input.items.length - scanned,
          short: input.items.filter(
            (i) => i.verifiedMilli < Number(known.get(i.itemId)?.quantity_milli ?? 0),
          ).length,
        },
      });
    });
    const order = await this.getById(id);
    await this.announceOne(order);
    return order;
  }

  async reject(id: string, actor: AuditActor, reason: string | null): Promise<StationOrder> {
    await withTransaction(this.pool, async (client) => {
      const row = await this.lock(client, id);
      if (row.status !== 'pending') throw conflict(`Order is already ${row.status}`);
      await client.query(
        `UPDATE station_orders SET status = 'rejected', reason = $2, decided_at = now(), decided_by = $3 WHERE id = $1`,
        [id, reason, actor.userId ?? null],
      );
      await recordAudit(client, actor, {
        action: 'order.reject',
        entityType: 'station_order',
        entityId: id,
        details: { reason },
      });
    });
    const order = await this.getById(id);
    await this.announceOne(order);
    return order;
  }

  /** Write off an accepted order that will not be paid (nothing was sold, nothing moves). */
  async void(id: string, actor: AuditActor, reason: string): Promise<StationOrder> {
    await withTransaction(this.pool, async (client) => {
      const row = await this.lock(client, id);
      if (row.status !== 'accepted') throw conflict(`Order is ${row.status}, not on the bill`);
      await client.query(
        `UPDATE station_orders SET status = 'void', reason = $2, settled_at = now() WHERE id = $1`,
        [id, reason],
      );
      await recordAudit(client, actor, {
        action: 'order.void',
        entityType: 'station_order',
        entityId: id,
        details: { reason, totalCents: Number(row.total_cents) },
      });
    });
    const order = await this.getById(id);
    await this.announceOne(order);
    return order;
  }

  // ─── Session end hook (SessionOrdersHook) ───────────────────────────────────

  async openLinesForSession(client: DbClient, sessionId: string): Promise<OrderLineForSale[]> {
    const r = await client.query<{
      item_id: string | number;
      order_id: string;
      product_id: string;
      name: string;
      quantity_milli: string | number;
      unit_price_cents: string | number;
      regular_unit_price_cents: string | number;
      promo_allow_on_credit: boolean;
      line_total_cents: string | number;
      track_stock: boolean;
      allow_negative_stock: boolean;
      average_cost_cents: string | number;
      purchase_cost_cents: string | number;
      average_cost_mills: string | number;
      purchase_cost_mills: string | number;
      added_at: Date;
    }>(
      `SELECT i.id AS item_id, i.order_id, i.product_id, i.name, i.quantity_milli, i.unit_price_cents, i.line_total_cents,
              i.regular_unit_price_cents, i.promo_allow_on_credit,
              p.track_stock, p.allow_negative_stock, p.average_cost_cents, p.purchase_cost_cents,
              p.average_cost_mills, p.purchase_cost_mills,
              COALESCE(o.decided_at, o.requested_at) AS added_at
         FROM station_orders o
         JOIN station_order_items i ON i.order_id = o.id
         JOIN products p ON p.id = i.product_id
        WHERE o.session_id = $1 AND o.status = 'accepted'
        -- 0.40.0: in the order the products came onto the bill (an order from the PC counts from
        -- the moment the desk accepted it): the payment window and the receipt list them so,
        -- each with that time.
        ORDER BY COALESCE(o.decided_at, o.requested_at), o.requested_at, i.id
        FOR UPDATE OF o`,
      [sessionId],
    );
    return r.rows.map((l) => ({
      itemId: Number(l.item_id),
      orderId: l.order_id,
      productId: l.product_id,
      name: l.name,
      quantityMilli: Number(l.quantity_milli),
      unitPriceCents: Number(l.unit_price_cents),
      lineTotalCents: Number(l.line_total_cents),
      regularUnitPriceCents: Number(l.regular_unit_price_cents),
      promoAllowOnCredit: l.promo_allow_on_credit,
      trackStock: l.track_stock,
      allowNegative: l.allow_negative_stock,
      unitCostCents: millsToCents(Number(l.average_cost_mills) || Number(l.purchase_cost_mills)),
      unitCostMills: Number(l.average_cost_mills) || Number(l.purchase_cost_mills),
      addedAt: l.added_at,
    }));
  }

  async markBilled(
    client: DbClient,
    orderIds: string[],
    saleId: string,
    actor: AuditActor,
  ): Promise<void> {
    const r = await client.query(
      `UPDATE station_orders SET status = 'billed', sale_id = $2, settled_at = now()
        WHERE id = ANY($1::uuid[]) AND status = 'accepted'`,
      [orderIds, saleId],
    );
    if (r.rowCount !== orderIds.length)
      throw conflict('An order changed while the bill was settled');
    for (const id of orderIds) {
      await recordAudit(client, actor, {
        action: 'order.bill',
        entityType: 'station_order',
        entityId: id,
        details: { saleId },
      });
    }
  }

  async announce(orderIds: string[]): Promise<void> {
    for (const id of orderIds) {
      const order = await this.getById(id).catch(() => null);
      if (order) await this.announceOne(order);
    }
  }

  // ─── Internals ───────────────────────────────────────────────────────────────

  /**
   * 0.33.4: a product that may not go below zero cannot be put on a PC's bill beyond its stock.
   * The stock moves only when the bill is paid, so what already waits on the bills (accepted
   * orders, not sold yet) counts as taken. The product rows must be locked by the caller.
   * Throws `409 out_of_stock` with what is still free (`availableMilli`).
   */
  private async assertStockForBill(
    client: DbClient,
    lines: { product: MenuProductRow; quantityMilli: number }[],
    exceptOrderId: string | null = null,
  ): Promise<void> {
    const limited = lines.filter((l) => l.product.track_stock && !l.product.allow_negative_stock);
    if (limited.length === 0) return;
    const promised = await client.query<{ product_id: string; promised: string | number }>(
      `SELECT i.product_id, COALESCE(SUM(i.quantity_milli), 0)::bigint AS promised
         FROM station_order_items i JOIN station_orders o ON o.id = i.order_id
        WHERE o.status = 'accepted' AND i.product_id = ANY($1::uuid[])
          AND ($2::uuid IS NULL OR o.id <> $2)
        GROUP BY i.product_id`,
      [limited.map((l) => l.product.id), exceptOrderId],
    );
    const taken = new Map(promised.rows.map((r) => [r.product_id, Number(r.promised)]));
    for (const l of limited) {
      const free = Math.max(0, Number(l.product.stock_milli) - (taken.get(l.product.id) ?? 0));
      if (l.quantityMilli > free) {
        throw new AppError(
          409,
          'out_of_stock',
          free > 0
            ? `Only ${free / 1000} of ${l.product.name} left in stock`
            : `${l.product.name} is out of stock`,
          {
            code: 'INSUFFICIENT_STOCK',
            productId: l.product.id,
            productName: l.product.name,
            availableMilli: free,
            requestedMilli: l.quantityMilli,
          },
        );
      }
    }
  }

  private async lock(client: DbClient, id: string): Promise<OrderRow> {
    const r = await client.query<OrderRow>(`${ORDER_SELECT} WHERE o.id = $1 FOR UPDATE OF o`, [id]);
    if (!r.rows[0]) throw notFound('Order');
    return r.rows[0];
  }

  /** Records the POS sale for an order and marks it paid — inside the caller's transaction. */
  private async sellInTransaction(
    client: DbClient,
    row: OrderRow,
    payments: OrderAccept['payments'] & {},
    customerId: string | null,
    actor: SaleActor,
    action: 'accept' | 'pay',
  ): Promise<void> {
    if (!actor.permissions.has('pos.sell')) throw forbidden('Missing permission: pos.sell');
    const creditSale = payments.some(
      (payment) => payment.method === 'credit' && payment.amountCents > 0,
    );
    const fixedPrices = new Map(
      row.items.map((item) => [
        item.product_id,
        creditSale && !item.promo_allow_on_credit
          ? Number(item.regular_unit_price_cents)
          : Number(item.unit_price_cents),
      ]),
    );
    const total = row.items.reduce(
      (sum, item) =>
        sum + Math.round((fixedPrices.get(item.product_id)! * Number(item.quantity_milli)) / 1000),
      0,
    );
    if (total > 0 && !payments.length)
      throw badRequest('A payment is required to record the sale', { code: 'PAYMENT' });
    const sale = await this.sales.createInTransaction(
      client,
      {
        items: row.items.map((i) => ({
          productId: i.product_id,
          quantityMilli: Number(i.quantity_milli),
          discountCents: 0,
          addonIds: [],
        })),
        discountCents: 0,
        customerId,
        notes: `${row.station_code} · order #${row.number}`,
        clientRequestId: `order:${row.id}`,
        staff: false,
        payments: total > 0 ? payments : [],
        // An order never holds internet access (see `addToSession`), so there is no code to show.
        accessCodes: false,
      },
      actor,
      { fixedPrices },
    );
    for (const item of row.items) {
      const price = fixedPrices.get(item.product_id)!;
      await client.query(
        `UPDATE station_order_items SET paid_unit_price_cents = $2, paid_line_total_cents = $3 WHERE id = $1`,
        [item.id, price, Math.round((price * Number(item.quantity_milli)) / 1000)],
      );
    }
    // 0.40.0: an order that stood on the PC's bill and is paid at the desk now — its products
    // were taken when the desk put them on the bill, not at this payment, and the lines of this
    // sale keep that moment. An order paid in the very step it was added or accepted has none:
    // there the time of the sale is the time of the product (`now()` is the transaction's).
    await client.query(
      `UPDATE sale_items si SET added_at = o.decided_at
         FROM station_orders o
        WHERE o.id = $1 AND si.sale_id = $2 AND si.product_id IS NOT NULL
          AND o.status = 'accepted' AND o.decided_at < now()`,
      [row.id, sale.id],
    );
    await client.query(
      `UPDATE station_orders SET status = 'paid', settlement = COALESCE(settlement, 'pay_now'), sale_id = $2, customer_id = $3, total_cents = $5,
              decided_at = COALESCE(decided_at, now()), decided_by = COALESCE(decided_by, $4), settled_at = now()
        WHERE id = $1`,
      [row.id, sale.id, customerId, actor.userId, total],
    );
    await recordAudit(client, actor, {
      action: action === 'accept' ? 'order.accept' : 'order.pay',
      entityType: 'station_order',
      entityId: row.id,
      details: { settlement: 'pay_now', saleId: sale.id, totalCents: total },
    });
  }

  private async announceOne(order: StationOrder): Promise<void> {
    this.hub.broadcastToAdmins('order.changed', order);
    const presence = this.hub.listDevices().find((d) => d.stationId === order.stationId);
    if (presence && presence.socket.readyState === presence.socket.OPEN) {
      const message: ServerOrderUpdate = { type: 'server.order', order: toPush(order) };
      presence.socket.send(JSON.stringify(message));
    }
    await this.stations.broadcastStation(order.stationId);
  }
}
