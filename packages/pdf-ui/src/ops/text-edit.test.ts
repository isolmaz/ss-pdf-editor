import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { pageTextsOf, removeFontOrigin, textEditSelection, textPdf, useFontOrigin } from '../pdf-fixtures';
import {
  caretAt,
  findParagraph,
  runsOver,
  type TextDraft,
  type TextEditTarget,
  writeTextEdit,
} from './text-edit';

const context = () => ({ signal: new AbortController().signal });

/** The paragraph as the file has it, with `change`. */
const draft = ({ block }: TextEditTarget, change: Partial<TextDraft> = {}): TextDraft => ({
  text: block.text,
  align: block.align,
  fontSize: block.style.fontSize,
  leading: block.style.leading,
  color: block.style.color,
  font: 'auto',
  hyphenate: false,
  ...change,
});

/** `change` written over the first paragraph of `bytes`. */
async function edited(bytes: Uint8Array, change: Partial<TextDraft>, target?: TextEditTarget) {
  const pointed = target ?? (await textEditSelection(bytes));
  return await writeTextEdit(bytes, pointed, draft(pointed, change), context());
}

beforeEach(useFontOrigin);
afterEach(removeFontOrigin);

const pdf = () => textPdf([['Old paragraph here', 'second line stays'], ['other page']]);

describe('writeTextEdit', () => {
  it('replaces the paragraph with the typed text, in the pointed paragraph only', async () => {
    const result = await edited(await pdf(), { text: '  Brand new words  ' });
    expect(result.lines).toBe(1);
    const [first, second] = await pageTextsOf(result.bytes);
    expect(first).toContain('Brand new words');
    expect(first).not.toContain('Old paragraph here');
    expect(second).toContain('other page');
  });

  it('writes Turkish letters that can be read back', async () => {
    const text = 'Şişli ığdır İĞDIR çöğür üşüdü';
    const [first] = await pageTextsOf((await edited(await pdf(), { text })).bytes);
    expect(first?.replace(/\s+/g, ' ')).toContain(text);
  });

  it('draws with the named face and the chosen colour, a justified two-line paragraph', async () => {
    const result = await edited(await pdf(), {
      text: 'Alpha beta gamma delta epsilon zeta',
      align: 'justify',
      fontSize: 14,
      leading: 16,
      font: 'noto-sans-semibold',
      color: '#ff0000',
      hyphenate: true,
    });
    expect(result.lines).toBeGreaterThan(1);
    const { block } = await textEditSelection(result.bytes);
    expect(block.text.replaceAll('\n', ' ')).toBe('Alpha beta gamma delta epsilon zeta');
    expect(block.style).toMatchObject({ color: '#ff0000', bold: true });
  });

  it('erases the paragraph when no text is left', async () => {
    const result = await edited(await pdf(), { text: '   ' });
    expect(result.lines).toBe(0);
    const [first] = await pageTextsOf(result.bytes);
    expect(first).not.toContain('Old paragraph here');
  });

  it('draws the other paragraphs of the page untouched', async () => {
    const bytes = await textPdf([['Edited block', '', '', '', 'Far block below']]);
    const [first] = await pageTextsOf((await edited(bytes, { text: 'Changed' })).bytes);
    expect(first).toContain('Changed');
    expect(first).toContain('Far block below');
  });

  it('writes with the exact size of the file', async () => {
    const bytes = await pdf();
    const selected = await textEditSelection(bytes);
    const style = { ...selected.block.style, fontSize: 12.494999885559082 };
    const target = { ...selected, block: { ...selected.block, style } };
    const drawn = await textEditSelection((await edited(bytes, { text: 'Same size' }, target)).bytes);
    expect(drawn.block.style.fontSize).toBeCloseTo(12.495, 3);
  });

  it('warns that the text runs over what is below it, and not when it finds room beside', async () => {
    const bytes = await textPdf([['Short head', '', 'The text below keeps its place']]);
    const target = await textEditSelection(bytes);
    expect(target.block.text).toBe('Short head');
    const sentence = 'A sentence far longer than the short heading that stood here before it';
    const long = Array.from({ length: 6 }, () => sentence).join(' ');
    const size = { fontSize: 12, leading: 14 };
    expect(runsOver(target, draft(target, { ...size, text: sentence }))).toBe(false);
    expect(runsOver(target, draft(target, { ...size, text: long }))).toBe(true);
    const { report } = await edited(bytes, { ...size, text: long }, target);
    expect(report.notes.filter(({ kind }) => kind === 'warning').map(({ key }) => key)).toEqual([
      'op.note.textEdit.overflow',
    ]);
  });

  it('refuses text that runs off the bottom of the page, saying so', async () => {
    const run = edited(await textPdf([['Short head']]), {
      text: 'Far too many words for one page '.repeat(400),
      fontSize: 14,
      leading: 16,
    });
    await expect(run).rejects.toMatchObject({ code: 'text-overflow' });
  });

  it('reports a missing metric table for the chosen face', async () => {
    const bytes = await pdf();
    const selected = await textEditSelection(bytes);
    const target = { ...selected, fonts: { catalog: selected.fonts.catalog, metrics: {} } };
    await expect(edited(bytes, { text: 'x', font: 'noto-sans' }, target)).rejects.toMatchObject({
      code: 'font-missing',
      details: { engineMessage: expect.stringContaining('no metric table for face') },
    });
  });
});

describe('caretAt', () => {
  it('finds the letter under the point, on the line nearest to it', async () => {
    const { block } = await textEditSelection(await pdf());
    const [first, second] = block.lines;
    if (first === undefined || second === undefined) throw new Error('two lines expected');
    const middle = (line: typeof first) => (line.rect[1] + line.rect[3]) / 2;
    const at = (text: string) => block.text.indexOf(text);
    const leftOf = (line: typeof first, word: number, glyph: number) =>
      (line.words[word]?.glyphs[glyph]?.rect[0] ?? Number.NaN) + 0.1;

    expect(caretAt(block, leftOf(first, 1, 0), middle(first))).toBe(at('paragraph'));
    expect(caretAt(block, leftOf(first, 1, 3), middle(first))).toBe(at('agraph'));
    expect(caretAt(block, leftOf(second, 2, 0), middle(second))).toBe(at('stays'));
    expect(caretAt(block, 0, 0)).toBe(0);
    expect(caretAt(block, 9999, middle(first))).toBe('Old paragraph here'.length);
    expect(caretAt(block, 9999, 9999)).toBe(block.text.length);
  });
});

describe('findParagraph', () => {
  it('finds the one of two equal paragraphs that stands where the edited one stood', async () => {
    const bytes = await textPdf([['Same words', '', '', '', 'Same words']]);
    const places = [];
    for (const index of [0, 1]) {
      const edit = await textEditSelection(bytes, 0, index);
      const found = await findParagraph(bytes, edit, context());
      expect(found?.block.rect).toEqual(edit.block.rect);
      places.push(edit.block.rect[1]);
    }
    expect(places[0]).not.toBe(places[1]);
  });

  it('finds nothing when the words are gone from the page', async () => {
    const edit = await textEditSelection(await pdf());
    expect(await findParagraph(await textPdf([['Other words']]), edit, context())).toBeNull();
  });
});
