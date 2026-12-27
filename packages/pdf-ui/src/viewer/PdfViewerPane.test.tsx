// @vitest-environment happy-dom
/**
 * The pdf.js viewer host. pdf.js's viewer stack is faked at the module seam the pane loads it
 * through (`pdfjs-dist/web/pdf_viewer.mjs`): an event bus that really dispatches, a viewer that
 * records what the pane assigns and answers the page views a test lays out, and a document
 * handle whose `raw` carries a fake annotation storage. What the tests assert is what the shell
 * consumes: the api handed to `onReady`, the callbacks, the search and the overlay host.
 */

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PDFJS_ASSETS } from 'pdf-core/assets';
import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { createTranslator } from 'pdf-shared';
import { useLayoutEffect } from 'react';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { PdfViewerPane, type PdfViewerPaneProps, type ViewerApi } from './PdfViewerPane';

interface PageViewFake {
  readonly div: HTMLDivElement;
  readonly viewport: {
    readonly viewBox: number[];
    readonly rotation: number;
    convertToPdfPoint(x: number, y: number): number[];
  };
}

interface ViewerFake {
  readonly options: { container: HTMLDivElement; viewer: HTMLDivElement } & Record<string, unknown>;
  currentScale: number;
  currentScaleValue: string | null;
  currentPageNumber: number;
  spreadMode: number;
  pagesCount: number;
  optionalContentConfigPromise: Promise<unknown> | null;
  pageViews: (PageViewFake | undefined)[];
  readonly documents: unknown[];
  readonly scaleValues: (string | null)[];
  readonly pageNumbers: number[];
  /** The page views the viewer keeps drawn. */
  readonly kept: Set<unknown>;
  cleanups: number;
  updates: number;
}

interface BusFake {
  readonly dispatched: { readonly name: string; readonly payload: unknown }[];
  dispatch(name: string, payload?: unknown): void;
  listenerCount(name: string): number;
}

interface LinkServiceFake {
  readonly options: Record<string, unknown>;
  viewer: unknown;
  readonly documents: unknown[];
}

const stage = vi.hoisted(() => {
  type Listener = (payload: unknown) => void;

  class EventBus {
    readonly handlers = new Map<string, Set<Listener>>();
    readonly dispatched: { name: string; payload: unknown }[] = [];
    constructor() {
      stage.buses.push(this);
    }
    on(name: string, listener: Listener) {
      const set = this.handlers.get(name) ?? new Set<Listener>();
      set.add(listener);
      this.handlers.set(name, set);
    }
    off(name: string, listener: Listener) {
      this.handlers.get(name)?.delete(listener);
    }
    dispatch(name: string, payload?: unknown) {
      this.dispatched.push({ name, payload });
      for (const listener of [...(this.handlers.get(name) ?? [])]) listener(payload);
    }
    listenerCount(name: string) {
      return this.handlers.get(name)?.size ?? 0;
    }
  }

  class PDFLinkService {
    viewer: unknown = null;
    readonly documents: unknown[] = [];
    constructor(readonly options: Record<string, unknown>) {
      stage.links.push(this);
    }
    setViewer(viewer: unknown) {
      this.viewer = viewer;
    }
    setDocument(document: unknown) {
      this.documents.push(document);
    }
  }

  class PDFFindController {
    readonly _offset: { matchIdx: number | null } = { matchIdx: null };
    constructor(readonly options: Record<string, unknown>) {}
  }

  class PDFViewer {
    currentScale = 1;
    currentPageNumber = 1;
    spreadMode = 0;
    pagesCount = 0;
    optionalContentConfigPromise: Promise<unknown> | null = null;
    pageViews: (unknown | undefined)[] = [];
    readonly documents: unknown[] = [];
    readonly scaleValues: (string | null)[] = [];
    readonly pageNumbers: number[] = [];
    readonly kept = new Set<unknown>();
    cleanups = 0;
    updates = 0;
    #scaleValue: string | null = null;
    constructor(readonly options: Record<string, unknown>) {
      stage.viewers.push(this);
    }
    get currentScaleValue() {
      return this.#scaleValue;
    }
    set currentScaleValue(value: string | null) {
      this.#scaleValue = value;
      this.scaleValues.push(value);
    }
    setDocument(document: { numPages?: number } | null) {
      this.documents.push(document);
      this.pagesCount = document?.numPages ?? 0;
    }
    getPageView(index: number) {
      return this.pageViews[index];
    }
    getCachedPageViews() {
      return this.kept;
    }
    cleanup() {
      this.cleanups += 1;
    }
    update() {
      this.updates += 1;
    }
  }

  return {
    EventBus,
    PDFLinkService,
    PDFFindController,
    PDFViewer,
    viewers: [] as unknown[],
    buses: [] as unknown[],
    links: [] as unknown[],
    keepRenderedPages: vi.fn(),
    /** The module the pane imports its viewer stack from, as the browser would have fetched it. */
    engine: () => ({ EventBus, PDFLinkService, PDFFindController, PDFViewer }),
  };
});

vi.mock('pdfjs-dist/web/pdf_viewer.mjs', () => stage.engine());
vi.mock('pdf-core/engines/pdfjs-handle', () => ({ keepRenderedPages: stage.keepRenderedPages }));

// The stylesheet ships with the engine chunk; the pane only needs the import to settle.
vi.mock('pdfjs-dist/web/pdf_viewer.css', () => ({}));

const viewers = () => stage.viewers as ViewerFake[];
const buses = () => stage.buses as BusFake[];
const links = () => stage.links as LinkServiceFake[];
const t = createTranslator('en');

interface StorageFake {
  onSetModified: (() => void) | null;
  onAnnotationEditor: ((type: string | null) => void) | null;
  serializable: { map: unknown };
  setValue: Mock;
  remove: Mock;
  [Symbol.iterator](): Iterator<unknown>;
}

interface DocumentFake {
  readonly handle: PdfDocumentHandle;
  readonly storage: StorageFake;
}

let documentCount = 0;
function makeDocument(options: { pageCount?: number; fingerprint?: string | null } = {}): DocumentFake {
  documentCount += 1;
  const pageCount = options.pageCount ?? 3;
  const storage: StorageFake = {
    onSetModified: null,
    onAnnotationEditor: null,
    serializable: { map: null },
    setValue: vi.fn(),
    remove: vi.fn((id: string) => (storage.serializable.map as Map<string, unknown> | null)?.delete(id)),
    [Symbol.iterator]: () =>
      (storage.serializable.map instanceof Map ? storage.serializable.map : new Map())[Symbol.iterator](),
  };
  const config = { name: `config-${documentCount}` };
  const handle = {
    pageCount,
    fingerprint: options.fingerprint === undefined ? `fp-${documentCount}` : options.fingerprint,
    raw: { numPages: pageCount, annotationStorage: storage, getOptionalContentConfig: async () => config },
  } as unknown as PdfDocumentHandle;
  return { handle, storage };
}

/** Animation frames run by hand. */
const frames = new Map<number, FrameRequestCallback>();
let nextFrame = 1;
const runFrames = () =>
  act(() => {
    const pending = [...frames];
    frames.clear();
    for (const [, callback] of pending) callback(0);
  });

class FakeResizeObserver {
  static instances: FakeResizeObserver[] = [];
  readonly observed: Element[] = [];
  disconnected = false;
  constructor(readonly callback: () => void) {
    FakeResizeObserver.instances.push(this);
  }
  observe(target: Element) {
    this.observed.push(target);
  }
  disconnect() {
    this.disconnected = true;
  }
}

/** The observer of the container and the slots reports, as it does before a frame is painted. */
const sizeChanged = () => act(() => FakeResizeObserver.instances[0]?.callback());

