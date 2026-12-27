/**
 * Pages with pictures and drawing for the redaction tests, and readers that see them the way a reader
 * of the produced file does: rendered pixels, the decoded pixels of every image drawn, and the
 * corners of every path.
 */

import type { Image, Matrix, Path, PDFDocument, PDFObject } from 'mupdf';
import { loadMupdf } from '../engines/mupdf';
import { inProduced } from './redact.fixtures';

/** Side of the square test images, in pixels. */
export const SIDE = 40;

/** RGB samples no two of which are alike, so any lost or moved pixel shows. */
export function photo(): Uint8Array {
  const samples = new Uint8Array(SIDE * SIDE * 3);
  for (let index = 0; index < SIDE * SIDE; index += 1) {
    samples.set([200, 20 + (index % SIDE) * 5, 20 + Math.floor(index / SIDE) * 5], index * 3);
  }
  return samples;
}

const gradient = (): Uint8Array =>
  Uint8Array.from({ length: SIDE * SIDE }, (_, index) => 60 + (index % SIDE) * 4);

/** An image XObject of `SIDE` × `SIDE` samples, RGB unless `extra` says otherwise. */
export function imageObject(
  doc: PDFDocument,
  samples: Uint8Array = photo(),
  extra: Record<string, unknown> = {},
): PDFObject {
  return doc.addStream(samples, {
    Type: 'XObject',
    Subtype: 'Image',
    Width: SIDE,
    Height: SIDE,
    ColorSpace: 'DeviceRGB',
    BitsPerComponent: 8,
    ...extra,
  } as never);
}

/** The same picture with a soft mask of its own, as a PNG with transparency is stored. */
export const imageWithSoftMask = (doc: PDFDocument): PDFObject =>
  imageObject(doc, photo(), { SMask: imageObject(doc, gradient(), { ColorSpace: 'DeviceGray' }) });

/** A palette image whose colour space is an object of its own. */
export function imageWithPalette(doc: PDFDocument): PDFObject {
  const palette = Uint8Array.from({ length: 768 }, (_, index) => (index * 7) % 256);
  const space = doc.addObject([
    doc.newName('Indexed'),
    doc.newName('DeviceRGB'),
    255,
    doc.addStream(palette, {}),
  ] as never);
  return imageObject(doc, gradient(), { ColorSpace: space });
}

/** The picture as a JPEG file. */
export async function jpegFile(): Promise<Uint8Array> {
  const mupdf = await loadMupdf();
  const pixmap = new mupdf.Pixmap(mupdf.ColorSpace.DeviceRGB, [0, 0, SIDE, SIDE], false);
  pixmap.getPixels().set(photo());
  const file = pixmap.asJPEG(90, false).slice();
  pixmap.destroy();
  return file;
}

/** A JPEG file embedded as it is. */
export const jpegImage = (doc: PDFDocument, file: Uint8Array): PDFObject =>
  doc.addRawStream(file, {
    Type: 'XObject',
    Subtype: 'Image',
    Width: SIDE,
    Height: SIDE,
    ColorSpace: 'DeviceRGB',
    BitsPerComponent: 8,
    Filter: 'DCTDecode',
  });

/** Draw the image resource `name` over `size` points at (x, y). */
export const drawImage = (name: string, x: number, y: number, size = 80): string =>
  `q ${size} 0 0 ${size} ${x} ${y} cm /${name} Do Q`;

/** One image a page draws: where, and its decoded pixels (those of its soft mask after them). */
export interface DrawnImage {
  readonly at: readonly number[];
  readonly pixels: readonly number[];
}

/** The images page `pageIndex` draws, in order, patterns and soft masks included. */
export async function drawnImages(bytes: Uint8Array, pageIndex = 0): Promise<DrawnImage[]> {
  const mupdf = await loadMupdf();
  return inProduced(bytes, (doc) => {
    const page = doc.loadPage(pageIndex);
    const found: { image: Image; ctm: Matrix }[] = [];
    const keep = (image: Image, ctm: Matrix): void => {
      found.push({ image, ctm });
    };
    const device = new mupdf.Device({ fillImage: keep, fillImageMask: keep, clipImageMask: keep });
    page.runPageContents(device, mupdf.Matrix.identity);
    device.close();
    const pixelsOf = (image: Image): number[] => {
      const pixmap = image.toPixmap();
      const pixels = [...pixmap.getPixels()];
      pixmap.destroy();
      return pixels;
    };
    const drawn = found.map(({ image, ctm }) => {
      const mask = image.getMask();
      return {
        at: ctm.map((value) => Math.round(value * 100) / 100),
        pixels: [...pixelsOf(image), ...(mask === null ? [] : pixelsOf(mask))],
      };
    });
    page.destroy();
    return drawn;
  });
}

