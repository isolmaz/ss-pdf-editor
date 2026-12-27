// @vitest-environment happy-dom
/** The links of the page under the common mark surface: what a click, a held key and Enter do. */

import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { ViewerApi } from '../viewer/PdfViewerPane';
import { clientOf, fakeViewer } from './layer-viewer.fixtures';
import type { LinkClick } from './link-labels';
import type { LinkTarget } from './link-target';
import { MarkInteractionLayer, type MarkInteractionLayerProps } from './MarkInteractionLayer';

const LINKS = [
  { id: 'web', subtype: 'Link', url: 'https://example.com/' },
  { id: 'script', subtype: 'Link', unsafeUrl: 'javascript:alert(1)' },
];
const WEB = 'existing:0:web';
const targets: MarkInteractionLayerProps['targets'] = [
  { key: WEB, family: 'existing', id: 'web', pageIndex: 0, boxes: [[100, 100, 200, 120]], label: 'web' },
  {
    key: 'existing:0:script',
    family: 'existing',
    id: 'script',
    pageIndex: 0,
    boxes: [[100, 200, 200, 220]],
    label: 'script',
  },
];
const describeLink = (target: LinkTarget, click: LinkClick) => ({
  name: target.kind === 'address' ? target.url : target.kind,
  hint: `${click} ${target.kind}`,
});

let pane: HTMLElement;
let web: HTMLAnchorElement;
/** Whether a click reached the link itself. */
const followed = vi.fn();

/** What the viewer draws: an anchor for the address, a bare section for the script. */
const annotationLayer = () => {
  const layer = document.createElement('div');
  layer.className = 'annotationLayer';
  layer.innerHTML =
    '<section class="linkAnnotation" data-annotation-id="web"><a href="https://example.com/"></a></section>' +
    '<section class="linkAnnotation" data-annotation-id="script"></section>';
  return layer;
};

beforeEach(() => {
  followed.mockClear();
  pane = document.createElement('div');
  pane.innerHTML = '<div class="page" data-page-number="1"></div><div data-viewer-overlay=""></div>';
  document.body.append(pane);
  pane.querySelector('.page')?.append(annotationLayer());
  web = pane.querySelector('a') as HTMLAnchorElement;
  web.onclick = (event) => {
    event.preventDefault();
    followed();
  };
  document.elementFromPoint = () => web;
});
afterEach(() => {
  cleanup();
  document.body.replaceChildren();
});

function show(overrides: Partial<MarkInteractionLayerProps> = {}) {
  const callbacks = { onSelectionChange: vi.fn(), onLinkOffer: vi.fn() };
  const viewer = {
    ...fakeViewer(),
    document: {
      raw: { numPages: 1, getPage: async () => ({ getAnnotations: async () => LINKS }) },
    },
  } as unknown as ViewerApi;
  render(
    <MarkInteractionLayer
      viewer={viewer}
      layout={0}
      mode="select"
      targets={targets}
      selectedKeys={[]}
      describeLink={describeLink}
      {...callbacks}
      {...overrides}
    />,
    { container: pane.querySelector('[data-viewer-overlay]') as HTMLElement },
  );
  return callbacks;
}

function click(keys: { ctrlKey?: boolean; metaKey?: boolean } = {}) {
  const at = { ...clientOf({ x: 150, y: 110 }), button: 0, pointerId: 1, ...keys };
  fireEvent.pointerDown(web, at);
  fireEvent.pointerUp(web, at);
  fireEvent.click(web, { ...at, detail: 1 });
}

it('selects a link on a plain click and does not follow it', () => {
  const { onSelectionChange } = show();
  click();
  expect(onSelectionChange).toHaveBeenCalledExactlyOnceWith([WEB]);
  expect(followed).not.toHaveBeenCalled();
});

it.each([{ ctrlKey: true }, { metaKey: true }])('follows a link on a click with %o', (keys) => {
  const { onSelectionChange } = show();
  click(keys);
  expect(followed).toHaveBeenCalledTimes(1);
  expect(onSelectionChange).not.toHaveBeenCalled();
});

it('offers a focused link on Enter, and follows it on Ctrl+Enter', () => {
  const { onLinkOffer } = show();
  fireEvent.click(web, { detail: 0 });
  expect(onLinkOffer).toHaveBeenCalledExactlyOnceWith(WEB);
  expect(followed).not.toHaveBeenCalled();
  fireEvent.click(web, { detail: 0, ctrlKey: true });
  expect(followed).toHaveBeenCalledTimes(1);
  expect(onLinkOffer).toHaveBeenCalledTimes(1);
});

it('leaves Enter to the link while the layer does not select', () => {
  const { onLinkOffer } = show({ mode: null, followsLinks: true });
  fireEvent.click(web, { detail: 0 });
  expect(followed).toHaveBeenCalledTimes(1);
  expect(onLinkOffer).not.toHaveBeenCalled();
});

it('brings the keyboard to a link that does not open', async () => {
  const { onLinkOffer } = show();
  const script = pane.querySelector('[data-annotation-id="script"]') as HTMLElement;
  await waitFor(() => expect(script.getAttribute('aria-label')).toBe('blocked'));
  script.focus();
  expect(document.activeElement).toBe(script);
  expect(script.getAttribute('role')).toBe('link');
  fireEvent.keyDown(script, { key: 'Enter' });
  expect(onLinkOffer).toHaveBeenCalledExactlyOnceWith('existing:0:script');
});

it.each([
  ['the select tool', { mode: 'select' }, 'select address'],
  ['the select tool that has to wait', { mode: 'select', disabled: true }, 'follow address'],
  ['the hand tool', { mode: null, followsLinks: true }, 'follow address'],
  ['a drawing tool', { mode: null }, 'none address'],
] as const)('says what a click does with %s', async (_name, props, hint) => {
  show(props);
  await waitFor(() => expect(web.title).toBe(hint));
  expect(web.getAttribute('aria-label')).toBe('https://example.com/');
});

it('describes the links of a page that is drawn later', async () => {
  show();
  const page = document.createElement('div');
  page.className = 'page';
  page.dataset.pageNumber = '1';
  page.append(annotationLayer());
  pane.append(page);
  await waitFor(() => expect(page.querySelector('a')?.title).toBe('select address'));
});

it('leaves the links of a page that cannot be read as they are, and describes the others', async () => {
  const second = document.createElement('div');
  second.className = 'page';
  second.dataset.pageNumber = '2';
  second.append(annotationLayer());
  pane.append(second);
  const getPage = async (page: number) => {
    if (page === 1) throw new Error('the document is closed');
    return { getAnnotations: async () => LINKS };
  };
  const viewer = { ...fakeViewer(), document: { raw: { numPages: 2, getPage } } } as unknown as ViewerApi;
  show({ viewer });
  await waitFor(() => expect(second.querySelector('a')?.title).toBe('select address'));
  expect(web.title).toBe('');
});

it('shows the pointer of a followed link only while the key is held', () => {
  show();
  fireEvent.keyDown(document.body, { key: 'Control', ctrlKey: true });
  expect(pane.hasAttribute('data-follows-links')).toBe(true);
  fireEvent.keyUp(document.body, { key: 'Control', ctrlKey: false });
  expect(pane.hasAttribute('data-follows-links')).toBe(false);
});
