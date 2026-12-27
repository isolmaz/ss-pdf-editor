/** A small PDF whose pages differ in what the marks have to be placed by: the turn and the crop. */

export interface TurnedPage {
  readonly rotate: 0 | 90 | 180 | 270;
  /** `[x0, y0, x1, y1]` in PDF user space; the media box is 595 x 842. */
  readonly crop?: readonly [number, number, number, number];
}

/** One line of text per page, written by hand so that no engine decides the geometry. */
export function turnedPdf(pages: readonly TurnedPage[]): Uint8Array {
  const objects: string[] = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${pages.map((_, at) => `${4 + at * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  pages.forEach(({ rotate, crop }, at) => {
    const stream = `BT /F1 18 Tf 80 640 Td (Confidential number 4711 on page ${at + 1}) Tj ET`;
    objects.push(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842]${
        crop === undefined ? '' : ` /CropBox [${crop.join(' ')}]`
      } /Rotate ${rotate} /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + at * 2} 0 R >>`,
      `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    );
  });
  let text = '%PDF-1.7\n';
  const offsets = objects.map((body, at) => {
    const offset = text.length;
    text += `${at + 1} 0 obj\n${body}\nendobj\n`;
    return offset;
  });
  const start = text.length;
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  text += offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('');
  text += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return new TextEncoder().encode(text);
}
