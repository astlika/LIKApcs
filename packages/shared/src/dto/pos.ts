import { z } from 'zod';
import { ACCESS_CODES_MAX_PER_LOAD, ACCESS_CODE_MAX_LENGTH, ACCESS_CODE_PATTERN } from '../access-codes.js';
import { patchOf } from './common.js';
import type { ProductAddonSummary } from './sales.js';
// ─── Phase 5: catalogue, inventory & POS ─────────────────────────────────────

const hexColor = z.string().regex(/^#[0-9a-fA-F]{6}$/, '#RRGGBB');
const barcodeValue = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9._-]{3,64}$/, 'barcode');
const nullableText = (max: number) => z.string().trim().max(max).nullable().default(null);

export const taxCategorySchema = z.object({
  name: z.string().trim().min(1).max(60),
  rateBp: z.number().int().min(0).max(10_000),
  isDefault: z.boolean().default(false),
  isActive: z.boolean().default(true),
});
export type TaxCategoryInput = z.infer<typeof taxCategorySchema>;
export interface TaxCategorySummary {
  id: string;
  name: string;
  rateBp: number;
  isDefault: boolean;
  isActive: boolean;
}

export const categorySchema = z.object({
  name: z.string().trim().min(1).max(80),
  parentId: z.string().uuid().nullable().default(null),
  color: hexColor.nullable().default(null),
  sortOrder: z.number().int().min(0).max(10_000).default(0),
  isActive: z.boolean().default(true),
});
export type CategoryInput = z.infer<typeof categorySchema>;
export const updateCategorySchema = patchOf(categorySchema);
export interface CategorySummary {
  id: string;
  name: string;
  parentId: string | null;
  color: string | null;
  sortOrder: number;
  isActive: boolean;
  productCount: number;
}

export const productBarcodeSchema = z.object({
  barcode: barcodeValue,
  quantityMilli: z.number().int().min(1).max(1_000_000_000).default(1000),
  isPrimary: z.boolean().default(false),
});
export type ProductBarcodeInput = z.infer<typeof productBarcodeSchema>;

/**
 * 0.34.0: what a product is. `internet_access` is a Wi-Fi package whose stock is its unused access
 * codes (see `internetAccessLoadSchema`); it is created with the codes, never with `POST /products`.
 */
export const PRODUCT_KINDS = ['standard', 'internet_access'] as const;
export type ProductKind = (typeof PRODUCT_KINDS)[number];

export const productSchema = z.object({
  name: z.string().trim().min(1).max(120),
  /** Empty → generated (`SKU-000001`). */
  sku: z.string().trim().max(40).optional(),
  categoryId: z.string().uuid().nullable().default(null),
  brand: nullableText(80),
  supplierId: z.string().uuid().nullable().default(null),
  taxCategoryId: z.string().uuid().nullable().default(null),
  unitCode: z.string().trim().min(1).max(16).default('pc'),
  purchaseCostCents: z.number().int().min(0).max(100_000_000).default(0),
  sellingPriceCents: z.number().int().min(0).max(100_000_000),
  /**
   * Exact unit values in mills (thousandths of €, 0.125 € = 125). When sent, they win and the
   * cent fields are derived from them; sales still charge whole cents.
   */
  purchaseCostMills: z.number().int().min(0).max(10_000_000_000).optional(),
  sellingPriceMills: z.number().int().min(0).max(10_000_000_000).optional(),
  priceIncludesTax: z.boolean().default(true),
  minStockMilli: z.number().int().min(0).max(1_000_000_000).default(0),
  allowNegativeStock: z.boolean().default(false),
  trackStock: z.boolean().default(true),
  description: nullableText(1000),
  storageLocation: nullableText(80),
  isActive: z.boolean().default(true),
  /** Offered on the PC menu (orders from the seat, 0.10.0). */
  clientMenu: z.boolean().default(false),
  barcodes: z.array(productBarcodeSchema).max(20).default([]),
  /** 0.19.0: this product is a variant of `parentId` (e.g. size M of a T-shirt). Both or neither. */
  parentId: z.string().uuid().nullable().default(null),
  variantLabel: z.string().trim().min(1).max(40).nullable().default(null),
  /** Opening stock recorded as an `initial` movement when the product is created. */
  initialStockMilli: z.number().int().min(0).max(1_000_000_000).optional(),
});
export type ProductInput = z.infer<typeof productSchema>;
export const updateProductSchema = patchOf(
  productSchema.omit({ barcodes: true, initialStockMilli: true }),
);
export type UpdateProductInput = z.infer<typeof updateProductSchema>;

