import { describe, expect, it } from 'vitest';
import type {
  CustomerMembership,
  CustomerSummary,
  MembershipTypeSummary,
  OfferSummary,
  ProductSummary,
} from '@likapcs/shared';
import {
  OFFER_MAX_UNITS,
  addFreeItem,
  addMemberWifi,
  customerDiscounts,
  isMemberWifiLine,
  memberWifiOffer,
  membershipLineOf,
  setMembershipItem,
  withCustomer,
  addOfferChecked,
  addOfferItem,
  hasOffer,
  pcBlocker,
  pcItemsFromCart,
  addTimeItem,
  addToCart,
  addToCartChecked,
  cartItemCount,
  cartQuantityOf,
  cartToRequest,
  cartTotals,
  emptyCart,
  hasInternetAccess,
  isInternetAccess,
  lineKey,
  lineName,
  removeLine,
  ScanBuffer,
  setLineDiscount,
  setQuantity,
  setQuantityChecked,
  stockLimitMilli,
} from './cart';

const product = (over: Partial<ProductSummary>): ProductSummary => ({
  id: 'p1',
  kind: 'standard',
  parentId: null,
  parentName: null,
  variantLabel: null,
  variantCount: 0,
  name: 'Cola',
  sku: 'SKU-1',
  categoryId: null,
  categoryName: null,
  categoryColor: null,
  brand: null,
  supplierId: null,
  taxCategoryId: null,
  taxRateBp: 1800,
  unitCode: 'pc',
  unitIsDecimal: false,
  purchaseCostCents: 90,
  averageCostCents: 90,
  sellingPriceCents: 150,
  sellingPriceMills: 1500,
  purchaseCostMills: 900,
  averageCostMills: 900,
  promoPriceCents: null,
  clientMenu: false,
  clientMenuOrder: 0,
  priceIncludesTax: true,
  imageUrl: null,
  stockMilli: 10_000,
  minStockMilli: 0,
  allowNegativeStock: false,
  trackStock: true,
  lowStock: false,
  description: null,
  storageLocation: null,
  isActive: true,
  barcodes: [],
  addons: [],
  createdAt: '',
  updatedAt: '',
  ...over,
});

describe('cart', () => {
  it('merges the same product, edits quantities and removes lines', () => {
    let cart = addToCart(emptyCart(), product({}));
    cart = addToCart(cart, product({}), 2000);
    expect(cart.lines).toHaveLength(1);
    expect(cart.lines[0]!.quantityMilli).toBe(3000);
    cart = addToCart(cart, product({ id: 'p2', name: 'Chips', sellingPriceCents: 120 }));
    expect(cart.lines).toHaveLength(2);
    cart = setQuantity(cart, 'p1', 1000);
    expect(cart.lines[0]!.quantityMilli).toBe(1000);
    cart = setQuantity(cart, 'p2', 0);
    expect(cart.lines.map((l) => lineKey(l))).toEqual(['p1']);
    cart = removeLine(cart, 'p1');
    expect(cart.lines).toEqual([]);
  });

  it('previews totals with the shared arithmetic and clamps impossible discounts', () => {
    let cart = addToCart(emptyCart(), product({}), 2000);
    cart = setLineDiscount(cart, 'p1', 50);
    cart = { ...cart, discountCents: 10 };
    const t = cartTotals(cart);
    expect(t.subtotalCents).toBe(250);
    expect(t.totalCents).toBe(240);
    expect(t.taxCents).toBe(37); // 240 / 1.18 = 203.39 → tax 37
    const clamped = cartTotals({ ...cart, discountCents: 10_000 });
    expect(clamped.totalCents).toBe(0);
  });

  it('serialises the request body with the idempotency key', () => {
    const cart = addToCart(emptyCart(), product({}));
    const body = cartToRequest({ ...cart, notes: '  table 4 ' });
    expect(body.items).toEqual([{ productId: 'p1', quantityMilli: 1000, discountCents: 0 }]);
    expect(body.notes).toBe('table 4');
    expect(body.clientRequestId).toHaveLength(36);
    expect(emptyCart().clientRequestId).not.toBe(cart.clientRequestId);
  });
});

describe('staff purchase (0.20.7)', () => {
  it('prices products at purchase cost, PC time at zero, and ignores discounts and promos', () => {
    let cart = addToCart(
      emptyCart(),
      product({ sellingPriceCents: 150, purchaseCostCents: 90, promoPriceCents: 100 }),
      2000,
    );
    cart = addToCart(
      cart,
      product({ id: 'p2', name: 'Chips', sellingPriceCents: 120, purchaseCostCents: 70 }),
    );
    cart = { ...cart, staff: true, discountCents: 50 };
    cart = setLineDiscount(cart, lineKey(cart.lines[0]!), 30);
    const totals = cartTotals(cart, 1000);
    expect(totals.subtotalCents).toBe(2 * 90 + 70);
    expect(totals.discountCents).toBe(0);
    expect(totals.totalCents).toBe(250);
  });

  it('is the normal price again when the flag is off', () => {
    const cart = addToCart(emptyCart(), product({ sellingPriceCents: 150, purchaseCostCents: 90 }));
    expect(cartTotals(cart).totalCents).toBe(150);
    expect(cartTotals({ ...cart, staff: false }).totalCents).toBe(150);
  });
});

