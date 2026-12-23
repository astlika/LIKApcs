/**
 * Catalogue & inventory: tax categories, product categories, products with barcodes, and stock.
 *
 * Stock is never written directly — every change is an `inventory_movements` row inserted in the
 * same transaction that updates `products.stock_milli` (row locked FOR UPDATE), so the ledger and
 * the cached quantity cannot drift apart.
 */
import type {
  CategoryInput,
  CategorySummary,
  InventoryMovementSummary,
  ProductInput,
  ProductKind,
  ProductListQuery,
  ProductLookupResponse,
  ProductSummary,
  ProductThumbMissing,
  StockAdjustmentInput,
  TaxCategoryInput,
  TaxCategorySummary,
  UpdateProductInput,
} from '@likapcs/shared';
import { productListQuerySchema } from '@likapcs/shared';
import { millsToCents } from '@likapcs/shared';

/** Exact unit value in mills: the given mills, or the cents × 10 when only cents are sent. */
export function unitMills(cents: number, mills?: number | null): number {
  return mills ?? cents * 10;
}
import { foldText, sqlFold } from '../db/fold.js';
import type { DbClient, DbPool, Queryable } from '../db/pool.js';
import { withTransaction } from '../db/pool.js';
import { type AppError, badRequest, conflict, notFound } from '../errors.js';
import { ACTIVE_PROMO_CREDIT_SQL, ACTIVE_PROMO_SQL } from './ads.js';
import { recordAudit, type AuditActor } from './audit.js';
import { ProductImageStore } from './product-images.js';
import type { SettingsService } from './settings.js';

interface ProductRow {
  addons: { id: string; name: string; price_cents: string | number }[] | null;
  id: string;
  name: string;
  kind: ProductKind;
  sku: string;
  category_id: string | null;
  category_name: string | null;
  category_color: string | null;
  brand: string | null;
  supplier_id: string | null;
  tax_category_id: string | null;
  tax_rate_bp: number | null;
  unit_code: string;
  unit_is_decimal: boolean;
  purchase_cost_cents: string | number;
  average_cost_cents: string | number;
  selling_price_cents: string | number;
  purchase_cost_mills: string | number;
  average_cost_mills: string | number;
  selling_price_mills: string | number;
  price_includes_tax: boolean;
  stock_milli: string | number;
  min_stock_milli: string | number;
  allow_negative_stock: boolean;
  track_stock: boolean;
  description: string | null;
  storage_location: string | null;
  image_path: string | null;
  /** The small copy of the picture — null unless it was made from the current picture. */
  image_thumb_path: string | null;
  is_active: boolean;
  client_menu: boolean;
  client_menu_order: number;
  parent_id: string | null;
  parent_name: string | null;
  variant_label: string | null;
  variant_count: string;
  created_at: Date;
  updated_at: Date;
  promo_price_cents: string | null;
  promo_allow_on_credit: boolean;
  barcodes:
    { id: string; barcode: string; is_primary: boolean; quantity_milli: string | number }[] | null;
}

const PRODUCT_SELECT = `
  SELECT p.id, p.name, p.kind, p.sku, p.category_id, c.name AS category_name, c.color AS category_color, p.brand,
         p.supplier_id, p.tax_category_id, tc.rate_bp AS tax_rate_bp, p.unit_code,
         COALESCE(u.is_decimal, false) AS unit_is_decimal,
         p.purchase_cost_cents, p.average_cost_cents, p.selling_price_cents, p.price_includes_tax,
         p.purchase_cost_mills, p.average_cost_mills, p.selling_price_mills,
         p.stock_milli, p.min_stock_milli, p.allow_negative_stock, p.track_stock, p.description,
         p.storage_location, p.image_path,
         CASE WHEN p.image_thumb_of = p.image_path THEN p.image_thumb_path END AS image_thumb_path,
         p.is_active, p.client_menu, p.client_menu_order, p.created_at, p.updated_at,
         p.parent_id, pp.name AS parent_name, p.variant_label,
         (SELECT count(*) FROM products v WHERE v.parent_id = p.id)::text AS variant_count,
         ${ACTIVE_PROMO_SQL('p')} AS promo_price_cents,
         ${ACTIVE_PROMO_CREDIT_SQL('p')} AS promo_allow_on_credit,
         (SELECT json_agg(json_build_object('id', b.id, 'barcode', b.barcode, 'is_primary', b.is_primary,
                                            'quantity_milli', b.quantity_milli) ORDER BY b.is_primary DESC, b.barcode)
            FROM product_barcodes b WHERE b.product_id = p.id) AS barcodes,
         (SELECT json_agg(json_build_object('id', a.id, 'name', a.name, 'price_cents', a.price_cents)
                          ORDER BY a.sort_order, a.created_at)
            FROM product_addons a WHERE a.product_id = p.id) AS addons
    FROM products p
    LEFT JOIN categories c ON c.id = p.category_id
    LEFT JOIN tax_categories tc ON tc.id = p.tax_category_id
    LEFT JOIN units_of_measure u ON u.code = p.unit_code
    LEFT JOIN products pp ON pp.id = p.parent_id`;

export class CatalogService {
  constructor(
    private readonly pool: DbPool,
    private readonly settings: SettingsService,
    readonly images: ProductImageStore,
  ) {}

  // ─── Tax categories ─────────────────────────────────────────────────────────

  async listTaxCategories(): Promise<TaxCategorySummary[]> {
    const r = await this.pool.query<{
      id: string;
      name: string;
      rate_bp: number;
      is_default: boolean;
      is_active: boolean;
    }>(
      'SELECT id, name, rate_bp, is_default, is_active FROM tax_categories ORDER BY is_default DESC, rate_bp, name',
    );
    return r.rows.map((t) => ({
      id: t.id,
      name: t.name,
      rateBp: t.rate_bp,
      isDefault: t.is_default,
      isActive: t.is_active,
    }));
  }

