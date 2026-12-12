/**
 * Memberships (0.42.0): the levels the owner defines and what a customer who holds one gets.
 *
 *  • A level (`membership_types`) has a price, a duration and three things it gives: its own
 *    price for an hour at a PC, a percentage off products at the till, and one free internet
 *    code a day. What it gives is read from the level when it is needed — changing a level
 *    changes it for everyone who holds it.
 *  • A customer holds a level from `membership_since` up to and including `membership_until`
 *    (no end when null), counted in the shop's own days (`shop_today()`). It gets there by a sale
 *    (a membership line, see `SalesService`) or by hand (the customer form).
 *  • `customer_memberships` is how it came to be: one row every time, with what the customer had
 *    before — a refund of the sale puts that back.
 *
 * The sales and the sessions ask this service what a customer gets; nothing here moves money.
 */
import {
  MEMBERSHIP_DURATION_MAX,
  membershipEndDate,
  membershipPeriod,
  type CustomerMembershipEntry,
  type MembershipDurationUnit,
  type MembershipPeriod,
  type MembershipTypePatch,
  type MembershipTypeRequest,
  type MembershipTypeSummary,
} from '@likapcs/shared';
import type { DbClient, DbPool, Queryable } from '../db/pool.js';
import { withTransaction } from '../db/pool.js';
import { badRequest, conflict, notFound } from '../errors.js';
import { recordAudit, type AuditActor } from './audit.js';

interface TypeRow {
  id: string;
  name: string;
  color: string;
  price_cents: string;
  duration_count: number;
  duration_unit: MembershipDurationUnit;
  pc_rate_cents_per_hour: string | null;
  product_discount_bp: number;
  wifi_product_id: string | null;
  wifi_product_name: string | null;
  is_active: boolean;
  sort_order: number;
  active_members: number;
  created_at: Date;
  updated_at: Date;
}

const TYPE_SELECT = `
  SELECT t.id, t.name, t.color, t.price_cents::text, t.duration_count, t.duration_unit,
         t.pc_rate_cents_per_hour::text, t.product_discount_bp, t.wifi_product_id,
         wp.name AS wifi_product_name, t.is_active, t.sort_order,
         (SELECT count(*) FROM customers c
           WHERE c.membership_type_id = t.id AND c.status <> 'archived'
             AND (c.membership_until IS NULL OR c.membership_until >= shop_today()))::int AS active_members,
         t.created_at, t.updated_at
    FROM membership_types t LEFT JOIN products wp ON wp.id = t.wifi_product_id`;

function toType(r: TypeRow): MembershipTypeSummary {
  return {
    id: r.id,
    name: r.name,
    color: r.color,
    priceCents: Number(r.price_cents),
    durationCount: r.duration_count,
    durationUnit: r.duration_unit,
    pcRateCentsPerHour: r.pc_rate_cents_per_hour === null ? null : Number(r.pc_rate_cents_per_hour),
    productDiscountBp: r.product_discount_bp,
    wifiProductId: r.wifi_product_id,
    wifiProductName: r.wifi_product_name,
    isActive: r.is_active,
    sortOrder: r.sort_order,
    activeMembers: r.active_members,
    createdAt: r.created_at.toISOString(),
    updatedAt: r.updated_at.toISOString(),
  };
}

/** What a membership that is valid today gives — as the sales and the sessions need it. */
export interface MemberBenefits {
  typeId: string;
  typeName: string;
  /** The last valid day; null = no end. */
  until: string | null;
  pcRateCentsPerHour: number | null;
  productDiscountBp: number;
  wifiProductId: string | null;
}

/** What the customer holds, as stored on the customer row. */
interface HeldRow {
  membership_type_id: string | null;
  membership: string | null;
  membership_since: string | null;
  membership_until: string | null;
  today: string;
}

/** A membership line of a sale, checked and dated, before anything is written. */
export interface PlannedMembership {
  type: MembershipTypeSummary;
  period: MembershipPeriod;
}

export class MembershipsService {
  constructor(private readonly pool: DbPool) {}

  // ─── Levels ──────────────────────────────────────────────────────────────────

