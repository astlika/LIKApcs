/** Shared, deterministic card artwork. Barcode contrast and quiet zones are never customizable. */
import { z } from 'zod';
import { CODE128_QUIET_MODULES, code128Bars } from './code128.js';
import { formatCardNumber } from './memberships.js';

export const cardElementSchema = z.object({
  x: z.number().min(0).max(95),
  y: z.number().min(2).max(52),
  scale: z.number().min(0.5).max(1.5),
});
export const memberCardDesignSchema = z.object({
  template: z.enum(['midnight', 'minimal', 'aurora']),
  accent: z.string().regex(/^#[0-9a-fA-F]{6}$/),
  background: z
    .string()
    .max(240000)
    .regex(/^data:image\/(png|jpeg);base64,[a-zA-Z0-9+/]+=*$/)
    .optional(),
  positions: z
    .object({
      shop: cardElementSchema.optional(),
      name: cardElementSchema.optional(),
      level: cardElementSchema.optional(),
      logo: cardElementSchema.optional(),
    })
    .optional(),
  logo: z
    .string()
    .max(240000)
    .regex(/^data:image\/(png|jpeg);base64,[a-zA-Z0-9+/]+=*$/)
    .optional(),
});
export type MemberCardDesign = z.infer<typeof memberCardDesignSchema>;
export const DEFAULT_PHYSICAL_CARD: MemberCardDesign = { template: 'midnight', accent: '#8b5cf6' };
export const DEFAULT_PHONE_CARD: MemberCardDesign = { template: 'aurora', accent: '#8b5cf6' };
export interface MemberCardData {
  shopName: string;
  customerName: string;
  cardNumber: string;
  level: string | null;
}
const xml = (s: string): string =>
  s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');

/** A standalone SVG with a fixed white barcode area and scannable Code 128 quiet zones. */
export function memberCardSvg(
  data: MemberCardData,
  design: MemberCardDesign,
  format: 'physical' | 'phone',
): string {
  const parsed = memberCardDesignSchema.parse(design);
  const phone = format === 'phone';
  const width = phone ? 1080 : 856;
  const height = phone ? 1920 : 540;
  const light = parsed.template === 'minimal';
  const text = light ? '#101827' : '#ffffff';
  const bg = light ? '#f4f6fb' : '#101225';
  const { bars, modules } = code128Bars(data.cardNumber);
  const moduleWidth = 6;
  const codeWidth = (modules + CODE128_QUIET_MODULES * 2) * moduleWidth;
  const codeX = (width - codeWidth) / 2;
  const codeY = phone ? 1350 : 330;
  const barcode = bars
    .map(
      (bar) =>
        `<rect x="${codeX + (bar.x + CODE128_QUIET_MODULES) * moduleWidth}" y="${codeY}" width="${bar.width * moduleWidth}" height="${phone ? 175 : 105}"/>`,
    )
    .join('');
  const defaults = phone
    ? {
        shop: { x: 9.3, y: 10.94, scale: 1 },
        name: { x: 6.5, y: 40.6, scale: 1 },
        level: { x: 6.5, y: 44.8, scale: 1 },
        logo: { x: 79.2, y: 4.7, scale: 1 },
      }
    : {
        shop: { x: 8.4, y: 13.3, scale: 1 },
        name: { x: 4.9, y: 45.4, scale: 1 },
        level: { x: 4.9, y: 51, scale: 1 },
        logo: { x: 83.6, y: 5.9, scale: 1 },
      };
  const pos = (key: keyof typeof defaults) => ({ ...defaults[key], ...parsed.positions?.[key] });
  const shop = pos('shop'),
    name = pos('name'),
    level = pos('level'),
    logo = pos('logo');
  const point = (n: number, dimension: number) => Math.round((n * dimension) / 100);
  const logoSize = (phone ? 140 : 90) * logo.scale;
  const panelY = phone ? 1260 : 300;
  const panelH = phone ? 360 : 200;
  const nameSize =
    Math.min(
      phone ? 68 : 42,
      Math.floor((phone ? 1500 : 1200) / Math.max(1, data.customerName.length)),
    ) * name.scale;
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}">`,
    `<rect width="${width}" height="${height}" rx="36" fill="${bg}"/>`,
    parsed.background
      ? `<image href="${parsed.background}" x="0" y="0" width="${width}" height="${height}" preserveAspectRatio="xMidYMid slice"/><rect width="${width}" height="${height}" fill="${bg}" opacity=".80"/>`
      : '',
    parsed.logo
      ? `<image href="${parsed.logo}" x="${point(logo.x, width)}" y="${point(logo.y, height)}" width="${logoSize}" height="${logoSize}" preserveAspectRatio="xMidYMid meet"/>`
      : '',
    `<circle cx="${width - 30}" cy="${phone ? 320 : 25}" r="${phone ? 440 : 240}" fill="${parsed.accent}" opacity="${parsed.template === 'aurora' ? '.42' : '.16'}"/>`,
    `<rect x="${phone ? 68 : 42}" y="${phone ? 100 : 36}" width="12" height="${phone ? 100 : 46}" rx="6" fill="${parsed.accent}"/>`,
    `<g fill="${text}" font-family="Arial, sans-serif"><text x="${point(shop.x, width)}" y="${point(shop.y, height)}" font-size="${(phone ? 50 : 32) * shop.scale}" font-weight="700">${xml(data.shopName.slice(0, 38))}</text>`,
    `<text x="${phone ? 70 : 42}" y="${phone ? 650 : 175}" font-size="${phone ? 25 : 18}" letter-spacing="4" opacity=".7">MEMBERSHIP</text>`,
    `<text x="${point(name.x, width)}" y="${point(name.y, height)}" font-size="${nameSize}" font-weight="700">${xml(data.customerName.slice(0, 100))}</text>`,
    `<text x="${point(level.x, width)}" y="${point(level.y, height)}" font-size="${(phone ? 38 : 22) * level.scale}" opacity=".8">${xml((data.level ?? '').slice(0, 60))}</text></g>`,
    `<rect x="0" y="${panelY}" width="${width}" height="${panelH}" fill="#fff"/>`,
    `<g fill="#000" shape-rendering="crispEdges">${barcode}</g>`,
    `<text x="${width / 2}" y="${phone ? 1580 : 475}" text-anchor="middle" font-family="monospace" font-size="${phone ? 38 : 26}" fill="#000">${xml(formatCardNumber(data.cardNumber))}</text></svg>`,
  ].join('');
}
