// @vitest-environment happy-dom
/**
 * The field a paragraph is typed in lies over the paragraph on the page as displayed: at its zoom,
 * turned as it is turned, with the size and line spacing the text will be written with.
 */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createTranslator } from 'pdf-shared';
import { useState } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { removeFontOrigin, textEditSelection, textPdf, useFontOrigin } from '../pdf-fixtures';
import type { ViewerApi } from '../viewer/PdfViewerPane';
import { ParagraphEditor } from './ParagraphEditor';
import type { TextDraft, TextEditTarget } from './text-edit';

const PAGE = { x: 100, y: 50 };
const [WIDTH, HEIGHT] = [300, 400];

/** The page at `zoom`, with a visible box that starts at (`x`, 200) of the sheet. */
function viewerAt(zoom: number, rotation: 0 | 90 | 180 | 270 = 0, x = 0): ViewerApi {
  const [width, height] = rotation % 180 === 0 ? [WIDTH, HEIGHT] : [HEIGHT, WIDTH];
  return {
    pageRect: () => ({ ...PAGE, width: width * zoom, height: height * zoom }),
    pageGeometry: () => ({ x, y: 200, width: WIDTH, height: HEIGHT, rotation }),
    containerRect: () => ({ x: 0, y: 0, width: 1000, height: 1000 }),
  } as unknown as ViewerApi;
}

const draftOf = ({ block }: TextEditTarget): TextDraft => ({
  text: block.text,
  align: block.align,
  fontSize: block.style.fontSize,
  leading: block.style.leading,
  color: block.style.color,
  font: 'auto',
  hyphenate: false,
});

let target: TextEditTarget;
beforeEach(async () => {
  useFontOrigin();
  target = await textEditSelection(await textPdf([['Old paragraph here', 'second line']], [WIDTH, HEIGHT]));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.body.replaceChildren();
  removeFontOrigin();
});