  async listTypes(
    opts: { activeOnly?: boolean } = {},
    db: Queryable = this.pool,
  ): Promise<MembershipTypeSummary[]> {
    const r = await db.query<TypeRow>(
      `${TYPE_SELECT} ${opts.activeOnly ? 'WHERE t.is_active' : ''}
        ORDER BY t.sort_order, t.price_cents, lower(t.name)`,
    );
    return r.rows.map(toType);
  }

  async getType(id: string, db: Queryable = this.pool): Promise<MembershipTypeSummary> {
    const r = await db.query<TypeRow>(`${TYPE_SELECT} WHERE t.id = $1`, [id]);
    if (!r.rows[0]) throw notFound('Membership type');
    return toType(r.rows[0]);
  }

  async createType(
    input: MembershipTypeRequest,
    actor: AuditActor,
  ): Promise<MembershipTypeSummary> {
    const id = await withTransaction(this.pool, async (client) => {
      await this.assertWifiProduct(client, input.wifiProductId);
      const r = await client
        .query<{ id: string }>(
          `INSERT INTO membership_types (name, color, price_cents, duration_count, duration_unit,
             pc_rate_cents_per_hour, product_discount_bp, wifi_product_id, is_active, sort_order, created_by)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
          [
            input.name,
            input.color.toLowerCase(),
            input.priceCents,
            input.durationCount,
            input.durationUnit,
            input.pcRateCentsPerHour,
            input.productDiscountBp,
            input.wifiProductId,
            input.isActive,
            input.sortOrder,
            actor.userId ?? null,
          ],
        )
        .catch(nameTaken);
      await recordAudit(client, actor, {
        action: 'membership_type.create',
        entityType: 'membership_type',
        entityId: r.rows[0]!.id,
        details: { ...input },
      });
      return r.rows[0]!.id;
    });
    return this.getType(id);
  }

  async updateType(
    id: string,
    patch: MembershipTypePatch,
    actor: AuditActor,
  ): Promise<MembershipTypeSummary> {
    await withTransaction(this.pool, async (client) => {
      const current = await client.query<{
        duration_count: number;
        duration_unit: MembershipDurationUnit;
      }>('SELECT duration_count, duration_unit FROM membership_types WHERE id = $1 FOR UPDATE', [
        id,
      ]);
      if (!current.rows[0]) throw notFound('Membership type');
      // The duration is checked as a whole: the count against the unit it ends up with.
      const count = patch.durationCount ?? current.rows[0].duration_count;
      const unit = patch.durationUnit ?? current.rows[0].duration_unit;
      if (count > MEMBERSHIP_DURATION_MAX[unit])
        throw badRequest('A membership lasts ten years at most', { field: 'durationCount' });
      if (patch.wifiProductId) await this.assertWifiProduct(client, patch.wifiProductId);
      await client
        .query(
          `UPDATE membership_types SET
              name = COALESCE($2, name),
              color = COALESCE($3, color),
              price_cents = COALESCE($4, price_cents),
              duration_count = COALESCE($5, duration_count),
              duration_unit = COALESCE($6, duration_unit),
              pc_rate_cents_per_hour = CASE WHEN $7::boolean THEN $8::bigint ELSE pc_rate_cents_per_hour END,
              product_discount_bp = COALESCE($9, product_discount_bp),
              wifi_product_id = CASE WHEN $10::boolean THEN $11::uuid ELSE wifi_product_id END,
              is_active = COALESCE($12, is_active),
              sort_order = COALESCE($13, sort_order)
            WHERE id = $1`,
          [
            id,
            patch.name ?? null,
            patch.color?.toLowerCase() ?? null,
            patch.priceCents ?? null,
            patch.durationCount ?? null,
            patch.durationUnit ?? null,
            patch.pcRateCentsPerHour !== undefined,
            patch.pcRateCentsPerHour ?? null,
            patch.productDiscountBp ?? null,
            patch.wifiProductId !== undefined,
            patch.wifiProductId ?? null,
            patch.isActive ?? null,
            patch.sortOrder ?? null,
          ],
        )
        .catch(nameTaken);
      // The customers' label follows the level's name.
      if (patch.name !== undefined) {
        await client.query(
          'UPDATE customers SET membership = $2 WHERE membership_type_id = $1 AND membership IS DISTINCT FROM $2',
          [id, patch.name],
        );
      }
      await recordAudit(client, actor, {
        action: 'membership_type.update',
        entityType: 'membership_type',
        entityId: id,
        details: { ...patch },
      });
    });
    return this.getType(id);
  }

  /**
   * Removes a level nobody ever held. One that was sold or given stays — it is part of what
   * those customers bought — and is taken off sale instead (`isActive: false`).
   */
  async deleteType(id: string, actor: AuditActor): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      const found = await client.query<{ name: string }>(
        'SELECT name FROM membership_types WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (!found.rows[0]) throw notFound('Membership type');
      const used = await client.query(
        `SELECT 1 FROM customers WHERE membership_type_id = $1
         UNION ALL SELECT 1 FROM customer_memberships WHERE membership_type_id = $1 LIMIT 1`,
        [id],
      );
      if (used.rowCount)
        throw conflict(
          `${found.rows[0].name} was sold or given to customers: take it off sale instead of deleting it`,
          { code: 'MEMBERSHIP_TYPE_IN_USE' },
        );
      await client.query('DELETE FROM membership_types WHERE id = $1', [id]);
      await recordAudit(client, actor, {
        action: 'membership_type.delete',
        entityType: 'membership_type',
        entityId: id,
        details: { name: found.rows[0].name },
        severity: 'warning',
      });
    });
  }

  /** The free package of a level must be an internet access package that is on sale. */
  private async assertWifiProduct(db: Queryable, productId: string | null): Promise<void> {
    if (!productId) return;
    const r = await db.query<{ kind: string; is_active: boolean; name: string }>(
      'SELECT kind, is_active, name FROM products WHERE id = $1',
      [productId],
    );
    const p = r.rows[0];
    if (!p) throw badRequest('The internet package was not found', { field: 'wifiProductId' });
    if (p.kind !== 'internet_access')
      throw badRequest(`${p.name} is not an internet access package`, {
        field: 'wifiProductId',
        code: 'MEMBER_WIFI_NOT_INTERNET',
      });
    if (!p.is_active) throw badRequest(`${p.name} is archived`, { field: 'wifiProductId' });
  }

  // ─── What a customer gets ────────────────────────────────────────────────────

  /** The benefits of the membership the customer holds today; null when there is none. */
  async benefitsOf(
    customerId: string | null | undefined,
    db: Queryable = this.pool,
  ): Promise<MemberBenefits | null> {
    if (!customerId) return null;
    const r = await db.query<{
      id: string;
      name: string;
      until: string | null;
      pc_rate_cents_per_hour: string | null;
      product_discount_bp: number;
      wifi_product_id: string | null;
    }>(
      `SELECT t.id, t.name, to_char(c.membership_until, 'YYYY-MM-DD') AS until,
              t.pc_rate_cents_per_hour::text, t.product_discount_bp, t.wifi_product_id
         FROM customers c JOIN membership_types t ON t.id = c.membership_type_id
        WHERE c.id = $1 AND (c.membership_until IS NULL OR c.membership_until >= shop_today())`,
      [customerId],
    );
    const row = r.rows[0];
    if (!row) return null;
    return {
      typeId: row.id,
      typeName: row.name,
      until: row.until,
      pcRateCentsPerHour:
        row.pc_rate_cents_per_hour === null ? null : Number(row.pc_rate_cents_per_hour),
      productDiscountBp: row.product_discount_bp,
      wifiProductId: row.wifi_product_id,
    };
  }

  /** Every time the customer got a level, newest first. */
  async history(customerId: string): Promise<CustomerMembershipEntry[]> {
    const r = await this.pool.query<{
      id: string;
      membership_type_id: string | null;
      type_name: string;
      starts_on: string;
      ends_on: string | null;
      price_cents: string;
      source: 'sale' | 'manual';
      sale_id: string | null;
      receipt_no: string | null;
      cancelled_at: Date | null;
      created_by_name: string | null;
      created_at: Date;
    }>(
      `SELECT m.id, m.membership_type_id, m.type_name, to_char(m.starts_on, 'YYYY-MM-DD') AS starts_on,
              to_char(m.ends_on, 'YYYY-MM-DD') AS ends_on, m.price_cents::text, m.source, m.sale_id,
              s.receipt_no, m.cancelled_at, u.full_name AS created_by_name, m.created_at
         FROM customer_memberships m
         LEFT JOIN sales s ON s.id = m.sale_id
         LEFT JOIN users u ON u.id = m.created_by
        WHERE m.customer_id = $1 ORDER BY m.created_at DESC, m.id LIMIT 200`,
      [customerId],
    );
    return r.rows.map((m) => ({
      id: m.id,
      typeId: m.membership_type_id,
      typeName: m.type_name,
      startsOn: m.starts_on,
      endsOn: m.ends_on,
      priceCents: Number(m.price_cents),
      source: m.source,
      saleId: m.sale_id,
      receiptNo: m.receipt_no,
      cancelledAt: m.cancelled_at ? m.cancelled_at.toISOString() : null,
      createdByName: m.created_by_name,
      createdAt: m.created_at.toISOString(),
    }));
  }

  private async held(client: DbClient, customerId: string): Promise<HeldRow> {
    const r = await client.query<HeldRow>(
      `SELECT membership_type_id, membership, to_char(membership_since, 'YYYY-MM-DD') AS membership_since,
              to_char(membership_until, 'YYYY-MM-DD') AS membership_until,
              to_char(shop_today(), 'YYYY-MM-DD') AS today
         FROM customers WHERE id = $1 FOR UPDATE`,
      [customerId],
    );
    if (!r.rows[0]) throw notFound('Customer');
    return r.rows[0];
  }

  // ─── Sold at the till ────────────────────────────────────────────────────────

  /**
   * Checks a membership line of a sale and dates it: the level must be on sale, the sale must
   * have a customer, and the customer must not already hold this very level with no end.
   */
  async planSale(
    client: DbClient,
    input: { customerId: string | null | undefined; typeId: string },
  ): Promise<PlannedMembership> {
    if (!input.customerId)
      throw conflict('A membership is sold to a customer: choose one first', {
        code: 'MEMBERSHIP_NEEDS_CUSTOMER',
        field: 'customerId',
      });
    const type = await this.getType(input.typeId, client);
    if (!type.isActive)
      throw conflict(`${type.name} is not on sale any more`, {
        code: 'MEMBERSHIP_TYPE_INACTIVE',
        membershipTypeId: type.id,
      });
    const held = await this.held(client, input.customerId);
    const period = membershipPeriod({
      today: held.today,
      current: { typeId: held.membership_type_id, until: held.membership_until },
      typeId: type.id,
      durationCount: type.durationCount,
      durationUnit: type.durationUnit,
    });
    if (!period)
      throw conflict(`This customer already holds ${type.name} with no end date`, {
        code: 'MEMBERSHIP_NO_END',
        membershipTypeId: type.id,
      });
    return { type, period };
  }

  /** The membership line was paid: the customer holds the level, and the history says how. */
  async applySale(
    client: DbClient,
    input: {
      customerId: string;
      planned: PlannedMembership;
      saleId: string;
      saleItemId: number;
      priceCents: number;
      actor: AuditActor;
    },
  ): Promise<void> {
    const held = await this.held(client, input.customerId);
    const { type, period } = input.planned;
    await client.query(
      `INSERT INTO customer_memberships (customer_id, membership_type_id, type_name, starts_on, ends_on,
         price_cents, source, sale_id, sale_item_id, previous, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, 'sale', $7, $8, $9::jsonb, $10)`,
      [
        input.customerId,
        type.id,
        type.name,
        period.startsOn,
        period.endsOn,
        input.priceCents,
        input.saleId,
        input.saleItemId,
        JSON.stringify(previousOf(held)),
        input.actor.userId ?? null,
      ],
    );
    await client.query(
      `UPDATE customers SET membership_type_id = $2, membership = $3, membership_since = $4, membership_until = $5
        WHERE id = $1`,
      [
        input.customerId,
        type.id,
        type.name,
        // Added to the end of the same level: it began when that one began.
        period.renewal ? (held.membership_since ?? period.startsOn) : period.startsOn,
        period.endsOn,
      ],
    );
    await recordAudit(client, input.actor, {
      action: 'membership.sold',
      entityType: 'customer',
      entityId: input.customerId,
      details: {
        typeId: type.id,
        typeName: type.name,
        startsOn: period.startsOn,
        endsOn: period.endsOn,
        renewal: period.renewal,
        priceCents: input.priceCents,
        saleId: input.saleId,
      },
    });
  }

  /**
   * The sale line that sold a membership is refunded: that period no longer counts. The customer
   * gets back what he held before it — unless something else changed his membership since, in
   * which case only the history row is taken back.
   */
  async cancelForSaleItem(client: DbClient, saleItemId: number, actor: AuditActor): Promise<void> {
    const rows = await client.query<{
      id: string;
      customer_id: string;
      membership_type_id: string | null;
      type_name: string;
      ends_on: string | null;
      previous: PreviousMembership | null;
    }>(
      `SELECT id, customer_id, membership_type_id, type_name, to_char(ends_on, 'YYYY-MM-DD') AS ends_on, previous
         FROM customer_memberships WHERE sale_item_id = $1 AND cancelled_at IS NULL FOR UPDATE`,
      [saleItemId],
    );
    for (const row of rows.rows) {
      await client.query(
        'UPDATE customer_memberships SET cancelled_at = now(), cancelled_by = $2 WHERE id = $1',
        [row.id, actor.userId ?? null],
      );
      const held = await this.held(client, row.customer_id);
      const stillThis =
        held.membership_type_id === row.membership_type_id && held.membership_until === row.ends_on;
      if (stillThis) {
        const prev = row.previous ?? { typeId: null, name: null, since: null, until: null };
        // A level that was deleted meanwhile cannot be given back; its name stays as a label.
        const exists = prev.typeId
          ? (await client.query('SELECT 1 FROM membership_types WHERE id = $1', [prev.typeId]))
              .rowCount
          : 0;
        await client.query(
          `UPDATE customers SET membership_type_id = $2, membership = $3, membership_since = $4, membership_until = $5
            WHERE id = $1`,
          [row.customer_id, exists ? prev.typeId : null, prev.name, prev.since, prev.until],
        );
      }
      await recordAudit(client, actor, {
        action: 'membership.cancelled',
        entityType: 'customer',
        entityId: row.customer_id,
        details: { typeName: row.type_name, saleItemId, restored: stillThis },
        severity: 'warning',
      });
    }
  }

  // ─── Set by hand ─────────────────────────────────────────────────────────────

  /**
   * The level of a customer set in the customer form — no sale, no money. `until` left out:
   * the level's own duration from today (or the date the customer already has, when the level
   * does not change); null: no end. `typeId` null takes the level away.
   */
  async setManually(
    client: DbClient,
    input: {
      customerId: string;
      typeId: string | null;
      until?: string | null;
      actor: AuditActor;
    },
  ): Promise<void> {
    const held = await this.held(client, input.customerId);
    if (input.typeId === null) {
      if (held.membership_type_id === null) return;
      // The level goes, and with it the label that was its name and the date it ran to — unless
      // the form sent a date of its own with a text of its own (the old free-text label).
      const level = await client.query<{ name: string }>(
        'SELECT name FROM membership_types WHERE id = $1',
        [held.membership_type_id],
      );
      await client.query(
        `UPDATE customers SET membership_type_id = NULL, membership_since = NULL,
                membership = CASE WHEN membership IS NOT DISTINCT FROM $2 THEN NULL ELSE membership END,
                membership_until = CASE WHEN $3::boolean THEN membership_until ELSE NULL END
          WHERE id = $1`,
        [input.customerId, level.rows[0]?.name ?? null, input.until != null],
      );
      await recordAudit(client, input.actor, {
        action: 'membership.removed',
        entityType: 'customer',
        entityId: input.customerId,
        details: { typeName: level.rows[0]?.name ?? null, until: held.membership_until },
        severity: 'warning',
      });
      return;
    }
    const type = await this.getType(input.typeId, client);
    const same = held.membership_type_id === type.id;
    if (!same && !type.isActive)
      throw conflict(`${type.name} is not on sale any more`, {
        code: 'MEMBERSHIP_TYPE_INACTIVE',
        field: 'membershipTypeId',
      });
    const until =
      input.until !== undefined
        ? input.until
        : same
          ? held.membership_until
          : membershipEndDate(held.today, type.durationCount, type.durationUnit);
    const since = same ? (held.membership_since ?? held.today) : held.today;
    const unchanged = same && until === held.membership_until && held.membership === type.name;
    await client.query(
      `UPDATE customers SET membership_type_id = $2, membership = $3, membership_since = $4, membership_until = $5
        WHERE id = $1`,
      [input.customerId, type.id, type.name, since, until],
    );
    if (unchanged) return;
    await recordAudit(client, input.actor, {
      action: 'membership.set',
      entityType: 'customer',
      entityId: input.customerId,
      details: {
        typeId: type.id,
        typeName: type.name,
        until,
        previousUntil: held.membership_until,
      },
    });
    await client.query(
      `INSERT INTO customer_memberships (customer_id, membership_type_id, type_name, starts_on, ends_on,
         price_cents, source, previous, created_by)
       VALUES ($1, $2, $3, $4, $5, 0, 'manual', $6::jsonb, $7)`,
      [
        input.customerId,
        type.id,
        type.name,
        // A date in the past (a membership entered as already run out) still begins before it ends.
        until !== null && until < since ? until : since,
        until,
        JSON.stringify(previousOf(held)),
        input.actor.userId ?? null,
      ],
    );
  }

  // ─── The free internet code of the day ───────────────────────────────────────

  /**
   * Whether this customer may take `productId` free right now: he holds a level that gives this
   * very package and today's code was not handed out yet. Throws 409 with why not.
   */
  async assertWifiFree(client: DbClient, customerId: string | null | undefined, productId: string) {
    const benefits = await this.benefitsOf(customerId, client);
    if (!customerId || !benefits || !benefits.wifiProductId)
      throw conflict('Free internet is for customers whose membership gives it', {
        code: 'MEMBER_WIFI_NOT_MEMBER',
      });
    if (benefits.wifiProductId !== productId)
      throw conflict('This is not the internet package the membership gives', {
        code: 'MEMBER_WIFI_OTHER_PRODUCT',
      });
    const used = await client.query(
      'SELECT 1 FROM membership_wifi_grants WHERE customer_id = $1 AND day = shop_today()',
      [customerId],
    );
    if (used.rowCount) throw wifiUsed();
    return benefits;
  }

  /** Today's free code went out on this sale line. The table allows one a day; a race loses here. */
  async recordWifi(
    client: DbClient,
    input: {
      customerId: string;
      productId: string;
      saleId: string;
      saleItemId: number;
      actor: AuditActor;
    },
  ): Promise<void> {
    await client
      .query(
        `INSERT INTO membership_wifi_grants (customer_id, day, product_id, sale_id, sale_item_id, created_by)
         VALUES ($1, shop_today(), $2, $3, $4, $5)`,
        [
          input.customerId,
          input.productId,
          input.saleId,
          input.saleItemId,
          input.actor.userId ?? null,
        ],
      )
      .catch((err: { code?: string }) => {
        if (err.code === '23505') throw wifiUsed();
        throw err;
      });
  }
}

interface PreviousMembership {
  typeId: string | null;
  name: string | null;
  since: string | null;
  until: string | null;
}

const previousOf = (held: HeldRow): PreviousMembership => ({
  typeId: held.membership_type_id,
  name: held.membership,
  since: held.membership_since,
  until: held.membership_until,
});

const wifiUsed = () =>
  conflict("Today's free internet code was already given to this customer", {
    code: 'MEMBER_WIFI_USED',
  });

function nameTaken(err: { code?: string; constraint?: string }): never {
  if (err.code === '23505')
    throw conflict('A membership with this name already exists', {
      field: 'name',
      code: 'MEMBERSHIP_NAME_TAKEN',
    });
  throw err;
}
