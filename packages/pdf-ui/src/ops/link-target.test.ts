/** Where a link leads, from the annotation data pdf.js reports for it. */

import type { PdfDocumentHandle } from 'pdf-core';
import { describe, expect, it } from 'vitest';
import { type LinkTarget, readLinkTargets } from './link-target';

const PAGE_REF = { num: 9, gen: 0 };

/** The target of one link that sits on the second of four pages. */
async function targetOf(data: Record<string, unknown>): Promise<LinkTarget | undefined> {
  const raw = {
    numPages: 4,
    getPage: async (number: number) => ({
      getAnnotations: async () => (number === 2 ? [{ id: '7R', subtype: 'Link', ...data }] : []),
    }),
    getDestination: async (name: string) => (name === 'chapter' ? [PAGE_REF, { name: 'Fit' }] : null),
    getPageIndex: async (ref: unknown) => {
      if (ref !== PAGE_REF) throw new Error('not a page');
      return 2;
    },
  };
  const targets = await readLinkTargets({ raw } as unknown as Pick<PdfDocumentHandle, 'raw'>, 1);
  return targets.get('7R');
}

describe('readLinkTargets', () => {
  it.each(['https://example.com/a?b=c#d', 'http://example.com/', 'mailto:reader@example.com'])(
    'gives the full address of %s',
    async (url) => {
      expect(await targetOf({ url })).toEqual({ kind: 'address', url });
    },
  );

  it('shows a look-alike host by its real name', async () => {
    expect(await targetOf({ url: 'https://ex\u0430mple.com/' })).toEqual({
      kind: 'address',
      url: 'https://xn--exmple-4nf.com/',
    });
  });

  it.each([
    'javascript:alert(1)',
    'data:text/html,x',
    'file:///C:/a.exe',
    'setup.exe',
    'JaVaScRiPt:alert(1)',
  ])('never opens %s, whichever field reports it', async (address) => {
    expect(await targetOf({ unsafeUrl: address })).toEqual({ kind: 'blocked', address });
    expect(await targetOf({ url: address })).toEqual({ kind: 'blocked', address });
  });

  it.each([
    ['a named destination', { dest: 'chapter' }, 2],
    ['an explicit destination', { dest: [PAGE_REF, { name: 'XYZ' }] }, 2],
    ['a page number', { dest: [3, { name: 'Fit' }] }, 3],
    ['the first page', { action: 'FirstPage' }, 0],
    ['the next page', { action: 'NextPage' }, 2],
    ['the page before', { action: 'PrevPage' }, 0],
    ['the last page', { action: 'LastPage' }, 3],
  ])('finds the page of %s', async (_name, data, pageIndex) => {
    expect(await targetOf(data)).toEqual({ kind: 'page', pageIndex });
  });

  it.each([
    ['an unknown name', { dest: 'missing' }],
    ['a page that is not there', { dest: [{ num: 99, gen: 0 }] }],
    ['a page number past the end', { dest: [12] }],
    ['a script action', {}],
    ['another named action', { action: 'Print' }],
  ])('leads nowhere for %s', async (_name, data) => {
    expect(await targetOf(data)).toEqual({ kind: 'blocked', address: null });
  });
});
