import { describe, expect, it } from 'vitest';
import { removePlainBackground } from './remove-background';

describe('plain background removal', () => {
  it('removes edge-connected background but preserves an enclosed object and input', () => {
    const input = new Uint8ClampedArray(
      Array.from({ length: 9 }, (_, i) =>
        i === 4 ? [10, 20, 30, 255] : [255, 255, 255, 255],
      ).flat(),
    );
    const result = removePlainBackground(input, 3, 3, 10);
    expect(result[3]).toBe(0);
    expect(result[4 * 4 + 3]).toBe(255);
    expect(input[3]).toBe(255);
  });
  it('rejects invalid sizes', () => {
    expect(() => removePlainBackground(new Uint8ClampedArray(4), 2, 2)).toThrow();
  });
});
