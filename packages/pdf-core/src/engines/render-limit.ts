/**
 * The most pixels one render may allocate. A page box is document-controlled (`/MediaBox`
 * and `/UserUnit`), and print at "actual size" multiplies it by a fixed scale and the device
 * ratio: a 40 000 pt page would ask a browser for a ~10¹⁰-pixel backing store and die. The
 * same ceiling the page-image writer uses (40 MP) keeps a hostile page a described failure.
 */
export const MAX_RENDER_PIXELS = 40 * 1024 * 1024;

/**
 * The scale to draw `size` (its extent at scale 1) at: `scale` when the raster stays inside
 * {@link MAX_RENDER_PIXELS}, else the largest scale that does. For a caller that would rather have
 * a large sheet with less detail than no result; it says so to the reader when the scale drops.
 */
export function fittingScale(
  size: { readonly width: number; readonly height: number },
  scale: number,
): number {
  return Math.min(scale, Math.sqrt(MAX_RENDER_PIXELS / (size.width * size.height)));
}
