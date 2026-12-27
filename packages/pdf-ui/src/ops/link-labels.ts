/** What the links on the pages say about themselves: their name, their tooltip and their pointer. */

import type { PdfDocumentHandle } from 'pdf-core';
import { type LinkTarget, readLinkTargets } from './link-target';
import { markTargetKey } from './mark-interaction';

/** What a plain click on a link does: select it, follow it, or neither because a tool draws there. */
export type LinkClick = 'select' | 'follow' | 'none';

export interface LinkDescription {
  readonly name: string;
  /** The tooltip; empty for none. */
  readonly hint: string;
}

const LINK = '.annotationLayer .linkAnnotation';

const pageIndexOf = (link: Element): number =>
  Number(link.closest('[data-page-number]')?.getAttribute('data-page-number')) - 1;

/** The mark key of the link an element belongs to, or `null`. */
export function linkKeyOf(element: EventTarget | null): string | null {
  const link = element instanceof Element ? element.closest(LINK) : null;
  const id = link?.getAttribute('data-annotation-id');
  return link == null || id == null ? null : markTargetKey('existing', id, pageIndexOf(link));
}

/**
 * Describe the links under `root`, those there and those the viewer draws later, until the returned
 * function is called. A link that leads nowhere has no anchor from the viewer; it becomes a focusable
 * link here, so the keyboard reaches the reason as well.
 */
export function describeLinks(
  root: Element,
  document: Pick<PdfDocumentHandle, 'raw'>,
  click: LinkClick,
  describe: (target: LinkTarget, click: LinkClick) => LinkDescription,
): () => void {
  let active = true;

  const label = (link: HTMLElement, target: LinkTarget): void => {
    const { name, hint } = describe(target, click);
    link.dataset.linkClick = click;
    let element = link.querySelector<HTMLElement>(':scope > a');
    if (element === null) {
      element = link;
      link.setAttribute('role', 'link');
      link.tabIndex = 0;
      link.onkeydown = (event) => {
        if (event.key === 'Enter' && !event.repeat) link.click();
      };
    }
    element.setAttribute('aria-label', name);
    element.title = hint;
  };

  const labelAll = (links: Iterable<HTMLElement>): void => {
    const pages = new Map<number, HTMLElement[]>();
    for (const link of links) {
      const pageIndex = pageIndexOf(link);
      const onPage = pages.get(pageIndex);
      if (onPage === undefined) pages.set(pageIndex, [link]);
      else onPage.push(link);
    }
    for (const [pageIndex, onPage] of pages) {
      readLinkTargets(document, pageIndex).then(
        (targets) => {
          if (!active) return;
          for (const link of onPage) {
            const target = targets.get(link.dataset.annotationId ?? '');
            if (target !== undefined) label(link, target);
          }
        },
        // The document was closed while its page was read, and its links are gone with it.
        () => undefined,
      );
    }
  };

  labelAll(root.querySelectorAll<HTMLElement>(LINK));
  const observer = new MutationObserver((records) => {
    const added = new Set<HTMLElement>();
    for (const record of records) {
      for (const node of record.addedNodes) {
        if (!(node instanceof HTMLElement)) continue;
        if (node.matches(LINK)) added.add(node);
        for (const link of node.querySelectorAll<HTMLElement>(LINK)) added.add(link);
      }
    }
    if (added.size > 0) labelAll(added);
  });
  observer.observe(root, { childList: true, subtree: true });
  return () => {
    active = false;
    observer.disconnect();
  };
}

/** Mark `root` while the key is held that makes a click follow a link, until the returned function is called. */
export function watchFollowKey(root: Element): () => void {
  const track = (event: KeyboardEvent | PointerEvent) => {
    root.toggleAttribute('data-follows-links', event.ctrlKey || event.metaKey);
  };
  const release = () => root.removeAttribute('data-follows-links');
  window.addEventListener('keydown', track, true);
  window.addEventListener('keyup', track, true);
  window.addEventListener('pointermove', track, true);
  window.addEventListener('blur', release);
  return () => {
    window.removeEventListener('keydown', track, true);
    window.removeEventListener('keyup', track, true);
    window.removeEventListener('pointermove', track, true);
    window.removeEventListener('blur', release);
    release();
  };
}
