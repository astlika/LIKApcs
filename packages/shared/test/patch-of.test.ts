import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  customerPatchSchema,
  updateStationSchema,
  updateGamingPackageSchema,
  updatePricingRuleSchema,
  updateCategorySchema,
  adAlbumPatchSchema,
  patchOf,
} from '../src/index.js';

describe('patchOf (PATCH semantics: absent stays absent)', () => {
  const schema = z.object({
    name: z.string().trim().min(1),
    count: z.number().int().default(7),
    enabled: z.boolean().default(true),
    nullableDefault: z.string().nullable().default(null),
    plain: z.number(),
  });
  const patch = patchOf(schema);

  it('parse({}) is empty — defaults are not injected', () => {
    expect(patch.parse({})).toEqual({});
  });
  it('a provided field parses; other defaults stay absent', () => {
    expect(patch.parse({ name: 'PC' })).toEqual({ name: 'PC' });
    expect(patch.parse({ enabled: false })).toEqual({ enabled: false });
  });
  it('explicit null keeps the "clear the value" meaning', () => {
    expect(patch.parse({ nullableDefault: null })).toEqual({ nullableDefault: null });
  });
  it('optional fields without defaults survive unchanged', () => {
    expect(patch.parse({ plain: 3 })).toEqual({ plain: 3 });
  });
});

describe('the shared PATCH schemas do not inject defaults', () => {
  it('customerPatchSchema.parse({}) is empty (no status/discount/creditLimit reset)', () => {
    expect(customerPatchSchema.parse({})).toEqual({});
  });
  it('updateStationSchema.parse({}) is empty (isEnabled is not re-applied)', () => {
    expect(updateStationSchema.parse({})).toEqual({});
  });
  it('updateGamingPackageSchema.parse({}) is empty', () => {
    expect(updateGamingPackageSchema.parse({})).toEqual({});
  });
  it('updatePricingRuleSchema.parse({}) is empty', () => {
    expect(updatePricingRuleSchema.parse({})).toEqual({});
  });
  it('updateCategorySchema.parse({}) is empty', () => {
    expect(updateCategorySchema.parse({})).toEqual({});
  });
  it('adAlbumPatchSchema.parse({}) is empty (enabled is not re-forced)', () => {
    expect(adAlbumPatchSchema.parse({})).toEqual({});
  });
});