  async createTaxCategory(input: TaxCategoryInput, actor: AuditActor): Promise<TaxCategorySummary> {
    return withTransaction(this.pool, async (client) => {
      if (input.isDefault)
        await client.query('UPDATE tax_categories SET is_default = false WHERE is_default');
      const r = await client.query<{ id: string }>(
        `INSERT INTO tax_categories (name, rate_bp, is_default, is_active) VALUES ($1, $2, $3, $4) RETURNING id`,
        [input.name, input.rateBp, input.isDefault, input.isActive],
      );
      await recordAudit(client, actor, {
        action: 'catalog.tax_category.created',
        entityType: 'tax_category',
        entityId: r.rows[0]!.id,
        details: { name: input.name, rateBp: input.rateBp },
      });
      return { id: r.rows[0]!.id, ...input };
    });
  }

  // ─── Categories ─────────────────────────────────────────────────────────────

  async listCategories(): Promise<CategorySummary[]> {
    const r = await this.pool.query<{
      id: string;
      name: string;
      parent_id: string | null;
      color: string | null;
      sort_order: number;
      is_active: boolean;
      product_count: string;
    }>(
      `SELECT c.*, (SELECT count(*) FROM products p WHERE p.category_id = c.id AND p.is_active)::text AS product_count
         FROM categories c ORDER BY c.sort_order, lower(c.name)`,
    );
    return r.rows.map((c) => ({
      id: c.id,
      name: c.name,
      parentId: c.parent_id,
      color: c.color,
      sortOrder: c.sort_order,
      isActive: c.is_active,
      productCount: Number(c.product_count),
    }));
  }