export interface ProductBarcodeSummary {
  id: string;
  barcode: string;
  isPrimary: boolean;
  quantityMilli: number;
}

export interface ProductSummary {
  id: string;
  name: string;
  /** 0.34.0: `internet_access` for a Wi-Fi package (its stock is its unused codes). */
  kind: ProductKind;
  sku: string;
  categoryId: string | null;
  categoryName: string | null;
  categoryColor: string | null;
  brand: string | null;
  supplierId: string | null;
  taxCategoryId: string | null;
  /** Effective rate: the product's tax category or the business default. */
  taxRateBp: number;
  unitCode: string;
  unitIsDecimal: boolean;
  purchaseCostCents: number;
  averageCostCents: number;
  sellingPriceCents: number;
  /** The same unit values in mills (thousandths of €). The cent fields are these, rounded. */
  purchaseCostMills: number;
  averageCostMills: number;
  sellingPriceMills: number;
  /**
   * Price the POS charges right now when a product ad with a promo is live (always below
   * `sellingPriceCents`), otherwise null. Derived by the server — never sent by the POS.
   */
  promoPriceCents: number | null;
  /** Whether the active product promotion may be used when the sale includes debt. */
  promoAllowOnCredit?: boolean;
  priceIncludesTax: boolean;
  stockMilli: number;
  minStockMilli: number;
  allowNegativeStock: boolean;
  trackStock: boolean;
  lowStock: boolean;
  description: string | null;
  storageLocation: string | null;
  isActive: boolean;
  /** Offered on the PC menu (customers can order it from their seat, 0.10.0). */
  clientMenu: boolean;
  clientMenuOrder: number;
  /** 0.19.0: the parent product this one is a variant of, its label, and how many variants it has. */
  parentId: string | null;
  parentName: string | null;
  variantLabel: string | null;
  variantCount: number;
  /** Server-relative URL of the product picture (`/api/v1/files/products/<file>`), or null. */
  imageUrl: string | null;
  /**
   * 0.37.0: a small copy of the picture (longest side `PRODUCT_THUMB_SIDE`) for tiles and lists,
   * or null while none has been made. Missing from an older server: show `imageUrl` then.
   */
  imageThumbUrl?: string | null;
  barcodes: ProductBarcodeSummary[];
  /** 0.19.1: extras with their own price (see `productAddonsSchema`). */
  addons: ProductAddonSummary[];
  createdAt: string;
  updatedAt: string;
}

/** Product picture fetched by the server from a link (the file is then stored locally). */
export const productImageFromUrlSchema = z.object({
  url: z.string().trim().url().max(2000),
});
export type ProductImageFromUrlInput = z.infer<typeof productImageFromUrlSchema>;

export const PRODUCT_IMAGE_MAX_BYTES = 5 * 1024 * 1024;
export const PRODUCT_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const;
/**
 * 0.37.0: the small copy of a product picture. The till shows a picture 48 px wide; this size
 * stays sharp on a dense screen and still decodes in a fraction of a millisecond.
 */
export const PRODUCT_THUMB_SIDE = 160;
export const PRODUCT_THUMB_MAX_BYTES = 256 * 1024;

/** 0.37.0: a product whose picture has no small copy yet (`GET /catalog/product-thumbs/missing`). */
export interface ProductThumbMissing {
  id: string;
  /** The picture's file name — sent back with the small copy, so a replaced picture is noticed. */
  image: string;
  imageUrl: string;
}

/** 0.23.0: which wallpaper a bulk upload sets. The desktop one must be JPEG or PNG (Windows). */
export const WALLPAPER_KINDS = ['lock', 'desktop'] as const;
export type WallpaperKind = (typeof WALLPAPER_KINDS)[number];
export const DESKTOP_WALLPAPER_TYPES = ['image/jpeg', 'image/png'] as const;

export interface BulkWallpaperResult {
  kind: WallpaperKind;
  updated: number;
  stationIds: string[];
}

