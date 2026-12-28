/**
 * Ads — the owner-curated slideshow on the customer screens (Admin › Ads, migration 0016).
 *
 * Two kinds: `product` (a product, optionally with a promo price) and `custom` (a free slide:
 * title, text, picture). The same table drives two things:
 *   * `clientFeed()` — what LIKApcs-Client shows: enabled ads inside their schedule; product ads
 *     only while the product is active (archived ones drop out by themselves — being out of stock
 *     does *not* hide an ad since 0.7.1, the Admin merely flags it). Ordered by hand
 *     (`sort_order`). Each item carries its theme and its own duration (0017).
 *   * the **promo price** the POS charges: `ACTIVE_PROMO_SQL` is the single definition of "a
 *     promo is live", used by the catalogue (`ProductSummary.promoPriceCents`) and by
 *     `SalesService.loadProducts`, so the shelf, the screen and the receipt always agree.
 *
 * Albums (0.12.0, `ad_albums`): a named group of slides with its own look (layout, grid, picture
 * fit, caption, style, interval, shuffle — each nullable = the owner's default). The feed groups
 * the live slides album by album (slides without an album first, then the albums in their order);
 * the PC plays one album completely, then the next, and starts over. A switched-off album takes
 * all of its slides off the screens (`album_off`).
 *
 * Every change calls `onChange` so the server can push `server.display` to the PCs — they refetch
 * the feed within a second, no reconnect needed.
 */
import type {
  AdAlbumInput,
  AdAlbumPatch,
  AdAlbumSummary,
  AdBulkResult,
  AdInput,
  AdPatch,
  AdState,
  AdStyle,
  AdSummary,
  AdTheme,
  ClientAdAlbum,
  ClientAdItem,
  ClientAdsFeed,
} from '@likapcs/shared';
import type { DbPool, Queryable } from '../db/pool.js';
import { withTransaction } from '../db/pool.js';
import { badRequest, conflict, notFound } from '../errors.js';
import { recordAudit, type AuditActor } from './audit.js';
import { ProductImageStore } from './product-images.js';
import type { AdVideoStore } from './ad-videos.js';

/**
 * Promo price of product `p` (alias of the `products` row) if an enabled product ad with a promo
 * is live right now — NULL otherwise. A promo never goes above the regular price even if the
 * product was repriced later.
 */
export const ACTIVE_PROMO_SQL = (p = 'p') => `COALESCE((
  SELECT d.price_cents FROM product_discounts d
   WHERE d.product_id = ${p}.id AND d.stopped_at IS NULL
     AND d.starts_at <= now() AND (d.ends_at IS NULL OR d.ends_at > now())
     AND d.price_cents < ${p}.selling_price_cents
   ORDER BY d.starts_at DESC, d.created_at DESC, d.id DESC LIMIT 1
), (
  SELECT a.promo_price_cents FROM ads a
   WHERE a.kind = 'product' AND a.product_id = ${p}.id AND a.enabled
     AND a.promo_price_cents IS NOT NULL AND a.promo_price_cents < ${p}.selling_price_cents
     AND (a.starts_at IS NULL OR a.starts_at <= now())
     AND (a.ends_at IS NULL OR a.ends_at > now())
     AND ${SCHEDULE_SQL('a')}
   LIMIT 1))`;

/** The active independent promotion's policy, matching ACTIVE_PROMO_SQL's precedence. */
export const ACTIVE_PROMO_CREDIT_SQL = (p = 'p') => `COALESCE((
  SELECT d.allow_on_credit FROM product_discounts d
   WHERE d.product_id = ${p}.id AND d.stopped_at IS NULL
     AND d.starts_at <= now() AND (d.ends_at IS NULL OR d.ends_at > now())
     AND d.price_cents < ${p}.selling_price_cents
   ORDER BY d.starts_at DESC, d.created_at DESC, d.id DESC LIMIT 1
), true)`;

/**
 * Weekly schedule (0.10.0) in SQL — the same rule as `withinSchedule()` below, evaluated at the
 * database session's local time, which `createPool` pins to the server process's time zone so
 * the two never disagree. Bit 0 of `days_mask` = Monday (ISO weekday 1).
 */
export const SCHEDULE_SQL = (a = 'a') => `(
  (${a}.days_mask::int & (1 << (EXTRACT(ISODOW FROM now())::int - 1))) <> 0
  AND (${a}.time_from IS NULL OR ${a}.time_to IS NULL OR
       CASE WHEN ${a}.time_from < ${a}.time_to
            THEN localtime >= ${a}.time_from AND localtime < ${a}.time_to
            ELSE localtime >= ${a}.time_from OR localtime < ${a}.time_to END))`;

interface AdRow {
  id: string;
  kind: 'product' | 'custom';
  product_id: string | null;
  product_name: string | null;
  product_sku: string | null;
  product_price_cents: string | null;
  product_in_stock: boolean | null;
  product_active: boolean | null;
  product_image_path: string | null;
  promo_price_cents: string | null;
  effective_promo_cents: string | null;
  title: string | null;
  body: string | null;
  image_path: string | null;
  badge: string | null;
  theme: AdTheme | null;
  duration_seconds: number | null;
  starts_at: Date | null;
  ends_at: Date | null;
  style: AdStyle | null;
  accent: string | null;
  cta: string | null;
  days_mask: number;
  time_from: string | null;
  time_to: string | null;
  weight: number;
  station_ids: string[] | null;
  video_path: string | null;
  album_id: string | null;
  /** null when the slide is in no album */
  album_enabled: boolean | null;
  enabled: boolean;
  sort_order: number;
  created_at: Date;
  updated_at: Date;
}

interface AlbumRow {
  id: string;
  name: string;
  layout: AdAlbumSummary['layout'];
  grid: AdAlbumSummary['grid'];
  image_fit: AdAlbumSummary['imageFit'];
  caption: AdAlbumSummary['caption'];
  style: AdAlbumSummary['style'];
  interval_seconds: number | null;
  shuffle: boolean | null;
  enabled: boolean;
  sort_order: number;
  ad_count: string;
  live_count: string;
  created_at: Date;
  updated_at: Date;
}

