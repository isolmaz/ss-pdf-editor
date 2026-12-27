// @vitest-environment happy-dom
/**
 * The document canvas: the viewer, every mark layer drawn over its pages and the dock edge
 * handles. The viewer pane and each layer are pdf-ui's or their feature's own (and tested there);
 * here they are stand-ins that expose the props the shell wires, so each handler can be driven
 * and its call into the feature action or store asserted.
 */

import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AnnotationMark, ExistingAnnotation } from 'pdf-core';
import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { SessionStore } from 'pdf-model';
import { createTranslator } from 'pdf-shared';
import { markTargetKey } from 'pdf-ui/tools';
import type { OpenTextBox, OpenTextKeeper } from 'pdf-ui/ui';
import type { ViewerApi } from 'pdf-ui/viewer';
import { Profiler, type ReactNode } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { pendingOverlays } from '../../operations';
import { defaultToolStyles } from '../annotations/annotation-style';
import { annotationsStore, initialAnnotationsState } from '../annotations/annotations-store';
import { keepOpenText, openTextOf } from '../annotations/open-text-boxes';
import { coreStore, initialCoreState } from '../core/core-store';
import { adoptHandle } from '../core/handles';
import { writeOverlay } from '../core/overlays';
import { existingInventoryRead, formsStore, initialFormsState } from '../forms/forms-store';
import { initialMarksState, marksStore } from '../marks/marks-store';
import { hideStartScreen, initialOpenState, lockTab, openStore } from '../open/open-store';
import { initialSaveState, saveStore, viewerChanged } from '../save/save-store';
import { initialSelectionState, selectionStore, selectMarks } from '../selection/selection-store';
import { closeRightPanel, initialShellState, openRightPanel, shellStore } from './shell-store';
import { ViewerArea } from './ViewerArea';