describe('ScanBuffer', () => {
  it('recognises a fast burst ending with Enter as a scan', () => {
    const buf = new ScanBuffer(40, 4);
    const t0 = 1000;
    for (const [i, ch] of [...'5449000000996'].entries()) buf.push(ch, t0 + i * 8);
    expect(buf.flush(t0 + 13 * 8)).toBe('5449000000996');
  });

  it('ignores human typing speed and short bursts', () => {
    const buf = new ScanBuffer(40, 4);
    const t0 = 1000;
    for (const [i, ch] of [...'cola'].entries()) buf.push(ch, t0 + i * 150);
    expect(buf.flush(t0 + 4 * 150)).toBeNull();
    buf.push('1', 5000);
    buf.push('2', 5005);
    expect(buf.flush(5010)).toBeNull();
  });

  it('0.19.0: an off-inventory line is priced at the typed price, with the default tax, and sent as a description', () => {
    const cart = addFreeItem(
      emptyCart(),
      { name: '  Repair  ', unitPriceCents: 1000, taxRateBp: 1800, quantityMilli: 2000 },
      () => 'k1',
    );
    expect(cart.lines).toHaveLength(1);
    const line = cart.lines[0]!;
    expect(lineKey(line)).toBe('free:k1');
    expect(lineName(line)).toBe('Repair');
    // 2 × 10.00, prices include tax at 18 %: total 20.00, tax 3.05 (20.00 × 18/118 rounded).
    const t = cartTotals(cart);
    expect(t.totalCents).toBe(2000);
    expect(t.taxCents).toBe(305);
    const body = cartToRequest(cart);
    expect(body.items).toEqual([
      { description: 'Repair', unitPriceCents: 1000, quantityMilli: 2000, discountCents: 0 },
    ]);
  });

  it('0.19.0: free lines never merge; each keeps its own key, quantity and discount', () => {
    let cart = addFreeItem(
      emptyCart(),
      { name: 'Tape', unitPriceCents: 50, taxRateBp: 0 },
      () => 'a',
    );
    cart = addFreeItem(cart, { name: 'Tape', unitPriceCents: 50, taxRateBp: 0 }, () => 'b');
    expect(cart.lines.map((l) => lineKey(l))).toEqual(['free:a', 'free:b']);
    cart = setQuantity(cart, 'free:a', 3000);
    cart = setLineDiscount(cart, 'free:b', 20);
    expect(cartTotals(cart).totalCents).toBe(150 + 50 - 20);
    cart = removeLine(cart, 'free:a');
    expect(cart.lines.map((l) => lineKey(l))).toEqual(['free:b']);
  });

  it('0.19.0: a product line added after a free line keeps the product request shape', () => {
    let cart = addFreeItem(
      emptyCart(),
      { name: 'Service', unitPriceCents: 300, taxRateBp: 0 },
      () => 'z',
    );
    cart = addToCart(cart, product({}), 1000);
    expect(cartToRequest(cart).items).toEqual([
      { description: 'Service', unitPriceCents: 300, quantityMilli: 1000, discountCents: 0 },
      { productId: 'p1', quantityMilli: 1000, discountCents: 0 },
    ]);
  });

  it('0.19.0: a PC-time line is one unit per booking, priced by the quote, and sent as stationId + minutes', () => {
    let cart = addTimeItem(
      emptyCart(),
      { stationId: 's1', stationCode: 'PC-03', minutes: 60, unitPriceCents: 600, taxRateBp: 0 },
      () => 'a',
    );
    cart = addTimeItem(
      cart,
      { stationId: 's2', stationCode: 'PC-04', minutes: 30, unitPriceCents: 300, taxRateBp: 0 },
      () => 'b',
    );
    expect(cart.lines.map((l) => lineKey(l))).toEqual(['time:a', 'time:b']);
    expect(lineName(cart.lines[0]!)).toBe('PC-03 · 60 min');
    // Quantity is fixed for PC time: the edit is ignored, not turned into a second booking.
    cart = setQuantity(cart, 'time:a', 3000);
    expect(cart.lines[0]!).toMatchObject({ quantityMilli: 1000 });
    expect(cartTotals(cart).totalCents).toBe(600 + 300);
    cart = setLineDiscount(cart, 'time:b', 50);
    expect(cartTotals(cart).totalCents).toBe(600 + 250);
    expect(cartToRequest(cart).items).toEqual([
      { stationId: 's1', minutes: 60, discountCents: 0 },
      { stationId: 's2', minutes: 30, discountCents: 50 },
    ]);
    cart = removeLine(cart, 'time:a');
    expect(cart.lines.map((l) => lineKey(l))).toEqual(['time:b']);
  });

  it('0.19.0: a PC-time line never changes a product line into something else', () => {
    let cart = addToCart(emptyCart(), product({}), 1000);
    cart = addTimeItem(
      cart,
      { stationId: 's1', stationCode: 'PC-03', minutes: 60, unitPriceCents: 600, taxRateBp: 0 },
      () => 'a',
    );
    cart = addToCart(cart, product({}), 1000);
    expect(cart.lines[0]).toMatchObject({ kind: 'product', quantityMilli: 2000 });
    expect(cart.lines[1]).toMatchObject({ kind: 'time', minutes: 60 });
  });

  it('0.19.1: the same product with different extras is separate lines; the same extras merge', () => {
    const tost = product({
      id: 'tost',
      name: 'Tost',
      sellingPriceCents: 300,
      addons: [
        { id: 'k', name: 'Kackavall', priceCents: 50 },
        { id: 'h', name: 'Proshute', priceCents: 120 },
      ],
    });
    let cart = emptyCart();
    cart = addToCart(cart, tost, 1000, ['k']);
    cart = addToCart(cart, tost, 1000);
    cart = addToCart(cart, tost, 1000, ['k']);
    cart = addToCart(cart, tost, 1000, ['h', 'k']);
    cart = addToCart(cart, tost, 1000, ['k', 'h']);
    expect(cart.lines).toHaveLength(3);
    expect(cart.lines[0]).toMatchObject({ addonIds: ['k'], quantityMilli: 2000 });
    expect(cart.lines[1]).toMatchObject({ addonIds: [], quantityMilli: 1000 });
    expect(cart.lines[2]).toMatchObject({ addonIds: ['h', 'k'], quantityMilli: 2000 });
    expect(lineKey(cart.lines[0]!)).not.toBe(lineKey(cart.lines[1]!));
    expect(lineName(cart.lines[0]!)).toBe('Tost + Kackavall');
    expect(lineName(cart.lines[2]!)).toBe('Tost + Kackavall + Proshute');
  });

  it('0.19.1: extras add their price to the unit price, and are sent as addonIds', () => {
    const tost = product({
      id: 'tost',
      sellingPriceCents: 300,
      addons: [{ id: 'k', name: 'Kackavall', priceCents: 50 }],
    });
    const cart = addToCart(emptyCart(), tost, 2000, ['k', 'unknown']);
    const totals = cartTotals(cart);
    expect(totals.subtotalCents).toBe(700);
    expect(cartToRequest(cart).items[0]).toEqual({
      productId: 'tost',
      quantityMilli: 2000,
      discountCents: 0,
      addonIds: ['k'],
    });
    // a line without extras sends the plain request shape
    expect(cartToRequest(addToCart(emptyCart(), tost)).items[0]).not.toHaveProperty('addonIds');
  });
  it('0.20.8: PC time with no PC is sent as minutes + the name (no stationId); the line says so', () => {
    let cart = addTimeItem(
      emptyCart(),
      { holderName: 'Arben', minutes: 45, unitPriceCents: 450, taxRateBp: 0 },
      () => 'n',
    );
    expect(lineName(cart.lines[0]!)).toBe('PC time · 45 min · Arben');
    expect(cartToRequest(cart).items[0]).toEqual({
      holderName: 'Arben',
      minutes: 45,
      discountCents: 0,
    });
    cart = addTimeItem(emptyCart(), { minutes: 30, unitPriceCents: 300, taxRateBp: 0 }, () => 'm');
    expect(cartToRequest(cart).items[0]).toEqual({ minutes: 30, discountCents: 0 });
  });
});