/** Bulk wallpaper target: `all` or up to 200 comma-separated station ids. */
export const bulkWallpaperQuerySchema = z.object({
  kind: z.enum(WALLPAPER_KINDS),
  stations: z.string().min(1).max(8000),
});

export const productListQuerySchema = z.object({
  /** Only products offered on the PC menu (0.10.0). */
  menu: z.coerce.boolean().optional(),
  q: z.string().trim().max(80).optional(),
  categoryId: z.string().uuid().optional(),
  lowStock: z.coerce.boolean().optional(),
  /** 0.34.0: only products of this kind (e.g. the internet access packages). */
  kind: z.enum(PRODUCT_KINDS).optional(),
  active: z.enum(['all', 'active', 'inactive']).default('active'),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(500).default(50),
});
export type ProductListQuery = z.infer<typeof productListQuerySchema>;

// ─── 0.34.0: internet access (Wi-Fi codes sold as products) ──────────────────

/** One code as it is stored: see `ACCESS_CODE_PATTERN`. */
const accessCodeSchema = z.string().regex(ACCESS_CODE_PATTERN, 'access code');

/** A new package: an ordinary product of the kind `internet_access`. */
export const internetAccessPackageSchema = z.object({
  /** What the till and the receipt show: "Internet 1h". */
  name: z.string().trim().min(1).max(120),
  sellingPriceCents: z.number().int().min(0).max(100_000_000),
  categoryId: z.string().uuid().nullable().default(null),
  /** The stock list marks the package "running low" from this many unused codes down. */
  lowAtCodes: z.number().int().min(0).max(100_000).default(10),
});
export type InternetAccessPackageInput = z.infer<typeof internetAccessPackageSchema>;

/**
 * `POST /internet-access/load`: adds pasted codes to a package — an existing one (`productId`) or
 * a new one (`package`), exactly one of the two. A code that already waits to be sold is always
 * left out; a code that was sold before is left out unless `allowSoldBefore` says the hotspot
 * system issued it again.
 */
export const internetAccessLoadSchema = z
  .object({
    productId: z.string().uuid().optional(),
    package: internetAccessPackageSchema.optional(),
    codes: z.array(accessCodeSchema).max(ACCESS_CODES_MAX_PER_LOAD),
    allowSoldBefore: z.boolean().default(false),
  })
  .refine((v) => (v.productId === undefined) !== (v.package === undefined), {
    message: 'Provide productId or package',
    path: ['productId'],
  })
  .refine((v) => v.package !== undefined || v.codes.length > 0, {
    message: 'Paste at least one code',
    path: ['codes'],
  });
export type InternetAccessLoadRequest = z.infer<typeof internetAccessLoadSchema>;

/** `POST /internet-access/check`: what a paste would do, without changing anything. */
export const internetAccessCheckSchema = z.object({
  codes: z.array(accessCodeSchema).min(1).max(ACCESS_CODES_MAX_PER_LOAD),
});
export type InternetAccessCheckRequest = z.infer<typeof internetAccessCheckSchema>;

/** A pasted code that is already known to the system. */
export interface InternetAccessKnownCode {
  code: string;
  productId: string;
  productName: string;
  /** When it was sold (the last time, if more than once); null while it waits to be sold. */
  soldAt: string | null;
}

export interface InternetAccessCheckResult {
  /** Codes the system has never seen. */
  fresh: number;
  /** Codes that already wait to be sold: they are never loaded twice. */
  waiting: InternetAccessKnownCode[];
  /** Codes that were sold before. */
  soldBefore: InternetAccessKnownCode[];
}

export interface InternetAccessPackageSummary {
  product: ProductSummary;
  /** Unused codes: the same number as the product's stock. */
  availableCodes: number;
  soldCodes: number;
  lastLoadedAt: string | null;
  lastSoldAt: string | null;
  /** 0.36.0: shown on the quick bar of the POS and of the Stations page (`GET` of the list only). */
  inBar?: boolean;
}

export interface InternetAccessLoadResult extends InternetAccessCheckResult {
  package: InternetAccessPackageSummary;
  /** How many codes were added now (`fresh`, plus the sold-before ones when they were allowed). */
  added: number;
  /** The id of this load (null when nothing was added): `remove` takes it to undo the paste. */
  batchId: string | null;
  /** True when the package itself was created by this request. */
  created: boolean;
}

