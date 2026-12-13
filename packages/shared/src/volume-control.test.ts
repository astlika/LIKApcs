import { describe, expect, it } from 'vitest';
import { volumeControlSchema } from './volume-control';

describe('Windows volume requests', () => {
  it('accepts a whole percentage including silence and maximum', () => {
    for (const level of [0, 1, 50, 100])
      expect(volumeControlSchema.safeParse({ level }).success).toBe(true);
  });
  it('rejects invalid or missing volume levels', () => {
    for (const level of [-1, 101, 2.5, '50', null])
      expect(volumeControlSchema.safeParse({ level }).success).toBe(false);
    expect(volumeControlSchema.safeParse({}).success).toBe(false);
  });
});