vi.mock('pdf-ui/viewer', async () => {
  const { createElement } = await import('react');
  return {
    PdfViewerPane: (props: {
      document: { id: string };
      documentKey: string | undefined;
      handTool: boolean;
      formsLocked: boolean;
      onReady: (api: unknown) => void;
      onDocumentReleased: (handle: unknown) => void;
      onCurrentPageChange: (page: number) => void;
      onScaleChange: (scale: number) => void;
      onModifiedChange: () => void;
      onLayoutChange: () => void;
      overlay: ReactNode;
    }) =>
      createElement(
        'main',
        {
          'aria-label': 'viewer pane',
          'data-document': props.document.id,
          'data-key': String(props.documentKey),
          'data-hand': String(props.handTool),
          'data-forms-locked': String(props.formsLocked),
        },
        createElement('button', { type: 'button', onClick: () => props.onReady({ ready: true }) }, 'ready'),
        createElement('button', { type: 'button', onClick: () => props.onReady(null) }, 'unready'),
        createElement(
          'button',
          { type: 'button', onClick: () => props.onDocumentReleased(props.document) },
          'released',
        ),
        createElement('button', { type: 'button', onClick: () => props.onCurrentPageChange(3) }, 'page 3'),
        createElement('button', { type: 'button', onClick: () => props.onScaleChange(1.5) }, 'scale 1.5'),
        createElement('button', { type: 'button', onClick: props.onModifiedChange }, 'modified'),
        createElement('button', { type: 'button', onClick: props.onLayoutChange }, 'layout'),
        props.overlay,
      ),
  };
});
vi.mock('pdf-ui/tools', async (original) => {
  const { createElement } = await import('react');
  return {
    ...(await original<typeof import('pdf-ui/tools')>()),
    MarkInteractionLayer: (props: {
      layout: number;
      mode: string | null;
      targets: readonly unknown[];
      selectedKeys: readonly string[];
      disabled: boolean;
      resizeLabel: string;
      followsLinks: boolean;
      onLinkOffer: (key: string) => void;
      onSelectionChange: (keys: readonly string[]) => void;
      onMove: (keys: readonly string[], dx: number, dy: number) => void;
      onResize: (key: string, rect: readonly [number, number, number, number]) => void;
    }) =>
      createElement(
        'section',
        {
          'aria-label': 'mark interaction',
          'data-layout': String(props.layout),
          'data-mode': String(props.mode),
          'data-targets': String(props.targets.length),
          'data-selected': props.selectedKeys.join(','),
          'data-disabled': String(props.disabled),
          'data-resize-label': props.resizeLabel,
          'data-follows-links': String(props.followsLinks),
        },
        createElement(
          'button',
          { type: 'button', onClick: () => props.onSelectionChange(['existing:0:7R']) },
          'click link',
        ),
        createElement(
          'button',
          { type: 'button', onClick: () => props.onLinkOffer('existing:0:7R') },
          'enter on link',
        ),
        createElement(
          'button',
          { type: 'button', onClick: () => props.onSelectionChange(['x', 'y']) },
          'select marks',
        ),
        createElement('button', { type: 'button', onClick: () => props.onMove(['x'], 3, 4) }, 'move marks'),
        createElement(
          'button',
          { type: 'button', onClick: () => props.onResize('k', [1, 2, 3, 4]) },
          'resize mark',
        ),
      ),
  };
});
vi.mock('pdf-ui/ui', async (original) => {
  const { createElement } = await import('react');
  return {
    ...(await original<typeof import('pdf-ui/ui')>()),
    AnnotationLayer: (props: {
      layout: number;
      tool: string | null;
      suspended: boolean;
      marks: readonly unknown[];
      color: string;
      opacity: number;
      thickness: number;
      author: string;
      shape: string;
      textColor: string;
      fontSize: number;
      onCreate: (mark: unknown) => void;
      onStart: () => void;
      isTaken: (clientX: number, clientY: number) => boolean;
      onPick: (clientX: number, clientY: number) => boolean;
      onRegion: (region: unknown) => void;
      openTextKeeper: OpenTextKeeper;
    }) =>
      createElement(
        'section',
        {
          'aria-label': 'annotation layer',
          'data-layout': String(props.layout),
          'data-tool': String(props.tool),
          'data-suspended': String(props.suspended),
          'data-marks': String(props.marks.length),
          'data-color': props.color,
          'data-opacity': String(props.opacity),
          'data-thickness': String(props.thickness),
          'data-author': props.author,
          'data-shape': props.shape,
          'data-text-color': props.textColor,
          'data-font-size': String(props.fontSize),
        },
        createElement(
          'button',
          { type: 'button', onClick: () => props.onCreate(markOf('highlight', 'h1')) },
          'create highlight',
        ),
        createElement(
          'button',
          { type: 'button', onClick: () => props.onCreate(markOf('note', 'n1')) },
          'create note',
        ),
        ...(['underline', 'ink', 'shapes', 'freetext'] as const).map((kind) =>
          createElement(
            'button',
            { key: kind, type: 'button', onClick: () => props.onCreate(markOf(kind, kind)) },
            `create ${kind}`,
          ),
        ),
        createElement('button', { type: 'button', onClick: props.onStart }, 'start another'),
        createElement(
          'button',
          { type: 'button', onClick: () => picked(props.onPick(20, 20)) },
          'click a mark',
        ),
        createElement(
          'button',
          { type: 'button', onClick: () => taken(props.isTaken(20, 20)) },
          'press a mark',
        ),
        createElement(
          'button',
          {
            type: 'button',
            onClick: () => props.openTextKeeper.keep(box(props.openTextKeeper.read()?.text)),
          },
          'type on',
        ),
        createElement('button', { type: 'button', onClick: () => props.onRegion(region) }, 'region'),
      ),
  };
});
vi.mock('pdf-ui/panels', async () => {
  const { createElement } = await import('react');
  return {
    ReadingOrderLayer: (props: { layout: number }) =>
      createElement('section', { 'aria-label': 'reading order', 'data-layout': String(props.layout) }),
  };
});
vi.mock('../marks/RedactionSurfaces', async () => {
  const { createElement } = await import('react');
  return {
    RedactionMarkLayer: (props: { enabled: boolean }) =>
      createElement('section', { 'aria-label': 'redaction layer', 'data-enabled': String(props.enabled) }),
  };
});
vi.mock('../measure/MeasureOverlay', async () => {
  const { createElement } = await import('react');
  return {
    MeasureOverlay: (props: {
      layout: number;
      marks: readonly unknown[];
      canEdit: boolean;
      color: string;
      opacity: number;
      thickness: number;
      author: string;
    }) =>
      createElement('section', {
        'aria-label': 'measure overlay',
        'data-layout': String(props.layout),
        'data-marks': String(props.marks.length),
        'data-can-edit': String(props.canEdit),
        'data-color': props.color,
        'data-opacity': String(props.opacity),
        'data-thickness': String(props.thickness),
        'data-author': props.author,
      }),
  };
});
vi.mock('../stamps/StampSurface', async () => {
  const { createElement } = await import('react');
  return {
    StampPlacementHost: (props: { canEdit: boolean; onPlace: (placement: unknown) => void }) =>
      createElement(
        'section',
        { 'aria-label': 'stamp placement', 'data-can-edit': String(props.canEdit) },
        createElement('button', { type: 'button', onClick: () => props.onPlace(placement) }, 'place stamp'),
      ),
  };
});
vi.mock('../forms/FormsSurface', async () => {
  const { createElement } = await import('react');
  return {
    FieldCandidateHost: (props: { tab: { id: string }; layout: number; canEdit: boolean }) =>
      createElement('section', {
        'aria-label': 'field candidates',
        'data-layout': String(props.layout),
        'data-tab': props.tab.id,
        'data-can-edit': String(props.canEdit),
      }),
  };
});
vi.mock('../selection/TextToolSurface', async () => {
  const { createElement } = await import('react');
  return {
    TextToolSurface: (props: { layout: number; currentPage: number }) =>
      createElement('section', {
        'aria-label': 'text tool',
        'data-page': String(props.currentPage),
        'data-layout': String(props.layout),
      }),
  };
});

