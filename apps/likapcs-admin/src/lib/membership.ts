/**
 * Memberships in the Admin (0.42.0): the small things every screen needs — the shop's "today",
 * the words for how long a level lasts and for what it gives, the customer a scanned card found
 * (kept for a moment so the next window can use him), and the card as a picture.
 *
 * Nothing here decides a price: the server does. These are previews and words.
 */
import {
  CODE128_QUIET_MODULES,
  memberCardSvg,
  type MemberCardDesign,
  code128Bars,
  formatCardNumber,
  localClock,
  membershipPeriod,
  type CustomerMembership,
  type CustomerSummary,
  type MembershipDurationUnit,
  type MembershipPeriod,
  type MembershipTypeSummary,
} from '@likapcs/shared';

/** Today in the shop (`locale.timezone`), as `YYYY-MM-DD` — the day a membership is counted by. */
export function shopToday(timeZone: string, at: Date = new Date()): string {
  try {
    return localClock(at, timeZone).date;
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

/** "28 ditë", "1 muaj", "2 vjet". */
export function durationText(
  count: number,
  unit: MembershipDurationUnit,
  t: (key: DurationKey, params?: Record<string, string | number>) => string,
): string {
  return t(`memberships.duration.${unit}${count === 1 ? 'One' : 'Many'}` as DurationKey, {
    n: count,
  });
}
export type DurationKey =
  | 'memberships.duration.dayOne'
  | 'memberships.duration.dayMany'
  | 'memberships.duration.monthOne'
  | 'memberships.duration.monthMany'
  | 'memberships.duration.yearOne'
  | 'memberships.duration.yearMany';

/** What a level gives, in the three things it can give. */
export interface LevelBenefits {
  pcRateCentsPerHour: number | null;
  productDiscountBp: number;
  wifiProductName: string | null;
  hasWifi: boolean;
}

export function benefitsOf(
  level:
    | Pick<
        MembershipTypeSummary,
        'pcRateCentsPerHour' | 'productDiscountBp' | 'wifiProductId' | 'wifiProductName'
      >
    | Pick<
        CustomerMembership,
        'pcRateCentsPerHour' | 'productDiscountBp' | 'wifiProductId' | 'wifiProductName'
      >,
): LevelBenefits {
  return {
    pcRateCentsPerHour: level.pcRateCentsPerHour,
    productDiscountBp: level.productDiscountBp,
    wifiProductName: level.wifiProductName,
    hasWifi: level.wifiProductId !== null,
  };
}

/** "5" for 500 bp, "7.5" for 750. */
export const percentText = (bp: number): string =>
  Number.isInteger(bp / 100) ? String(bp / 100) : (bp / 100).toFixed(2).replace(/0+$/, '');

/**
 * The period a level sold now would cover for this customer (null: he holds this very level with
 * no end, so there is nothing to sell him).
 */
export function previewPeriod(
  type: Pick<MembershipTypeSummary, 'id' | 'durationCount' | 'durationUnit'>,
  customer: Pick<CustomerSummary, 'membershipTypeId' | 'membershipUntil'> | null,
  today: string,
): MembershipPeriod | null {
  return membershipPeriod({
    today,
    current: {
      typeId: customer?.membershipTypeId ?? null,
      until: customer?.membershipTypeId ? (customer.membershipUntil ?? null) : null,
    },
    typeId: type.id,
    durationCount: type.durationCount,
    durationUnit: type.durationUnit,
  });
}

// ─── A card that was just scanned ────────────────────────────────────────────────
// On a page where nothing takes a customer yet (the PCs), a scanned card is remembered for a
// short while: the window opened next (start a PC) begins with that customer. Used once.

const SCAN_KEPT_MS = 90_000;
let scanned: { customer: CustomerSummary; at: number } | null = null;

export function rememberScannedCustomer(customer: CustomerSummary, at = Date.now()): void {
  scanned = { customer, at };
}

/** The customer of the last scanned card, if it was scanned a moment ago. Forgotten once taken. */
export function takeScannedCustomer(at = Date.now()): CustomerSummary | null {
  const held = scanned;
  scanned = null;
  if (!held || at - held.at > SCAN_KEPT_MS) return null;
  return held.customer;
}

export function forgetScannedCustomer(): void {
  scanned = null;
}

// ─── The card as a picture ───────────────────────────────────────────────────────

export interface CardFace {
  shopName: string;
  customerName: string;
  cardNumber: string;
  /** The level's name and colour; null: a card without a level. */
  level: { name: string; color: string } | null;
}

/** The size of a bank card (ISO ID-1), in millimetres. */
export const CARD_MM = { width: 85.6, height: 54 } as const;

/** The white panel the bars stand on, in units of the drawing (the card is 856 wide). */
const CARD_PANEL = { x: 40, width: 776 } as const;

const escapeXml = (value: string): string =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * The card as one SVG document, 856 × 540 units (a tenth of a millimetre each). The bars are
 * black on white with the quiet zones a scanner needs, whatever the colours around them; each
 * module is 6 units wide (0.6 mm), wide enough for a phone screen and a cheap printer.
 */
export function cardSvg(face: CardFace, design?: MemberCardDesign): string {
  if (design)
    return memberCardSvg(
      {
        shopName: face.shopName,
        customerName: face.customerName,
        cardNumber: face.cardNumber,
        level: face.level?.name ?? null,
      },
      design,
      'physical',
    );
  const { modules, bars } = code128Bars(face.cardNumber);
  const total = modules + CODE128_QUIET_MODULES * 2;
  // A whole number of units: every bar lands on whole pixels when the card is made a picture.
  const moduleWidth = 6;
  const codeWidth = total * moduleWidth;
  const codeX = (856 - codeWidth) / 2;
  const color = face.level?.color ?? '#334155';
  const rects = bars
    .map(
      (b) =>
        `<rect x="${(codeX + (b.x + CODE128_QUIET_MODULES) * moduleWidth).toFixed(2)}" y="312" width="${(b.width * moduleWidth).toFixed(2)}" height="130"/>`,
    )
    .join('');
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 856 540" width="856" height="540">`,
    `<rect width="856" height="540" rx="34" fill="#0f172a"/>`,
    `<rect width="856" height="150" rx="34" fill="${escapeXml(color)}"/>`,
    `<rect y="110" width="856" height="40" fill="${escapeXml(color)}"/>`,
    `<text x="44" y="68" font-family="Inter, 'Segoe UI', Arial, sans-serif" font-size="34" font-weight="700" fill="#ffffff">${escapeXml(face.shopName)}</text>`,
    face.level
      ? `<text x="44" y="118" font-family="Inter, 'Segoe UI', Arial, sans-serif" font-size="28" font-weight="600" fill="#ffffff" fill-opacity="0.92">${escapeXml(face.level.name)}</text>`
      : '',
    `<text x="44" y="222" font-family="Inter, 'Segoe UI', Arial, sans-serif" font-size="44" font-weight="700" fill="#f8fafc">${escapeXml(face.customerName)}</text>`,
    // The white panel is wider than the quiet zones ask for (about twenty modules a side): a
    // scanner that is held a little askew still starts and ends on white.
    `<rect x="${CARD_PANEL.x}" y="288" width="${CARD_PANEL.width}" height="214" rx="14" fill="#ffffff"/>`,
    `<g fill="#000000" shape-rendering="crispEdges">${rects}</g>`,
    `<text x="428" y="486" text-anchor="middle" font-family="'JetBrains Mono', Consolas, monospace" font-size="30" font-weight="600" letter-spacing="3" fill="#000000">${escapeXml(formatCardNumber(face.cardNumber))}</text>`,
    `</svg>`,
  ].join('');
}

/** A file name for the card of this customer: `kartela-arben-krasniqi-2012345670.png`. */
export function cardFileName(customerName: string, cardNumber: string): string {
  const slug = customerName
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/ë/gi, 'e')
    .replace(/ç/gi, 'c')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return `kartela-${slug || 'klient'}-${cardNumber}.png`;
}