export const INTERNET_ACCESS_CODE_STATUSES = ['available', 'sold'] as const;
export type InternetAccessCodeStatus = (typeof INTERNET_ACCESS_CODE_STATUSES)[number];

export const internetAccessCodesQuerySchema = z.object({
  productId: z.string().uuid().optional(),
  status: z.enum(INTERNET_ACCESS_CODE_STATUSES).optional(),
  /** A code or a part of it (case matters, as in the codes themselves). */
  q: z.string().trim().max(ACCESS_CODE_MAX_LENGTH).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(500).default(100),
});
export type InternetAccessCodesQuery = z.infer<typeof internetAccessCodesQuerySchema>;

export interface InternetAccessCodeSummary {
  id: number;
  code: string;
  status: InternetAccessCodeStatus;
  productId: string;
  productName: string;
  batchId: string;
  loadedAt: string;
  loadedByName: string | null;
  saleId: string | null;
  receiptNo: string | null;
  soldAt: string | null;
  soldByName: string | null;
}

/**
 * `POST /internet-access/remove`: takes unused codes out of a package (a wrong paste, codes the
 * hotspot system no longer accepts). Exactly one of: the listed `ids`, a whole `batchId`, or
 * `all` unused codes of the package. Sold codes are never removed.
 */
export const internetAccessRemoveSchema = z
  .object({
    productId: z.string().uuid(),
    ids: z.array(z.number().int().min(1)).min(1).max(ACCESS_CODES_MAX_PER_LOAD).optional(),
    batchId: z.string().uuid().optional(),
    all: z.literal(true).optional(),
    reason: z.string().trim().min(2).max(200),
  })
  .refine((v) => [v.ids, v.batchId, v.all].filter((x) => x !== undefined).length === 1, {
    message: 'Provide ids, batchId or all',
    path: ['ids'],
  });
export type InternetAccessRemoveRequest = z.infer<typeof internetAccessRemoveSchema>;

export interface InternetAccessRemoveResult {
  removed: number;
  package: InternetAccessPackageSummary;
}

/** Result of scanning/typing a code at the POS. */
export interface ProductLookupResponse {
  product: ProductSummary;
  /** Quantity sold by the scanned barcode (multi-packs), 1000 for SKU matches. */
  quantityMilli: number;
  matchedBy: 'barcode' | 'sku';
}

export const STOCK_ADJUSTMENT_TYPES = [
  'adjustment',
  'initial',
  'damaged',
  'expired',
  'missing',
  'stock_count',
] as const;
export type StockAdjustmentType = (typeof STOCK_ADJUSTMENT_TYPES)[number];

export const stockAdjustmentSchema = z
  .object({
    type: z.enum(STOCK_ADJUSTMENT_TYPES).default('adjustment'),
    /** Signed change in milli units … */
    quantityMilliDelta: z.number().int().optional(),
    /** … or the counted absolute stock (stock counts). Exactly one of the two. */
    newStockMilli: z.number().int().min(0).optional(),
    reason: z.string().trim().min(2).max(200),
    unitCostCents: z.number().int().min(0).max(100_000_000).optional(),
    /** Exact unit cost in mills; wins over `unitCostCents`. */
    unitCostMills: z.number().int().min(0).max(10_000_000_000).optional(),
  })
  .refine((v) => (v.quantityMilliDelta === undefined) !== (v.newStockMilli === undefined), {
    message: 'Provide quantityMilliDelta or newStockMilli',
    path: ['quantityMilliDelta'],
  });
export type StockAdjustmentInput = z.infer<typeof stockAdjustmentSchema>;

export interface InventoryMovementSummary {
  id: number;
  productId: string;
  productName: string;
  sku: string;
  movementType: string;
  quantityMilliDelta: number;
  stockAfterMilli: number;
  unitCostCents: number | null;
  /** Exact unit cost in mills (thousandths of €); null when the movement has no cost. */
  unitCostMills?: number | null;
  reason: string | null;
  referenceType: string | null;
  referenceId: string | null;
  createdByName: string | null;
  createdAt: string;
}

export const inventoryMovementsQuerySchema = z.object({
  productId: z.string().uuid().optional(),
  type: z.string().trim().max(30).optional(),
  from: z.string().datetime({ offset: true }).optional(),
  to: z.string().datetime({ offset: true }).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
});
