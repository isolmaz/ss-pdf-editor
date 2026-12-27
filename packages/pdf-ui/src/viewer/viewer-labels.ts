/**
 * The names pdf.js leaves to a translation: the pages of the viewer, the icons of notes and the
 * dates in their popups. pdf.js ships the words for English only, so its own translation is off
 * ({@link NO_L10N}) and the interface's dictionary names them.
 */

import type { Translator } from 'pdf-shared';

/** What the viewer calls on a translation object, answered with nothing: see {@link labelViewer}. */
export const NO_L10N = { pause: () => undefined, resume: () => undefined };

const MARKED = '[data-l10n-id]';

function label(element: Element, t: Translator): void {
  const args = JSON.parse(element.getAttribute('data-l10n-args') as string);
  switch (element.getAttribute('data-l10n-id')) {
    case 'pdfjs-page-landmark':
      element.setAttribute('aria-label', t('panel.a11y.page', { page: args.page }));
      return;
    case 'pdfjs-text-annotation-type':
      // The icon's type is a name inside the file ("NoIcon"), which says nothing to a reader.
      element.setAttribute('alt', t('ann.kind.note'));
      return;
    case 'pdfjs-annotation-date-time-string':
      element.textContent = new Intl.DateTimeFormat(t.locale, {
        dateStyle: 'short',
        timeStyle: 'medium',
      }).format(args.dateObj);
      return;
    default:
  }
}

/** Names what is under `root` now and what pdf.js adds later; returns the stop function. */
export function labelViewer(root: HTMLElement, t: Translator): () => void {
  for (const element of root.querySelectorAll(MARKED)) label(element, t);
  const observer = new MutationObserver((records) => {
    for (const { type, target, addedNodes } of records) {
      if (type === 'attributes') label(target as Element, t);
      for (const node of addedNodes) {
        if (!(node instanceof Element)) continue;
        if (node.matches(MARKED)) label(node, t);
        for (const element of node.querySelectorAll(MARKED)) label(element, t);
      }
    }
  });
  observer.observe(root, { childList: true, subtree: true, attributeFilter: ['data-l10n-args'] });
  return () => observer.disconnect();
}