const region = { pageIndex: 2, rect: [1, 2, 3, 4] };
const placement = { pageIndex: 1, x: 10, y: 20 };

function markOf(kind: string, id: string): AnnotationMark {
  return {
    id,
    kind,
    pageIndex: 1,
    quads: [[0, 0, 1, 1]],
    color: '#ffd400',
    opacity: 0.4,
    contents: '',
    author: '',
    createdAt: '2026-01-01T00:00:00.000Z',
  } as AnnotationMark;
}

// The reading-order layer is lazy: resolve the (mocked) panel module up front so the
// first open does not wait on a cold import. A static import would defeat the point.
beforeAll(async () => {
  await import('pdf-ui/panels');
}, 120_000);

const t = createTranslator('en');
const handle = { id: 'handle-1' } as unknown as PdfDocumentHandle;
const viewer = { document: handle } as unknown as ViewerApi;
/** What the shell answered to a click of the drawing tool. */
const picked = vi.fn();
/** What the shell answered to a press of the drawing tool: whether a selected mark owns it. */
const taken = vi.fn();
/** A text box whose words go on from `before`. */
function box(before = ''): OpenTextBox {
  return { text: `${before}→`, pageIndex: 0, x: 1, y: 1, width: 220, refused: null };
}

let session: SessionStore;
let actions: {
  openDialog: Mock;
  transformTargets: Mock;
  onReady: Mock;
  onDocumentReleased: Mock;
  onModifiedChange: Mock;
  onPlaceStamp: Mock;
  onResizeMark: Mock;
  onLinkRegion: Mock;
};

function openTab(pageCount = 2) {
  const tab = session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'a', pageCount });
  adoptHandle(tab.id, handle);
  hideStartScreen();
  return tab;
}

function mount(tier: 'desktop' | 'mobile' = 'desktop') {
  return render(<ViewerArea session={session} tier={tier} t={t} actions={actions} />);
}

function attribute(label: string, name: string): string | null {
  return screen.getByLabelText(label).getAttribute(name);
}

afterEach(cleanup);

