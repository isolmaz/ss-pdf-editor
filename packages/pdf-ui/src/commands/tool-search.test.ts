/** How typed words find a tool. The real tools and their words are in `library-queries.test.tsx`. */

import { describe, expect, it } from 'vitest';
import { indexTools, type Searchable, searchTools } from './tool-search';

function tool(name: string, more: Partial<Searchable> = {}): Searchable {
  return { name, place: 'Start', keywords: [], ...more };
}

function search(tools: readonly Searchable[], query: string) {
  const { tools: found, certain } = searchTools(indexTools(tools), query);
  return { names: found.map(({ name }) => name), certain };
}

const TOOLS = [
  tool('Rotate right', { place: 'Pages', keywords: ['turn'] }),
  tool('Insert pages', { place: 'Pages', description: 'Place a blank page.' }),
  tool('Convert to PDF', { keywords: ['word', 'html'] }),
  tool('Word or Excel', { keywords: ['pdf to word'] }),
  tool('Sayfaları döndür', { keywords: ['cevir'] }),
];

describe('a word matches', () => {
  it.each([
    ['the start of a word of the name', 'rig', ['Rotate right']],
    ['the inside of a name', 'nsert', ['Insert pages']],
    ['a keyword', 'turn', ['Rotate right']],
    ['a word with a suffix', 'cevirmek', ['Sayfaları döndür']],
    ['Turkish letters typed without them', 'DONDUR', ['Sayfaları döndür']],
    ['nothing by its place alone', 'start', []],
    ['nothing by its description alone', 'blank', []],
    ['nothing without a letter or a number', '?!', []],
  ])('%s', (_, query, names) => {
    expect(search(TOOLS, query).names).toEqual(names);
  });

  it('nothing after a word of two letters, which begins too many others', () => {
    expect(search([tool('Ek yap')], 'ekran').names).toEqual([]);
  });
});

describe('several words', () => {
  it('match in any order and in different places, and each has to match', () => {
    expect(search(TOOLS, 'pages turn').names).toEqual(['Rotate right']);
    expect(search(TOOLS, 'blank insert').names).toEqual(['Insert pages']);
    expect(search(TOOLS, 'rotate invoice').names).toEqual([]);
  });

  it('may hold small words that say nothing', () => {
    expect(search(TOOLS, 'rotate the pages').names).toEqual(['Rotate right']);
    expect(search(TOOLS, 'the').names).toEqual([]);
  });

  it('may name the document, which every tool works on', () => {
    expect(search(TOOLS, 'rotate pdf').names).toEqual(['Rotate right']);
    expect(search(TOOLS, 'belgeyi döndür').names).toEqual(['Sayfaları döndür']);
    expect(search(TOOLS, 'pdf').names).toEqual(['Convert to PDF', 'Word or Excel']);
  });

  it('that make up a whole keyword phrase count more than the same words apart', () => {
    expect(search(TOOLS, 'pdf to word').names).toEqual(['Word or Excel', 'Convert to PDF']);
  });
});

describe('the order', () => {
  it('puts the name first, then the name in another language, then a keyword', () => {
    const tools = [
      tool('Shrink', { keywords: ['printer'] }),
      tool('Yazdır', { otherNames: ['Fast print'] }),
      tool('Blueprint'),
      tool('To print'),
      tool('Print later'),
    ];
    expect(search(tools, 'print').names).toEqual([
      'Print later',
      'To print',
      'Yazdır',
      'Blueprint',
      'Shrink',
    ]);
  });

  it('puts the tool whose whole name is typed before one that only has the word', () => {
    expect(search([tool('Save copy'), tool('Save')], 'save').names).toEqual(['Save', 'Save copy']);
  });

  it('keeps the given order among equals', () => {
    expect(search([tool('Zoom in'), tool('Zoom out')], 'zoom').names).toEqual(['Zoom in', 'Zoom out']);
  });
});

describe('a slip', () => {
  it.each([
    ['a dropped letter', 'rotate rght'],
    ['an added letter', 'rotatte right'],
    ['a wrong letter', 'rotate rigjt'],
    ['two swapped letters', 'roatte right'],
    ['another form of the word', 'rotating right'],
  ])('finds the tool with %s', (_, query) => {
    expect(search(TOOLS, query)).toEqual({ names: ['Rotate right'], certain: true });
  });

  it('is looked for in keywords and other names too, after the name', () => {
    const tools = [
      tool('Küçült', { keywords: ['compress'] }),
      tool('Sıkıştır', { otherNames: ['Compress'] }),
      tool('Compress'),
    ];
    expect(search(tools, 'comprss').names).toEqual(['Compress', 'Küçült', 'Sıkıştır']);
  });

  it('is not looked for while something matches as typed', () => {
    expect(search([tool('Print'), tool('Paint')], 'paint').names).toEqual(['Paint']);
  });

  it.each(['ture', 'zotate', 'rotund', 'inbox', 'quarterly'])('does not make a tool of “%s”', (query) => {
    expect(search(TOOLS, query).names).toEqual([]);
  });
});

describe('a tool that removes something', () => {
  const tools = [
    tool('Delete', { place: 'Pages', keywords: ['remove'], otherNames: ['Sil'], removes: true }),
    tool('Tidy up', { keywords: ['delete', 'remove'] }),
  ];

  it('is a certain answer, and first, when its whole name is typed in either language', () => {
    expect(search(tools, 'delete pages')).toEqual({ names: ['Delete'], certain: true });
    expect(search(tools, 'delete')).toEqual({ names: ['Delete', 'Tidy up'], certain: true });
    expect(search(tools, 'sil')).toEqual({ names: ['Delete'], certain: true });
  });

  it.each(['del', 'remove'])('gives way to another tool for “%s”, which is not its name', (query) => {
    expect(search(tools, query)).toEqual({ names: ['Tidy up', 'Delete'], certain: true });
  });

  it.each(['remove pages', 'silme', 'dleete'])('is no certain answer for “%s”, even alone', (query) => {
    expect(search(tools.slice(0, 1), query)).toEqual({ names: ['Delete'], certain: false });
  });
});