  async createCategory(input: CategoryInput, actor: AuditActor): Promise<CategorySummary> {
    return withTransaction(this.pool, async (client) => {
      const r = await client
        .query<{ id: string }>(
          `INSERT INTO categories (name, parent_id, color, sort_order, is_active) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
          [input.name, input.parentId, input.color, input.sortOrder, input.isActive],
        )
        .catch((err: { code?: string }) => {
          if (err.code === '23505')
            throw conflict('A category with this name already exists', { field: 'name' });
          throw err;
        });
      await recordAudit(client, actor, {
        action: 'catalog.category.created',
        entityType: 'category',
        entityId: r.rows[0]!.id,
        details: { name: input.name },
      });
      return { id: r.rows[0]!.id, ...input, productCount: 0 };
    });
  }

  async updateCategory(
    id: string,
    patch: Partial<CategoryInput>,
    actor: AuditActor,
  ): Promise<CategorySummary> {
    if (patch.parentId === id) throw badRequest('A category cannot be its own parent');
    return withTransaction(this.pool, async (client) => {
      const sets: string[] = [];
      const values: unknown[] = [];
      const map: Record<string, string> = {
        name: 'name',
        parentId: 'parent_id',
        color: 'color',
        sortOrder: 'sort_order',
        isActive: 'is_active',
      };
      for (const [key, column] of Object.entries(map)) {
        if (key in patch) {
          values.push((patch as Record<string, unknown>)[key]);
          sets.push(`${column} = $${values.length}`);
        }
      }
      if (sets.length === 0) throw badRequest('Nothing to update');
      values.push(id);
      const r = await client
        .query(`UPDATE categories SET ${sets.join(', ')} WHERE id = $${values.length}`, values)
        .catch((err: { code?: string }) => {
          if (err.code === '23505')
            throw conflict('A category with this name already exists', { field: 'name' });
          throw err;
        });
      if (!r.rowCount) throw notFound('Category');
      await recordAudit(client, actor, {
        action: 'catalog.category.updated',
        entityType: 'category',
        entityId: id,
        details: patch as Record<string, unknown>,
      });
      const list = await this.listCategories();
      return list.find((c) => c.id === id)!;
    });
  }

  async deleteCategory(id: string, actor: AuditActor): Promise<void> {
    await withTransaction(this.pool, async (client) => {
      const r = await client.query('DELETE FROM categories WHERE id = $1', [id]);
      if (!r.rowCount) throw notFound('Category');
      await recordAudit(client, actor, {
        action: 'catalog.category.deleted',
        entityType: 'category',
        entityId: id,
      });
    });
  }

  // ─── Products ───────────────────────────────────────────────────────────────

  private async defaultTaxRate(db: Queryable = this.pool): Promise<number> {
    const r = await db.query<{ rate_bp: number }>(
      'SELECT rate_bp FROM tax_categories WHERE is_default LIMIT 1',
    );
    return r.rows[0]?.rate_bp ?? (await this.settings.get('tax.default_rate_bp'));
  }

  private mapProduct(row: ProductRow, defaultRateBp: number): ProductSummary {
    const stock = Number(row.stock_milli);
    const min = Number(row.min_stock_milli);
    return {
      id: row.id,
      name: row.name,
      kind: row.kind,
      sku: row.sku,
      categoryId: row.category_id,
      categoryName: row.category_name,
      categoryColor: row.category_color,
      brand: row.brand,
      supplierId: row.supplier_id,
      taxCategoryId: row.tax_category_id,
      taxRateBp: row.tax_rate_bp ?? defaultRateBp,
      unitCode: row.unit_code,
      unitIsDecimal: row.unit_is_decimal,
      purchaseCostCents: Number(row.purchase_cost_cents),
      averageCostCents: Number(row.average_cost_cents),
      sellingPriceCents: Number(row.selling_price_cents),
      purchaseCostMills: Number(row.purchase_cost_mills),
      averageCostMills: Number(row.average_cost_mills),
      sellingPriceMills: Number(row.selling_price_mills),
      promoPriceCents: row.promo_price_cents === null ? null : Number(row.promo_price_cents),
      promoAllowOnCredit: row.promo_allow_on_credit,
      priceIncludesTax: row.price_includes_tax,
      stockMilli: stock,
      minStockMilli: min,
      allowNegativeStock: row.allow_negative_stock,
      trackStock: row.track_stock,
      lowStock: row.track_stock && stock <= min,
      description: row.description,
      storageLocation: row.storage_location,
      isActive: row.is_active,
      clientMenu: row.client_menu,
      clientMenuOrder: row.client_menu_order,
      parentId: row.parent_id,
      parentName: row.parent_name,
      variantLabel: row.variant_label,
      variantCount: Number(row.variant_count),
      imageUrl: ProductImageStore.urlFor(row.image_path),
      imageThumbUrl: ProductImageStore.urlFor(row.image_thumb_path),
      barcodes: (row.barcodes ?? []).map((b) => ({
        id: b.id,
        barcode: b.barcode,
        isPrimary: b.is_primary,
        quantityMilli: Number(b.quantity_milli),
      })),
      addons: (row.addons ?? []).map((a) => ({
        id: a.id,
        name: a.name,
        priceCents: Number(a.price_cents),
      })),
      createdAt: row.created_at.toISOString(),
      updatedAt: row.updated_at.toISOString(),
    };
  }

  async getProduct(id: string, db: Queryable = this.pool): Promise<ProductSummary> {
    const r = await db.query<ProductRow>(`${PRODUCT_SELECT} WHERE p.id = $1`, [id]);
    if (!r.rows[0]) throw notFound('Product');
    return this.mapProduct(r.rows[0], await this.defaultTaxRate(db));
  }

  async listProducts(
    query: ProductListQuery,
  ): Promise<{ items: ProductSummary[]; total: number; page: number; pageSize: number }> {
    const where: string[] = [];
    const values: unknown[] = [];
    if (query.active === 'active') where.push('p.is_active');
    if (query.active === 'inactive') where.push('NOT p.is_active');
    if (query.categoryId) {
      values.push(query.categoryId);
      where.push(`p.category_id = $${values.length}`);
    }
    if (query.lowStock) where.push('p.track_stock AND p.stock_milli <= p.min_stock_milli');
    if (query.menu) where.push('p.client_menu');
    if (query.kind) {
      values.push(query.kind);
      where.push(`p.kind = $${values.length}`);
    }
    if (query.q) {
      // 0.36.1: capitals and accents do not matter — "caj", "çaj" and "ÇAJ" find "Çaj" (the
      // database folds A–Z only, so both sides are folded the same way; see `db/fold.ts`).
      values.push(`%${foldText(query.q)}%`, query.q);
      const typed = `$${values.length - 1}`;
      where.push(
        `(${sqlFold('p.name')} LIKE ${typed} OR ${sqlFold('p.sku')} LIKE ${typed} OR ${sqlFold("COALESCE(p.brand, '')")} LIKE ${typed}
          OR EXISTS (SELECT 1 FROM product_barcodes b WHERE b.product_id = p.id AND b.barcode = $${values.length}))`,
      );
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const count = await this.pool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM products p ${clause}`,
      values,
    );
    values.push(query.pageSize, (query.page - 1) * query.pageSize);
    const rows = await this.pool.query<ProductRow>(
      `${PRODUCT_SELECT} ${clause} ORDER BY lower(p.name) LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    const rate = await this.defaultTaxRate();
    return {
      items: rows.rows.map((r) => this.mapProduct(r, rate)),
      total: Number(count.rows[0]!.n),
      page: query.page,
      pageSize: query.pageSize,
    };
  }

  /** POS scan: exact barcode first (with its pack quantity), then exact SKU. */
  async lookup(code: string): Promise<ProductLookupResponse> {
    const trimmed = code.trim();
    if (!trimmed) throw badRequest('Code is required');
    const byBarcode = await this.pool.query<{
      product_id: string;
      quantity_milli: string | number;
    }>('SELECT product_id, quantity_milli FROM product_barcodes WHERE barcode = $1', [trimmed]);
    if (byBarcode.rows[0]) {
      return {
        product: await this.getProduct(byBarcode.rows[0].product_id),
        quantityMilli: Number(byBarcode.rows[0].quantity_milli),
        matchedBy: 'barcode',
      };
    }
    const bySku = await this.pool.query<{ id: string }>(
      'SELECT id FROM products WHERE lower(sku) = lower($1)',
      [trimmed],
    );
    if (bySku.rows[0]) {
      return {
        product: await this.getProduct(bySku.rows[0].id),
        quantityMilli: 1000,
        matchedBy: 'sku',
      };
    }
    throw notFound('No product with this barcode or SKU');
  }

  /**
   * PC menu (0.10.0): the products customers can order from their seat, in this order. Replaces
   * the whole list — everything else leaves the menu.
   */
  async setClientMenu(productIds: string[], actor: AuditActor): Promise<ProductSummary[]> {
    const unique = [...new Set(productIds)];
    await withTransaction(this.pool, async (client) => {
      if (unique.length) {
        const found = await client.query<{ id: string; kind: ProductKind; name: string }>(
          'SELECT id, kind, name FROM products WHERE id = ANY($1::uuid[]) AND is_active',
          [unique],
        );
        if (found.rowCount !== unique.length)
          throw badRequest('Only active products can be offered on the PC menu');
        // 0.34.0: an internet code is handed over at the till, after payment — never from a PC.
        const access = found.rows.find((p) => p.kind === 'internet_access');
        if (access) throw internetAccessTillOnly(access.id, access.name);
      }
      await client.query(
        `UPDATE products SET client_menu = false, client_menu_order = 0
          WHERE client_menu AND NOT (id = ANY($1::uuid[]))`,
        [unique],
      );
      for (const [i, id] of unique.entries()) {
        await client.query(
          'UPDATE products SET client_menu = true, client_menu_order = $2 WHERE id = $1',
          [id, (i + 1) * 10],
        );
      }
      await recordAudit(client, actor, {
        action: 'catalog.menu.updated',
        entityType: 'product',
        entityId: null,
        details: { products: unique.length },
      });
    });
    const r = await this.listProducts(
      productListQuerySchema.parse({ menu: true, active: 'active', pageSize: 500 }),
    );
    return r.items.sort((a, b) => a.clientMenuOrder - b.clientMenuOrder);
  }

  async createProduct(input: ProductInput, actor: AuditActor): Promise<ProductSummary> {
    return withTransaction(this.pool, (client) => this.createProductIn(client, input, actor));
  }

  /**
   * The same, inside a transaction the caller owns. `kind` is `internet_access` only for a package
   * created together with its codes (0.34.0, see `InternetAccessService`).
   */
  async createProductIn(
    client: DbClient,
    input: ProductInput,
    actor: AuditActor,
    kind: ProductKind = 'standard',
  ): Promise<ProductSummary> {
    const purchaseMills = unitMills(input.purchaseCostCents, input.purchaseCostMills);
    const sellingMills = unitMills(input.sellingPriceCents, input.sellingPriceMills);
    const purchaseCents = millsToCents(purchaseMills);
    const sellingCents = millsToCents(sellingMills);
    await checkVariant(client, null, input.parentId, input.variantLabel);
    const sku = input.sku?.trim() || (await nextSku(client));
    const r = await client
      .query<{ id: string }>(
        `INSERT INTO products (name, sku, category_id, brand, supplier_id, tax_category_id, unit_code, purchase_cost_cents,
                               average_cost_cents, selling_price_cents, price_includes_tax, min_stock_milli,
                               allow_negative_stock, track_stock, description, storage_location, is_active, created_by,
                               client_menu, parent_id, variant_label,
                               purchase_cost_mills, average_cost_mills, selling_price_mills, kind)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20,
                 $21, $21, $22, $23) RETURNING id`,
        [
          input.name,
          sku,
          input.categoryId,
          input.brand,
          input.supplierId,
          input.taxCategoryId,
          input.unitCode,
          purchaseCents,
          sellingCents,
          input.priceIncludesTax,
          input.minStockMilli,
          input.allowNegativeStock,
          input.trackStock,
          input.description,
          input.storageLocation,
          input.isActive,
          actor.userId ?? null,
          input.clientMenu,
          input.parentId,
          input.variantLabel,
          purchaseMills,
          sellingMills,
          kind,
        ],
      )
      .catch((err: { code?: string; constraint?: string }) => {
        if (err.code === '23505') throw conflict('SKU already exists', { field: 'sku' });
        if (err.code === '23503' && err.constraint?.includes('unit_code'))
          throw badRequest('Unknown unit', { field: 'unitCode' });
        throw err;
      });
    const id = r.rows[0]!.id;
    for (const [i, b] of input.barcodes.entries()) {
      await this.insertBarcode(client, id, {
        ...b,
        isPrimary: b.isPrimary || (i === 0 && !input.barcodes.some((x) => x.isPrimary)),
      });
    }
    if (input.initialStockMilli && input.initialStockMilli > 0) {
      await applyMovement(client, {
        productId: id,
        type: 'initial',
        delta: input.initialStockMilli,
        unitCostCents: purchaseCents,
        unitCostMills: purchaseMills,
        reason: 'Opening stock',
        referenceType: 'product',
        referenceId: id,
        actorUserId: actor.userId ?? null,
        allowNegative: false,
      });
    }
    await recordAudit(client, actor, {
      action: 'catalog.product.created',
      entityType: 'product',
      entityId: id,
      details: {
        name: input.name,
        sku,
        sellingPriceCents: input.sellingPriceCents,
        ...(kind === 'standard' ? {} : { kind }),
      },
    });
    return this.getProduct(id, client);
  }

  async updateProduct(
    id: string,
    patch: UpdateProductInput,
    actor: AuditActor,
  ): Promise<ProductSummary> {
    const map: Record<string, string> = {
      name: 'name',
      sku: 'sku',
      categoryId: 'category_id',
      brand: 'brand',
      supplierId: 'supplier_id',
      taxCategoryId: 'tax_category_id',
      unitCode: 'unit_code',
      purchaseCostCents: 'purchase_cost_cents',
      sellingPriceCents: 'selling_price_cents',
      purchaseCostMills: 'purchase_cost_mills',
      sellingPriceMills: 'selling_price_mills',
      priceIncludesTax: 'price_includes_tax',
      minStockMilli: 'min_stock_milli',
      allowNegativeStock: 'allow_negative_stock',
      trackStock: 'track_stock',
      description: 'description',
      storageLocation: 'storage_location',
      isActive: 'is_active',
      clientMenu: 'client_menu',
      parentId: 'parent_id',
      variantLabel: 'variant_label',
    };
    // Mills win over cents. Sending a price in mills also sets its cent column (rounded).
    if (patch.purchaseCostMills !== undefined || patch.purchaseCostCents !== undefined) {
      const mills = unitMills(patch.purchaseCostCents ?? 0, patch.purchaseCostMills);
      patch = { ...patch, purchaseCostMills: mills, purchaseCostCents: millsToCents(mills) };
    }
    if (patch.sellingPriceMills !== undefined || patch.sellingPriceCents !== undefined) {
      const mills = unitMills(patch.sellingPriceCents ?? 0, patch.sellingPriceMills);
      patch = { ...patch, sellingPriceMills: mills, sellingPriceCents: millsToCents(mills) };
    }
    return withTransaction(this.pool, async (client) => {
      // 0.34.0: an internet access package keeps the shape its codes rely on (counted stock that
      // never goes below zero, sold by the piece at the till).
      const shape = await client.query<{ kind: ProductKind; name: string }>(
        'SELECT kind, name FROM products WHERE id = $1 FOR UPDATE',
        [id],
      );
      if (shape.rows[0]?.kind === 'internet_access') {
        const fixed: [keyof UpdateProductInput, unknown][] = [
          ['trackStock', true],
          ['allowNegativeStock', false],
          ['unitCode', 'pc'],
          ['clientMenu', false],
          ['parentId', null],
          ['variantLabel', null],
        ];
        for (const [key, value] of fixed) {
          if (key in patch && patch[key] !== value) {
            throw conflict(
              `${shape.rows[0].name} is an internet access package: its stock is counted in codes, it is sold by the piece and only at the till`,
              { code: 'INTERNET_ACCESS_SHAPE', field: key },
            );
          }
        }
      }
      if ('parentId' in patch || 'variantLabel' in patch) {
        const current = await client.query<{
          parent_id: string | null;
          variant_label: string | null;
        }>('SELECT parent_id, variant_label FROM products WHERE id = $1 FOR UPDATE', [id]);
        const row = current.rows[0];
        if (!row) throw notFound('Product');
        const parentId = 'parentId' in patch ? (patch.parentId ?? null) : row.parent_id;
        const label = parentId
          ? 'variantLabel' in patch
            ? (patch.variantLabel ?? null)
            : row.variant_label
          : null;
        await checkVariant(client, id, parentId, label);
        // Un-linking a variant clears its label too (the pair is kept together).
        if (parentId === null) {
          patch = { ...patch, variantLabel: null };
        }
      }
      const sets: string[] = [];
      const values: unknown[] = [];
      for (const [key, column] of Object.entries(map)) {
        if (key in patch) {
          const value = (patch as Record<string, unknown>)[key];
          if (key === 'sku' && typeof value === 'string' && !value.trim()) continue;
          values.push(value);
          sets.push(`${column} = $${values.length}`);
        }
      }
      if (sets.length === 0) throw badRequest('Nothing to update');
      values.push(id);
      const r = await client
        .query(`UPDATE products SET ${sets.join(', ')} WHERE id = $${values.length}`, values)
        .catch((err: { code?: string }) => {
          if (err.code === '23505') throw conflict('SKU already exists', { field: 'sku' });
          throw err;
        });
      if (!r.rowCount) throw notFound('Product');
      await recordAudit(client, actor, {
        action: 'catalog.product.updated',
        entityType: 'product',
        entityId: id,
        details: patch as Record<string, unknown>,
      });
      return this.getProduct(id, client);
    });
  }

  // ─── Product pictures ───────────────────────────────────────────────────────

  /** Replaces the product picture with an already stored file; the previous file is removed. */
  async setProductImage(id: string, fileName: string, actor: AuditActor): Promise<ProductSummary> {
    const previous = await withTransaction(this.pool, async (client) => {
      const r = await client.query<{ image_path: string | null; image_thumb_path: string | null }>(
        `UPDATE products SET image_path = $2, image_thumb_path = NULL, image_thumb_of = NULL
          WHERE id = $1
      RETURNING (SELECT image_path FROM products WHERE id = $1) AS image_path,
                (SELECT image_thumb_path FROM products WHERE id = $1) AS image_thumb_path`,
        [id, fileName],
      );
      if (!r.rowCount) throw notFound('Product');
      await recordAudit(client, actor, {
        action: 'catalog.product.image_set',
        entityType: 'product',
        entityId: id,
        details: { file: fileName },
      });
      return r.rows[0]!;
    }).catch(async (err: unknown) => {
      await this.images.remove(fileName); // the file was stored before the row update failed
      throw err;
    });
    if (previous.image_path && previous.image_path !== fileName)
      await this.images.remove(previous.image_path);
    await this.images.remove(previous.image_thumb_path);
    return this.getProduct(id);
  }

  async clearProductImage(id: string, actor: AuditActor): Promise<ProductSummary> {
    const previous = await withTransaction(this.pool, async (client) => {
      const r = await client.query<{ image_path: string | null; image_thumb_path: string | null }>(
        `UPDATE products SET image_path = NULL, image_thumb_path = NULL, image_thumb_of = NULL
          WHERE id = $1
      RETURNING (SELECT image_path FROM products WHERE id = $1) AS image_path,
                (SELECT image_thumb_path FROM products WHERE id = $1) AS image_thumb_path`,
        [id],
      );
      if (!r.rowCount) throw notFound('Product');
      await recordAudit(client, actor, {
        action: 'catalog.product.image_cleared',
        entityType: 'product',
        entityId: id,
      });
      return r.rows[0]!;
    });
    await this.images.remove(previous.image_path);
    await this.images.remove(previous.image_thumb_path);
    return this.getProduct(id);
  }

  /**
   * 0.37.0: stores the small copy of a product's picture (the Admin makes it — the server has no
   * picture library). `of` is the picture it was made from: when the product shows another one by
   * now, the copy is dropped and the answer is a conflict. No audit entry: nothing the owner
   * decides changes, the same picture is only shown from a smaller file.
   */
  async setProductThumb(id: string, of: string, fileName: string): Promise<ProductSummary> {
    let previous: string | null;
    try {
      const r = await this.pool.query<{ image_thumb_path: string | null }>(
        `UPDATE products SET image_thumb_path = $3, image_thumb_of = $2
          WHERE id = $1 AND image_path = $2
      RETURNING (SELECT image_thumb_path FROM products WHERE id = $1) AS image_thumb_path`,
        [id, of, fileName],
      );
      if (!r.rowCount) {
        await this.getProduct(id); // 404 when the product is gone
        throw conflict('The product shows another picture now', { code: 'IMAGE_CHANGED' });
      }
      previous = r.rows[0]!.image_thumb_path;
    } catch (err) {
      await this.images.remove(fileName);
      throw err;
    }
    if (previous && previous !== fileName) await this.images.remove(previous);
    return this.getProduct(id);
  }

  /**
   * 0.37.0: pictures that still have no small copy (the Admin makes them in the background, a
   * few at a time). Animated pictures are left out: a copy would freeze them.
   */
  async productsMissingThumb(limit = 500): Promise<ProductThumbMissing[]> {
    const r = await this.pool.query<{ id: string; image_path: string }>(
      `SELECT id, image_path FROM products
        WHERE image_path IS NOT NULL AND image_path NOT LIKE '%.gif'
          AND (image_thumb_path IS NULL OR image_thumb_of IS DISTINCT FROM image_path)
        ORDER BY is_active DESC, name
        LIMIT $1`,
      [limit],
    );
    return r.rows.map((row) => ({
      id: row.id,
      image: row.image_path,
      imageUrl: ProductImageStore.urlFor(row.image_path)!,
    }));
  }

  /**
   * Products that were ever sold are archived instead of deleted (sale lines reference them).
   * A hard delete also removes the picture file — after the row is gone, so a failed transaction
   * never leaves a product without its picture.
   */
  async deleteProduct(id: string, actor: AuditActor): Promise<{ archived: boolean }> {
    const result = await this.deleteProductRow(id, actor);
    if (result.imagePath) await this.images.remove(result.imagePath);
    if (result.thumbPath) await this.images.remove(result.thumbPath);
    return { archived: result.archived };
  }

  private async deleteProductRow(
    id: string,
    actor: AuditActor,
  ): Promise<{ archived: boolean; imagePath: string | null; thumbPath?: string | null }> {
    return withTransaction(this.pool, async (client) => {
      const used = await client.query(
        `SELECT 1 FROM sale_items WHERE product_id = $1
          UNION ALL SELECT 1 FROM inventory_movements WHERE product_id = $1
          UNION ALL SELECT 1 FROM internet_access_codes WHERE product_id = $1 LIMIT 1`,
        [id],
      );
      if (used.rowCount) {
        const r = await client.query('UPDATE products SET is_active = false WHERE id = $1', [id]);
        if (!r.rowCount) throw notFound('Product');
        await recordAudit(client, actor, {
          action: 'catalog.product.archived',
          entityType: 'product',
          entityId: id,
        });
        return { archived: true, imagePath: null };
      }
      // 0.19.0: variants point at this product; it is archived instead (it stays in the family).
      const variants = await client.query<{ n: string }>(
        'SELECT count(*)::text AS n FROM products WHERE parent_id = $1',
        [id],
      );
      if (Number(variants.rows[0]!.n) > 0)
        throw conflict('This product has variants — archive it instead of deleting it', {
          code: 'HAS_VARIANTS',
        });
      const r = await client.query<{ image_path: string | null; image_thumb_path: string | null }>(
        'DELETE FROM products WHERE id = $1 RETURNING image_path, image_thumb_path',
        [id],
      );
      if (!r.rowCount) throw notFound('Product');
      await recordAudit(client, actor, {
        action: 'catalog.product.deleted',
        entityType: 'product',
        entityId: id,
      });
      return {
        archived: false,
        imagePath: r.rows[0]!.image_path,
        thumbPath: r.rows[0]!.image_thumb_path,
      };
    });
  }

  private async insertBarcode(
    client: DbClient,
    productId: string,
    input: { barcode: string; quantityMilli: number; isPrimary: boolean },
  ): Promise<void> {
    if (input.isPrimary) {
      await client.query(
        'UPDATE product_barcodes SET is_primary = false WHERE product_id = $1 AND is_primary',
        [productId],
      );
    }
    await client
      .query(
        'INSERT INTO product_barcodes (product_id, barcode, is_primary, quantity_milli) VALUES ($1, $2, $3, $4)',
        [productId, input.barcode, input.isPrimary, input.quantityMilli],
      )
      .catch((err: { code?: string }) => {
        if (err.code === '23505')
          throw conflict(`Barcode ${input.barcode} is already assigned to a product`, {
            field: 'barcode',
          });
        if (err.code === '23514')
          throw badRequest(
            'Barcode may contain letters, digits, ".", "_" and "-" (3–64 characters)',
            { field: 'barcode' },
          );
        throw err;
      });
  }

  /** 0.19.1: replaces the product's extras. Existing sales keep their snapshot. */
  async setAddons(
    productId: string,
    input: { addons: { name: string; priceCents: number }[] },
    actor: AuditActor,
  ): Promise<ProductSummary> {
    return withTransaction(this.pool, async (client) => {
      const exists = await client.query('SELECT 1 FROM products WHERE id = $1', [productId]);
      if (!exists.rowCount) throw notFound('Product');
      // An extra saved again under the same name keeps its id, so a parked sale still resolves it.
      const current = await client.query<{ id: string; name: string }>(
        'SELECT id, name FROM product_addons WHERE product_id = $1',
        [productId],
      );
      const byName = new Map(current.rows.map((r) => [r.name, r.id]));
      await client.query('DELETE FROM product_addons WHERE product_id = $1', [productId]);
      for (const [i, a] of input.addons.entries()) {
        const name = a.name.trim();
        await client.query(
          `INSERT INTO product_addons (id, product_id, name, price_cents, sort_order)
           VALUES (COALESCE($5::uuid, gen_random_uuid()), $1, $2, $3, $4)`,
          [productId, name, a.priceCents, i, byName.get(name) ?? null],
        );
      }
      await recordAudit(client, actor, {
        action: 'catalog.product.addons',
        entityType: 'product',
        entityId: productId,
        details: { count: input.addons.length },
      });
      return this.getProduct(productId, client);
    });
  }

  async addBarcode(
    productId: string,
    input: { barcode: string; quantityMilli: number; isPrimary: boolean },
    actor: AuditActor,
  ): Promise<ProductSummary> {
    return withTransaction(this.pool, async (client) => {
      const exists = await client.query('SELECT 1 FROM products WHERE id = $1', [productId]);
      if (!exists.rowCount) throw notFound('Product');
      await this.insertBarcode(client, productId, input);
      await recordAudit(client, actor, {
        action: 'catalog.barcode.added',
        entityType: 'product',
        entityId: productId,
        details: { barcode: input.barcode, quantityMilli: input.quantityMilli },
      });
      return this.getProduct(productId, client);
    });
  }

  async removeBarcode(
    productId: string,
    barcodeId: string,
    actor: AuditActor,
  ): Promise<ProductSummary> {
    return withTransaction(this.pool, async (client) => {
      const r = await client.query(
        'DELETE FROM product_barcodes WHERE id = $1 AND product_id = $2 RETURNING barcode',
        [barcodeId, productId],
      );
      if (!r.rowCount) throw notFound('Barcode');
      await recordAudit(client, actor, {
        action: 'catalog.barcode.removed',
        entityType: 'product',
        entityId: productId,
        details: { barcode: (r.rows[0] as { barcode: string }).barcode },
      });
      return this.getProduct(productId, client);
    });
  }

  // ─── Stock ──────────────────────────────────────────────────────────────────

  async adjustStock(
    productId: string,
    input: StockAdjustmentInput,
    actor: AuditActor,
  ): Promise<ProductSummary> {
    return withTransaction(this.pool, async (client) => {
      const current = await client.query<{
        stock_milli: string | number;
        allow_negative_stock: boolean;
        average_cost_mills: string | number;
        kind: ProductKind;
        name: string;
      }>(
        'SELECT stock_milli, allow_negative_stock, average_cost_mills, kind, name FROM products WHERE id = $1 FOR UPDATE',
        [productId],
      );
      if (!current.rows[0]) throw notFound('Product');
      if (current.rows[0].kind === 'internet_access')
        throw internetAccessStock(productId, current.rows[0].name);
      const stock = Number(current.rows[0].stock_milli);
      const delta =
        input.newStockMilli !== undefined ? input.newStockMilli - stock : input.quantityMilliDelta!;
      if (delta === 0) throw badRequest('The adjustment does not change the stock');
      const adjustCostMills =
        input.unitCostMills ??
        (input.unitCostCents !== undefined
          ? input.unitCostCents * 10
          : Number(current.rows[0].average_cost_mills));
      await applyMovement(client, {
        productId,
        type: input.type,
        delta,
        // Without a cost given, the movement carries the product's average cost, so a loss or a
        // gain is valued in the reports (losses at what the goods cost us, not zero).
        unitCostCents: millsToCents(adjustCostMills),
        unitCostMills: adjustCostMills,
        reason: input.reason,
        referenceType: 'adjustment',
        referenceId: null,
        actorUserId: actor.userId ?? null,
        allowNegative: current.rows[0].allow_negative_stock,
      });
      await recordAudit(client, actor, {
        action: 'inventory.adjusted',
        entityType: 'product',
        entityId: productId,
        details: { type: input.type, delta, reason: input.reason },
        severity: delta < 0 ? 'warning' : 'info',
      });
      return this.getProduct(productId, client);
    });
  }

  async listMovements(query: {
    productId?: string;
    type?: string;
    from?: string;
    to?: string;
    page: number;
    pageSize: number;
  }): Promise<{
    items: InventoryMovementSummary[];
    total: number;
    page: number;
    pageSize: number;
  }> {
    const where: string[] = [];
    const values: unknown[] = [];
    if (query.productId) {
      values.push(query.productId);
      where.push(`m.product_id = $${values.length}`);
    }
    if (query.type) {
      values.push(query.type);
      where.push(`m.movement_type = $${values.length}`);
    }
    if (query.from) {
      values.push(query.from);
      where.push(`m.created_at >= $${values.length}`);
    }
    if (query.to) {
      values.push(query.to);
      where.push(`m.created_at <= $${values.length}`);
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const count = await this.pool.query<{ n: string }>(
      `SELECT count(*)::text AS n FROM inventory_movements m ${clause}`,
      values,
    );
    values.push(query.pageSize, (query.page - 1) * query.pageSize);
    const rows = await this.pool.query<{
      id: string;
      product_id: string;
      product_name: string;
      sku: string;
      movement_type: string;
      quantity_milli_delta: string;
      stock_after_milli: string;
      unit_cost_cents: string | null;
      unit_cost_mills: string | null;
      reason: string | null;
      reference_type: string | null;
      reference_id: string | null;
      created_by_name: string | null;
      created_at: Date;
    }>(
      `SELECT m.id::text, m.product_id, p.name AS product_name, p.sku, m.movement_type, m.quantity_milli_delta::text,
              m.stock_after_milli::text, m.unit_cost_cents::text, m.unit_cost_mills::text, m.reason, m.reference_type, m.reference_id,
              u.full_name AS created_by_name, m.created_at
         FROM inventory_movements m
         JOIN products p ON p.id = m.product_id
         LEFT JOIN users u ON u.id = m.created_by
         ${clause}
        ORDER BY m.created_at DESC, m.id DESC LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    return {
      items: rows.rows.map((m) => ({
        id: Number(m.id),
        productId: m.product_id,
        productName: m.product_name,
        sku: m.sku,
        movementType: m.movement_type,
        quantityMilliDelta: Number(m.quantity_milli_delta),
        stockAfterMilli: Number(m.stock_after_milli),
        unitCostCents: m.unit_cost_cents === null ? null : Number(m.unit_cost_cents),
        unitCostMills: m.unit_cost_mills === null ? null : Number(m.unit_cost_mills),
        reason: m.reason,
        referenceType: m.reference_type,
        referenceId: m.reference_id,
        createdByName: m.created_by_name,
        createdAt: m.created_at.toISOString(),
      })),
      total: Number(count.rows[0]!.n),
      page: query.page,
      pageSize: query.pageSize,
    };
  }
}

/** Generated SKUs: `SKU-000001`, continuous (no yearly reset). */
/**
 * 0.19.0: a variant points at one parent (one level only) and has a label. A product that has
 * variants cannot itself become a variant. `selfId` is null when the product is being created.
 */
async function checkVariant(
  client: DbClient,
  selfId: string | null,
  parentId: string | null,
  label: string | null,
): Promise<void> {
  if (!parentId) {
    if (label) throw badRequest('A variant label needs a parent product', { field: 'parentId' });
    return;
  }
  if (!label || !label.trim())
    throw badRequest('A variant needs a label (for example its size or colour)', {
      field: 'variantLabel',
    });
  if (parentId === selfId)
    throw badRequest('A product cannot be a variant of itself', { field: 'parentId' });
  const parent = await client.query<{ parent_id: string | null; kind: ProductKind }>(
    'SELECT parent_id, kind FROM products WHERE id = $1',
    [parentId],
  );
  if (!parent.rows[0]) throw notFound('Parent product');
  if (parent.rows[0].kind === 'internet_access')
    throw badRequest('An internet access package cannot have variants', { field: 'parentId' });
  if (parent.rows[0].parent_id)
    throw badRequest('A variant cannot have variants — choose the main product', {
      field: 'parentId',
    });
  if (selfId) {
    const kids = await client.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM products WHERE parent_id = $1',
      [selfId],
    );
    if (Number(kids.rows[0]!.n) > 0)
      throw conflict('This product has variants, so it cannot become a variant', {
        field: 'parentId',
      });
  }
}

export async function nextSku(client: DbClient): Promise<string> {
  const r = await client.query<{ next_value: string }>(
    `INSERT INTO document_sequences (kind, period, prefix, next_value) VALUES ('sku', '', 'SKU', 2)
     ON CONFLICT (kind, period) DO UPDATE SET next_value = document_sequences.next_value + 1
     RETURNING next_value`,
  );
  return `SKU-${String(Number(r.rows[0]!.next_value) - 1).padStart(6, '0')}`;
}

export interface MovementInput {
  productId: string;
  type: string;
  delta: number;
  unitCostCents: number | null;
  /** Exact unit cost in mills; wins over `unitCostCents` when given. */
  unitCostMills?: number | null;
  reason: string | null;
  referenceType: string | null;
  referenceId: string | null;
  actorUserId: string | null;
  /** Whether the product may go below zero (its `allow_negative_stock` flag). */
  allowNegative: boolean;
  /**
   * 0.34.0: this movement is the stock side of internet access codes being loaded, removed or
   * sold — the caller changes the same number of codes in the same transaction. Any other
   * movement of an internet access package is refused.
   */
  accessCodes?: boolean;
}

/** 0.34.0: the stock of an internet access package is its unused codes; nothing else moves it. */
export function internetAccessStock(productId: string, productName: string): AppError {
  return conflict(
    `${productName} is an internet access package: its stock is its unused codes. Load or remove codes instead.`,
    { code: 'INTERNET_ACCESS_STOCK', productId, productName },
  );
}

/** 0.34.0: an internet access code is handed over at the till, after payment. */
export function internetAccessTillOnly(productId: string, productName: string): AppError {
  return conflict(
    `${productName} is sold at the till only: its code is handed over when the sale is paid.`,
    { code: 'INTERNET_ACCESS_TILL_ONLY', productId, productName },
  );
}

/**
 * Applies one stock movement to a product whose row is already locked by the caller
 * (`SELECT … FOR UPDATE`). Throws 409 when the stock would go negative and that is not allowed.
 */
export async function applyMovement(
  client: DbClient,
  input: MovementInput,
): Promise<{ movementId: number; stockAfterMilli: number }> {
  const r = await client.query<{ stock_milli: string | number; name: string; kind: ProductKind }>(
    'SELECT stock_milli, name, kind FROM products WHERE id = $1 FOR UPDATE',
    [input.productId],
  );
  if (!r.rows[0]) throw notFound('Product');
  if (r.rows[0].kind === 'internet_access' && !input.accessCodes)
    throw internetAccessStock(input.productId, r.rows[0].name);
  const after = Number(r.rows[0].stock_milli) + input.delta;
  if (after < 0 && !input.allowNegative) {
    throw conflict(`Insufficient stock for ${r.rows[0].name}`, {
      code: 'INSUFFICIENT_STOCK',
      productId: input.productId,
      productName: r.rows[0].name,
      availableMilli: Number(r.rows[0].stock_milli),
      requestedMilli: -input.delta,
    });
  }
  const costMills =
    input.unitCostMills !== undefined && input.unitCostMills !== null
      ? input.unitCostMills
      : input.unitCostCents === null
        ? null
        : input.unitCostCents * 10;
  const inserted = await client.query<{ id: string }>(
    `INSERT INTO inventory_movements (product_id, movement_type, quantity_milli_delta, stock_after_milli, unit_cost_cents,
                                      unit_cost_mills, reason, reference_type, reference_id, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id::text`,
    [
      input.productId,
      input.type,
      input.delta,
      after,
      costMills === null ? null : millsToCents(costMills),
      costMills,
      input.reason,
      input.referenceType,
      input.referenceId,
      input.actorUserId,
    ],
  );
  await client.query('UPDATE products SET stock_milli = $2 WHERE id = $1', [
    input.productId,
    after,
  ]);
  return { movementId: Number(inserted.rows[0]!.id), stockAfterMilli: after };
}