/** The card as a PNG, three pixels per unit of the drawing (2568 × 1620): sharp on any phone. */
export async function cardPng(face: CardFace, scale = 3, design?: MemberCardDesign): Promise<Blob> {
  const svg = cardSvg(face, design);
  const url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml;charset=utf-8' }));
  try {
    const image = new Image();
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('The card could not be drawn'));
      image.src = url;
    });
    const canvas = document.createElement('canvas');
    canvas.width = 856 * scale;
    canvas.height = 540 * scale;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('The card could not be drawn');
    // A white sheet under the rounded corners: a picture viewer shows them on white, not black.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('The card could not be saved'))),
        'image/png',
      ),
    );
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** The page that prints the card at its real size (85.6 × 54 mm), one card per sheet. */
export function cardPrintHtml(face: CardFace, design?: MemberCardDesign): string {
  return [
    '<!doctype html><html><head><meta charset="utf-8"><title>',
    escapeXml(face.customerName),
    '</title><style>',
    '@page { margin: 8mm; }',
    'html, body { margin: 0; padding: 0; }',
    `svg { width: ${CARD_MM.width}mm; height: ${CARD_MM.height}mm; display: block; }`,
    '* { -webkit-print-color-adjust: exact; print-color-adjust: exact; }',
    '</style></head><body>',
    cardSvg(face, design),
    '</body></html>',
  ].join('');
}