describe('0.27.4: a cart can go to a PC bill', () => {
  it('a product-only cart with whole units goes to a PC', () => {
    const cart = addToCart(emptyCart(), product({ id: 'cola' }), 2000);
    expect(pcBlocker(cart)).toBeNull();
    expect(pcItemsFromCart(cart)).toEqual([
      { productId: 'cola', quantity: 2, expectedPriceCents: 150 },
    ]);
  });

  it('PC time and free items stop it', () => {
    const timed = addTimeItem(emptyCart(), { minutes: 30, unitPriceCents: 75, taxRateBp: 0 });
    expect(pcBlocker(timed)).toBe('notPc');
    const free = addFreeItem(emptyCart(), { name: 'Kafe', unitPriceCents: 100, taxRateBp: 0 });
    expect(pcBlocker(free)).toBe('notPc');
    expect(pcItemsFromCart(free)).toEqual([]);
  });

  it('extras, fractions and discounts stop it', () => {
    const base = addToCart(emptyCart(), product({ id: 'cola' }));
    const line = base.lines[0]!;
    if (line.kind !== 'product') throw new Error('expected a product line');
    const withExtra = { ...base, lines: [{ ...line, addonIds: ['x'] }] };
    expect(pcBlocker(withExtra)).toBe('addons');
    expect(pcBlocker(addToCart(emptyCart(), product({ id: 'cola' }), 500))).toBe('whole');
    expect(pcBlocker(setLineDiscount(base, lineKey(line), 50))).toBe('discount');
    expect(pcBlocker({ ...base, discountCents: 100 })).toBe('discount');
  });
});