/** `HH:MM[:SS]` → minutes since midnight. */
function clockMinutes(value: string): number {
  const [h, m] = value.split(':').map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
}
/** Local-time weekly schedule check: weekday bit (Mon = 0) and the optional daily window (may wrap midnight). */
export function withinSchedule(
  row: { days_mask: number; time_from: string | null; time_to: string | null },
  now: Date,
): boolean {
  const mondayIndex = (now.getDay() + 6) % 7;
  if (!(row.days_mask & (1 << mondayIndex))) return false;
  if (!row.time_from || !row.time_to) return true;
  const from = clockMinutes(row.time_from);
  const to = clockMinutes(row.time_to);
  const minute = now.getHours() * 60 + now.getMinutes();
  return from < to ? minute >= from && minute < to : minute >= from || minute < to;
}

const AD_SELECT = `
  SELECT a.id, a.kind, a.product_id, p.name AS product_name, p.sku AS product_sku,
         p.selling_price_cents::text AS product_price_cents,
         CASE WHEN p.id IS NULL THEN NULL ELSE (NOT p.track_stock OR p.stock_milli > 0) END AS product_in_stock,
         p.is_active AS product_active, p.image_path AS product_image_path,
         a.promo_price_cents::text, ${ACTIVE_PROMO_SQL('p')}::text AS effective_promo_cents, a.title, a.body, a.image_path, a.badge, a.theme,
         a.duration_seconds, a.starts_at, a.ends_at, a.style, a.accent, a.cta, a.days_mask,
         to_char(a.time_from, 'HH24:MI') AS time_from, to_char(a.time_to, 'HH24:MI') AS time_to,
         a.weight, a.station_ids, a.video_path, a.album_id, al.enabled AS album_enabled,
         a.enabled, a.sort_order, a.created_at, a.updated_at
    FROM ads a
    LEFT JOIN products p ON p.id = a.product_id
    LEFT JOIN ad_albums al ON al.id = a.album_id`;
/**
 * Playback order = Admin order: slides without an album first, then album by album (the albums'
 * own order), inside a group by hand (`sort_order`).
 */
const AD_ORDER =
  'ORDER BY al.sort_order NULLS FIRST, al.created_at NULLS FIRST, al.id NULLS FIRST, a.sort_order, a.created_at, a.id';
const ALBUM_SELECT = `
  SELECT al.id, al.name, al.layout, al.grid, al.image_fit, al.caption, al.style,
         al.interval_seconds, al.shuffle, al.enabled, al.sort_order, al.created_at, al.updated_at,
         (SELECT count(*)::text FROM ads a WHERE a.album_id = al.id) AS ad_count,
         (SELECT count(*)::text FROM ads a LEFT JOIN products p ON p.id = a.product_id
           WHERE a.album_id = al.id AND a.enabled AND al.enabled
             AND (a.starts_at IS NULL OR a.starts_at <= now())
             AND (a.ends_at IS NULL OR a.ends_at > now())
             AND (a.kind = 'custom' OR p.is_active)) AS live_count
    FROM ad_albums al`;
const ALBUM_ORDER = 'ORDER BY al.sort_order, al.created_at, al.id';

export class AdsService {
  private listeners: (() => void)[] = [];

  constructor(
    private readonly pool: DbPool,
    readonly images: ProductImageStore,
    readonly videos: AdVideoStore,
  ) {}

  /** Called after every change (create/update/delete/reorder/picture); used to push `server.display`. */
  onChange(listener: () => void): void {
    this.listeners.push(listener);
  }
  private changed(): void {
    for (const l of this.listeners) l();
  }

  // ─── Mapping ────────────────────────────────────────────────────────────────

  private stateOf(row: AdRow, now: Date): AdState {
    if (!row.enabled) return 'disabled';
    // 0.19.3: only slides inside an enabled album show.
    if (!row.album_id) return 'no_album';
    if (row.album_enabled === false) return 'album_off';
    if (row.starts_at && row.starts_at > now) return 'scheduled';
    if (row.ends_at && row.ends_at <= now) return 'expired';
    // Archived products leave the screens by themselves; so do products with no stock (0.19.3).
    if (row.kind === 'product' && !row.product_active) return 'unavailable';
    if (row.kind === 'product' && row.product_in_stock === false) return 'out_of_stock';
    if (!withinSchedule(row, now)) return 'off_hours';
    return 'live';
  }

  private videoUrlOf(row: AdRow): string | null {
    if (!row.video_path) return null;
    return /^https?:\/\//i.test(row.video_path)
      ? row.video_path
      : `/api/v1/files/videos/${row.video_path}`;
  }