beforeEach(() => {
  vi.clearAllMocks();
  coreStore.set(initialCoreState());
  shellStore.set(initialShellState());
  saveStore.set(initialSaveState());
  openStore.set(initialOpenState());
  formsStore.set(initialFormsState());
  annotationsStore.set(initialAnnotationsState());
  selectionStore.set(initialSelectionState());
  marksStore.set(initialMarksState());
  session = new SessionStore();
  actions = {
    openDialog: vi.fn(),
    transformTargets: vi.fn(async () => undefined),
    onReady: vi.fn(),
    onDocumentReleased: vi.fn(),
    onModifiedChange: vi.fn(),
    onPlaceStamp: vi.fn(),
    onResizeMark: vi.fn(),
    onLinkRegion: vi.fn(),
  };
});

describe('ViewerArea', () => {
  it('shows nothing until the engine has opened the document', () => {
    mount();
    expect(screen.queryByLabelText('viewer pane')).toBeNull();
  });

  it('feeds the viewer the document, and arms its hand tool with the hand tool', () => {
    const tab = openTab();
    coreStore.set({ canvasTool: 'hand' });
    mount();
    expect(attribute('viewer pane', 'data-document')).toBe('handle-1');
    expect(attribute('viewer pane', 'data-key')).toBe(tab.id);
    expect(attribute('viewer pane', 'data-hand')).toBe('true');
    act(() => coreStore.set({ canvasTool: 'select' }));
    expect(attribute('viewer pane', 'data-hand')).toBe('false');
  });

  it('lets a click follow a link with the hand tool only', () => {
    openTab();
    saveStore.set({ viewer });
    mount();
    for (const tool of ['hand', 'select', 'ink'] as const) {
      act(() => coreStore.set({ canvasTool: tool }));
      expect(attribute('mark interaction', 'data-follows-links')).toBe(String(tool === 'hand'));
    }
  });

  it.each(['click link', 'enter on link'])(
    'shows the selected link beside the page on "%s"',
    async (name) => {
      const tab = openTab();
      saveStore.set({ viewer });
      existingInventoryRead({
        tabId: tab.id,
        bytesKey: 'source',
        annotations: [
          { id: '7R', pageIndex: 0, subtype: 'Link', kind: null } as unknown as ExistingAnnotation,
        ],
      });
      openRightPanel('panel.comments');
      mount();
      await userEvent.click(screen.getByRole('button', { name }));
      expect(selectionStore.get().selectedKeys).toEqual(['existing:0:7R']);
      expect(selectionStore.get().linkToFocus).toBe(name === 'enter on link' ? 'existing:0:7R' : null);
      expect(shellStore.get().rightPanel.command).toBe('edit.delete-mark');
    },
  );

  it('leaves the open panel alone when other marks are selected', async () => {
    openTab();
    saveStore.set({ viewer });
    openRightPanel('panel.comments');
    mount();
    await userEvent.click(screen.getByRole('button', { name: 'select marks' }));
    expect(shellStore.get().rightPanel.command).toBe('panel.comments');
  });

  it('reports what the viewer does to the save store and the shell handlers', async () => {
    const user = userEvent.setup();
    openTab();
    mount();
    await user.click(screen.getByRole('button', { name: 'ready' }));
    expect(actions.onReady).toHaveBeenCalledWith({ ready: true });
    await user.click(screen.getByRole('button', { name: 'unready' }));
    expect(actions.onReady).toHaveBeenLastCalledWith(null);
    await user.click(screen.getByRole('button', { name: 'released' }));
    expect(actions.onDocumentReleased).toHaveBeenCalledWith(handle);
    await user.click(screen.getByRole('button', { name: 'modified' }));
    expect(actions.onModifiedChange).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'page 3' }));
    expect(saveStore.get().currentPage).toBe(3);
    await user.click(screen.getByRole('button', { name: 'scale 1.5' }));
    expect(saveStore.get().zoom).toBe(1.5);
    const revision = saveStore.get().layoutRevision;
    await user.click(screen.getByRole('button', { name: 'layout' }));
    expect(saveStore.get().layoutRevision).toBe(revision + 1);
  });

  it('redraws for a layout change only once the viewer has handed back its API', async () => {
    const user = userEvent.setup();
    openTab();
    let commits = 0;
    render(
      <Profiler
        id="viewer-area"
        onRender={() => {
          commits += 1;
        }}
      >
        <ViewerArea session={session} tier="desktop" t={t} actions={actions} />
      </Profiler>,
    );
    const mounted = commits;
    await user.click(screen.getByRole('button', { name: 'layout' }));
    expect(commits).toBe(mounted);
    act(() => viewerChanged(viewer));
    const shown = commits;
    await user.click(screen.getByRole('button', { name: 'layout' }));
    expect(commits).toBe(shown + 1);
  });

  it('draws no mark layer until the viewer has handed back its API', () => {
    openTab();
    mount();
    expect(screen.getByLabelText('viewer pane')).toBeTruthy();
    expect(screen.queryByLabelText('annotation layer')).toBeNull();
    expect(screen.queryByLabelText('mark interaction')).toBeNull();
    act(() => viewerChanged(viewer));
    expect(screen.getByLabelText('annotation layer')).toBeTruthy();
    expect(screen.getByLabelText('mark interaction')).toBeTruthy();
    act(() => viewerChanged(null));
    expect(screen.queryByLabelText('annotation layer')).toBeNull();
  });

  it('marks areas to redact only on a document that can be marked', () => {
    const tab = openTab();
    viewerChanged(viewer);
    mount();
    expect(attribute('redaction layer', 'data-enabled')).toBe('true');
    act(() => lockTab(tab.id, 'secret'));
    expect(attribute('redaction layer', 'data-enabled')).toBe('false');
  });

  it('takes no input in the form fields of a document that cannot be saved, protected or viewing-only', () => {
    const tab = openTab();
    const first = mount();
    expect(attribute('viewer pane', 'data-forms-locked')).toBe('false');
    act(() => lockTab(tab.id, 'secret'));
    expect(attribute('viewer pane', 'data-forms-locked')).toBe('true');
    first.unmount();

    openTab(301);
    mount('mobile');
    expect(attribute('viewer pane', 'data-forms-locked')).toBe('true');
  });

  it('refuses redaction marks on a viewing-only document', () => {
    openTab(301);
    viewerChanged(viewer);
    mount('mobile');
    expect(attribute('redaction layer', 'data-enabled')).toBe('false');
    expect(attribute('annotation layer', 'data-suspended')).toBe('true');
    expect(attribute('measure overlay', 'data-can-edit')).toBe('false');
  });

  it('draws each layer with its own style: the ruler with the measure style, the armed tool with its own', () => {
    openTab();
    viewerChanged(viewer);
    annotationsStore.set({
      styles: {
        ...defaultToolStyles(),
        measure: { color: '#abcdef', opacity: 0.5, thickness: 3, fontSize: 12 },
        shapes: { color: '#123456', opacity: 0.8, thickness: 6, fontSize: 14 },
      },
      author: 'Zed',
    });
    coreStore.set({ canvasTool: 'shapes', shape: 'circle' });
    writeOverlay(session, 'measures', [{ id: 'm1' } as never], 'panel.comments');
    mount();
    expect(attribute('measure overlay', 'data-marks')).toBe('1');
    expect(attribute('measure overlay', 'data-can-edit')).toBe('true');
    expect(attribute('measure overlay', 'data-color')).toBe('#abcdef');
    expect(attribute('measure overlay', 'data-opacity')).toBe('0.5');
    expect(attribute('measure overlay', 'data-thickness')).toBe('3');
    expect(attribute('annotation layer', 'data-color')).toBe('#123456');
    expect(attribute('annotation layer', 'data-opacity')).toBe('0.8');
    expect(attribute('annotation layer', 'data-thickness')).toBe('6');
    for (const layer of ['measure overlay', 'annotation layer']) {
      expect(attribute(layer, 'data-author'), layer).toBe('Zed');
    }
    expect(attribute('annotation layer', 'data-shape')).toBe('circle');
    expect(attribute('annotation layer', 'data-text-color')).toBe('#123456');
    expect(attribute('annotation layer', 'data-font-size')).toBe('14');
  });

  it.each([
    ['highlight', 'highlight'],
    ['underline', 'underline'],
    ['strikeout', 'strikeout'],
    ['squiggly', 'squiggly'],
    ['ink', 'ink'],
    ['shapes', 'shapes'],
    ['note', 'note'],
    ['link', 'link'],
    ['freetext', 'freetext'],
    ['select', 'null'],
    ['hand', 'null'],
    ['redact', 'null'],
  ] as const)('arms the annotation layer for the %s tool as %s', (tool, armed) => {
    openTab();
    viewerChanged(viewer);
    coreStore.set({ canvasTool: tool });
    mount();
    expect(attribute('annotation layer', 'data-tool')).toBe(armed);
  });

  it('suspends the annotation tool while an operation holds the document, and keeps it armed', () => {
    openTab();
    viewerChanged(viewer);
    coreStore.set({ canvasTool: 'highlight' });
    mount();
    expect(attribute('annotation layer', 'data-suspended')).toBe('false');
    act(() => coreStore.set({ busy: true }));
    expect(attribute('annotation layer', 'data-suspended')).toBe('true');
    expect(attribute('annotation layer', 'data-tool')).toBe('highlight');
    expect(screen.getByLabelText('annotation layer')).toBeTruthy();
  });

  it('adds a created mark to the document as a pending change and marks the tab dirty', async () => {
    const user = userEvent.setup();
    const tab = openTab();
    viewerChanged(viewer);
    coreStore.set({ canvasTool: 'highlight' });
    mount();
    await user.click(screen.getByRole('button', { name: 'create highlight' }));
    const current = session.getSnapshot().tabs.find((item) => item.id === tab.id);
    expect(current?.dirty).toBe(true);
    expect(pendingOverlays(current ?? null).annotations.map((mark) => mark.id)).toEqual(['h1']);
    expect(attribute('annotation layer', 'data-marks')).toBe('1');
    expect(coreStore.get().canvasTool).toBe('highlight');
    expect(shellStore.get().rightPanel.command).toBeNull();
    expect(selectionStore.get().selectedKeys).toEqual([]);
  });

  it('opens a created note for editing: selected, in the comments panel, with the pointer back on select', async () => {
    const user = userEvent.setup();
    openTab();
    viewerChanged(viewer);
    coreStore.set({ canvasTool: 'note' });
    mount();
    await user.click(screen.getByRole('button', { name: 'create note' }));
    expect(selectionStore.get().selectedKeys).toEqual([markTargetKey('annotation', 'n1', 1)]);
    expect(coreStore.get().canvasTool).toBe('select');
    expect(shellStore.get().rightPanel.command).toBe('panel.comments');
  });

  it.each([
    ['underline', [], 'null'],
    ['ink', [], 'null'],
    ['shapes', [markTargetKey('annotation', 'shapes', 1)], 'adjust'],
    ['freetext', [markTargetKey('annotation', 'freetext', 1)], 'adjust'],
  ] as const)('keeps the %s tool after a mark, with %j selected', async (kind, selected, mode) => {
    const user = userEvent.setup();
    openTab();
    viewerChanged(viewer);
    coreStore.set({ canvasTool: kind });
    mount();
    await user.click(screen.getByRole('button', { name: `create ${kind}` }));
    expect(coreStore.get().canvasTool).toBe(kind);
    expect(selectionStore.get().selectedKeys).toEqual(selected);
    expect(attribute('mark interaction', 'data-mode')).toBe(mode);
    // The next one lets go of it.
    await user.click(screen.getByRole('button', { name: 'start another' }));
    expect(selectionStore.get().selectedKeys).toEqual([]);
  });

  it('puts the link tool away and holds its region for the dialog that asks where it should point', async () => {
    const user = userEvent.setup();
    openTab();
    viewerChanged(viewer);
    coreStore.set({ canvasTool: 'link' });
    mount();
    await user.click(screen.getByRole('button', { name: 'region' }));
    expect(coreStore.get().canvasTool).toBe('select');
    expect(actions.onLinkRegion).toHaveBeenCalledWith(region);
    expect(actions.openDialog).toHaveBeenCalledWith('link-add');
    expect(actions.onLinkRegion.mock.invocationCallOrder[0]).toBeLessThan(
      actions.openDialog.mock.invocationCallOrder[0] ?? 0,
    );
  });

  it('runs the common mark layer in select mode with the published targets and the selection', () => {
    openTab();
    viewerChanged(viewer);
    marksStore.set({ targets: [{ key: 'a' }, { key: 'b' }] as never });
    selectionStore.set({ selectedKeys: ['a'] });
    mount();
    expect(attribute('mark interaction', 'data-mode')).toBe('select');
    expect(attribute('mark interaction', 'data-targets')).toBe('2');
    expect(attribute('mark interaction', 'data-selected')).toBe('a');
    expect(attribute('mark interaction', 'data-resize-label')).toBe(t('stamp.resize'));
    act(() => coreStore.set({ canvasTool: 'ink' }));
    expect(attribute('mark interaction', 'data-mode')).toBe('null');
  });

  it('lets the common mark layer act only on an editable document whose saved marks are read', () => {
    const tab = openTab();
    viewerChanged(viewer);
    mount();
    expect(attribute('mark interaction', 'data-disabled')).toBe('true');
    act(() => existingInventoryRead({ tabId: tab.id, bytesKey: 'source', annotations: [] }));
    expect(attribute('mark interaction', 'data-disabled')).toBe('false');
    act(() => coreStore.set({ busy: true }));
    expect(attribute('mark interaction', 'data-disabled')).toBe('true');
  });

  it('writes the common layer’s selection, move and resize to the store and the shell handlers', async () => {
    const user = userEvent.setup();
    openTab();
    viewerChanged(viewer);
    mount();
    await user.click(screen.getByRole('button', { name: 'select marks' }));
    expect(selectionStore.get().selectedKeys).toEqual(['x', 'y']);
    await user.click(screen.getByRole('button', { name: 'move marks' }));
    expect(actions.transformTargets).toHaveBeenCalledWith(['x'], { dx: 3, dy: 4, rotation: 0 });
    await user.click(screen.getByRole('button', { name: 'resize mark' }));
    expect(actions.onResizeMark).toHaveBeenCalledWith('k', [1, 2, 3, 4]);
  });

  it('hands stamp placement, field candidates and the text tool what they need', async () => {
    const user = userEvent.setup();
    const tab = openTab();
    viewerChanged(viewer);
    saveStore.set({ currentPage: 4 });
    mount();
    expect(attribute('stamp placement', 'data-can-edit')).toBe('true');
    await user.click(screen.getByRole('button', { name: 'place stamp' }));
    expect(actions.onPlaceStamp).toHaveBeenCalledWith(placement);
    expect(attribute('field candidates', 'data-tab')).toBe(tab.id);
    expect(attribute('field candidates', 'data-can-edit')).toBe('true');
    expect(attribute('text tool', 'data-page')).toBe('4');
  });

  /** The drawn marks `kinds`, one over the other under the pointer, and a redaction area over them. */
  async function stacked(tool: 'shapes' | 'freetext' | 'link', kinds: readonly ('shapes' | 'freetext')[]) {
    openTab();
    viewerChanged({
      ...viewer,
      pointToPage: (x: number, y: number) => ({ pageIndex: 1, x, y }),
      pageGeometry: () => null,
      pageRect: () => null,
    } as unknown as ViewerApi);
    coreStore.set({ canvasTool: tool });
    mount();
    for (const kind of kinds) await userEvent.click(screen.getByRole('button', { name: `create ${kind}` }));
    const box = { pageIndex: 1, boxes: [[10, 10, 40, 40]], label: '' };
    act(() => {
      marksStore.set({
        targets: [
          ...kinds.map((kind) => ({
            ...box,
            key: markTargetKey('annotation', kind, 1),
            family: 'annotation',
            id: kind,
          })),
          { ...box, key: 'area', family: 'redaction', id: 'area' },
        ] as never,
      });
      selectMarks([]);
    });
    picked.mockClear();
    taken.mockClear();
  }

  it.each([
    ['shapes', ['shapes'], 'shapes'],
    ['shapes', ['freetext'], 'freetext'],
    ['freetext', ['freetext'], 'freetext'],
    // A label is typed inside a drawn box.
    ['freetext', ['shapes'], null],
    ['freetext', ['freetext', 'shapes'], 'freetext'],
    // One gesture draws a link area; a mark under it is not asked.
    ['link', ['shapes'], null],
  ] as const)('answers a click of the %s tool on drawn %j: %s is selected', async (tool, kinds, selected) => {
    await stacked(tool, kinds);
    await userEvent.click(screen.getByRole('button', { name: 'click a mark' }));
    expect(picked).toHaveBeenCalledExactlyOnceWith(selected !== null);
    expect(selectionStore.get().selectedKeys).toEqual(
      selected === null ? [] : [markTargetKey('annotation', selected, 1)],
    );
    expect(coreStore.get().canvasTool).toBe(tool);
  });

  it.each([
    ['shapes', 'shapes', true, 'adjust'],
    ['freetext', 'freetext', true, 'adjust'],
    ['freetext', 'shapes', false, 'null'],
  ] as const)(
    'with the %s tool, a press on a selected %s mark is the mark’s: %s',
    async (tool, kind, answer, mode) => {
      await stacked(tool, [kind]);
      act(() => selectMarks([markTargetKey('annotation', kind, 1)]));
      expect(attribute('mark interaction', 'data-mode')).toBe(mode);
      await userEvent.click(screen.getByRole('button', { name: 'press a mark' }));
      expect(taken).toHaveBeenCalledExactlyOnceWith(answer);
    },
  );

  it('draws the reading-order boxes only while the accessibility panel is open', async () => {
    openTab();
    viewerChanged(viewer);
    openRightPanel('tools.accessibility');
    mount();
    expect(await screen.findByLabelText('reading order')).toBeTruthy();
    act(() => openRightPanel('panel.comments'));
    expect(screen.queryByLabelText('reading order')).toBeNull();
    act(() => openRightPanel('tools.accessibility'));
    expect(await screen.findByLabelText('reading order')).toBeTruthy();
    act(closeRightPanel);
    expect(screen.queryByLabelText('reading order')).toBeNull();
  });

  it('hands the reading-order layer the layout revision, so its boxes follow every layout the pages take', async () => {
    const user = userEvent.setup();
    openTab();
    viewerChanged(viewer);
    openRightPanel('tools.accessibility');
    mount();
    const layer = await screen.findByLabelText('reading order');
    const shown = Number(layer.getAttribute('data-layout'));
    await user.click(screen.getByRole('button', { name: 'layout' }));
    expect(layer.getAttribute('data-layout')).toBe(String(shown + 1));
    await user.click(screen.getByRole('button', { name: 'layout' }));
    expect(layer.getAttribute('data-layout')).toBe(String(shown + 2));
  });

  it('hands every layer that places marks as it renders the same layout revision', async () => {
    const user = userEvent.setup();
    openTab();
    viewerChanged(viewer);
    mount();
    const labels = [
      'annotation layer',
      'mark interaction',
      'measure overlay',
      'field candidates',
      'text tool',
    ] as const;
    const revisions = () => labels.map((label) => screen.getByLabelText(label).getAttribute('data-layout'));
    const shown = revisions()[0];
    expect(revisions()).toEqual(labels.map(() => shown));
    await user.click(screen.getByRole('button', { name: 'layout' }));
    expect(revisions()).toEqual(labels.map(() => String(Number(shown) + 1)));
  });

  it('keeps an open text box with the document it is typed on', async () => {
    const user = userEvent.setup();
    const first = openTab();
    viewerChanged({} as ViewerApi);
    mount();
    await user.click(screen.getByRole('button', { name: 'type on' }));
    await user.click(screen.getByRole('button', { name: 'type on' }));
    expect(openTextOf(first.id)?.text).toBe('→→');

    let second = first;
    act(() => {
      second = openTab();
    });
    await user.click(screen.getByRole('button', { name: 'type on' }));
    expect(openTextOf(second.id)?.text).toBe('→');
    expect(openTextOf(first.id)?.text).toBe('→→');
    for (const tab of [first, second]) keepOpenText(tab.id, null);
  });
});