function show(
  viewer: ViewerApi,
  change: Partial<TextDraft> = {},
  paragraph = target,
  container?: HTMLElement,
) {
  const onApply = vi.fn();
  function Host() {
    const [draft, setDraft] = useState({ ...draftOf(paragraph), ...change });
    return (
      <ParagraphEditor
        t={createTranslator('en')}
        viewer={viewer}
        layout={0}
        target={paragraph}
        draft={draft}
        caret={4}
        busy={false}
        onText={(text) => setDraft({ ...draft, text })}
        onApply={onApply}
      />
    );
  }
  render(<Host />, { container });
  return { onApply, field: screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Paragraph' }) };
}
const px = (value: string) => Number.parseFloat(value);

/** Where a point of the field, `across` and `down` from its own corner, is on the screen. */
function onScreen({ style }: HTMLElement, across: number, down: number): readonly [number, number] {
  const turn = (Number(/rotate\((\d+)deg\)/.exec(style.transform)?.[1]) * Math.PI) / 180;
  const [cos, sin] = [Math.round(Math.cos(turn)), Math.round(Math.sin(turn))];
  return [px(style.left) + across * cos - down * sin, px(style.top) + across * sin + down * cos];
}

describe('ParagraphEditor', () => {
  it('takes the keyboard, with the caret where the paragraph was clicked', () => {
    const { field } = show(viewerAt(1));
    expect(document.activeElement).toBe(field);
    expect([field.selectionStart, field.selectionEnd]).toEqual([4, 4]);
    expect(field.value).toBe('Old paragraph here\nsecond line');
  });

  it.each([0.5, 1, 3])('has the size, line spacing and place of the paragraph at zoom %d', (zoom) => {
    const { field } = show(viewerAt(zoom), { color: '#0a5c2c', align: 'center' });
    expect(px(field.style.fontSize)).toBeCloseTo(12 * zoom, 3);
    expect(px(field.style.lineHeight)).toBeCloseTo(16 * zoom, 3);
    expect(field.style.textAlign).toBe('center');
    expect(field.style.color).toBe('#0a5c2c');
    const [x0, y0, x1] = target.block.rect;
    // Centred text keeps its middle; the first line's em box (1.362 of the size) sits on the paragraph's top.
    expect(px(field.style.left) + px(field.style.width) / 2).toBeCloseTo(PAGE.x + ((x0 + x1) / 2) * zoom, 1);
    expect(px(field.style.top)).toBeCloseTo(PAGE.y + (y0 - (16 - 12 * 1.362) / 2) * zoom, 1);
  });

  const SHOWN = {
    0: (x: number, y: number) => [x, y],
    90: (x: number, y: number) => [HEIGHT - y, x],
    180: (x: number, y: number) => [WIDTH - x, HEIGHT - y],
    270: (x: number, y: number) => [y, WIDTH - x],
  } as const satisfies Record<number, (x: number, y: number) => readonly [number, number]>;
  it.each([0, 90, 180, 270] as const)('lies along the text of a cropped page turned by %d', (rotation) => {
    const shown = SHOWN[rotation];
    // The same paragraph on a page whose visible box starts 100 points into the sheet.
    const [x0, y0, x1, y1] = target.block.rect;
    const block = { ...target.block, rect: [x0 + 100, y0, x1 + 100, y1] as const };
    const model = { ...target.model, x: 100, blocks: [block] };
    const { field } = show(viewerAt(2, rotation, 100), {}, { ...target, block, model });
    const height = (16 - 12 * 1.362) / 2;
    const corner = shown(x0, y0 - height);
    const [left, top] = onScreen(field, 0, 0);
    expect(left).toBeCloseTo(PAGE.x + corner[0] * 2, 0);
    expect(top).toBeCloseTo(PAGE.y + corner[1] * 2, 0);
    // The end of the first line is where the end of the original line is, or further along it.
    const end = shown(x1, y0 - height);
    const [endLeft, endTop] = onScreen(field, (x1 - x0) * 2, 0);
    expect(endLeft).toBeCloseTo(PAGE.x + end[0] * 2, 0);
    expect(endTop).toBeCloseTo(PAGE.y + end[1] * 2, 0);
  });

  it('is as wide as the lines will be written, so an untouched line does not break', () => {
    const { field } = show(viewerAt(1));
    // Noto Sans sets "Old paragraph here" wider than Helvetica does.
    expect(px(field.style.width)).toBeGreaterThan(target.block.rect[2] - target.block.rect[0] + 3);
  });

  it('ends where the paragraph ends when it is set to the right', () => {
    const { field } = show(viewerAt(1), { align: 'right' });
    expect(px(field.style.left) + px(field.style.width)).toBeCloseTo(PAGE.x + target.block.rect[2], 2);
  });

  it.each([
    ['has the colour of the paper behind the paragraph', [255, 250, 205, 255], 'rgb(255 250 205)'],
    ['keeps its own colour where nothing is painted yet', [0, 0, 0, 0], ''],
  ])('%s', (_name, pixel, colour) => {
    const data = new Uint8ClampedArray(48 * 48 * 4).map((_, at) => pixel[at % 4] as number);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      drawImage: vi.fn(),
      getImageData: () => ({ data }),
    } as unknown as CanvasRenderingContext2D);
    const pages = document.body.appendChild(document.createElement('div'));
    pages.dataset.pageScroller = '';
    pages.innerHTML = '<div class="page" data-page-number="1"><canvas></canvas></div><div></div>';
    const { field } = show(viewerAt(1), {}, target, pages.lastElementChild as HTMLElement);
    expect(field.style.backgroundColor).toBe(colour);
  });

  it('takes Turkish letters, and only the text of what is pasted', async () => {
    const { field } = show(viewerAt(1));
    const user = userEvent.setup();
    await user.clear(field);
    await user.type(field, 'ğşıİöüç ');
    const clipboard = new DataTransfer();
    clipboard.setData('text/html', '<b>kalın</b>');
    clipboard.setData('text/plain', 'kalın');
    await user.paste(clipboard);
    expect(field.value).toBe('ğşıİöüç kalın');
  });

  it('applies on Ctrl+Enter; Enter alone starts a line', async () => {
    const { field, onApply } = show(viewerAt(1), { text: 'ab' });
    const user = userEvent.setup();
    field.setSelectionRange(1, 1);
    await user.keyboard('{Enter}');
    expect(field.value).toBe('a\nb');
    expect(onApply).not.toHaveBeenCalled();
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(onApply).toHaveBeenCalledOnce();
    expect(field.value).toBe('a\nb');
  });

  it('leaves the keys of a composition to the input method', () => {
    const { field, onApply } = show(viewerAt(1));
    const heard = vi.fn();
    window.addEventListener('keydown', heard);
    fireEvent.keyDown(field, { key: 'Escape', isComposing: true });
    fireEvent.keyDown(field, { key: 'Enter', ctrlKey: true, isComposing: true });
    expect(heard).not.toHaveBeenCalled();
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(heard).toHaveBeenCalledOnce();
    window.removeEventListener('keydown', heard);
  });
});
