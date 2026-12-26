// @vitest-environment happy-dom
/** The names pdf.js leaves to a translation, on nodes marked the way its viewer marks them. */

import { createTranslator } from 'pdf-shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { labelViewer } from './viewer-labels';

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
  document.body.replaceChildren();
});

function marked(tag: string, id: string, args: Record<string, unknown>): HTMLElement {
  const element = document.createElement(tag);
  element.setAttribute('data-l10n-id', id);
  element.setAttribute('data-l10n-args', JSON.stringify(args));
  return element;
}

describe('labelViewer', () => {
  it('names pages, note icons and the dates of notes in the language of the interface', async () => {
    const root = document.body.appendChild(document.createElement('div'));
    const page = root.appendChild(marked('div', 'pdfjs-page-landmark', { page: 3 }));
    stop = labelViewer(root, createTranslator('tr'));
    expect(page.getAttribute('aria-label')).toBe('3. sayfa');

    // The layers of a page arrive as it is drawn.
    const layer = document.createElement('div');
    const note = layer.appendChild(marked('img', 'pdfjs-text-annotation-type', { type: 'NoIcon' }));
    const when = new Date(2026, 4, 1, 14, 5, 9).valueOf();
    const date = layer.appendChild(marked('time', 'pdfjs-annotation-date-time-string', { dateObj: when }));
    page.append(layer, 'text');
    await vi.waitFor(() => expect(note.getAttribute('alt')).toBe('Not'));
    expect(date.textContent).toBe('1.05.2026 14:05:09');

    stop();
    stop = labelViewer(root, createTranslator('en'));
    expect(page.getAttribute('aria-label')).toBe('Page 3');
    expect(note.getAttribute('alt')).toBe('Note');
  });

  it('follows the page number an element is given later, and leaves other elements alone', async () => {
    const root = document.body.appendChild(document.createElement('div'));
    stop = labelViewer(root, createTranslator('en'));
    const page = root.appendChild(marked('div', 'pdfjs-page-landmark', { page: 1 }));
    const other = root.appendChild(marked('div', 'pdfjs-something-else', {}));
    await vi.waitFor(() => expect(page.getAttribute('aria-label')).toBe('Page 1'));
    page.setAttribute('data-l10n-args', JSON.stringify({ page: 2 }));
    await vi.waitFor(() => expect(page.getAttribute('aria-label')).toBe('Page 2'));
    expect(other.outerHTML).toBe('<div data-l10n-id="pdfjs-something-else" data-l10n-args="{}"></div>');
  });
});