describe('stock at the till (0.33.4)', () => {
  const stocked = (over: Record<string, unknown> = {}) =>
    ({
      id: 'cola',
      name: 'Coca-Cola',
      isActive: true,
      sellingPriceCents: 150,
      promoPriceCents: null,
      taxRateBp: 0,
      trackStock: true,
      allowNegativeStock: false,
      stockMilli: 3000,
      addons: [],
      ...over,
    }) as unknown as Parameters<typeof addToCartChecked>[1];

  it('limits only products that are tracked and may not go below zero', () => {
    expect(stockLimitMilli(stocked())).toBe(3000);
    expect(stockLimitMilli(stocked({ stockMilli: -2000 }))).toBe(0);
    expect(stockLimitMilli(stocked({ allowNegativeStock: true, stockMilli: 0 }))).toBeNull();
    expect(stockLimitMilli(stocked({ trackStock: false, stockMilli: 0 }))).toBeNull();
  });

  it('adds up to the stock and refuses the next one whole', () => {
    let cart = emptyCart();
    for (let i = 0; i < 3; i += 1) {
      const res = addToCartChecked(cart, stocked());
      expect(res.refused).toBeNull();
      cart = res.cart;
    }
    expect(cartQuantityOf(cart, 'cola')).toBe(3000);
    const fourth = addToCartChecked(cart, stocked());
    expect(fourth.refused).toEqual({ productName: 'Coca-Cola', stockMilli: 3000, allowedMilli: 0 });
    expect(fourth.cart).toBe(cart);
    // A product with no stock cannot be added at all.
    const empty = addToCartChecked(
      emptyCart(),
      stocked({ id: 'chips', name: 'Çips', stockMilli: 0 }),
    );
    expect(empty.refused?.allowedMilli).toBe(0);
    expect(empty.cart.lines).toHaveLength(0);
  });

  it('never limits a product allowed below zero or not tracked', () => {
    const water = stocked({ id: 'water', allowNegativeStock: true, stockMilli: -2000 });
    const coffee = stocked({ id: 'coffee', trackStock: false, stockMilli: 0 });
    let cart = emptyCart();
    for (const p of [water, water, water, coffee, coffee]) {
      const res = addToCartChecked(cart, p);
      expect(res.refused).toBeNull();
      cart = res.cart;
    }
    expect(cartQuantityOf(cart, 'water')).toBe(3000);
    expect(cartQuantityOf(cart, 'coffee')).toBe(2000);
  });

  it('cuts a typed quantity to the stock and lets it go down freely', () => {
    const cart = addToCartChecked(emptyCart(), stocked()).cart;
    const typed = setQuantityChecked(cart, 'cola', 10_000);
    expect(typed.refused).toEqual({
      productName: 'Coca-Cola',
      stockMilli: 3000,
      allowedMilli: 3000,
    });
    expect(cartQuantityOf(typed.cart, 'cola')).toBe(3000);
    const down = setQuantityChecked(typed.cart, 'cola', 1000);
    expect(down.refused).toBeNull();
    expect(cartQuantityOf(down.cart, 'cola')).toBe(1000);
    // The stock shrank under a parked sale: raising is refused and the line keeps what it has.
    const shrunk = {
      ...typed.cart,
      lines: typed.cart.lines.map((l) =>
        l.kind === 'product' ? { ...l, product: stocked({ stockMilli: 1000 }) } : l,
      ),
    };
    const more = setQuantityChecked(shrunk, 'cola', 4000);
    expect(more.refused?.allowedMilli).toBe(1000);
    expect(cartQuantityOf(more.cart, 'cola')).toBe(3000);
  });
});

describe('internet access at the till (0.34.0)', () => {
  const wifi = (over: Partial<ProductSummary> = {}) =>
    product({
      id: 'wifi-1h',
      name: 'Internet 1h',
      kind: 'internet_access',
      stockMilli: 3000,
      ...over,
    });

  it('is an ordinary line in the cart, limited by the codes that are left', () => {
    let cart = addToCartChecked(emptyCart(), wifi()).cart;
    cart = addToCartChecked(cart, wifi()).cart;
    expect(cart.lines).toHaveLength(1);
    expect(cartQuantityOf(cart, 'wifi-1h')).toBe(2000);
    expect(isInternetAccess(wifi())).toBe(true);
    expect(isInternetAccess(product({}))).toBe(false);
    expect(hasInternetAccess(cart)).toBe(true);
    expect(hasInternetAccess(addToCart(emptyCart(), product({})))).toBe(false);
    // Three codes left: the fourth is refused.
    cart = addToCartChecked(cart, wifi()).cart;
    const fourth = addToCartChecked(cart, wifi());
    expect(fourth.refused).toEqual({
      productName: 'Internet 1h',
      stockMilli: 3000,
      allowedMilli: 0,
    });
    expect(cartQuantityOf(fourth.cart, 'wifi-1h')).toBe(3000);
    // No codes at all: nothing goes in.
    const none = addToCartChecked(emptyCart(), wifi({ stockMilli: 0 }));
    expect(none.refused?.allowedMilli).toBe(0);
    expect(none.cart.lines).toHaveLength(0);
  });

  it('is sold by the piece: a typed fraction becomes a whole number of codes', () => {
    const cart = addToCartChecked(emptyCart(), wifi({ stockMilli: 10_000 })).cart;
    expect(cartQuantityOf(setQuantityChecked(cart, 'wifi-1h', 2500).cart, 'wifi-1h')).toBe(3000);
    expect(cartQuantityOf(setQuantityChecked(cart, 'wifi-1h', 2400).cart, 'wifi-1h')).toBe(2000);
    expect(cartQuantityOf(setQuantityChecked(cart, 'wifi-1h', 300).cart, 'wifi-1h')).toBe(1000);
    // Zero still removes the line; an ordinary product keeps its fraction.
    expect(setQuantityChecked(cart, 'wifi-1h', 0).cart.lines).toHaveLength(0);
    const cola = addToCart(emptyCart(), product({ id: 'cola' }));
    expect(cartQuantityOf(setQuantityChecked(cola, 'cola', 2500).cart, 'cola')).toBe(2500);
  });

  it('never goes to a PC bill: the code is handed over when the sale is paid', () => {
    const cart = addToCart(addToCart(emptyCart(), product({ id: 'cola' })), wifi());
    expect(pcBlocker(cart)).toBe('internet');
    expect(pcBlocker(removeLine(cart, 'wifi-1h'))).toBeNull();
  });

  it('a product saved before this version has no kind and is an ordinary product', () => {
    const old = { ...product({ id: 'old' }) } as Partial<ProductSummary>;
    delete old.kind;
    const cart = addToCart(emptyCart(), old as ProductSummary);
    expect(hasInternetAccess(cart)).toBe(false);
    expect(pcBlocker(cart)).toBeNull();
  });
});

