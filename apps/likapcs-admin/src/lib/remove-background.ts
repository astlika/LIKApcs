/** Remove edge-connected pixels close to the corner colours, suitable for plain backgrounds.
 * This is deliberately not AI segmentation: objects touching a similar-coloured edge may be lost.
 * The input is copied so the caller can always keep the original.
 */
export function removePlainBackground(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  tolerance = 35,
): Uint8ClampedArray {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    pixels.length !== width * height * 4
  ) {
    throw new Error('invalid_image');
  }
  const out = new Uint8ClampedArray(pixels);
  const count = width * height;
  const seen = new Uint8Array(count);
  const queue = new Int32Array(count);
  const corners = [0, width - 1, (height - 1) * width, count - 1].map((i) => [
    pixels[i * 4]!,
    pixels[i * 4 + 1]!,
    pixels[i * 4 + 2]!,
    pixels[i * 4 + 3]!,
  ]);
  const limit = Math.max(0, Math.min(255, tolerance));
  const matches = (i: number) => {
    const off = i * 4;
    if (pixels[off + 3] === 0) return true;
    return corners.some(
      ([r, g, b, a]) =>
        a! > 0 &&
        Math.max(
          Math.abs(pixels[off]! - r!),
          Math.abs(pixels[off + 1]! - g!),
          Math.abs(pixels[off + 2]! - b!),
        ) <= limit,
    );
  };
  let start = 0;
  let end = 0;
  const add = (i: number) => {
    if (!seen[i]) {
      seen[i] = 1;
      if (matches(i)) queue[end++] = i;
    }
  };
  for (let x = 0; x < width; x++) {
    add(x);
    add((height - 1) * width + x);
  }
  for (let y = 0; y < height; y++) {
    add(y * width);
    add(y * width + width - 1);
  }
  while (start < end) {
    const i = queue[start++]!;
    out[i * 4 + 3] = 0;
    const x = i % width;
    if (x > 0) add(i - 1);
    if (x + 1 < width) add(i + 1);
    if (i >= width) add(i - width);
    if (i + width < count) add(i + width);
  }
  return out;
}
