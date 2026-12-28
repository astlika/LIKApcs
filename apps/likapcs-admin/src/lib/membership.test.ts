import { describe, expect, it } from 'vitest';
import {
  CODE128_QUIET_MODULES,
  code128Bars,
  type CustomerSummary,
  type MembershipTypeSummary,
} from '@likapcs/shared';
import {
  CARD_MM,
  benefitsOf,
  cardFileName,
  cardPrintHtml,
  cardSvg,
  durationText,
  forgetScannedCustomer,
  percentText,
  previewPeriod,
  rememberScannedCustomer,
  shopToday,
  takeScannedCustomer,
  type CardFace,
} from './membership';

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

const customer = (over: Partial<CustomerSummary> = {}): CustomerSummary => ({
  id: 'c1',
  code: 'C-0001',
  name: 'Arben Krasniqi',
  phone: null,
  email: null,
  membership: null,
  membershipUntil: null,
  membershipTypeId: null,
  membershipSince: null,
  member: null,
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

describe('memberships in the Admin (0.42.0)', () => {
  it("counts the day by the shop's clock, not by the PC's or by UTC", () => {
    // 23:30 UTC on the 12th is already the 13th in Prishtina (UTC+1 in winter).
    const late = new Date('2026-12-12T23:30:00Z');
    expect(shopToday('Europe/Belgrade', late)).toBe('2026-12-13');
    expect(shopToday('UTC', late)).toBe('2026-12-12');
    expect(shopToday('America/New_York', late)).toBe('2026-12-12');
    // A time zone that does not exist never breaks the screen.
    expect(shopToday('Nowhere/At_All', late)).toBe('2026-12-12');
  });

  it('says how long a level lasts, one or many', () => {
    const keys: string[] = [];
    const t = (key: string, params?: Record<string, string | number>) => {
      keys.push(key);
      return `${key}:${params?.n}`;
    };
    expect(durationText(1, 'month', t)).toBe('memberships.duration.monthOne:1');
    expect(durationText(28, 'day', t)).toBe('memberships.duration.dayMany:28');
    expect(durationText(2, 'year', t)).toBe('memberships.duration.yearMany:2');
    expect(keys).toHaveLength(3);
  });

  it('writes a percentage without needless zeros', () => {
    expect(percentText(500)).toBe('5');
    expect(percentText(750)).toBe('7.5');
    expect(percentText(1025)).toBe('10.25');
    expect(percentText(0)).toBe('0');
    expect(percentText(10_000)).toBe('100');
  });

  it('says what a level gives', () => {
    expect(benefitsOf(level())).toEqual({
      pcRateCentsPerHour: 70,
      productDiscountBp: 500,
      wifiProductName: null,
      hasWifi: false,
    });
    expect(benefitsOf(level({ wifiProductId: 'w', wifiProductName: 'WiFi 1 orë' }))).toMatchObject({
      hasWifi: true,
      wifiProductName: 'WiFi 1 orë',
    });
  });

  it('previews the period a level sold today would cover', () => {
    const today = '2026-12-12';
    // Nobody yet, or a customer without a level: from today, one calendar month.
    expect(previewPeriod(level(), null, today)).toMatchObject({
      startsOn: '2026-12-12',
      endsOn: '2027-01-11',
      renewal: false,
    });
    expect(previewPeriod(level(), customer(), today)).toMatchObject({ endsOn: '2027-01-11' });
    // The same level, still valid: added to its end.
    const holds = customer({ membershipTypeId: 'lvl-standard', membershipUntil: '2026-12-20' });
    expect(previewPeriod(level(), holds, today)).toMatchObject({
      startsOn: '2026-12-21',
      endsOn: '2027-01-20',
      renewal: true,
    });
    // Another level: from today, and the one he holds is given up.
    expect(previewPeriod(level({ id: 'lvl-vip' }), holds, today)).toMatchObject({
      startsOn: '2026-12-12',
      replaces: true,
    });
    // The same level that ran out: from today.
    const ranOut = customer({ membershipTypeId: 'lvl-standard', membershipUntil: '2026-12-01' });
    expect(previewPeriod(level(), ranOut, today)).toMatchObject({
      startsOn: '2026-12-12',
      renewal: false,
      replaces: false,
    });
    // The same level with no end: nothing to sell.
    const forever = customer({ membershipTypeId: 'lvl-standard', membershipUntil: null });
    expect(previewPeriod(level(), forever, today)).toBeNull();
    // An old free-text date without a level is not a membership.
    const label = customer({ membership: 'Gold', membershipUntil: '2030-01-01' });
    expect(previewPeriod(level(), label, today)).toMatchObject({ startsOn: '2026-12-12' });
    // 28 days count the first and the last day.
    expect(
      previewPeriod(level({ durationCount: 28, durationUnit: 'day' }), null, today),
    ).toMatchObject({ endsOn: '2027-01-08' });
  });

  it('keeps a scanned customer for the next window: once, and only for a moment', () => {
    forgetScannedCustomer();
    expect(takeScannedCustomer()).toBeNull();
    const arben = customer();
    rememberScannedCustomer(arben, 1_000);
    expect(takeScannedCustomer(31_000)).toBe(arben);
    // Used once.
    expect(takeScannedCustomer(31_000)).toBeNull();
    // Too long ago: forgotten.
    rememberScannedCustomer(arben, 1_000);
    expect(takeScannedCustomer(1_000 + 90_001)).toBeNull();
    // The last card scanned wins.
    const besa = customer({ id: 'c2', name: 'Besa' });
    rememberScannedCustomer(arben, 1_000);
    rememberScannedCustomer(besa, 2_000);
    expect(takeScannedCustomer(3_000)).toBe(besa);
    rememberScannedCustomer(arben, 1_000);
    forgetScannedCustomer();
    expect(takeScannedCustomer(1_001)).toBeNull();
  });
});

describe('the card as a picture (0.42.0)', () => {
  const face: CardFace = {
    shopName: 'LIKA Gaming',
    customerName: 'Arben Krasniqi',
    cardNumber: '2012345670',
    level: { name: 'VIP', color: '#f59e0b' },
  };
  const barRects = (svg: string) =>
    [...svg.matchAll(/<rect x="([\d.]+)" y="312" width="([\d.]+)" height="130"\/>/g)].map((m) => ({
      x: Number(m[1]),
      width: Number(m[2]),
    }));

  it('draws every bar of the code, black on white, with the quiet zones inside the white', () => {
    const svg = cardSvg(face);
    const { modules, bars } = code128Bars(face.cardNumber);
    const rects = barRects(svg);
    expect(rects).toHaveLength(bars.length);
    // Each module is 6 units (0.6 mm) wide and every bar sits on a whole unit.
    const module = 6;
    const first = rects[0]!.x;
    rects.forEach((r, i) => {
      expect(Number.isInteger(r.x)).toBe(true);
      expect(r.width).toBe(bars[i]!.width * module);
      expect(r.x - first).toBe((bars[i]!.x - bars[0]!.x) * module);
    });
    // The white panel behind the bars covers the bars and a quiet zone on each side.
    const panel =
      /<rect x="([\d.]+)" y="288" width="([\d.]+)" height="214" rx="14" fill="#ffffff"\/>/.exec(
        svg,
      )!;
    const panelX = Number(panel[1]);
    const panelWidth = Number(panel[2]);
    const last = rects[rects.length - 1]!;
    // … and more: about twenty modules of white on each side (the quiet zone asks for ten).
    expect(CODE128_QUIET_MODULES).toBe(10);
    expect(first - panelX).toBeGreaterThanOrEqual(18 * module);
    expect(panelX + panelWidth - (last.x + last.width)).toBeGreaterThanOrEqual(18 * module);
    expect(panelX + panelWidth / 2).toBe(428);
    expect(last.x + last.width - first).toBe(modules * module);
    // The code is in the middle of the card and inside it.
    expect(first + (modules * module) / 2).toBe(428);
    expect(panelX).toBeGreaterThan(0);
    expect(panelX + panelWidth).toBeLessThan(856);
    expect(svg).toContain('<g fill="#000000" shape-rendering="crispEdges">');
    // The number under the bars, in groups a person can read out.
    expect(svg).toContain('>2012 345 670</text>');
    expect(svg).toContain('>LIKA Gaming</text>');
    expect(svg).toContain('>VIP</text>');
    expect(svg).toContain('fill="#f59e0b"');
  });

  it('a card without a level has no level line and a neutral colour', () => {
    const svg = cardSvg({ ...face, level: null });
    expect(svg).not.toContain('>VIP</text>');
    expect(svg).toContain('fill="#334155"');
    expect(barRects(svg)).toHaveLength(code128Bars(face.cardNumber).bars.length);
  });

  it('a name with signs of its own cannot break the picture', () => {
    const svg = cardSvg({
      ...face,
      shopName: 'Net & Play <Club>',
      customerName: '"Beni" <script>alert(1)</script>',
      level: { name: 'A&B', color: '#123456' },
    });
    expect(svg).not.toContain('<script>');
    expect(svg).toContain('Net &amp; Play &lt;Club&gt;');
    expect(svg).toContain('&quot;Beni&quot; &lt;script&gt;alert(1)&lt;/script&gt;');
    expect(svg).toContain('>A&amp;B</text>');
    // Still one well-formed document: every tag that opens closes.
    expect(svg.match(/<text /g)).toHaveLength(svg.match(/<\/text>/g)!.length);
    expect(svg.startsWith('<svg ')).toBe(true);
    expect(svg.endsWith('</svg>')).toBe(true);
  });

  it('prints at the size of a bank card', () => {
    expect(CARD_MM).toEqual({ width: 85.6, height: 54 });
    const html = cardPrintHtml(face);
    expect(html).toContain('svg { width: 85.6mm; height: 54mm; display: block; }');
    expect(html).toContain('print-color-adjust: exact');
    expect(html).toContain('<title>Arben Krasniqi</title>');
    expect(html).toContain(cardSvg(face));
  });

  it('names the picture after the customer and the card', () => {
    expect(cardFileName('Arben Krasniqi', '2012345670')).toBe(
      'kartela-arben-krasniqi-2012345670.png',
    );
    expect(cardFileName('Çlirim Gëzim Ç.', '2000000006')).toBe(
      'kartela-clirim-gezim-c-2000000006.png',
    );
    expect(cardFileName('  ***  ', '2099999993')).toBe('kartela-klient-2099999993.png');
    expect(cardFileName('x'.repeat(80), '2012345670')).toBe(
      `kartela-${'x'.repeat(40)}-2012345670.png`,
    );
  });
});