describe('offers at the till (0.36.0, one click since 0.36.1)', () => {
  const item = (
    over: Partial<OfferSummary['items'][number]> = {},
  ): OfferSummary['items'][number] => ({
    productId: 'cola',
    name: 'Coca-Cola',
    quantityMilli: 1000,
    unitCode: 'pcs',
    unitPriceCents: 150,
    available: true,
    imageUrl: null,
    stockMilli: null,
    stockLimited: false,
    taxRateBp: 1800,
    unitCostMills: 450,
    ...over,
  });
  const offer = (over: Partial<OfferSummary> = {}): OfferSummary => ({
    id: 'offer-1',
    name: 'Coca-Cola + 60 min',
    priceCents: 300,
    minutes: 60,
    isActive: true,
    items: [item()],
    productsCents: 150,
    available: true,
    stockUnits: null,
    profit: null,
    sold: null,
    createdAt: '2026-11-20T10:00:00.000Z',
    updatedAt: '2026-11-20T10:00:00.000Z',
    ...over,
  });
  /** An offer whose Coca-Cola counts its stock and may not go below zero. */
  const limited = (stockMilli: number, quantityMilli = 1000): OfferSummary =>
    offer({ items: [item({ stockMilli, stockLimited: true, quantityMilli })] });

  it('goes in with one click: one line at the offer price, nothing asked, sent as the offer alone', () => {
    const cart = addOfferItem(emptyCart(), { offer: offer(), taxRateBp: 1800 });
    expect(cart.lines).toHaveLength(1);
    expect(hasOffer(cart)).toBe(true);
    expect(lineName(cart.lines[0]!)).toBe('Coca-Cola + 60 min');
    expect(cartTotals(cart).totalCents).toBe(300);
    // No PC and no name: the minutes wait at the desk as paid time.
    expect(cartToRequest(cart).items).toEqual([{ offerId: 'offer-1' }]);
  });

  it('the same offer again raises the quantity of its line; each unit is sent as its own item', () => {
    let cart = addOfferItem(emptyCart(), { offer: offer(), taxRateBp: 1800 });
    cart = addOfferItem(cart, { offer: offer(), taxRateBp: 1800 });
    cart = addOfferItem(cart, {
      offer: offer({ id: 'offer-2', name: 'Dy pije' }),
      taxRateBp: 1800,
    });
    expect(cart.lines).toHaveLength(2);
    expect(cart.lines[0]).toMatchObject({ kind: 'offer', quantityMilli: 2000 });
    expect(cartTotals(cart).totalCents).toBe(900);
    expect(cartItemCount(cart)).toBe(3);
    expect(cartToRequest(cart).items).toEqual([
      { offerId: 'offer-1' },
      { offerId: 'offer-1' },
      { offerId: 'offer-2' },
    ]);
  });

  it('the line follows the offer as it is now (a price changed between two clicks)', () => {
    let cart = addOfferItem(emptyCart(), { offer: offer(), taxRateBp: 1800 });
    cart = addOfferItem(cart, { offer: offer({ priceCents: 250 }), taxRateBp: 1800 });
    expect(cartTotals(cart).totalCents).toBe(500);
  });

  it('takes whole units and no line discount, sits beside products, never goes to a PC bill', () => {
    let cart = addToCart(emptyCart(), product({ id: 'cola' }));
    cart = addOfferItem(cart, { offer: offer({ minutes: 0 }), taxRateBp: 1800 });
    const offerKey = lineKey(cart.lines[1]!);
    expect(cartTotals(cart).totalCents).toBe(150 + 300);

    cart = setQuantity(cart, offerKey, 2600);
    cart = setLineDiscount(cart, offerKey, 100);
    expect(cart.lines[1]).toMatchObject({ kind: 'offer', quantityMilli: 3000, discountCents: 0 });
    expect(cartTotals(cart).totalCents).toBe(150 + 900);
    cart = setQuantity(cart, offerKey, 1000);
    expect(cartToRequest(cart).items).toEqual([
      { productId: 'cola', quantityMilli: 1000, discountCents: 0 },
      { offerId: 'offer-1' },
    ]);
    // Never more than the cap, however much is typed.
    expect(setQuantity(cart, offerKey, 999_000).lines[1]).toMatchObject({
      quantityMilli: OFFER_MAX_UNITS * 1000,
    });

    expect(pcBlocker(cart)).toBe('notPc');
    const without = setQuantity(cart, offerKey, 0);
    expect(hasOffer(without)).toBe(false);
    expect(pcBlocker(without)).toBeNull();
  });

  it('is not added past the stock of its product', () => {
    const two = limited(2000);
    let step = addOfferChecked(emptyCart(), { offer: two, taxRateBp: 1800 });
    expect(step.refused).toBeNull();
    step = addOfferChecked(step.cart, { offer: two, taxRateBp: 1800 });
    expect(step.refused).toBeNull();
    expect(step.cart.lines[0]).toMatchObject({ quantityMilli: 2000 });
    const third = addOfferChecked(step.cart, { offer: two, taxRateBp: 1800 });
    expect(third.cart).toBe(step.cart);
    // What the line may hold at most is said too: the whole stock, no other line takes of it.
    expect(third.refused).toEqual({
      productName: 'Coca-Cola',
      stockMilli: 2000,
      allowedMilli: 2000,
    });

    // Two of the product in every offer: a stock of three covers one offer.
    const pair = limited(3000, 2000);
    const one = addOfferChecked(emptyCart(), { offer: pair, taxRateBp: 1800 });
    expect(one.refused).toBeNull();
    expect(addOfferChecked(one.cart, { offer: pair, taxRateBp: 1800 }).refused).toMatchObject({
      productName: 'Coca-Cola',
      stockMilli: 3000,
    });

    // Nothing on the shelf: not even one.
    const none = addOfferChecked(emptyCart(), { offer: limited(0), taxRateBp: 1800 });
    expect(none.cart.lines).toHaveLength(0);
    expect(none.refused).toMatchObject({ productName: 'Coca-Cola', stockMilli: 0 });
  });

  it('the stock is shared with the product sold on its own, both ways', () => {
    const cola = product({ id: 'cola', name: 'Coca-Cola', trackStock: true, stockMilli: 3000 });
    const three = limited(3000);
    // Two on their own, then offers: only one more Coca-Cola is left.
    let cart = addToCart(emptyCart(), cola, 2000);
    const first = addOfferChecked(cart, { offer: three, taxRateBp: 1800 });
    expect(first.refused).toBeNull();
    expect(addOfferChecked(first.cart, { offer: three, taxRateBp: 1800 }).refused).toMatchObject({
      productName: 'Coca-Cola',
      stockMilli: 3000,
      allowedMilli: 1000,
    });
    // An offer first: the product on its own is counted against what the offer took.
    cart = addOfferItem(emptyCart(), { offer: three, taxRateBp: 1800 });
    expect(cartQuantityOf(cart, 'cola')).toBe(1000);
    expect(addToCartChecked(cart, cola, 2000).refused).toBeNull();
    expect(addToCartChecked(cart, cola, 3000).refused).toMatchObject({ allowedMilli: 2000 });
  });

  it('a typed quantity is cut to what the stock allows; products not counted are never limited', () => {
    const three = limited(3000);
    const cart = addOfferItem(emptyCart(), { offer: three, taxRateBp: 1800 });
    const offerKey = lineKey(cart.lines[0]!);
    const cut = setQuantityChecked(cart, offerKey, 10_000);
    expect(cut.cart.lines[0]).toMatchObject({ quantityMilli: 3000 });
    expect(cut.refused).toMatchObject({ productName: 'Coca-Cola', stockMilli: 3000 });
    // Down is always allowed; zero removes the line.
    expect(setQuantityChecked(cut.cart, offerKey, 1000).cart.lines[0]).toMatchObject({
      quantityMilli: 1000,
    });
    expect(setQuantityChecked(cut.cart, offerKey, 0).cart.lines).toHaveLength(0);

    let free = addOfferItem(emptyCart(), { offer: offer(), taxRateBp: 1800 });
    const typed = setQuantityChecked(free, lineKey(free.lines[0]!), 7400);
    expect(typed.refused).toBeNull();
    expect(typed.cart.lines[0]).toMatchObject({ quantityMilli: 7000 });
    // The cap: one more click leaves the cart as it is, without a stock message.
    free = setQuantity(free, lineKey(free.lines[0]!), OFFER_MAX_UNITS * 1000);
    const capped = addOfferChecked(free, { offer: offer(), taxRateBp: 1800 });
    expect(capped.cart).toBe(free);
    expect(capped.refused).toBeNull();
  });
});