  private map(row: AdRow, now = new Date()): AdSummary {
    const price = row.product_price_cents === null ? null : Number(row.product_price_cents);
    const promoRaw = row.promo_price_cents === null ? null : Number(row.promo_price_cents);
    return {
      id: row.id,
      kind: row.kind,
      productId: row.product_id,
      productName: row.product_name,
      productSku: row.product_sku,
      productPriceCents: price,
      productInStock: row.product_in_stock,
      productActive: row.product_active,
      promoPriceCents: promoRaw,
      title: row.title,
      body: row.body,
      imageUrl: ProductImageStore.urlFor(row.image_path ?? row.product_image_path),
      badge: row.badge,
      theme: row.theme,
      durationSeconds: row.duration_seconds,
      startsAt: row.starts_at?.toISOString() ?? null,
      endsAt: row.ends_at?.toISOString() ?? null,
      style: row.style,
      accent: row.accent,
      cta: row.cta,
      daysMask: row.days_mask,
      timeFrom: row.time_from,
      timeTo: row.time_to,
      weight: row.weight,
      stationIds: row.station_ids ?? [],
      videoUrl: this.videoUrlOf(row),
      albumId: row.album_id,
      enabled: row.enabled,
      sortOrder: row.sort_order,
      state: this.stateOf(row, now),
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }

  /** Discount history is independent of advertising; date ranges may not overlap. */
  async listDiscounts(productId?: string) {
    const result = await this.pool.query(
      `SELECT d.id, d.product_id AS "productId", p.name AS "productName",
      d.price_cents::int AS "priceCents", p.selling_price_cents::int AS "regularPriceCents",
      d.starts_at AS "startsAt", d.ends_at AS "endsAt", d.stopped_at AS "stoppedAt", d.hide_ad_after AS "hideAdAfter", d.allow_on_credit AS "allowOnCredit",
      CASE WHEN d.stopped_at IS NOT NULL THEN 'stopped' WHEN d.ends_at <= now() THEN 'ended'
           WHEN d.starts_at > now() THEN 'planned' ELSE 'active' END AS state
      FROM product_discounts d JOIN products p ON p.id = d.product_id
      WHERE ($1::uuid IS NULL OR d.product_id = $1)
      ORDER BY CASE WHEN d.stopped_at IS NULL AND (d.ends_at IS NULL OR d.ends_at > now()) THEN 0 ELSE 1 END, d.created_at DESC LIMIT 500`,
      [productId ?? null],
    );
    return result.rows;
  }

  async createDiscount(
    input: {
      productId: string;
      priceCents: number;
      startsAt: string;
      endsAt: string | null;
      hideAdAfter: boolean;
      allowOnCredit: boolean;
    },
    actor: AuditActor,
  ) {
    const result = await withTransaction(this.pool, async (client) => {
      // Serializes concurrent edits to this product and prevents overlapping schedules.
      const product = await client.query<{ selling_price_cents: string; is_active: boolean }>(
        'SELECT selling_price_cents::text, is_active FROM products WHERE id = $1 FOR UPDATE',
        [input.productId],
      );
      if (!product.rows[0]) throw notFound('Product');
      if (!product.rows[0].is_active) throw conflict('Archived products cannot be discounted');
      if (input.priceCents >= Number(product.rows[0].selling_price_cents))
        throw badRequest('Discount price must be below the regular price', {
          code: 'PROMO_NOT_BELOW_PRICE',
        });
      const legacy = await client.query(
        'SELECT 1 FROM ads WHERE product_id = $1 AND promo_price_cents IS NOT NULL',
        [input.productId],
      );
      if (legacy.rowCount)
        throw conflict('Remove the existing ad promotion before scheduling a product discount', {
          code: 'LEGACY_PROMO',
        });
      const overlap = await client.query(
        `SELECT 1 FROM product_discounts WHERE product_id = $1
        AND stopped_at IS NULL AND ($3::timestamptz IS NULL OR starts_at < $3::timestamptz) AND (ends_at IS NULL OR ends_at > $2::timestamptz)`,
        [input.productId, input.startsAt, input.endsAt],
      );
      if (overlap.rowCount)
        throw conflict('Discount schedules cannot overlap', { code: 'DISCOUNT_OVERLAP' });
      const saved = await client.query<{ id: string }>(
        `INSERT INTO product_discounts
        (product_id, price_cents, starts_at, ends_at, created_by, hide_ad_after, allow_on_credit) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
        [
          input.productId,
          input.priceCents,
          input.startsAt,
          input.endsAt,
          actor.userId,
          input.hideAdAfter,
          input.allowOnCredit,
        ],
      );
      await recordAudit(client, actor, {
        action: 'discount.created',
        entityType: 'product',
        entityId: input.productId,
        details: { ...input, discountId: saved.rows[0]!.id },
      });
      return saved.rows[0]!;
    });
    this.changed();
    return result;
  }

  async updateDiscount(
    id: string,
    input: {
      productId: string;
      priceCents: number;
      startsAt: string;
      endsAt: string | null;
      hideAdAfter: boolean;
      allowOnCredit?: boolean;
    },
    actor: AuditActor,
  ) {
    const result = await withTransaction(this.pool, async (client) => {
      const product = await client.query<{ selling_price_cents: string; is_active: boolean }>(
        'SELECT selling_price_cents::text, is_active FROM products WHERE id = $1 FOR UPDATE',
        [input.productId],
      );
      if (!product.rows[0]) throw notFound('Product');
      if (!product.rows[0].is_active) throw conflict('Archived products cannot be discounted');
      if (input.priceCents >= Number(product.rows[0].selling_price_cents))
        throw badRequest('Discount price must be below the regular price', {
          code: 'PROMO_NOT_BELOW_PRICE',
        });
      const current = await client.query(
        'SELECT 1 FROM product_discounts WHERE id = $1 AND product_id = $2 AND stopped_at IS NULL AND (ends_at IS NULL OR ends_at > now()) FOR UPDATE',
        [id, input.productId],
      );
      if (!current.rowCount) throw conflict('Only planned or active discounts can be edited');
      const legacy = await client.query(
        'SELECT 1 FROM ads WHERE product_id = $1 AND promo_price_cents IS NOT NULL',
        [input.productId],
      );
      if (legacy.rowCount)
        throw conflict('Remove the existing ad promotion first', { code: 'LEGACY_PROMO' });
      const overlap = await client.query(
        `SELECT 1 FROM product_discounts WHERE product_id = $1 AND id <> $4
        AND stopped_at IS NULL AND ($3::timestamptz IS NULL OR starts_at < $3::timestamptz) AND (ends_at IS NULL OR ends_at > $2::timestamptz)`,
        [input.productId, input.startsAt, input.endsAt, id],
      );
      if (overlap.rowCount)
        throw conflict('Discount schedules cannot overlap', { code: 'DISCOUNT_OVERLAP' });
      await client.query(
        'UPDATE product_discounts SET price_cents = $2, starts_at = $3, ends_at = $4, hide_ad_after = $5, allow_on_credit = COALESCE($6, allow_on_credit) WHERE id = $1',
        [
          id,
          input.priceCents,
          input.startsAt,
          input.endsAt,
          input.hideAdAfter,
          input.allowOnCredit ?? null,
        ],
      );
      await recordAudit(client, actor, {
        action: 'discount.updated',
        entityType: 'product',
        entityId: input.productId,
        details: { ...input, discountId: id },
      });
      return { id };
    });
    this.changed();
    return result;
  }

  async stopDiscount(id: string, actor: AuditActor) {
    await withTransaction(this.pool, async (client) => {
      const row = await client.query<{ product_id: string }>(
        `UPDATE product_discounts SET stopped_at = now() WHERE id = $1 AND stopped_at IS NULL RETURNING product_id`,
        [id],
      );
      if (!row.rows[0]) throw notFound('Discount');
      await recordAudit(client, actor, {
        action: 'discount.stopped',
        entityType: 'product',
        entityId: row.rows[0].product_id,
        details: { discountId: id },
      });
    });
    this.changed();
  }

  // ─── Reads ──────────────────────────────────────────────────────────────────

  async list(db: Queryable = this.pool): Promise<AdSummary[]> {
    const r = await db.query<AdRow>(`${AD_SELECT} ${AD_ORDER}`);
    const now = new Date();
    return r.rows.map((row) => this.map(row, now));
  }

  async get(id: string, db: Queryable = this.pool): Promise<AdSummary> {
    const r = await db.query<AdRow>(`${AD_SELECT} WHERE a.id = $1`, [id]);
    if (!r.rows[0]) throw notFound('Ad');
    return this.map(r.rows[0]);
  }

  /**
   * 0.19.3: what one PC shows, in order. Only slides that belong to an album that is switched on
   * (slides with no album never show), and product slides only while the product is active and in
   * stock (a product with no stock disappears from every screen). Otherwise: enabled, inside
   * their date range *and* weekly schedule, targeted at this station or at all); a promo only
   * counts while below the price. `items` is the flat list (album by album) for pre-0.12 clients;
   * `albums` the same slides grouped — every album that has something to show, in the albums' order. `nextChangeAt` tells the PC when the
   * schedule or date range next changes a slide, so it can refetch at that instant.
   */
  async clientFeed(stationId: string | null = null, limit = 150): Promise<ClientAdsFeed> {
    const now = new Date();
    const r = await this.pool.query<AdRow & { category_name: string | null }>(
      `${AD_SELECT.replace('\n    FROM ads a', ', c.name AS category_name\n    FROM ads a')}
       LEFT JOIN categories c ON c.id = p.category_id
       WHERE a.enabled
         AND a.album_id IS NOT NULL AND al.enabled
         AND (a.starts_at IS NULL OR a.starts_at <= now())
         AND (a.ends_at IS NULL OR a.ends_at > now())
         AND (a.kind = 'custom'
              OR (p.is_active AND (NOT p.track_stock OR p.stock_milli > 0)))
         AND (a.kind = 'custom' OR EXISTS (
           SELECT 1 FROM product_discounts current_discount WHERE current_discount.product_id = p.id
             AND current_discount.stopped_at IS NULL AND current_discount.starts_at <= now() AND (current_discount.ends_at IS NULL OR current_discount.ends_at > now())
         ) OR NOT COALESCE((SELECT previous.hide_ad_after FROM product_discounts previous
           WHERE previous.product_id = p.id AND previous.stopped_at IS NULL AND previous.ends_at <= now()
           ORDER BY previous.ends_at DESC, previous.created_at DESC, previous.id DESC LIMIT 1), false))
         AND (a.station_ids IS NULL OR $2::uuid IS NULL OR $2::uuid = ANY(a.station_ids))
       ${AD_ORDER} LIMIT $1`,
      [limit * 3, stationId],
    );
    // Include future slides in the boundary calculation without letting them consume the
    // visible-slide limit. At a boundary clients invalidate their cached prices before refetching.
    const dates = await this.pool.query<{ next_at: Date | null }>(
      `SELECT MIN(edge.at) AS next_at
       FROM ads a
       LEFT JOIN products p ON p.id = a.product_id
       JOIN ad_albums al ON al.id = a.album_id
       CROSS JOIN LATERAL (VALUES (a.starts_at), (a.ends_at)) AS edge(at)
       WHERE a.enabled AND al.enabled AND edge.at > $1
         AND (a.kind = 'custom'
              OR (p.is_active AND (NOT p.track_stock OR p.stock_milli > 0)))
         AND (a.station_ids IS NULL OR $2::uuid IS NULL OR $2::uuid = ANY(a.station_ids))`,
      [now, stationId],
    );
    const discountDates = await this.pool.query<{ next_at: Date | null }>(
      `SELECT MIN(edge.at) AS next_at FROM product_discounts d
       JOIN ads a ON a.product_id = d.product_id AND a.kind = 'product' AND a.enabled
       JOIN ad_albums al ON al.id = a.album_id AND al.enabled
       JOIN products p ON p.id = d.product_id
       CROSS JOIN LATERAL (VALUES (d.starts_at), (d.ends_at)) AS edge(at)
       WHERE d.stopped_at IS NULL AND edge.at > $1 AND p.is_active
         AND (NOT p.track_stock OR p.stock_milli > 0)
         AND (a.station_ids IS NULL OR $2::uuid IS NULL OR $2::uuid = ANY(a.station_ids))`,
      [now, stationId],
    );
    const weeklyChange = this.nextScheduleChange(r.rows, now);
    const dateEdges = [dates.rows[0]?.next_at, discountDates.rows[0]?.next_at]
      .filter((d): d is Date => d != null)
      .map((d) => d.toISOString())
      .sort();
    const dateChange = dateEdges[0] ?? null;
    const nextChangeAt =
      weeklyChange && dateChange
        ? weeklyChange < dateChange
          ? weeklyChange
          : dateChange
        : (weeklyChange ?? dateChange);
    const rows = r.rows.filter((row) => withinSchedule(row, now)).slice(0, limit);
    const byAlbum = new Map<string | null, ClientAdItem[]>();
    for (const row of rows) {
      const list = byAlbum.get(row.album_id) ?? [];
      list.push(this.toClientItem(row));
      byAlbum.set(row.album_id, list);
    }
    const albums: ClientAdAlbum[] = [];
    const loose = byAlbum.get(null);
    if (loose?.length)
      albums.push({
        id: null,
        name: '',
        layout: null,
        grid: null,
        imageFit: null,
        caption: null,
        style: null,
        intervalSeconds: null,
        shuffle: null,
        items: loose,
      });
    if (byAlbum.size > (loose ? 1 : 0)) {
      const albumRows = await this.pool.query<AlbumRow>(`${ALBUM_SELECT} ${ALBUM_ORDER}`);
      for (const album of albumRows.rows) {
        const items = byAlbum.get(album.id);
        if (!items?.length) continue;
        albums.push({
          id: album.id,
          name: album.name,
          layout: album.layout,
          grid: album.grid,
          imageFit: album.image_fit,
          caption: album.caption,
          style: album.style,
          intervalSeconds: album.interval_seconds,
          shuffle: album.shuffle,
          items,
        });
      }
    }
    return { nextChangeAt, items: albums.flatMap((a) => a.items), albums };
  }

  /** Earliest minute at which some slide's weekly window opens or closes (null = none scheduled). */
  private nextScheduleChange(rows: AdRow[], now: Date): string | null {
    let best: number | null = null;
    for (const row of rows) {
      const edges: number[] = [];
      if (row.time_from && row.time_to)
        edges.push(clockMinutes(row.time_from), clockMinutes(row.time_to));
      if (row.days_mask !== 127 || edges.length) edges.push(0); // midnight: a new weekday
      for (const minute of edges) {
        for (const dayOffset of [0, 1]) {
          const at = new Date(
            now.getFullYear(),
            now.getMonth(),
            now.getDate() + dayOffset,
            0,
            minute,
          ).getTime();
          if (at > now.getTime() && (best === null || at < best)) best = at;
        }
      }
    }
    return best === null ? null : new Date(best).toISOString();
  }

  private toClientItem(row: AdRow & { category_name: string | null }): ClientAdItem {
    {
      const regular = row.product_price_cents === null ? null : Number(row.product_price_cents);
      const promo = row.effective_promo_cents === null ? null : Number(row.effective_promo_cents);
      const promoLive =
        row.kind === 'product' && promo !== null && regular !== null && promo < regular;
      return {
        id: row.id,
        kind: row.kind,
        name: row.kind === 'product' ? (row.product_name ?? '') : (row.title ?? ''),
        body: row.body,
        priceCents: row.kind === 'product' ? (promoLive ? promo : regular) : null,
        oldPriceCents: promoLive ? regular : null,
        // A manually written old badge might describe a different promotion.
        badge: row.effective_promo_cents !== row.promo_price_cents ? null : row.badge,
        imageUrl: ProductImageStore.urlFor(row.image_path ?? row.product_image_path),
        categoryName: row.kind === 'product' ? row.category_name : null,
        theme: row.theme,
        durationSeconds: row.duration_seconds,
        style: row.style,
        accent: row.accent,
        cta: row.cta,
        endsAt: row.ends_at?.toISOString() ?? null,
        weight: row.weight,
        videoUrl: this.videoUrlOf(row),
      };
    }
  }

  // ─── Writes ─────────────────────────────────────────────────────────────────

  /** Station targeting: every id must be a real station (empty / null = every PC). */
  private async assertStations(client: Queryable, ids: string[] | null | undefined): Promise<void> {
    if (!ids?.length) return;
    const unique = [...new Set(ids)];
    const r = await client.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM stations WHERE id = ANY($1::uuid[])',
      [unique],
    );
    if (Number(r.rows[0]?.n ?? 0) !== unique.length)
      throw badRequest('Unknown station', { field: 'stationIds' });
  }

  /** `albumId` must be a real album (null = no album). */
  private async assertAlbum(client: Queryable, albumId: string | null | undefined): Promise<void> {
    if (!albumId) return;
    const r = await client.query('SELECT 1 FROM ad_albums WHERE id = $1', [albumId]);
    if (!r.rowCount) throw notFound('Album');
  }

  private async assertPromoBelowPrice(
    db: Queryable,
    productId: string,
    promoPriceCents: number | null | undefined,
  ): Promise<void> {
    if (promoPriceCents == null) return;
    const r = await db.query<{ selling_price_cents: string; name: string }>(
      'SELECT selling_price_cents::text, name FROM products WHERE id = $1 FOR UPDATE',
      [productId],
    );
    if (!r.rows[0]) throw notFound('Product');
    const scheduled = await db.query(
      'SELECT 1 FROM product_discounts WHERE product_id = $1 AND stopped_at IS NULL AND (ends_at IS NULL OR ends_at > now())',
      [productId],
    );
    if (scheduled.rowCount)
      throw conflict('Remove the scheduled product discount before using an ad promotion', {
        code: 'DISCOUNT_CONFLICT',
      });
    if (promoPriceCents >= Number(r.rows[0].selling_price_cents)) {
      throw badRequest(`The promo price must be below the regular price of ${r.rows[0].name}`, {
        code: 'PROMO_NOT_BELOW_PRICE',
        field: 'promoPriceCents',
      });
    }
  }

  async create(input: AdInput, actor: AuditActor): Promise<AdSummary> {
    return withTransaction(this.pool, async (client) => {
      if (input.kind === 'product') {
        await this.assertPromoBelowPrice(client, input.productId!, input.promoPriceCents);
      }
      await this.assertStations(client, input.stationIds);
      await this.assertAlbum(client, input.albumId);
      const next = await client.query<{ n: number }>(
        'SELECT COALESCE(max(sort_order), 0) + 10 AS n FROM ads',
      );
      const r = await client
        .query<{ id: string }>(
          `INSERT INTO ads (kind, product_id, title, body, promo_price_cents, badge, theme,
                            duration_seconds, starts_at, ends_at, enabled, sort_order, created_by,
                            style, accent, cta, days_mask, time_from, time_to, weight, station_ids, video_path,
                            album_id)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13,
                   $14, $15, $16, $17, $18, $19, $20, $21, $22, $23) RETURNING id`,
          [
            input.kind,
            input.kind === 'product' ? input.productId : null,
            input.kind === 'custom' ? input.title : (input.title ?? null),
            input.body ?? null,
            input.kind === 'product' ? (input.promoPriceCents ?? null) : null,
            input.badge ?? null,
            input.theme ?? null,
            input.durationSeconds ?? null,
            input.startsAt ?? null,
            input.endsAt ?? null,
            input.enabled,
            next.rows[0]!.n,
            actor.userId,
            input.style ?? null,
            input.accent ?? null,
            input.cta ?? null,
            input.daysMask ?? 127,
            input.timeFrom ?? null,
            input.timeTo ?? null,
            input.weight ?? 1,
            input.stationIds?.length ? input.stationIds : null,
            input.videoUrl ?? null,
            input.albumId ?? null,
          ],
        )
        .catch((err: { code?: string; constraint?: string }) => {
          if (err.code === '23505')
            throw conflict('This product already has an ad — edit it instead', {
              code: 'AD_EXISTS',
              field: 'productId',
            });
          if (err.code === '23503') throw notFound('Product');
          throw err;
        });
      const id = r.rows[0]!.id;
      await recordAudit(client, actor, {
        action: 'ads.created',
        entityType: 'ad',
        entityId: id,
        details: { ...input },
      });
      return this.get(id, client);
    }).then((ad) => {
      this.changed(); // after commit — the PCs refetch the feed on the push
      return ad;
    });
  }

  async update(id: string, patch: AdPatch, actor: AuditActor): Promise<AdSummary> {
    let droppedVideo: string | null = null;
    return withTransaction(this.pool, async (client) => {
      const cur = await client.query<{
        kind: string;
        product_id: string | null;
        promo_price_cents: string | null;
      }>('SELECT kind, product_id, promo_price_cents::text FROM ads WHERE id = $1 FOR UPDATE', [
        id,
      ]);
      if (!cur.rows[0]) throw notFound('Ad');
      const { kind, product_id } = cur.rows[0];
      if (kind === 'custom' && patch.promoPriceCents != null)
        throw badRequest('Only product ads carry a promo price', { field: 'promoPriceCents' });
      if (kind === 'custom' && patch.title === null)
        throw badRequest('A custom slide needs a title', { field: 'title' });
      if (kind === 'product' && product_id)
        await this.assertPromoBelowPrice(
          client,
          product_id,
          patch.promoPriceCents === undefined && patch.enabled === true
            ? cur.rows[0].promo_price_cents === null
              ? null
              : Number(cur.rows[0].promo_price_cents)
            : patch.promoPriceCents,
        );
      const map: Record<string, string> = {
        title: 'title',
        body: 'body',
        promoPriceCents: 'promo_price_cents',
        badge: 'badge',
        theme: 'theme',
        durationSeconds: 'duration_seconds',
        startsAt: 'starts_at',
        endsAt: 'ends_at',
        enabled: 'enabled',
        style: 'style',
        accent: 'accent',
        cta: 'cta',
        daysMask: 'days_mask',
        timeFrom: 'time_from',
        timeTo: 'time_to',
        weight: 'weight',
        stationIds: 'station_ids',
        videoUrl: 'video_path',
        albumId: 'album_id',
      };
      const sets: string[] = [];
      const values: unknown[] = [];
      if (patch.stationIds !== undefined) await this.assertStations(client, patch.stationIds);
      if (patch.albumId !== undefined) await this.assertAlbum(client, patch.albumId);
      for (const [key, column] of Object.entries(map)) {
        if (key in patch) {
          const value = (patch as Record<string, unknown>)[key] ?? null;
          // Replacing the video by a link drops an uploaded file; `videoUrl: null` clears both.
          if (key === 'videoUrl') {
            const old = await client.query<{ video_path: string | null }>(
              'SELECT video_path FROM ads WHERE id = $1',
              [id],
            );
            const previous = old.rows[0]?.video_path ?? null;
            if (previous && !/^https?:\/\//i.test(previous) && previous !== value)
              droppedVideo = previous;
          }
          values.push(key === 'stationIds' && Array.isArray(value) && !value.length ? null : value);
          sets.push(`${column} = $${values.length}`);
        }
      }
      if (sets.length === 0) throw badRequest('Nothing to update');
      values.push(id);
      await client
        .query(`UPDATE ads SET ${sets.join(', ')} WHERE id = $${values.length}`, values)
        .catch((err: { code?: string; constraint?: string }) => {
          if (err.code === '23514' && err.constraint === 'ads_window')
            throw badRequest('Must end after it starts', { field: 'endsAt' });
          if (err.code === '23514' && err.constraint === 'ads_time_window')
            throw badRequest('Set both times or neither', { field: 'timeTo' });
          if (err.code === '23514')
            throw badRequest(`Invalid value (${err.constraint ?? 'check'})`);
          throw err;
        });
      await recordAudit(client, actor, {
        action: 'ads.updated',
        entityType: 'ad',
        entityId: id,
        details: { ...patch },
      });
      return this.get(id, client);
    }).then(async (ad) => {
      if (droppedVideo) await this.videos.remove(droppedVideo);
      this.changed();
      return ad;
    });
  }

  /** Duplicate a slide (same product is not allowed twice — product ads copy as custom slides). */
  async duplicate(id: string, actor: AuditActor): Promise<AdSummary> {
    const source = await this.get(id);
    // A product can only have one ad: the copy is always a custom slide with the product's name.
    const input: AdInput = {
      kind: 'custom',
      productId: null,
      title: source.kind === 'product' ? (source.productName ?? source.title) : source.title,
      body: source.body,
      promoPriceCents: null,
      badge: source.badge,
      theme: source.theme,
      style: source.style,
      accent: source.accent,
      cta: source.cta,
      daysMask: source.daysMask,
      timeFrom: source.timeFrom,
      timeTo: source.timeTo,
      weight: source.weight,
      stationIds: source.stationIds,
      videoUrl: source.videoUrl && /^https?:\/\//i.test(source.videoUrl) ? source.videoUrl : null,
      durationSeconds: source.durationSeconds,
      startsAt: source.startsAt,
      endsAt: source.endsAt,
      albumId: source.albumId,
      enabled: false,
    };
    const copy = await this.create(input, actor);
    if (source.imageUrl) {
      const file = await this.pool.query<{
        image_path: string | null;
        product_image: string | null;
      }>(
        `SELECT a.image_path, p.image_path AS product_image FROM ads a LEFT JOIN products p ON p.id = a.product_id WHERE a.id = $1`,
        [id],
      );
      const name = file.rows[0]?.image_path ?? file.rows[0]?.product_image ?? null;
      if (name) {
        const cloned = await this.images.copy(name).catch(() => null);
        if (cloned) return this.setImage(copy.id, cloned, actor);
      }
    }
    return copy;
  }

  async remove(id: string, actor: AuditActor): Promise<void> {
    const files = await withTransaction(this.pool, async (client) => {
      const r = await client.query<{ image_path: string | null; video_path: string | null }>(
        'DELETE FROM ads WHERE id = $1 RETURNING image_path, video_path',
        [id],
      );
      if (!r.rowCount) throw notFound('Ad');
      await recordAudit(client, actor, { action: 'ads.deleted', entityType: 'ad', entityId: id });
      return r.rows[0]!;
    });
    await this.images.remove(files.image_path);
    if (files.video_path && !/^https?:\/\//i.test(files.video_path))
      await this.videos.remove(files.video_path);
    this.changed();
  }

  /** Uploaded video (mp4 / webm) replaces whatever the slide had (picture stays as the poster). */
  async setVideo(id: string, fileName: string, actor: AuditActor): Promise<AdSummary> {
    const previous = await withTransaction(this.pool, async (client) => {
      const r = await client.query<{ video_path: string | null }>(
        `UPDATE ads SET video_path = $2 WHERE id = $1
         RETURNING (SELECT video_path FROM ads WHERE id = $1) AS video_path`,
        [id, fileName],
      );
      if (!r.rowCount) throw notFound('Ad');
      await recordAudit(client, actor, {
        action: 'ads.video_set',
        entityType: 'ad',
        entityId: id,
        details: { file: fileName },
      });
      return r.rows[0]!.video_path;
    }).catch(async (err: unknown) => {
      await this.videos.remove(fileName);
      throw err;
    });
    if (previous && previous !== fileName && !/^https?:\/\//i.test(previous))
      await this.videos.remove(previous);
    this.changed();
    return this.get(id);
  }

  /** New order = the given ids first (in that order); anything not listed keeps following. */
  async reorder(ids: string[], actor: AuditActor): Promise<AdSummary[]> {
    return withTransaction(this.pool, async (client) => {
      const existing = await client.query<{ id: string }>(
        'SELECT id FROM ads ORDER BY sort_order, created_at, id FOR UPDATE',
      );
      const known = new Set(existing.rows.map((r) => r.id));
      const unknown = ids.find((id) => !known.has(id));
      if (unknown) throw notFound(`Ad ${unknown}`);
      const order = [...new Set(ids)];
      for (const row of existing.rows) if (!ids.includes(row.id)) order.push(row.id);
      await client.query(
        `UPDATE ads SET sort_order = o.pos * 10
           FROM unnest($1::uuid[]) WITH ORDINALITY AS o(id, pos)
          WHERE ads.id = o.id`,
        [order],
      );
      await recordAudit(client, actor, {
        action: 'ads.reordered',
        entityType: 'ad',
        entityId: null,
        details: { count: order.length },
      });
      return this.list(client);
    }).then((list) => {
      this.changed();
      return list;
    });
  }

  /**
   * "Add all products": one plain product ad (no promo) per active product that has none yet,
   * alphabetically after the existing slides. `onlyWithPhoto` restricts it to pictured products.
   */
  async addAllProducts(
    actor: AuditActor,
    onlyWithPhoto = false,
    albumId: string | null = null,
  ): Promise<AdBulkResult> {
    return withTransaction(this.pool, async (client) => {
      await this.assertAlbum(client, albumId);
      const r = await client.query<{ id: string }>(
        `INSERT INTO ads (kind, product_id, sort_order, created_by, album_id)
           SELECT 'product', p.id,
                  (SELECT COALESCE(max(sort_order), 0) FROM ads) + row_number() OVER (ORDER BY lower(p.name)) * 10,
                  $1, $3
             FROM products p
            WHERE p.is_active AND ($2::boolean = false OR p.image_path IS NOT NULL)
              AND NOT EXISTS (SELECT 1 FROM ads a WHERE a.kind = 'product' AND a.product_id = p.id)
         RETURNING id`,
        [actor.userId, onlyWithPhoto, albumId],
      );
      if (r.rowCount) {
        await recordAudit(client, actor, {
          action: 'ads.bulk_products',
          entityType: 'ad',
          entityId: null,
          details: { created: r.rowCount, onlyWithPhoto, albumId },
        });
      }
      return { created: r.rowCount ?? 0, items: await this.list(client) };
    }).then((result) => {
      if (result.created > 0) this.changed();
      return result;
    });
  }

  /**
   * Product browser → "Add n products": plain ads for the chosen products in the given order;
   * products that already have an ad (or do not exist / are archived) are skipped, not an error.
   */
  async addProducts(
    productIds: string[],
    actor: AuditActor,
    albumId: string | null = null,
  ): Promise<AdBulkResult> {
    const ids = [...new Set(productIds)];
    return withTransaction(this.pool, async (client) => {
      await this.assertAlbum(client, albumId);
      const r = await client.query<{ id: string }>(
        `INSERT INTO ads (kind, product_id, sort_order, created_by, album_id)
           SELECT 'product', p.id,
                  (SELECT COALESCE(max(sort_order), 0) FROM ads) + o.pos * 10,
                  $2, $3
             FROM unnest($1::uuid[]) WITH ORDINALITY AS o(id, pos)
             JOIN products p ON p.id = o.id AND p.is_active
            WHERE NOT EXISTS (SELECT 1 FROM ads a WHERE a.kind = 'product' AND a.product_id = p.id)
         RETURNING id`,
        [ids, actor.userId, albumId],
      );
      if (r.rowCount) {
        await recordAudit(client, actor, {
          action: 'ads.bulk_products',
          entityType: 'ad',
          entityId: null,
          details: { created: r.rowCount, requested: ids.length, albumId },
        });
      }
      return { created: r.rowCount ?? 0, items: await this.list(client) };
    }).then((result) => {
      if (result.created > 0) this.changed();
      return result;
    });
  }

  // ─── Pictures (custom slides) ───────────────────────────────────────────────

  async setImage(id: string, fileName: string, actor: AuditActor): Promise<AdSummary> {
    const previous = await withTransaction(this.pool, async (client) => {
      const r = await client.query<{ image_path: string | null }>(
        `UPDATE ads SET image_path = $2 WHERE id = $1
         RETURNING (SELECT image_path FROM ads WHERE id = $1) AS image_path`,
        [id, fileName],
      );
      if (!r.rowCount) throw notFound('Ad');
      await recordAudit(client, actor, {
        action: 'ads.image_set',
        entityType: 'ad',
        entityId: id,
        details: { file: fileName },
      });
      return r.rows[0]!.image_path;
    }).catch(async (err: unknown) => {
      await this.images.remove(fileName);
      throw err;
    });
    if (previous && previous !== fileName) await this.images.remove(previous);
    this.changed();
    return this.get(id);
  }

  async clearImage(id: string, actor: AuditActor): Promise<AdSummary> {
    const previous = await withTransaction(this.pool, async (client) => {
      const r = await client.query<{ image_path: string | null }>(
        `UPDATE ads SET image_path = NULL WHERE id = $1
         RETURNING (SELECT image_path FROM ads WHERE id = $1) AS image_path`,
        [id],
      );
      if (!r.rowCount) throw notFound('Ad');
      await recordAudit(client, actor, {
        action: 'ads.image_cleared',
        entityType: 'ad',
        entityId: id,
      });
      return r.rows[0]!.image_path;
    });
    await this.images.remove(previous);
    this.changed();
    return this.get(id);
  }

  // ─── Albums (0.12.0) ────────────────────────────────────────────────────────

  private mapAlbum(row: AlbumRow): AdAlbumSummary {
    return {
      id: row.id,
      name: row.name,
      layout: row.layout,
      grid: row.grid,
      imageFit: row.image_fit,
      caption: row.caption,
      style: row.style,
      intervalSeconds: row.interval_seconds,
      shuffle: row.shuffle,
      enabled: row.enabled,
      sortOrder: row.sort_order,
      adCount: Number(row.ad_count),
      liveCount: Number(row.live_count),
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }

  /** Every album in playback order, with how many slides it holds / shows right now. */
  async listAlbums(db: Queryable = this.pool): Promise<AdAlbumSummary[]> {
    const r = await db.query<AlbumRow>(`${ALBUM_SELECT} ${ALBUM_ORDER}`);
    return r.rows.map((row) => this.mapAlbum(row));
  }

  async getAlbum(id: string, db: Queryable = this.pool): Promise<AdAlbumSummary> {
    const r = await db.query<AlbumRow>(`${ALBUM_SELECT} WHERE al.id = $1`, [id]);
    if (!r.rows[0]) throw notFound('Album');
    return this.mapAlbum(r.rows[0]);
  }

  /** New albums go last (they play after the existing ones). */
  async createAlbum(input: AdAlbumInput, actor: AuditActor): Promise<AdAlbumSummary> {
    return withTransaction(this.pool, async (client) => {
      const next = await client.query<{ n: number }>(
        'SELECT COALESCE(max(sort_order), 0) + 10 AS n FROM ad_albums',
      );
      const r = await client.query<{ id: string }>(
        `INSERT INTO ad_albums (name, layout, grid, image_fit, caption, style, interval_seconds,
                                shuffle, enabled, sort_order, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
        [
          input.name,
          input.layout ?? null,
          input.grid ?? null,
          input.imageFit ?? null,
          input.caption ?? null,
          input.style ?? null,
          input.intervalSeconds ?? null,
          input.shuffle ?? null,
          input.enabled,
          next.rows[0]!.n,
          actor.userId,
        ],
      );
      const id = r.rows[0]!.id;
      await recordAudit(client, actor, {
        action: 'ads.album_created',
        entityType: 'ad_album',
        entityId: id,
        details: { ...input },
      });
      return this.getAlbum(id, client);
    }).then((album) => {
      this.changed();
      return album;
    });
  }

  async updateAlbum(id: string, patch: AdAlbumPatch, actor: AuditActor): Promise<AdAlbumSummary> {
    return withTransaction(this.pool, async (client) => {
      const map: Record<keyof AdAlbumPatch, string> = {
        name: 'name',
        layout: 'layout',
        grid: 'grid',
        imageFit: 'image_fit',
        caption: 'caption',
        style: 'style',
        intervalSeconds: 'interval_seconds',
        shuffle: 'shuffle',
        enabled: 'enabled',
      };
      const sets: string[] = [];
      const values: unknown[] = [];
      for (const [key, column] of Object.entries(map)) {
        if (!(key in patch)) continue;
        values.push((patch as Record<string, unknown>)[key] ?? null);
        sets.push(`${column} = $${values.length}`);
      }
      if (sets.length === 0) throw badRequest('Nothing to update');
      values.push(id);
      const r = await client.query(
        `UPDATE ad_albums SET ${sets.join(', ')} WHERE id = $${values.length}`,
        values,
      );
      if (!r.rowCount) throw notFound('Album');
      await recordAudit(client, actor, {
        action: 'ads.album_updated',
        entityType: 'ad_album',
        entityId: id,
        details: { ...patch },
      });
      return this.getAlbum(id, client);
    }).then((album) => {
      this.changed();
      return album;
    });
  }

  /** Deleting an album only ungroups its slides (they keep playing, without an album). */
  async deleteAlbum(id: string, actor: AuditActor): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      const r = await client.query<{ name: string }>(
        'DELETE FROM ad_albums WHERE id = $1 RETURNING name',
        [id],
      );
      if (!r.rowCount) throw notFound('Album');
      await recordAudit(client, actor, {
        action: 'ads.album_deleted',
        entityType: 'ad_album',
        entityId: id,
        details: { name: r.rows[0]!.name },
      });
    });
    this.changed();
  }

  /** New playback order = the given albums first (in that order); the rest keep following. */
  async reorderAlbums(ids: string[], actor: AuditActor): Promise<AdAlbumSummary[]> {
    return withTransaction(this.pool, async (client) => {
      const existing = await client.query<{ id: string }>(
        'SELECT id FROM ad_albums ORDER BY sort_order, created_at, id FOR UPDATE',
      );
      const known = new Set(existing.rows.map((r) => r.id));
      const unknown = ids.find((id) => !known.has(id));
      if (unknown) throw notFound(`Album ${unknown}`);
      const order = [...new Set(ids)];
      for (const row of existing.rows) if (!ids.includes(row.id)) order.push(row.id);
      await client.query(
        `UPDATE ad_albums SET sort_order = o.pos * 10
           FROM unnest($1::uuid[]) WITH ORDINALITY AS o(id, pos)
          WHERE ad_albums.id = o.id`,
        [order],
      );
      await recordAudit(client, actor, {
        action: 'ads.albums_reordered',
        entityType: 'ad_album',
        entityId: null,
        details: { count: order.length },
      });
      return this.listAlbums(client);
    }).then((list) => {
      this.changed();
      return list;
    });
  }

  /** Move slides into an album (`albumId: null` = out of any album); unknown slides are a 404. */
  async moveToAlbum(
    ids: string[],
    albumId: string | null,
    actor: AuditActor,
  ): Promise<AdSummary[]> {
    const unique = [...new Set(ids)];
    return withTransaction(this.pool, async (client) => {
      await this.assertAlbum(client, albumId);
      const r = await client.query('UPDATE ads SET album_id = $2 WHERE id = ANY($1::uuid[])', [
        unique,
        albumId,
      ]);
      if ((r.rowCount ?? 0) !== unique.length) throw notFound('Ad');
      await recordAudit(client, actor, {
        action: 'ads.moved',
        entityType: 'ad',
        entityId: null,
        details: { count: unique.length, albumId },
      });
      return this.list(client);
    }).then((list) => {
      this.changed();
      return list;
    });
  }
}