beforeEach(() => {
  stage.viewers.length = 0;
  stage.buses.length = 0;
  stage.links.length = 0;
  stage.keepRenderedPages.mockClear();
  frames.clear();
  nextFrame = 1;
  FakeResizeObserver.instances = [];
  vi.stubGlobal('ResizeObserver', FakeResizeObserver);
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => {
    const id = nextFrame++;
    frames.set(id, callback);
    return id;
  });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

interface Callbacks {
  readonly onReady: Mock;
  readonly onDocumentReleased: Mock;
  readonly onCurrentPageChange: Mock;
  readonly onScaleChange: Mock;
  readonly onModifiedChange: Mock;
  readonly onLayoutChange: Mock;
}

function callbacks(): Callbacks {
  return {
    onReady: vi.fn(),
    onDocumentReleased: vi.fn(),
    onCurrentPageChange: vi.fn(),
    onScaleChange: vi.fn(),
    onModifiedChange: vi.fn(),
    onLayoutChange: vi.fn(),
  };
}

/** Lets the pane's dynamic import of the viewer stack finish, with its state updates inside `act`. */
const settle = (until: () => void) => act(async () => void (await vi.waitFor(until)));

interface Pane extends Callbacks {
  readonly rerender: (props: Partial<PdfViewerPaneProps>) => void;
  readonly unmount: () => void;
  readonly container: HTMLElement;
  /** The `.pdfViewer` slots: the first and the spare. */
  readonly slots: readonly [HTMLElement, HTMLElement];
  readonly host: HTMLElement;
}

function paneProps(
  handle: PdfDocumentHandle,
  cb: Callbacks,
  props: Partial<PdfViewerPaneProps>,
): PdfViewerPaneProps {
  return { document: handle, documentKey: 'tab-1', t, ...cb, ...props };
}

/** Mounts the pane without waiting for the viewer stack. */
function mountNow(doc: DocumentFake, props: Partial<PdfViewerPaneProps> = {}): Pane {
  const cb = callbacks();
  const view = render(<PdfViewerPane {...paneProps(doc.handle, cb, props)} />);
  const host = document.querySelector('[data-viewer-overlay]') as HTMLElement;
  const container = host.parentElement as HTMLElement;
  return {
    ...cb,
    container,
    host,
    slots: [...container.querySelectorAll<HTMLElement>('.pdfViewer')] as unknown as readonly [
      HTMLElement,
      HTMLElement,
    ],
    rerender: (next) =>
      view.rerender(<PdfViewerPane {...paneProps(doc.handle, cb, { ...props, ...next })} />),
    unmount: view.unmount,
  };
}

/**
 * Mounts the pane and waits until its first stack has been published. `onReady(null)` is the
 * pane saying it has no viewer, so a first call that is not an api is a failed mount, named as
 * such here instead of surfacing as a silent listener in whichever test comes next.
 */
async function mount(
  doc: DocumentFake = makeDocument(),
  props: Partial<PdfViewerPaneProps> = {},
): Promise<Pane> {
  const pane = mountNow(doc, props);
  await settle(() => expect(pane.onReady).toHaveBeenCalledTimes(1));
  expect(pane.onReady.mock.calls[0]?.[0]).not.toBeNull();
  return pane;
}

/** The api published by the latest `onReady` call. */
const apiOf = (pane: Pane) => pane.onReady.mock.calls.at(-1)?.[0] as ViewerApi;
const lastViewer = () => viewers().at(-1) as ViewerFake;
const lastBus = () => buses().at(-1) as BusFake;
const emit = (bus: BusFake, name: string, payload?: unknown) => act(() => bus.dispatch(name, payload));

/** A page view whose element sits at `rect`, with a transparent border of `border` px. */
function pageView(
  rect: DOMRect,
  options: {
    border?: number;
    viewBox?: number[];
    rotation?: number;
    content?: { width: number; height: number };
  } = {},
): PageViewFake {
  const div = document.createElement('div') as HTMLDivElement;
  const border = options.border ?? 0;
  div.getBoundingClientRect = () => rect;
  Object.defineProperties(div, {
    clientLeft: { value: border },
    clientTop: { value: border },
    clientWidth: { value: options.content?.width ?? rect.width - 2 * border },
    clientHeight: { value: options.content?.height ?? rect.height - 2 * border },
  });
  return {
    div,
    viewport: {
      viewBox: options.viewBox ?? [0, 0, 600, 800],
      rotation: options.rotation ?? 0,
      // A 2 pt-per-pixel viewport on a 800 pt tall page, y up.
      convertToPdfPoint: (x, y) => [x * 2, 800 - y * 2],
    },
  };
}

/** Gives the container a rectangle and scroll geometry, as layout would. */
function layOut(
  element: HTMLElement,
  values: Partial<
    Record<
      | 'clientWidth'
      | 'clientHeight'
      | 'scrollWidth'
      | 'scrollHeight'
      | 'clientLeft'
      | 'clientTop'
      | 'scrollLeft'
      | 'scrollTop'
      | 'offsetTop'
      | 'offsetHeight',
      number
    >
  >,
  rect?: DOMRect,
) {
  for (const [name, value] of Object.entries(values)) {
    Object.defineProperty(element, name, { configurable: true, writable: true, value });
  }
  if (rect !== undefined) element.getBoundingClientRect = () => rect;
}

describe('the viewer stack', () => {
  it('builds pdf.js with the editors off and one page at the first slot, and publishes the api', async () => {
    const doc = makeDocument();
    const pane = await mount(doc);
    const viewer = lastViewer();
    expect(viewer.options).toMatchObject({
      annotationMode: 2,
      annotationEditorMode: -1,
      imageResourcesPath: PDFJS_ASSETS.images,
      maxCanvasPixels: 4 * 1024 * 1024,
    });
    // Identity, not `toMatchObject`: its subset walk would recurse into the happy-dom elements.
    expect(viewer.options.container).toBe(pane.container);
    expect(viewer.options.viewer).toBe(pane.slots[0]);
    expect(links()[0]?.options).toMatchObject({ externalLinkTarget: 2 });
    expect(links()[0]?.viewer).toBe(viewer);
    expect(viewer.documents).toEqual([doc.handle.raw]);
    expect(links()[0]?.documents).toEqual([doc.handle.raw]);
    expect(pane.slots[0].hasAttribute('data-active-viewer')).toBe(true);
    expect(pane.slots[1].hasAttribute('data-active-viewer')).toBe(false);
    expect(apiOf(pane).document).toBe(doc.handle);
  });

  it('says it is preparing the pages, and keeps the overlay hidden, until a page is painted', async () => {
    const pane = await mount(makeDocument(), { overlay: <span>mark</span> });
    expect(screen.getByRole('status').textContent).toBe('Preparing pages…');
    expect(pane.host.style.visibility).toBe('hidden');
    expect(screen.getByText('mark').parentElement).toBe(pane.host);
    emit(lastBus(), 'pagerendered', { pageNumber: 1 });
    expect(screen.queryByRole('status')).toBeNull();
    expect(pane.host.style.visibility).toBe('');
  });

  it('does not wait for a paint that will never come on a document without pages', async () => {
    await mount(makeDocument({ pageCount: 0 }));
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('starts every new document at fit-width and tells the viewer to update', async () => {
    await mount();
    emit(lastBus(), 'pagesinit');
    expect(lastViewer().scaleValues).toEqual(['page-width']);
    expect(lastViewer().updates).toBe(1);
  });

  it('reports the page and the scale pdf.js changes to', async () => {
    const pane = await mount();
    emit(lastBus(), 'pagechanging', { pageNumber: 4 });
    emit(lastBus(), 'scalechanging', { scale: 1.75 });
    expect(pane.onCurrentPageChange.mock.calls).toEqual([[0], [3]]);
    expect(pane.onScaleChange).toHaveBeenCalledExactlyOnceWith(1.75);
  });

  it('says which page a document opens at before it hands over the api of its viewer', async () => {
    const pane = await mount(makeDocument({ pageCount: 9 }));
    expect(pane.onCurrentPageChange).toHaveBeenCalledExactlyOnceWith(0);
    expect(pane.onCurrentPageChange).toHaveBeenCalledBefore(pane.onReady);
  });

  it('tells the shell the viewer is gone on unmount, and gives the engine its document back', async () => {
    const doc = makeDocument();
    const pane = await mount(doc);
    const viewer = lastViewer();
    pane.unmount();
    expect(pane.onReady).toHaveBeenLastCalledWith(null);
    expect(pane.onDocumentReleased).toHaveBeenCalledExactlyOnceWith(doc.handle);
    expect(viewer.documents).toEqual([doc.handle.raw, null]);
    expect(viewer.cleanups).toBe(1);
    expect(lastBus().listenerCount('pagesinit')).toBe(0);
  });

  // Not a rerender: vitest's mocker treats two overlapping imports of one mocked module as a
  // circular import and hands the second the real pdf.js, so the superseded run is ended by an unmount.
  it('builds nothing for a pane that is gone before the engine finished loading', async () => {
    const pane = mountNow(makeDocument());
    pane.unmount();
    const elapsed = Promise.withResolvers<void>();
    setTimeout(elapsed.resolve, 20);
    await act(() => elapsed.promise);
    expect(viewers()).toHaveLength(0);
    expect(buses()).toHaveLength(0);
    expect(pane.onReady.mock.calls).toEqual([[null]]);
  });

  it('drops the previous stack and starts again when the document changes for good', async () => {
    const first = makeDocument();
    const pane = await mount(first);
    emit(lastBus(), 'pagerendered', { pageNumber: 1 });
    const firstViewer = lastViewer();
    const second = makeDocument();
    pane.rerender({ document: second.handle, documentKey: 'tab-2' });
    expect(pane.onReady).toHaveBeenLastCalledWith(null);
    expect(screen.getByRole('status').textContent).toBe('Preparing pages…');
    expect(firstViewer.documents.at(-1)).toBeNull();
    expect(pane.onDocumentReleased).toHaveBeenCalledExactlyOnceWith(first.handle);
    await settle(() => expect(pane.onReady).toHaveBeenCalledTimes(3));
    expect(viewers()).toHaveLength(2);
    expect(pane.slots[0].hasAttribute('data-active-viewer')).toBe(true);
  });

  it('drops a stack that never painted instead of keeping empty pixels on screen', async () => {
    const first = makeDocument({ fingerprint: 'same' });
    const pane = await mount(first, { documentKey: undefined });
    const second = makeDocument({ fingerprint: 'same' });
    pane.rerender({ document: second.handle });
    expect(pane.onReady).toHaveBeenLastCalledWith(null);
    expect(pane.onDocumentReleased).toHaveBeenCalledExactlyOnceWith(first.handle);
  });

  it('cannot recognise a document without a key or a fingerprint, so a rewrite starts fresh', async () => {
    const first = makeDocument({ fingerprint: null });
    const pane = await mount(first, { documentKey: undefined });
    emit(lastBus(), 'pagerendered', { pageNumber: 1 });
    pane.rerender({ document: makeDocument({ fingerprint: null }).handle });
    expect(pane.onReady).toHaveBeenLastCalledWith(null);
    expect(pane.slots[0].style.position).toBe('');
  });
});

describe('a rewritten document', () => {
  async function rewritten() {
    const first = makeDocument();
    const pane = await mount(first);
    const firstViewer = lastViewer();
    const firstBus = lastBus();
    layOut(pane.container, { scrollLeft: 15 }, new DOMRect(0, 20, 800, 600));
    layOut(pane.slots[0], {}, new DOMRect(0, 0, 640, 2000));
    firstViewer.currentScaleValue = '1.5';
    firstViewer.currentPageNumber = 2;
    firstViewer.spreadMode = 1;
    firstViewer.pageViews = [undefined, pageView(new DOMRect(0, 120, 500, 700))];
    emit(firstBus, 'pagerendered', { pageNumber: 2 });
    const second = makeDocument();
    pane.rerender({ document: second.handle });
    await settle(() => expect(viewers()).toHaveLength(2));
    return { pane, first, second, firstViewer, firstBus, secondViewer: lastViewer(), secondBus: lastBus() };
  }

  it('freezes the painted stack in place and builds the replacement in the other slot', async () => {
    const { pane, firstBus } = await rewritten();
    const frozen = pane.slots[0].style;
    expect([
      frozen.position,
      frozen.top,
      frozen.left,
      frozen.width,
      frozen.zIndex,
      frozen.pointerEvents,
    ]).toEqual(['absolute', '0px', '0px', '640px', '0', 'none']);
    expect(lastViewer().options.viewer).toBe(pane.slots[1]);
    expect(pane.slots[0].hasAttribute('data-active-viewer')).toBe(false);
    expect(pane.slots[1].hasAttribute('data-active-viewer')).toBe(true);
    // The shell is not told the viewer went away across a write.
    expect(pane.onReady).not.toHaveBeenCalledWith(null);
    expect(firstBus.listenerCount('pagerendered')).toBeGreaterThan(0);
  });

  it('puts the reader back on the page, the zoom and the scroll offset they left', async () => {
    const { pane, secondViewer, secondBus } = await rewritten();
    // The remembered page sits 100 px below the container's top edge; the new page 2 is 40 px below.
    secondViewer.pageViews = [undefined, pageView(new DOMRect(0, 60, 500, 700))];
    const scrollTop = vi.fn();
    let top = 500;
    Object.defineProperty(pane.container, 'scrollTop', {
      configurable: true,
      get: () => top,
      set: (value: number) => {
        top = value;
        scrollTop(value);
      },
    });
    emit(secondBus, 'pagesinit');
    expect(secondViewer.spreadMode).toBe(1);
    expect(secondViewer.scaleValues).toEqual(['1.5']);
    expect(secondViewer.pageNumbers).toEqual([]);
    expect(secondViewer.currentPageNumber).toBe(2);
    expect(scrollTop).toHaveBeenLastCalledWith(500 + (60 - 20) - 100);
    expect(pane.container.scrollLeft).toBe(15);
    expect(secondViewer.updates).toBe(1);
    // A frame later the geometry has settled and the offset is applied again.
    secondViewer.pageViews = [undefined, pageView(new DOMRect(0, 80, 500, 700))];
    runFrames();
    expect(scrollTop).toHaveBeenLastCalledWith(top);
    expect(top).toBe(500 + (60 - 20) - 100 + (80 - 20) - 100);
  });

  it.each([
    ['null', null, 'page-width'],
    ['empty', '', 'page-width'],
  ])('asks for fit-width when the remembered scale was %s', async (_name, scale, expected) => {
    const first = makeDocument();
    const pane = await mount(first);
    lastViewer().currentScaleValue = scale;
    emit(lastBus(), 'pagerendered', { pageNumber: 1 });
    pane.rerender({ document: makeDocument().handle });
    await settle(() => expect(viewers()).toHaveLength(2));
    emit(lastBus(), 'pagesinit');
    expect(lastViewer().scaleValues).toEqual([expected]);
  });

  it.each([
    ['past the end', 9, 3, 3],
    ['before the start', 0, 3, 1],
    ['into a document that lost all its pages', 2, 0, 1],
  ])('clamps a remembered page %s', async (_name, remembered, pagesCount, expected) => {
    const first = makeDocument();
    const pane = await mount(first);
    lastViewer().currentPageNumber = remembered;
    emit(lastBus(), 'pagerendered', { pageNumber: 1 });
    pane.rerender({ document: makeDocument({ pageCount: pagesCount }).handle });
    await settle(() => expect(viewers()).toHaveLength(2));
    emit(lastBus(), 'pagesinit');
    expect(lastViewer().currentPageNumber).toBe(expected);
  });

  it('keeps the offset alone when the remembered page has no view yet, or the pane is gone', async () => {
    const { pane, secondBus } = await rewritten();
    const scrollTop = vi.fn();
    Object.defineProperty(pane.container, 'scrollTop', { configurable: true, get: () => 0, set: scrollTop });
    emit(secondBus, 'pagesinit');
    expect(scrollTop).not.toHaveBeenCalled();
    pane.rerender({ document: makeDocument().handle, documentKey: 'tab-other' });
    runFrames();
    expect(scrollTop).not.toHaveBeenCalled();
  });

  it('forgets the remembered view when another document opens before it was used', async () => {
    const { pane } = await rewritten();
    pane.rerender({ document: makeDocument().handle, documentKey: 'tab-other' });
    await settle(() => expect(viewers()).toHaveLength(3));
    emit(lastBus(), 'pagesinit');
    expect(lastViewer().scaleValues).toEqual(['page-width']);
    expect(lastViewer().spreadMode).toBe(0);
  });

  it('forgets the remembered view when the new document cannot be recognised', async () => {
    const { pane } = await rewritten();
    pane.rerender({ document: makeDocument({ fingerprint: null }).handle, documentKey: undefined });
    await settle(() => expect(viewers()).toHaveLength(3));
    emit(lastBus(), 'pagesinit');
    expect(lastViewer().scaleValues).toEqual(['page-width']);
  });

  /** A form whose fields carry the given numbers. */
  const formDocument = (who: string, other: string) => {
    const made = makeDocument({ fingerprint: 'form' });
    const values = new Map<string, unknown>();
    made.storage.serializable = { map: values };
    made.storage.setValue.mockImplementation((id: string, value: unknown) => values.set(id, value));
    Object.assign(made.handle.raw.annotationStorage, { getRawValue: (id: string) => values.get(id) });
    Object.assign(made.handle.raw, {
      getFieldObjects: async () =>
        new Map([
          ['who', [{ id: who, name: 'who', type: 'text', page: 1 }]],
          ['other', [{ id: other, name: 'other', type: 'text', page: 2 }]],
        ]),
    });
    return { ...made, values };
  };

  it('has a value typed on the frozen stack in a capture, under the new number of its field', async () => {
    const first = formDocument('7R', '8R');
    const pane = await mount(first);
    emit(lastBus(), 'pagerendered', { pageNumber: 1 });
    // The rewrite gave each field the number of the other one, and nothing of it is painted.
    pane.rerender({ document: formDocument('8R', '7R').handle });
    await settle(() => expect(viewers()).toHaveLength(2));
    pane.slots[0].innerHTML = '<input type="text" name="who" data-element-id="7R">';
    first.values.set('7R', { value: 'Ada' });
    pane.slots[0].querySelector('input')?.dispatchEvent(new Event('input', { bubbles: true }));
    const wanted = { entries: [{ key: '8R', value: { value: 'Ada' } }], dropped: 0 };
    await apiOf(pane).settleValues();
    expect(await apiOf(pane).captureEngineValues()).toEqual(wanted);
    // An older value the shell puts back does not replace it.
    await apiOf(pane).applyEngineValues({ entries: [{ key: '8R', value: { value: 'old' } }], dropped: 0 });
    expect(await apiOf(pane).captureEngineValues()).toEqual(wanted);
  });

  it('keeps a value that was captured right before the document was replaced', async () => {
    const first = formDocument('7R', '8R');
    const pane = await mount(first);
    emit(lastBus(), 'pagerendered', { pageNumber: 1 });
    pane.slots[0].innerHTML = '<input type="text" name="who" data-element-id="7R">';
    first.values.set('7R', { value: 'Ada' });
    pane.slots[0].querySelector('input')?.dispatchEvent(new Event('input', { bubbles: true }));
    await apiOf(pane).captureEngineValues();
    pane.rerender({ document: formDocument('8R', '7R').handle });
    await settle(() => expect(viewers()).toHaveLength(2));
    runFrames();
    expect(await apiOf(pane).captureEngineValues()).toEqual({
      entries: [{ key: '8R', value: { value: 'Ada' } }],
      dropped: 0,
    });
  });

  it('hears nothing more of a search in the replaced document', async () => {
    const onFindReport = vi.fn();
    const pane = await mount(makeDocument(), { onFindReport });
    const firstBus = lastBus();
    emit(firstBus, 'pagerendered', { pageNumber: 1 });
    apiOf(pane).find('tax');
    emit(firstBus, 'updatefindcontrolstate', { state: 3 });
    pane.rerender({ document: makeDocument().handle });
    await settle(() => expect(viewers()).toHaveLength(2));
    onFindReport.mockClear();
    emit(firstBus, 'updatefindcontrolstate', { state: 0, matchesCount: { total: 7, current: 1 } });
    expect(onFindReport).not.toHaveBeenCalled();
  });

  it('takes over once the field with the focus is drawn, with its value reported and the keys going on', async () => {
    const first = formDocument('7R', '8R');
    const pane = await mount(first);
    layOut(pane.container, {}, new DOMRect(0, 0, 800, 600));
    emit(lastBus(), 'pagerendered', { pageNumber: 1 });
    const second = formDocument('8R', '7R');
    pane.rerender({ document: second.handle });
    await settle(() => expect(viewers()).toHaveLength(2));
    pane.slots[0].innerHTML = '<input type="text" name="who" data-element-id="7R">';
    first.values.set('7R', { value: 'Ada' });
    const input = pane.slots[0].querySelector('input');
    input?.focus();
    input?.dispatchEvent(new Event('input', { bubbles: true }));
    lastViewer().pagesCount = 2;
    lastViewer().pageViews = [
      pageView(new DOMRect(0, -700, 500, 700)),
      pageView(new DOMRect(0, 0, 500, 700)),
    ];
    emit(lastBus(), 'pagerendered', { pageNumber: 2 });
    await settle(() => expect(second.values.size).toBe(0));
    expect(pane.onDocumentReleased).not.toHaveBeenCalled();
    pane.onModifiedChange.mockClear();
    emit(lastBus(), 'annotationlayerrendered', { pageNumber: 2 });
    expect(pane.onDocumentReleased).toHaveBeenCalledExactlyOnceWith(first.handle);
    expect([...second.values]).toEqual([['8R', { value: 'Ada' }]]);
    await settle(() => expect(pane.onModifiedChange).toHaveBeenCalled());
    // The stand-in draws no element for the field, so its keys wait and bring its page into view.
    const keys = pane.container.querySelector<HTMLTextAreaElement>('[data-field-keys]');
    expect(document.activeElement).toBe(keys);
    lastViewer().currentPageNumber = 1;
    keys?.dispatchEvent(new Event('input', { bubbles: true }));
    expect(lastViewer().currentPageNumber).toBe(2);
  });

  it('releases the frozen stack after a scroll to pages that are painted already', async () => {
    const { pane, first, secondViewer, secondBus } = await rewritten();
    layOut(pane.container, {}, new DOMRect(0, 0, 800, 600));
    secondViewer.pagesCount = 2;
    secondViewer.pageViews = [pageView(new DOMRect(0, 0, 500, 700)), pageView(new DOMRect(0, 700, 500, 700))];
    emit(secondBus, 'pagerendered', { pageNumber: 2 });
    expect(pane.onDocumentReleased).not.toHaveBeenCalled();
    secondViewer.pageViews = [
      pageView(new DOMRect(0, -700, 500, 700)),
      pageView(new DOMRect(0, 0, 500, 700)),
    ];
    pane.container.dispatchEvent(new Event('scroll'));
    expect(pane.onDocumentReleased).toHaveBeenCalledExactlyOnceWith(first.handle);
  });

  it('goes back to the end of a shorter document, whose pages would never paint below it', async () => {
    const { pane, secondViewer } = await rewritten();
    layOut(pane.container, { scrollTop: 5000 }, new DOMRect(0, 100, 800, 600));
    secondViewer.pagesCount = 1;
    secondViewer.pageViews = [pageView(new DOMRect(0, -900, 500, 700))];
    layOut(pane.slots[1], {}, new DOMRect(0, -900, 640, 700));
    pane.container.dispatchEvent(new Event('scroll'));
    // The end of the page is at the lower edge of the view: 700, from -200.
    expect(pane.container.scrollTop).toBe(5000 - 900);
  });

  it('releases the frozen stack once the replacement has painted every page in view', async () => {
    const { pane, first, firstViewer, secondViewer, secondBus } = await rewritten();
    layOut(pane.container, {}, new DOMRect(0, 0, 800, 600));
    secondViewer.pagesCount = 4;
    secondViewer.pageViews = [
      pageView(new DOMRect(0, 0, 500, 400)),
      undefined,
      pageView(new DOMRect(0, 300, 500, 400)),
      pageView(new DOMRect(0, 900, 500, 400)),
    ];
    emit(secondBus, 'pagerendered', { pageNumber: 1, error: new Error('failed') });
    expect(pane.onDocumentReleased).not.toHaveBeenCalled();
    emit(secondBus, 'pagerendered', { pageNumber: 1 });
    // Page 3 is also in view and has not painted yet.
    expect(pane.onDocumentReleased).not.toHaveBeenCalled();
    expect(firstViewer.cleanups).toBe(0);
    emit(secondBus, 'pagerendered', { pageNumber: 3 });
    expect(pane.onDocumentReleased).toHaveBeenCalledExactlyOnceWith(first.handle);
    expect(firstViewer.documents.at(-1)).toBeNull();
    expect(firstViewer.cleanups).toBe(1);
    expect(pane.slots[0].style.cssText).toBe('');
    expect(secondBus.listenerCount('pagerendered')).toBe(1);
  });

  it('builds the next rewrite back in the first slot once the replacement in the second has painted', async () => {
    const { pane, first, firstViewer, secondViewer, secondBus } = await rewritten();
    layOut(pane.container, {}, new DOMRect(0, 0, 800, 600));
    secondViewer.pagesCount = 1;
    secondViewer.pageViews = [pageView(new DOMRect(0, 0, 500, 400))];
    emit(secondBus, 'pagerendered', { pageNumber: 1 });
    expect(pane.onDocumentReleased).toHaveBeenCalledExactlyOnceWith(first.handle);
    expect(firstViewer.documents.at(-1)).toBeNull();

    pane.rerender({ document: makeDocument().handle });
    await settle(() => expect(viewers()).toHaveLength(3));
    expect(lastViewer().options.viewer).toBe(pane.slots[0]);
    expect(pane.slots[0].hasAttribute('data-active-viewer')).toBe(true);
    expect(pane.slots[1].hasAttribute('data-active-viewer')).toBe(false);
    // The painted stack of the second slot is the one now held on screen.
    expect(pane.slots[1].style.position).toBe('absolute');
  });

  it('waits when no page in view has been laid out against the container', async () => {
    const { pane, secondViewer, secondBus } = await rewritten();
    layOut(pane.container, {}, new DOMRect(100, 100, 500, 500));
    secondViewer.pagesCount = 3;
    secondViewer.pageViews = [
      pageView(new DOMRect(100, -400, 500, 400)),
      pageView(new DOMRect(100, 700, 500, 400)),
      pageView(new DOMRect(700, 150, 500, 400)),
    ];
    emit(secondBus, 'pagerendered', { pageNumber: 1 });
    emit(secondBus, 'pagerendered', { pageNumber: 2 });
    emit(secondBus, 'pagerendered', { pageNumber: 3 });
    expect(pane.onDocumentReleased).not.toHaveBeenCalled();
  });

  it('takes a page left of the container for off screen too', async () => {
    const { pane, secondViewer, secondBus } = await rewritten();
    layOut(pane.container, {}, new DOMRect(500, 0, 500, 600));
    secondViewer.pagesCount = 1;
    secondViewer.pageViews = [pageView(new DOMRect(0, 0, 400, 400))];
    emit(secondBus, 'pagerendered', { pageNumber: 1 });
    expect(pane.onDocumentReleased).not.toHaveBeenCalled();
  });

  it('releases the frozen stack at once when the new document has no pages', async () => {
    const first = makeDocument();
    const pane = await mount(first);
    emit(lastBus(), 'pagerendered', { pageNumber: 1 });
    pane.rerender({ document: makeDocument({ pageCount: 0 }).handle });
    await settle(() => expect(viewers()).toHaveLength(2));
    expect(pane.onDocumentReleased).toHaveBeenCalledExactlyOnceWith(first.handle);
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('keeps the first frozen stack on screen through a second rewrite that comes before the first replacement paints', async () => {
    const first = makeDocument();
    const pane = await mount(first);
    emit(lastBus(), 'pagerendered', { pageNumber: 1 });
    const firstViewer = lastViewer();
    pane.rerender({ document: makeDocument().handle });
    await settle(() => expect(viewers()).toHaveLength(2));
    const secondViewer = lastViewer();
    const third = makeDocument();
    pane.rerender({ document: third.handle });
    await settle(() => expect(viewers()).toHaveLength(3));
    // The unpainted second stack is dropped without releasing the one still frozen on screen.
    expect(secondViewer.documents.at(-1)).toBeNull();
    expect(firstViewer.documents.at(-1)).not.toBeNull();
    expect(pane.onDocumentReleased).toHaveBeenCalledOnce();
    expect(pane.slots[0].style.position).toBe('absolute');
    expect(lastViewer().options.viewer).toBe(pane.slots[1]);
  });

  it('tells the shell the dropped replacement’s api is dead when a second rewrite comes before it paints', async () => {
    const pane = await mount(makeDocument());
    emit(lastBus(), 'pagerendered', { pageNumber: 1 });
    pane.rerender({ document: makeDocument().handle });
    await settle(() => expect(viewers()).toHaveLength(2));
    const droppedApi = apiOf(pane);
    pane.onReady.mockClear();
    pane.rerender({ document: makeDocument().handle });
    await settle(() => expect(viewers()).toHaveLength(3));
    // Null for the stack that was disposed, then the third's own api: the shell never holds a dead one.
    expect(pane.onReady.mock.calls.map(([api]) => api)).toEqual([null, apiOf(pane)]);
    expect(apiOf(pane)).not.toBe(droppedApi);
  });

  it('lets a different document take the screen from a frozen stack', async () => {
    const { pane, first, firstViewer } = await rewritten();
    pane.rerender({ document: makeDocument().handle, documentKey: 'tab-other' });
    expect(firstViewer.documents.at(-1)).toBeNull();
    expect(pane.onDocumentReleased).toHaveBeenCalledWith(first.handle);
    expect(pane.onReady).toHaveBeenLastCalledWith(null);
  });

  it('disposes the frozen stack too when the pane unmounts', async () => {
    const { pane, first, firstViewer } = await rewritten();
    pane.unmount();
    expect(firstViewer.documents.at(-1)).toBeNull();
    expect(pane.onDocumentReleased).toHaveBeenCalledWith(first.handle);
    expect(pane.onReady).toHaveBeenLastCalledWith(null);
  });

  it('reports the page it resumes at, inside the pages that are left, and page 1 for another document', async () => {
    const pane = await mount(makeDocument({ pageCount: 6 }));
    const show = async (pageCount: number, documentKey = 'tab-1') => {
      emit(lastBus(), 'pagesinit');
      lastViewer().currentPageNumber = 5;
      emit(lastBus(), 'pagerendered', { pageNumber: 5 });
      const count = viewers().length;
      pane.rerender({ document: makeDocument({ pageCount }).handle, documentKey });
      await settle(() => expect(viewers()).toHaveLength(count + 1));
      return pane.onCurrentPageChange.mock.lastCall;
    };
    expect(await show(6)).toEqual([4]);
    expect(await show(3)).toEqual([2]);
    expect(await show(6, 'tab-2')).toEqual([0]);
  });

  it('stops the frozen stack from speaking for the pane', async () => {
    const { pane, first, firstBus, secondBus } = await rewritten();
    pane.onCurrentPageChange.mockClear();
    emit(firstBus, 'pagechanging', { pageNumber: 5 });
    emit(firstBus, 'scalechanging', { scale: 3 });
    expect(pane.onCurrentPageChange).not.toHaveBeenCalled();
    expect(pane.onScaleChange).not.toHaveBeenCalled();
    first.storage.onSetModified?.();
    await act(async () => {});
    expect(pane.onModifiedChange).not.toHaveBeenCalled();
    emit(secondBus, 'pagechanging', { pageNumber: 2 });
    expect(pane.onCurrentPageChange).toHaveBeenCalledExactlyOnceWith(1);
  });

  it('measures the overlay host from the slot the new stack draws in', async () => {
    const { pane } = await rewritten();
    layOut(pane.container, { clientWidth: 800, clientHeight: 600 });
    layOut(pane.slots[0], { scrollWidth: 1200, offsetTop: 0, offsetHeight: 5000 });
    layOut(pane.slots[1], { scrollWidth: 900, offsetTop: 10, offsetHeight: 1500 });
    sizeChanged();
    expect([pane.host.style.width, pane.host.style.height]).toEqual(['900px', '1510px']);
  });

  it('freezes a stack only once when it is replaced twice before the replacement paints', async () => {
    const first = makeDocument();
    const pane = await mount(first);
    emit(lastBus(), 'pagerendered', { pageNumber: 1 });
    pane.rerender({ document: makeDocument().handle });
    await settle(() => expect(viewers()).toHaveLength(2));
    pane.slots[0].style.width = '123px';
    pane.rerender({ document: makeDocument().handle });
    await settle(() => expect(viewers()).toHaveLength(3));
    expect(pane.slots[0].style.width).toBe('123px');
  });
});

describe('a viewer chunk the browser cannot fetch', () => {
  /**
   * The viewer chunk cannot be fetched from here on: the import the pane makes rejects. The
   * returned spy is the module's factory, called each time an import reaches the broken chunk.
   */
  function breakImport(): Mock {
    // Vitest wraps what a factory throws in its own message (the browser's wording is only in
    // `cause`), so the pane sees an unclassified failure here: the sentence is the generic one.
    // How the browser's own wording is told offline from stale is `errors.test.ts`'s, and the
    // whole path in a real browser is `e2e/shell-recovery.spec.ts`'s.
    const reached = vi.fn(() => {
      throw new TypeError('Failed to fetch dynamically imported module: /editor/assets/pdf_viewer-1.js');
    });
    vi.doMock('pdfjs-dist/web/pdf_viewer.mjs', reached);
    return reached;
  }

  /** The chunk is served again. */
  function repairImport(): void {
    vi.doMock('pdfjs-dist/web/pdf_viewer.mjs', () => stage.engine());
  }

  afterEach(() => {
    repairImport();
  });

  it('says why instead of preparing pages for ever, tells the shell there is no viewer and reloads on request', async () => {
    breakImport();
    const pane = mountNow(makeDocument());
    await screen.findByRole('alert');

    expect(screen.getByRole('alert').textContent).toContain(t('error.internal.message'));
    expect(screen.getByRole('alert').textContent).toContain(t('error.internal.hint'));
    expect(screen.getByRole('alert').textContent).not.toContain('dynamically imported module');
    expect(screen.queryByText(t('viewer.rendering'))).toBeNull();
    expect(pane.onReady).toHaveBeenCalledExactlyOnceWith(null);

    const reload = vi.spyOn(window.location, 'reload').mockImplementation(() => undefined);
    await userEvent.click(screen.getByRole('button', { name: t('recovery.reload') }));
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('clears the failure when the next document finds the chunk', async () => {
    breakImport();
    const first = makeDocument();
    const pane = mountNow(first);
    await screen.findByRole('alert');
    repairImport();
    pane.rerender({ document: makeDocument().handle, documentKey: 'tab-2' });
    await settle(() => expect(viewers()).toHaveLength(1));
    expect(screen.queryByRole('alert')).toBeNull();
    expect(pane.onReady.mock.calls.at(-1)?.[0]).not.toBeNull();
  });

  it('says nothing for a pane that is gone before the failure arrives', async () => {
    const reached = breakImport();
    const pane = mountNow(makeDocument());
    pane.unmount();
    // The failure is late only once the import has reached the broken chunk. A test that ends
    // before that leaves its import in flight while `afterEach` repairs the chunk; the next test's
    // pane can then fail to load with this test's broken chunk and publish `onReady(null)`, which
    // `mount` takes for its stack.
    await act(async () => {
      await vi.waitFor(() => expect(reached).toHaveBeenCalled());
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
    // Only the unmount's own "no viewer"; the late failure is not reported over it.
    expect(pane.onReady).toHaveBeenCalledExactlyOnceWith(null);
  });
});

describe('what the engine edits', () => {
  it('tells the shell once per burst of form input, and ignores events after the stack is gone', async () => {
    const pane = await mount();
    fireEvent.input(pane.container);
    fireEvent.change(pane.container);
    await act(async () => {});
    expect(pane.onModifiedChange).toHaveBeenCalledOnce();
    fireEvent.input(pane.container);
    await act(async () => {});
    expect(pane.onModifiedChange).toHaveBeenCalledTimes(2);
  });

  it('tells the shell about edits the annotation storage reports, keeping the hooks that were there', async () => {
    const doc = makeDocument();
    const previousModified = vi.fn();
    const previousEditor = vi.fn();
    doc.storage.onSetModified = previousModified;
    doc.storage.onAnnotationEditor = previousEditor;
    const pane = await mount(doc);
    doc.storage.onSetModified?.();
    doc.storage.onAnnotationEditor?.('highlight');
    await act(async () => {});
    expect(previousModified).toHaveBeenCalledOnce();
    expect(previousEditor).toHaveBeenCalledExactlyOnceWith('highlight');
    expect(pane.onModifiedChange).toHaveBeenCalledOnce();
    pane.unmount();
    expect(doc.storage.onSetModified).toBe(previousModified);
    expect(doc.storage.onAnnotationEditor).toBe(previousEditor);
  });

  it('works without hooks on the storage, and puts the storage back as it was', async () => {
    const doc = makeDocument();
    const pane = await mount(doc);
    doc.storage.onAnnotationEditor?.(null);
    await act(async () => {});
    expect(pane.onModifiedChange).toHaveBeenCalledOnce();
    pane.unmount();
    expect([doc.storage.onSetModified, doc.storage.onAnnotationEditor]).toEqual([null, null]);
  });

  it('does not report an edit when the stack went away before the report was delivered', async () => {
    const doc = makeDocument();
    const pane = await mount(doc);
    fireEvent.input(pane.container);
    pane.rerender({ document: makeDocument().handle, documentKey: 'tab-other' });
    await act(async () => {});
    expect(pane.onModifiedChange).not.toHaveBeenCalled();
  });
});

describe('the api', () => {
  it('sets the zoom as pdf.js takes it and reads the current one', async () => {
    const pane = await mount();
    const api = apiOf(pane);
    api.setZoom(1.5);
    api.setZoom('page-fit');
    expect(lastViewer().scaleValues).toEqual(['1.5', 'page-fit']);
    lastViewer().currentScale = 2.25;
    expect(api.getZoom()).toBe(2.25);
  });

  it.each([
    ['single', 0],
    ['book', 1],
    ['book-even', 2],
  ] as const)('maps the %s reading layout to pdf.js spread mode %i', async (mode, expected) => {
    const pane = await mount();
    apiOf(pane).setSpreadMode(mode);
    expect(lastViewer().spreadMode).toBe(expected);
  });

  it.each([
    [0, 'single'],
    [1, 'book'],
    [2, 'book-even'],
  ] as const)('reads pdf.js spread mode %i back as the %s reading layout', async (spreadMode, expected) => {
    const pane = await mount();
    lastViewer().spreadMode = spreadMode;
    expect(apiOf(pane).getSpreadMode()).toBe(expected);
  });

  it.each([
    [-5, 1],
    [0, 1],
    [1, 2],
    [99, 3],
  ])('goes to 0-based page %i as pdf.js page %i, within the document', async (index, expected) => {
    const pane = await mount();
    apiOf(pane).goToPage(index);
    expect(lastViewer().currentPageNumber).toBe(expected);
  });

  it('reads the engine delta of the annotation storage', async () => {
    const doc = makeDocument();
    doc.storage.serializable = { map: new Map([['field-1', { value: 'Ada' }]]) };
    const pane = await mount(doc);
    expect(await apiOf(pane).captureEngineValues()).toEqual({
      entries: [{ key: 'field-1', value: { value: 'Ada' } }],
      dropped: 0,
    });
    doc.storage.serializable = { map: null };
    expect(await apiOf(pane).captureEngineValues()).toEqual({ entries: [], dropped: 0 });
  });

  it('puts a restored delta back and says how many entries it applied', async () => {
    const doc = makeDocument();
    const pane = await mount(doc);
    const applied = await apiOf(pane).applyEngineValues({
      entries: [
        { key: 'a', value: { value: 1 } },
        { key: 'b', value: { value: 'two' } },
      ],
      dropped: 0,
    });
    expect(applied).toBe(2);
    expect(doc.storage.setValue.mock.calls).toEqual([
      ['a', { value: 1 }],
      ['b', { value: 'two' }],
    ]);
  });

  it('repaints optional content with the cached configuration instance', async () => {
    const doc = makeDocument();
    const pane = await mount(doc);
    await apiOf(pane).refreshOptionalContent();
    expect(await lastViewer().optionalContentConfigPromise).toBe(
      await doc.handle.raw.getOptionalContentConfig(),
    );
  });

  it('captures only annotation entries the engine holds, not form values', async () => {
    const doc = makeDocument();
    const highlight = { annotationType: 9, color: [1, 1, 0] };
    const removed = { deleted: true };
    doc.storage.serializable = {
      map: new Map<unknown, unknown>([
        ['pdfjs_internal_editor_0', highlight],
        ['pdfjs_internal_editor_1', removed],
        ['field-1', { value: 'form value' }],
        ['null-value', null],
        ['number-value', 5],
        [7, { annotationType: 1 }],
      ]),
    };
    const pane = await mount(doc);
    expect(apiOf(pane).captureAnnotationEntries()).toEqual([
      { id: 'pdfjs_internal_editor_0', value: highlight },
      { id: 'pdfjs_internal_editor_1', value: removed },
    ]);
    doc.storage.serializable = { map: null };
    expect(apiOf(pane).captureAnnotationEntries()).toEqual([]);
  });

  it('drops a taken-over annotation from the engine storage', async () => {
    const doc = makeDocument();
    const pane = await mount(doc);
    apiOf(pane).dropAnnotationEntry('pdfjs_internal_editor_0');
    expect(doc.storage.remove).toHaveBeenCalledExactlyOnceWith('pdfjs_internal_editor_0');
  });
});

describe('page geometry', () => {
  it('answers the origin of the scrolled content in client coordinates, with its full extent', async () => {
    const pane = await mount();
    layOut(
      pane.container,
      { clientLeft: 1, clientTop: 2, scrollLeft: 30, scrollTop: 40, scrollWidth: 1000, scrollHeight: 2000 },
      new DOMRect(10, 20, 800, 600),
    );
    expect(apiOf(pane).containerRect()).toEqual({ x: -19, y: -18, width: 1000, height: 2000 });
  });

  it('answers a page by its content box, inside the transparent border', async () => {
    const pane = await mount();
    lastViewer().pageViews = [pageView(new DOMRect(100, 50, 318, 418), { border: 9 })];
    expect(apiOf(pane).pageRect(0)).toEqual({ x: 109, y: 59, width: 300, height: 400 });
    expect(apiOf(pane).pageRect(1)).toBeNull();
  });

  it('answers the page box and the page rotation in user space', async () => {
    const pane = await mount();
    lastViewer().pageViews = [
      pageView(new DOMRect(0, 0, 300, 400), { viewBox: [10, 820, 610, 20], rotation: 90 }),
      pageView(new DOMRect(0, 0, 300, 400), { rotation: 270 }),
      pageView(new DOMRect(0, 0, 300, 400), { rotation: 180 }),
      pageView(new DOMRect(0, 0, 300, 400), { rotation: 45 }),
    ];
    const geometry = (index: number) => apiOf(pane).pageGeometry(index);
    expect(geometry(0)).toEqual({ x: 10, y: 20, width: 600, height: 800, rotation: 90 });
    expect(geometry(1)?.rotation).toBe(270);
    expect(geometry(2)?.rotation).toBe(180);
    expect(geometry(3)?.rotation).toBe(0);
    expect(geometry(9)).toBeNull();
  });

  it('maps a client point to the page under it, y measured from the page top', async () => {
    const pane = await mount();
    lastViewer().pagesCount = 3;
    lastViewer().pageViews = [
      pageView(new DOMRect(100, 50, 318, 418), { border: 9 }),
      undefined,
      pageView(new DOMRect(100, 500, 318, 418), { border: 9 }),
    ];
    const api = apiOf(pane);
    // 50 px right of and below the content box's corner at (109, 59).
    expect(api.pointToPage(159, 109)).toEqual({ pageIndex: 0, x: 100, y: 100 });
    expect(api.pointToPage(159, 559)).toEqual({ pageIndex: 2, x: 100, y: 100 });
  });

  it.each([
    ['left of', 108, 100],
    ['right of', 410, 100],
    ['above', 150, 58],
    ['below', 150, 460],
  ])('maps a point %s the page content to nothing', async (_where, x, y) => {
    const pane = await mount();
    lastViewer().pagesCount = 1;
    lastViewer().pageViews = [pageView(new DOMRect(100, 50, 318, 418), { border: 9 })];
    expect(apiOf(pane).pointToPage(x, y)).toBeNull();
  });

  /** A page view that counts how often the layout is read off its element. */
  function counted(rect: DOMRect, reads: { count: number }): PageViewFake {
    const view = pageView(rect);
    view.div.getBoundingClientRect = () => {
      reads.count += 1;
      return rect;
    };
    return view;
  }

  it('finds the page under a point in a long document without measuring every page', async () => {
    const pane = await mount();
    const reads = { count: 0 };
    lastViewer().pagesCount = 2000;
    // 100 pt tall pages, 20 px apart, one under the other.
    lastViewer().pageViews = Array.from({ length: 2000 }, (_, index) =>
      counted(new DOMRect(100, index * 120, 300, 100), reads),
    );
    const api = apiOf(pane);
    expect(api.pointToPage(250, 1500 * 120 + 50)).toEqual({ pageIndex: 1500, x: 300, y: 100 });
    expect(reads.count).toBeLessThanOrEqual(20);
    // The gap between two pages, above the first and below the last are no page.
    expect(api.pointToPage(250, 1500 * 120 + 110)).toBeNull();
    expect(api.pointToPage(250, -5)).toBeNull();
    expect(api.pointToPage(250, 1999 * 120 + 101)).toBeNull();
    expect(api.pointToPage(250, 50)).toEqual({ pageIndex: 0, x: 300, y: 100 });
    expect(api.pointToPage(250, 1999 * 120 + 50)).toEqual({ pageIndex: 1999, x: 300, y: 100 });
  });

  it('finds either page of a spread whose two pages differ in height', async () => {
    const pane = await mount();
    lastViewer().pagesCount = 7;
    // Rows of two pages side by side; in the second row the left page is tall and the right one
    // short and centred, so the pages' bottoms are not in page order inside that row.
    lastViewer().pageViews = [
      pageView(new DOMRect(100, 0, 300, 400)),
      pageView(new DOMRect(420, 0, 300, 400)),
      pageView(new DOMRect(100, 500, 300, 400)),
      pageView(new DOMRect(420, 600, 300, 100)),
      pageView(new DOMRect(100, 1000, 300, 400)),
      pageView(new DOMRect(420, 1000, 300, 400)),
      pageView(new DOMRect(100, 1500, 300, 400)),
    ];
    const api = apiOf(pane);
    expect(api.pointToPage(150, 800)?.pageIndex).toBe(2);
    expect(api.pointToPage(450, 650)?.pageIndex).toBe(3);
    expect(api.pointToPage(450, 800)).toBeNull();
    expect(api.pointToPage(450, 50)?.pageIndex).toBe(1);
    expect(api.pointToPage(150, 1200)?.pageIndex).toBe(4);
    expect(api.pointToPage(450, 1200)?.pageIndex).toBe(5);
    expect(api.pointToPage(150, 1600)?.pageIndex).toBe(6);
  });

  it('leaves the scroll container to its mark layers: no touch scrolling while one draws', async () => {
    const pane = await mount();
    // The class that turns `touch-action: none` on while a mounted layer carries `data-touch-draw`;
    // what it does to a finger is exercised in a real browser (e2e `ui-layers-annotations.spec.ts`).
    expect(pane.container.className).toContain('has-[[data-touch-draw]]:touch-none');
  });
});

describe('what the shell needs of the pages pdf.js draws', () => {
  /** A form field as pdf.js's annotation layer draws it. */
  function field(slot: HTMLElement, name: string, disabled = false): HTMLInputElement {
    const layer = slot.appendChild(document.createElement('div'));
    layer.className = 'annotationLayer';
    const input = document.createElement('input');
    input.name = name;
    input.disabled = disabled;
    layer.appendChild(document.createElement('section')).append(input);
    return input;
  }

  it('names the fields of a page as it is drawn, and takes input in them', async () => {
    const pane = await mount();
    const city = field(pane.slots[0], 'City');
    emit(lastBus(), 'annotationlayerrendered');
    expect(screen.getByRole('textbox', { name: 'City' })).toBe(city);
    expect(city.disabled).toBe(false);
  });

  it('takes no input in the fields of a locked document, drawn before or after the lock', async () => {
    const pane = await mount(makeDocument(), { formsLocked: true });
    const early = field(pane.slots[0], 'City');
    const fixed = field(pane.slots[0], 'Code', true);
    emit(lastBus(), 'annotationlayerrendered');
    expect(early.disabled).toBe(true);

    pane.rerender({ formsLocked: false });
    expect([early.disabled, fixed.disabled]).toEqual([false, true]);
    pane.rerender({ formsLocked: true });
    expect(early.disabled).toBe(true);
  });

  it('reports a form that was only drawn with nothing in the engine storage', async () => {
    const doc = makeDocument();
    const values = new Map<string, unknown>([
      ['free', { value: false }],
      ['note', { value: 'typed' }],
    ]);
    doc.storage.serializable = { map: values };
    Object.assign(doc.handle.raw, {
      getFieldObjects: async () =>
        new Map([['Plan', [{ id: 'free', type: 'radiobutton', value: 'Pro', exportValues: 'Free' }]]]),
    });
    const pane = await mount(doc);

    expect(await apiOf(pane).captureEngineValues()).toEqual({
      entries: [{ key: 'note', value: { value: 'typed' } }],
      dropped: 0,
    });
    values.set('free', { value: false });
    act(() => doc.storage.onSetModified?.());
    await vi.waitFor(() => expect(pane.onModifiedChange).toHaveBeenCalledOnce());
    expect([...values.keys()]).toEqual(['note']);
  });

  it('names the pages in the language of the interface, also after it changes', async () => {
    const pane = await mount(makeDocument(), { t: createTranslator('tr') });
    const page = document.createElement('div');
    page.setAttribute('data-l10n-id', 'pdfjs-page-landmark');
    page.setAttribute('data-l10n-args', '{"page":2}');
    pane.slots[0].append(page);
    await vi.waitFor(() => expect(page.getAttribute('aria-label')).toBe('2. sayfa'));
    pane.rerender({ t });
    expect(page.getAttribute('aria-label')).toBe('Page 2');
  });

  it('keeps the decoded images of the pages the viewer buffers, and of no other', async () => {
    const doc = makeDocument();
    await mount(doc);
    const viewer = lastViewer();
    viewer.pageViews = [pageView(new DOMRect()), pageView(new DOMRect())];
    viewer.kept.add(viewer.pageViews[1]);
    const [document, isKept] = stage.keepRenderedPages.mock.calls[0] as [unknown, (page: number) => boolean];
    expect(document).toBe(doc.handle.raw);
    expect([isKept(0), isKept(1), isKept(2)]).toEqual([false, true, false]);
  });

  it('gives the text elements of a page up once the viewer has dropped it', async () => {
    await mount();
    const viewer = lastViewer();
    const pages = [1, 2].map(() => ({
      div: document.createElement('div'),
      _textHighlighter: { setTextMapping: vi.fn() },
    }));
    const [first, second] = pages.map((page) => page._textHighlighter.setTextMapping);
    viewer.kept.add(pages[0]);
    emit(lastBus(), 'textlayerrendered', { source: pages[0] });
    expect(first).not.toHaveBeenCalled();

    viewer.kept.clear();
    viewer.kept.add(pages[1]);
    emit(lastBus(), 'textlayerrendered', { source: pages[1] });
    emit(lastBus(), 'textlayerrendered', { source: pages[1] });
    expect(first).toHaveBeenCalledExactlyOnceWith([], []);
    expect(second).not.toHaveBeenCalled();
  });
});

describe('the pages for the keyboard', () => {
  it('are one tab stop, not one for each page that is drawn', async () => {
    const { container } = await mount();
    expect(container.tabIndex).toBe(0);
    const div = document.createElement('div');
    div.innerHTML = '<div class="textLayer" tabindex="0"></div>';
    emit(lastBus(), 'textlayerrendered', {
      source: { div, _textHighlighter: { setTextMapping: vi.fn() } },
    });
    expect((div.firstElementChild as HTMLElement).tabIndex).toBe(-1);
  });

  it('have a way out before the first thing on a page', async () => {
    const onLeave = vi.fn();
    const pane = await mount(makeDocument(), { onLeave });
    const leave = screen.getByRole('button', { name: 'Skip to tools' });
    expect(pane.container.contains(leave)).toBe(true);
    expect(leave.compareDocumentPosition(pane.slots[0]) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(leave);
    expect(onLeave).toHaveBeenCalledOnce();
    pane.rerender({ onLeave: undefined });
    expect(screen.queryByRole('button', { name: 'Skip to tools' })).toBeNull();
  });
});

describe('the search', () => {
  const FIND = {
    caseSensitive: false,
    entireWord: false,
    highlightAll: true,
    matchDiacritics: true,
    phraseSearch: true,
  };
  const found = (bus: BusFake) =>
    bus.dispatched.filter((event) => event.name === 'find').map((event) => event.payload);

  it('starts, steps and stops from the api', async () => {
    const pane = await mount();
    const api = apiOf(pane);
    api.find('invoice');
    api.findAgain(false);
    api.findAgain(true);
    expect(found(lastBus())).toEqual([
      { ...FIND, type: '', query: 'invoice', findPrevious: false },
      { ...FIND, type: 'again', query: 'invoice', findPrevious: false },
      { ...FIND, type: 'again', query: 'invoice', findPrevious: true },
    ]);
    api.stopFind();
    expect(lastBus().dispatched.at(-1)).toEqual({ name: 'findbarclose', payload: { query: '' } });
  });

  it('walks from the first match of the page to the one it was asked for', async () => {
    const pane = await mount();
    apiOf(pane).find('invoice', 2);
    emit(lastBus(), 'updatefindcontrolstate', { state: 3 });
    expect(found(lastBus())).toHaveLength(1);
    emit(lastBus(), 'updatefindcontrolstate', { state: 0, matchesCount: { total: 5, current: 1 } });
    const { findController } = lastViewer().options as unknown as { findController: { _offset: unknown } };
    expect(findController._offset).toEqual({ matchIdx: 1 });
    expect(found(lastBus())[1]).toEqual({ ...FIND, type: 'again', query: 'invoice', findPrevious: false });
  });

  it('reports what the engine counts, and that a rewritten document has not been searched', async () => {
    const onFindReport = vi.fn();
    const pane = await mount(makeDocument(), { onFindReport });
    apiOf(pane).find('tax');
    emit(lastBus(), 'updatefindcontrolstate', { state: 3 });
    expect(onFindReport).toHaveBeenLastCalledWith({ status: 'searching', matches: 0, current: 0 });
    emit(lastBus(), 'updatefindcontrolstate', { state: 0, matchesCount: { total: 7, current: 2 } });
    emit(lastBus(), 'updatefindmatchescount', { matchesCount: { total: 9, current: 2 } });
    expect(onFindReport).toHaveBeenLastCalledWith({ status: 'found', matches: 9, current: 2 });
    emit(lastBus(), 'pagesinit');
    expect(onFindReport).toHaveBeenLastCalledWith({ status: 'idle', matches: 0, current: 0 });
  });
});

describe('the overlay host', () => {
  it('is sized to the pages of the slot on screen, and tells the shell when the layout changed', async () => {
    const pane = await mount();
    layOut(pane.container, { clientWidth: 800, clientHeight: 600 });
    layOut(pane.slots[0], { scrollWidth: 500, offsetTop: 0, offsetHeight: 1500 });
    const page = document.createElement('div');
    page.getBoundingClientRect = () => new DOMRect(0, 0, 300, 400);
    pane.slots[0].append(page);
    sizeChanged();
    expect([pane.host.style.width, pane.host.style.height]).toEqual(['800px', '1500px']);
    expect(pane.onLayoutChange).toHaveBeenCalledOnce();
    // The same layout again is not a change.
    sizeChanged();
    sizeChanged();
    expect(pane.onLayoutChange).toHaveBeenCalledOnce();
    layOut(pane.slots[0], { scrollWidth: 1100 });
    sizeChanged();
    expect(pane.host.style.width).toBe('1100px');
    expect(pane.onLayoutChange).toHaveBeenCalledTimes(2);
  });

  it('is as big as the container when the slot is empty', async () => {
    const pane = await mount();
    layOut(pane.container, { clientWidth: 800, clientHeight: 600 });
    layOut(pane.slots[0], { scrollWidth: 0, offsetTop: 0, offsetHeight: 0 });
    sizeChanged();
    expect([pane.host.style.width, pane.host.style.height]).toEqual(['800px', '600px']);
  });

  it('watches the container and both slots, and stops on unmount', async () => {
    const pane = await mount();
    const observer = FakeResizeObserver.instances[0] as FakeResizeObserver;
    expect(observer.observed).toEqual([pane.container, pane.slots[0], pane.slots[1]]);
    pane.unmount();
    expect(observer.disconnected).toBe(true);
  });

  describe('a preset zoom after the container is resized', () => {
    async function resized(preset: Parameters<ViewerApi['setZoom']>[0], pagesCount = 3) {
      const pane = await mount(makeDocument({ pageCount: pagesCount }));
      const viewer = lastViewer();
      apiOf(pane).setZoom(preset);
      viewer.scaleValues.length = 0;
      layOut(pane.container, { clientWidth: 640, clientHeight: 600 });
      sizeChanged();
      return viewer;
    }
    const apiOf = (pane: { readonly onReady: Mock }) => pane.onReady.mock.calls.at(-1)?.[0] as ViewerApi;

    it.each(['page-width', 'page-fit'] as const)(
      'applies %s again, because it is a promise about the container',
      async (preset) => {
        expect((await resized(preset)).scaleValues).toEqual([preset]);
      },
    );

    it('opens a document at fit width but never enlarged, also after the window grows', async () => {
      const pane = await mount(makeDocument({ pageCount: 3 }));
      const viewer = lastViewer();
      const viewport = { viewBox: [0, 0, 612, 792], rotation: 0, userUnit: 1 };
      viewer.pageViews[0] = { div: document.createElement('div'), viewport } as never;
      // 612 pt are 816 px, and pdf.js leaves 40 beside them.
      layOut(pane.container, { clientWidth: 855, clientHeight: 600 });
      emit(lastBus(), 'pagesinit');
      expect(viewer.scaleValues).toEqual(['page-width']);
      layOut(pane.container, { clientWidth: 856, clientHeight: 600 });
      sizeChanged();
      expect(viewer.scaleValues).toEqual(['page-width', '1']);
      layOut(pane.container, { clientWidth: 1640, clientHeight: 600 });
      sizeChanged();
      // One scale each time: a page that passes through another scale is drawn again.
      expect(viewer.scaleValues).toEqual(['page-width', '1', '1']);
      // Chosen by the user, fit width fills the window.
      apiOf(pane).setZoom('page-width');
      expect(viewer.scaleValues.slice(3)).toEqual(['page-width']);
    });

    it('fits both pages of a row when the opening zoom meets another page layout', async () => {
      const pane = await mount(makeDocument({ pageCount: 3 }));
      const viewer = lastViewer();
      const viewport = { viewBox: [0, 0, 612, 792], rotation: 0, userUnit: 1 };
      viewer.pageViews[0] = { div: document.createElement('div'), viewport } as never;
      // Two pages of 816 px and the 40 beside them take 1672.
      layOut(pane.container, { clientWidth: 1671, clientHeight: 600 });
      emit(lastBus(), 'pagesinit');
      expect(viewer.scaleValues).toEqual(['1']);
      apiOf(pane).setSpreadMode('book-even');
      expect(viewer.scaleValues).toEqual(['1', 'page-width']);
      layOut(pane.container, { clientWidth: 1672, clientHeight: 600 });
      sizeChanged();
      expect(viewer.scaleValues.at(-1)).toBe('1');
      layOut(pane.container, { clientWidth: 1200, clientHeight: 600 });
      sizeChanged();
      expect(viewer.scaleValues.at(-1)).toBe('page-width');
      // One page alone has room again, and is not enlarged.
      apiOf(pane).setSpreadMode('single');
      expect(viewer.scaleValues.at(-1)).toBe('1');
      // A zoom the user chose stays.
      apiOf(pane).setZoom(1.5);
      const chosen = viewer.scaleValues.length;
      apiOf(pane).setSpreadMode('book-even');
      expect(viewer.scaleValues).toHaveLength(chosen);
    });

    it('leaves a numeric zoom alone', async () => {
      expect((await resized(1.5)).scaleValues).toEqual([]);
    });

    it('fits the page again when only the height changes, and leaves fit width alone', async () => {
      const pane = await mount(makeDocument({ pageCount: 3 }));
      const viewer = lastViewer();
      for (const [index, preset] of (['page-fit', 'page-width'] as const).entries()) {
        layOut(pane.container, { clientWidth: 640, clientHeight: 600 });
        sizeChanged();
        apiOf(pane).setZoom(preset);
        viewer.scaleValues.length = 0;
        layOut(pane.container, { clientWidth: 640, clientHeight: 500 - index });
        sizeChanged();
        expect(viewer.scaleValues).toEqual(preset === 'page-fit' ? ['page-fit'] : []);
      }
    });

    it('never draws a fitted page below 10 %, and fits it again once there is room', async () => {
      const pane = await mount(makeDocument({ pageCount: 3 }));
      const viewer = lastViewer();
      viewer.scaleValues.length = 0;
      viewer.currentScale = 0.04;
      apiOf(pane).setZoom('page-width');
      expect(viewer.scaleValues).toEqual(['page-width', '0.1']);
      viewer.currentScale = 0.8;
      layOut(pane.container, { clientWidth: 640, clientHeight: 600 });
      sizeChanged();
      expect(viewer.scaleValues).toEqual(['page-width', '0.1', 'page-width']);
    });

    it('keeps the space above the first page, which a new scale would scroll a part of away', async () => {
      const pane = await mount(makeDocument({ pageCount: 3 }));
      const viewer = lastViewer();
      apiOf(pane).setZoom('page-width');
      // pdf.js scrolls while it sets the scale.
      Object.defineProperty(viewer, 'currentScaleValue', {
        configurable: true,
        get: () => 'page-width',
        set: () => {
          pane.container.scrollTop += 3;
        },
      });
      layOut(pane.container, { clientWidth: 640, clientHeight: 600 });
      sizeChanged();
      expect(pane.container.scrollTop).toBe(0);
      pane.container.scrollTop = 200;
      layOut(pane.container, { clientWidth: 840, clientHeight: 600 });
      sizeChanged();
      expect(pane.container.scrollTop).toBe(203);
    });

    it('leaves a document without pages alone', async () => {
      expect((await resized('page-width', 0)).scaleValues).toEqual([]);
    });

    it('has nothing to re-apply before the viewer exists', async () => {
      const pane = mountNow(makeDocument());
      layOut(pane.container, { clientWidth: 640, clientHeight: 600 });
      sizeChanged();
      await settle(() => expect(pane.onReady).toHaveBeenCalledOnce());
      expect(lastViewer().scaleValues).toEqual([]);
    });
  });
});

/**
 * Renders after the pane in the same tree: when the tree is removed, its layout cleanup runs once
 * React has detached the pane's refs but before the pane's own effect cleanup has removed its
 * window listeners — the moment a mouse move can land with no container.
 */
function MouseMovesOnLeave() {
  useLayoutEffect(
    () => () => {
      window.dispatchEvent(new MouseEvent('mousemove', { clientX: 60, clientY: 130 }));
    },
    [],
  );
  return null;
}

describe('the hand tool', () => {
  const container = () =>
    (document.querySelector('[data-viewer-overlay]') as HTMLElement).parentElement as HTMLElement;

  it('does nothing without the tool', async () => {
    await mount();
    const scroll = container();
    await userEvent.setup().pointer([
      { keys: '[MouseLeft>]', target: scroll, coords: { clientX: 100, clientY: 100 } },
      { target: scroll, coords: { clientX: 50, clientY: 50 } },
    ]);
    expect(scroll.className).not.toContain('cursor-grab');
    expect(scroll.scrollLeft).toBe(0);
  });

  it('drags the page: the document follows the pointer until the button is released', async () => {
    await mount(makeDocument(), { handTool: true });
    const scroll = container();
    expect(scroll.className).toContain('cursor-grab');
    scroll.scrollLeft = 200;
    scroll.scrollTop = 300;
    const user = userEvent.setup();
    await user.pointer([
      { keys: '[MouseLeft>]', target: scroll, coords: { clientX: 100, clientY: 100 } },
      { target: scroll, coords: { clientX: 60, clientY: 130 } },
    ]);
    expect(scroll.className).toContain('cursor-grabbing');
    expect([scroll.scrollLeft, scroll.scrollTop]).toEqual([240, 270]);
    await user.pointer({ keys: '[/MouseLeft]', target: scroll, coords: { clientX: 60, clientY: 130 } });
    expect(scroll.className).toContain('cursor-grab ');
    await user.pointer({ target: scroll, coords: { clientX: 0, clientY: 0 } });
    expect([scroll.scrollLeft, scroll.scrollTop]).toEqual([240, 270]);
  });

  it('lets a mouse move that lands once the pane is detached pass, and the page where it was', async () => {
    const errors: unknown[] = [];
    const record = (event: ErrorEvent) => errors.push(event.error ?? event.message);
    window.addEventListener('error', record);
    const cb = callbacks();
    const view = render(
      <>
        <PdfViewerPane {...paneProps(makeDocument().handle, cb, { handTool: true })} />
        <MouseMovesOnLeave />
      </>,
    );
    await settle(() => expect(cb.onReady).toHaveBeenCalledOnce());
    const scroll = container();
    scroll.scrollLeft = 200;
    scroll.scrollTop = 300;
    fireEvent.mouseDown(scroll, { button: 0, clientX: 100, clientY: 100 });
    expect(scroll.className).toContain('cursor-grabbing');
    // React detaches the pane's refs before it removes the window listener, and the move lands between.
    view.unmount();
    window.removeEventListener('error', record);
    expect(errors).toEqual([]);
    expect([scroll.scrollLeft, scroll.scrollTop]).toEqual([200, 300]);
  });

  it('ignores the other buttons', async () => {
    await mount(makeDocument(), { handTool: true });
    const scroll = container();
    await userEvent
      .setup()
      .pointer({ keys: '[MouseRight>]', target: scroll, coords: { clientX: 1, clientY: 1 } });
    expect(scroll.className).not.toContain('cursor-grabbing');
  });
});

describe('the markers pdf.js shows', () => {
  it('keeps the app’s identity marker out of what pdf.js draws into the pane', async () => {
    const pane = await mount();
    const popup = document.createElement('p');
    popup.textContent = 'pdf-editor-ann:abc123 the words';
    pane.container.append(popup);
    await act(async () => {});
    expect(popup.textContent).toBe('the words');
  });
});