/** Every image stream of the file, drawn or not, as decoded bytes. */
export function storedImages(bytes: Uint8Array): Promise<Uint8Array[]> {
  return inProduced(bytes, (doc) => {
    const stored: Uint8Array[] = [];
    for (let number = 1; number < doc.countObjects(); number += 1) {
      const object = doc.newIndirect(number);
      if (!object.isStream()) continue;
      const subtype = object.get('Subtype');
      if (subtype.isName() && subtype.asName() === 'Image') {
        stored.push(new Uint8Array(object.readStream().asUint8Array()));
      }
    }
    return stored;
  });
}

/** Whether the file still stores the whole test picture. */
export async function storesPhoto(bytes: Uint8Array): Promise<boolean> {
  const whole = photo();
  return (await storedImages(bytes)).some(
    (samples) => samples.length === whole.length && samples.every((value, index) => value === whole[index]),
  );
}

/** A box on the page as rendered: x to the right, y down from the top. */
type Box = readonly [number, number, number, number];

/** Page `pageIndex` as RGB pixels, one per point. */
async function rendered(bytes: Uint8Array, pageIndex: number) {
  const mupdf = await loadMupdf();
  return inProduced(bytes, (doc) => {
    const page = doc.loadPage(pageIndex);
    const pixmap = page.toPixmap(mupdf.Matrix.identity, mupdf.ColorSpace.DeviceRGB, false);
    const result = {
      width: pixmap.getWidth(),
      height: pixmap.getHeight(),
      pixels: pixmap.getPixels().slice(),
    };
    pixmap.destroy();
    page.destroy();
    return result;
  });
}

/**
 * How the rendered page changed: the number of pixels that differ outside `mark` (a band of `margin`
 * points around it left out, and differences of an anti-aliased edge not counted), and the number
 * that are not white inside it.
 */
export async function changes(
  before: Uint8Array,
  after: Uint8Array,
  mark: Box,
  { pageIndex = 0, margin = 1 }: { readonly pageIndex?: number; readonly margin?: number } = {},
): Promise<{ readonly outside: number; readonly inkUnder: number }> {
  const [one, two] = [await rendered(before, pageIndex), await rendered(after, pageIndex)];
  let outside = 0;
  let inkUnder = 0;
  for (let y = 0; y < one.height; y += 1) {
    for (let x = 0; x < one.width; x += 1) {
      const at = (y * one.width + x) * 3;
      const channels = [0, 1, 2];
      const near =
        x >= mark[0] - margin - 1 &&
        x < mark[2] + margin &&
        y >= mark[1] - margin - 1 &&
        y < mark[3] + margin;
      const under = x >= mark[0] + 1 && x < mark[2] - 1 && y >= mark[1] + 1 && y < mark[3] - 1;
      if (under && channels.some((channel) => (two.pixels[at + channel] as number) < 250)) inkUnder += 1;
      if (near) continue;
      const moved = channels.some(
        (channel) =>
          Math.abs((one.pixels[at + channel] as number) - (two.pixels[at + channel] as number)) > 24,
      );
      if (moved) outside += 1;
    }
  }
  return { outside, inkUnder };
}

/** The corners of every path page `pageIndex` paints or clips with, on the rendered page. */
export async function pathCorners(bytes: Uint8Array, pageIndex = 0): Promise<(readonly [number, number])[]> {
  const mupdf = await loadMupdf();
  return inProduced(bytes, (doc) => {
    const page = doc.loadPage(pageIndex);
    const corners: (readonly [number, number])[] = [];
    const walk = (path: Path, ctm: Matrix): void => {
      const add = (x: number, y: number): void => {
        corners.push([ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]]);
      };
      path.walk({
        moveTo: add,
        lineTo: add,
        curveTo: (_x1, _y1, _x2, _y2, x, y) => add(x, y),
      });
    };
    const device = new mupdf.Device({
      fillPath: (path, _evenOdd, ctm) => walk(path, ctm),
      clipPath: (path, _evenOdd, ctm) => walk(path, ctm),
      strokePath: (path, _stroke, ctm) => walk(path, ctm),
    });
    page.runPageContents(device, mupdf.Matrix.identity);
    device.close();
    page.destroy();
    return corners;
  });
}
