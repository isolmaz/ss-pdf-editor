/** Where the links of a page lead, read from the document rather than from the elements on the page. */

import type { PdfDocumentHandle } from 'pdf-core';

export type LinkTarget =
  | { readonly kind: 'page'; readonly pageIndex: number }
  | { readonly kind: 'address'; readonly url: string }
  /** A script, a file, an attachment, a missing page: `address` is what the file says, if it says it. */
  | { readonly kind: 'blocked'; readonly address: string | null };

/** The schemes a link may open; everything else is only shown. */
const OPENED_SCHEMES: ReadonlySet<string> = new Set(['http:', 'https:', 'ftp:', 'mailto:', 'tel:']);

type RawDocument = PdfDocumentHandle['raw'];

/** The fields of a pdf.js link annotation that say where it leads. */
interface LinkData {
  readonly id: string;
  readonly subtype?: string;
  readonly url?: string;
  readonly unsafeUrl?: string;
  readonly action?: string;
  readonly dest?: string | readonly unknown[];
}

const NOWHERE: LinkTarget = { kind: 'blocked', address: null };

function addressTarget(address: string): LinkTarget {
  const url = URL.canParse(address) ? new URL(address) : null;
  return url !== null && OPENED_SCHEMES.has(url.protocol)
    ? { kind: 'address', url: url.href }
    : { kind: 'blocked', address };
}

async function destinationTarget(
  document: RawDocument,
  dest: NonNullable<LinkData['dest']>,
): Promise<LinkTarget> {
  try {
    const explicit: readonly unknown[] | null =
      typeof dest === 'string' ? await document.getDestination(dest) : dest;
    const page = explicit?.[0];
    const pageIndex =
      typeof page === 'number'
        ? page
        : await document.getPageIndex(page as Parameters<typeof document.getPageIndex>[0]);
    return Number.isInteger(pageIndex) && pageIndex >= 0 && pageIndex < document.numPages
      ? { kind: 'page', pageIndex }
      : NOWHERE;
  } catch {
    // The destination names a page the document does not have.
    return NOWHERE;
  }
}

function namedTarget(document: RawDocument, action: string, from: number): LinkTarget {
  const last = document.numPages - 1;
  const pages: Readonly<Record<string, number>> = {
    FirstPage: 0,
    PrevPage: Math.max(0, from - 1),
    NextPage: Math.min(last, from + 1),
    LastPage: last,
  };
  const pageIndex = pages[action];
  return pageIndex === undefined ? NOWHERE : { kind: 'page', pageIndex };
}

/** The target of every link on a page, by annotation id. */
export async function readLinkTargets(
  { raw: document }: Pick<PdfDocumentHandle, 'raw'>,
  pageIndex: number,
): Promise<ReadonlyMap<string, LinkTarget>> {
  const page = await document.getPage(pageIndex + 1);
  const annotations = (await page.getAnnotations({ intent: 'display' })) as readonly LinkData[];
  const links = annotations.filter((annotation) => annotation.subtype === 'Link');
  return new Map(
    await Promise.all(
      links.map(async (link): Promise<readonly [string, LinkTarget]> => {
        const address = link.url ?? link.unsafeUrl;
        if (address) return [link.id, addressTarget(address)];
        if (link.action) return [link.id, namedTarget(document, link.action, pageIndex)];
        return [link.id, link.dest ? await destinationTarget(document, link.dest) : NOWHERE];
      }),
    ),
  );
}