describe('memberships at the till (0.42.0)', () => {
  const level = (over: Partial<MembershipTypeSummary> = {}): MembershipTypeSummary => ({
    id: 'lvl-standard',
    name: 'Standard',
    color: '#6366f1',
    priceCents: 500,
    durationCount: 1,
    durationUnit: 'month',
    pcRateCentsPerHour: 70,
    productDiscountBp: 500,
    wifiProductId: null,
    wifiProductName: null,
    isActive: true,
    sortOrder: 0,
    activeMembers: 0,
    createdAt: '',
    updatedAt: '',
    ...over,
  });
  const member = (over: Partial<CustomerMembership> = {}): CustomerMembership => ({
    typeId: 'lvl-standard',
    name: 'Standard',
    color: '#6366f1',
    until: '2027-01-11',
    daysLeft: 31,
    pcRateCentsPerHour: 70,
    productDiscountBp: 500,
    wifiProductId: null,
    wifiProductName: null,
    wifiUsedToday: null,
    ...over,
  });
  const customer = (over: Partial<CustomerSummary> = {}): CustomerSummary => ({
    id: 'c1',
    code: 'C-0001',
    name: 'Arben',
    phone: null,
    email: null,
    membership: 'Standard',
    membershipUntil: '2027-01-11',
    membershipTypeId: 'lvl-standard',
    membershipSince: '2026-12-12',
    member: member(),
    membershipExpired: false,
    cardNumber: '2012345670',
    discountBp: 0,
    loyaltyPoints: 0,
    walletBalanceCents: 0,
    balanceDueCents: 0,
    creditLimitCents: 0,
    notes: null,
    status: 'active',
    loginUsername: null,
    loginEnabled: false,
    lastLoginAt: null,
    createdAt: '',
    updatedAt: '',
    ...over,
  });
  const wifi = product({
    id: 'wifi',
    name: 'WiFi 1 orë',
    kind: 'internet_access',
    sellingPriceCents: 100,
    stockMilli: 2000,
  });

  it('the level takes its percentage off each product line and nothing else', () => {
    // Cola 2 × 1.50 = 3.00 → −0.15; Chips 1.20 → −0.06; PC time, a typed item and a level: nothing.
    let cart = addToCart(emptyCart(), product({}), 2000);
    cart = addToCart(cart, product({ id: 'p2', name: 'Chips', sellingPriceCents: 120 }));
    cart = addTimeItem(cart, {
      stationId: 's1',
      stationCode: 'PC-01',
      minutes: 60,
      unitPriceCents: 70,
      taxRateBp: 1800,
    });
    cart = addFreeItem(cart, { name: 'Printim', unitPriceCents: 200, taxRateBp: 1800 });
    const totals = cartTotals(cart, 0, 500);
    expect(totals.levelDiscountCents).toBe(21);
    expect(totals.lines.map((l) => l.discountCents)).toEqual([15, 6, 0, 0]);
    expect(totals.totalCents).toBe(300 + 120 + 70 + 200 - 21);
    expect(totals.memberDiscount).toBe(false);
    // Without a level the same cart costs the whole amount.
    expect(cartTotals(cart).totalCents).toBe(690);
    expect(cartTotals(cart).levelDiscountCents).toBe(0);
  });

  it('gives way to what the cashier typed: a line with a discount, or a discount on the sale', () => {
    let cart = addToCart(emptyCart(), product({}), 2000);
    cart = addToCart(cart, product({ id: 'p2', name: 'Chips', sellingPriceCents: 120 }));
    // A typed discount on the Cola line: only the Chips line takes the level's percentage.
    const typedLine = setLineDiscount(cart, 'p1', 50);
    const a = cartTotals(typedLine, 0, 500);
    expect(a.lines.map((l) => l.discountCents)).toEqual([50, 6]);
    expect(a.levelDiscountCents).toBe(6);
    expect(a.totalCents).toBe(300 - 50 + 120 - 6);
    // A typed discount on the whole sale: the level gives nothing here.
    const b = cartTotals({ ...cart, discountCents: 100 }, 0, 500);
    expect(b.levelDiscountCents).toBe(0);
    expect(b.totalCents).toBe(320);
  });

  it("is never added to the customer's own discount, and a staff purchase takes neither", () => {
    const cart = addToCart(emptyCart(), product({}), 2000);
    // Own 10 % and a level with 5 %: the level's 5 % counts, line by line.
    const both = cartTotals(cart, 1000, 500);
    expect(both.levelDiscountCents).toBe(15);
    expect(both.memberDiscount).toBe(false);
    expect(both.totalCents).toBe(285);
    // A level with no product discount leaves the customer's own 10 % on the sale.
    const own = cartTotals(cart, 1000, 0);
    expect(own.levelDiscountCents).toBe(0);
    expect(own.memberDiscount).toBe(true);
    expect(own.totalCents).toBe(270);
    // Staff pay the purchase cost: 2 × 0.90.
    const staff = cartTotals({ ...cart, staff: true }, 1000, 500);
    expect(staff.levelDiscountCents).toBe(0);
    expect(staff.totalCents).toBe(180);
    expect(customerDiscounts(customer({ discountBp: 1000 }))).toEqual([1000, 500]);
    expect(customerDiscounts(customer({ member: null, discountBp: 250 }))).toEqual([250, 0]);
    expect(customerDiscounts(null)).toEqual([0, 0]);
  });

  it('a level is one line at its price: one per sale, no quantity, no discount, never to a PC', () => {
    let cart = addToCart(emptyCart(), product({}));
    cart = setMembershipItem(cart, { type: level(), taxRateBp: 1800 });
    expect(membershipLineOf(cart)).toMatchObject({ kind: 'membership', unitPriceCents: 500 });
    expect(lineName(cart.lines[1]!)).toBe('Standard');
    // Another level takes the place of the first.
    const vip = level({ id: 'lvl-vip', name: 'VIP', priceCents: 2500, productDiscountBp: 0 });
    cart = setMembershipItem(cart, { type: vip, taxRateBp: 1800 });
    expect(cart.lines).toHaveLength(2);
    expect(membershipLineOf(cart)!.type.id).toBe('lvl-vip');
    // The quantity and the discount stay as they are.
    cart = setQuantity(cart, 'membership', 3000);
    cart = setLineDiscount(cart, 'membership', 100);
    expect(cart.lines[1]).toMatchObject({ quantityMilli: 1000, discountCents: 0 });
    expect(cartItemCount(cart)).toBe(2);
    // The level's percentage is not taken off the level itself: only off the Cola.
    const totals = cartTotals(cart, 0, 500);
    expect(totals.lines.map((l) => l.discountCents)).toEqual([8, 0]);
    expect(totals.totalCents).toBe(150 - 8 + 2500);
    expect(pcBlocker(cart)).toBe('notPc');
    expect(cartToRequest(cart).items).toEqual([
      { productId: 'p1', quantityMilli: 1000, discountCents: 0 },
      { membershipTypeId: 'lvl-vip' },
    ]);
    expect(membershipLineOf(removeLine(cart, 'membership'))).toBeNull();
  });

  it('the free code of the day is one line at 0.00 beside the paid ones', () => {
    // A paid code first, then the free one: two lines, each with its own key.
    let cart = addToCart(emptyCart(), wifi);
    const free = addMemberWifi(cart, wifi);
    expect(free.refused).toBeNull();
    cart = free.cart;
    expect(cart.lines.map(lineKey)).toEqual(['wifi', 'wifi|member-wifi']);
    expect(cart.lines.map(isMemberWifiLine)).toEqual([false, true]);
    // The level's percentage comes off the paid code, never off the free one.
    const totals = cartTotals(cart, 0, 500);
    expect(totals.lines.map((l) => l.lineTotalCents)).toEqual([95, 0]);
    expect(totals.totalCents).toBe(95);
    // Once per sale; one code, whatever is typed; no discount.
    expect(addMemberWifi(cart, wifi).cart).toBe(cart);
    cart = setQuantity(cart, 'wifi|member-wifi', 4000);
    cart = setLineDiscount(cart, 'wifi|member-wifi', 10);
    expect(cart.lines[1]).toMatchObject({ quantityMilli: 1000, discountCents: 0 });
    // Another paid code joins the paid line, not the free one.
    expect(cartQuantityOf(cart, 'wifi')).toBe(2000);
    expect(addToCartChecked(cart, wifi).refused).toMatchObject({ allowedMilli: 0 });
    expect(cartToRequest(cart).items).toEqual([
      { productId: 'wifi', quantityMilli: 1000, discountCents: 0 },
      { productId: 'wifi', quantityMilli: 1000, memberWifi: true },
    ]);
    expect(hasInternetAccess(cart)).toBe(true);
    expect(pcBlocker(cart)).toBe('internet');
  });

  it('no code left: the free one is refused like any other unit of that package', () => {
    const cart = addToCart(emptyCart(), wifi, 2000);
    const refused = addMemberWifi(cart, wifi);
    expect(refused.cart).toBe(cart);
    expect(refused.refused).toMatchObject({
      productName: 'WiFi 1 orë',
      stockMilli: 2000,
      allowedMilli: 0,
    });
  });

  it('the free code leaves the sale with the member it was for', () => {
    const vip = customer({
      id: 'c2',
      member: member({
        wifiProductId: 'wifi',
        wifiProductName: 'WiFi 1 orë',
        wifiUsedToday: false,
      }),
    });
    expect(memberWifiOffer(vip)).toEqual({
      productId: 'wifi',
      productName: 'WiFi 1 orë',
      usedToday: false,
    });
    expect(memberWifiOffer(customer())).toBeNull();
    expect(memberWifiOffer(null)).toBeNull();

    let cart = withCustomer(addToCart(emptyCart(), product({})), vip);
    expect(cart.customerId).toBe('c2');
    cart = addMemberWifi(cart, wifi).cart;
    expect(cart.lines).toHaveLength(2);
    // The same member again (a card scanned twice): the line stays.
    expect(withCustomer(cart, vip).lines).toHaveLength(2);
    // A member whose level gives another package, one who took it today, one without a level,
    // and no customer at all: the free line goes, the Cola stays.
    const others = [
      customer({ member: member({ wifiProductId: 'other', wifiUsedToday: false }) }),
      customer({ member: member({ wifiProductId: 'wifi', wifiUsedToday: true }) }),
      customer({ member: null }),
      null,
    ];
    for (const other of others) {
      const next = withCustomer(cart, other);
      expect(next.lines.map(lineKey)).toEqual(['p1']);
      expect(next.customerId).toBe(other?.id ?? null);
    }
  });
});

describe('credit-restricted product promotions', () => {
  it('previews normal price for restricted items and keeps allowed promotions', () => {
    const restricted = product({
      id: 'restricted',
      sellingPriceCents: 200,
      promoPriceCents: 125,
      promoAllowOnCredit: false,
    });
    const allowed = product({
      id: 'allowed',
      sellingPriceCents: 300,
      promoPriceCents: 150,
      promoAllowOnCredit: true,
    });
    const cart = addToCart(addToCart(emptyCart(), restricted), allowed);
    expect(cartTotals(cart).totalCents).toBe(275);
    expect(cartTotals(cart, 0, 0, true).totalCents).toBe(350);
  });
});
