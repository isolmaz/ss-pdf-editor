// @vitest-environment happy-dom
/**
 * The right panel is on screen exactly while there is something to show, and what the user does in it
 * reaches the stores, the viewer and the shell's actions as the exact calls the shell wires. The
 * panels' internals are their own (and tested there); here each is a stand-in that exposes the props
 * the shell wires.
 */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { SessionStore } from 'pdf-model';
import { createTranslator } from 'pdf-shared';
import { type MarkTarget, markTargetKey } from 'pdf-ui/tools';
import { dialogById, type OperationDialogSpec } from 'pdf-ui/ui';
import type { ViewerApi } from 'pdf-ui/viewer';
import { afterEach, beforeAll, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { pendingOverlays } from '../../operations';
import { annotationsStore, initialAnnotationsState } from '../annotations/annotations-store';
import { coreStore, initialCoreState, isBusy, selectTool } from '../core/core-store';
import { adoptHandle, dropHandle } from '../core/handles';
import { toastText } from '../core/toast.fixtures';
import { clearToasts } from '../core/toast-store';
import {
  dialogsStore,
  dismissOperationDialog,
  initialDialogsState,
  operationDialogDone,
  operationDialogOpened,
} from '../dialogs/dialogs-store';
import { COMPRESSED_COPY } from '../export/compressed-copy';
import { formsStore, initialFormsState } from '../forms/forms-store';
import {
  annotationMark,
  existingTarget,
  fileAnnotation,
  redactionMark,
  writeMarks,
} from '../marks/marks-fixtures';
import { initialMarksState, marksStore } from '../marks/marks-store';
import { erasedWordsOf } from '../marks/redaction-store';
import { initialOpenState, openStore } from '../open/open-store';
import { initialSaveState, saveStore, viewerChanged } from '../save/save-store';
import { initialSelectionState, selectionStore } from '../selection/selection-store';
import { openEdit } from '../selection/text-edit-fixtures';
import {
  initialTextToolState,
  paragraphOpened,
  paragraphRefused,
  textToolStore,
} from '../selection/text-tool-store';
import { openSettingsPanel } from './right-panel';
import { SidePanel, type SidePanelProps } from './SidePanel';
import {
  closeRightPanel,
  initialShellState,
  openRightPanel,
  type RightPanelId,
  setTask,
  shellStore,
  startCanvasTool,
} from './shell-store';

/** The props each stand-in last rendered with, for the handlers that take arguments. */
type Props = Record<string, unknown>;
const captured = vi.hoisted(() => ({}) as Record<string, Props>);
/** How many times the audit stand-in was mounted: a new working version must mount a fresh one. */
const auditMounts = vi.hoisted(() => ({ count: 0 }));
/** The document's facts cannot be loaded. */
const faults = vi.hoisted(() => ({ facts: false }));

/** The props the named stand-in last rendered with. */
function seen(name: string): Props {
  const props = captured[name];
  if (props === undefined) throw new Error(`the ${name} stand-in did not render`);
  return props;
}

/** Call the handler the named stand-in last received, as the panel would. */
function call(name: string, handler: string, ...args: unknown[]): unknown {
  const fn = seen(name)[handler];
  if (typeof fn !== 'function') throw new Error(`the ${name} stand-in received no ${handler}`);
  return fn(...args);
}

vi.mock('pdf-ui/ui', async (original) => {
  const { createElement } = await import('react');
  const button = (label: string, onClick: () => void) =>
    createElement('button', { type: 'button', key: label, onClick }, label);
  return {
    ...(await original<typeof import('pdf-ui/ui')>()),
    HistoryPanel: (props: Props) => {
      captured.history = props;
      return createElement(
        'section',
        {
          'aria-label': 'history panel',
          'data-entries': String((props.entries as unknown[]).length),
          'data-cursor': String(props.cursor),
          'data-undoable': String(props.undoable),
          'data-redoable': String(props.redoable),
        },
        button('undo', props.onUndo as () => void),
        button('redo', props.onRedo as () => void),
      );
    },
  };
});
vi.mock('pdf-ui/panels', async () => {
  const { createElement } = await import('react');
  return {
    ComparePanel: (props: Props) => {
      captured.compare = props;
      return createElement(
        'section',
        { 'aria-label': 'compare panel', 'data-disabled': String(props.disabled) },
        createElement(
          'button',
          { type: 'button', onClick: () => void (props.readDocument as () => unknown)() },
          'read',
        ),
        createElement(
          'button',
          { type: 'button', onClick: () => (props.onGoToPage as (page: number) => void)(6) },
          'go',
        ),
        createElement(
          'button',
          { type: 'button', onClick: () => (props.onNotice as (text: string) => void)('cmp') },
          'say',
        ),
      );
    },
  };
});
vi.mock('../comments/CommentsDock', async () => {
  const { createElement } = await import('react');
  return {
    CommentsDock: (props: Props) => {
      captured.comments = props;
      return createElement('section', {
        'aria-label': 'comments panel',
        'data-marks': String((props.marks as unknown[]).length),
        'data-existing': String((props.existing as unknown[] | null)?.length ?? 'none'),
        'data-selected': String(props.selectedId),
        'data-disabled': String(props.disabled),
      });
    },
  };
});
vi.mock('../facts/PropertiesFacts', async () => {
  const { createElement } = await import('react');
  return {
    PropertiesFacts: (props: Props) => {
      if (faults.facts) throw new Error('gone');
      captured.properties = props;
      return createElement(
        'section',
        { 'aria-label': 'properties panel', 'data-disabled': String(props.disabled) },
        createElement('button', { type: 'button', onClick: props.onRetry as () => void }, 'retry'),
      );
    },
  };
});
vi.mock('../facts/RedactionAuditView', async () => {
  const { createElement, useEffect } = await import('react');
  return {
    RedactionAuditView: (props: Props) => {
      captured.audit = props;
      useEffect(() => {
        auditMounts.count += 1;
      }, []);
      return createElement('section', { 'aria-label': 'audit panel' });
    },
  };
});
vi.mock('../forms/FormsSurface', async () => {
  const { createElement } = await import('react');
  return {
    FormsPanel: (props: Props) => {
      captured.forms = props;
      return createElement(
        'section',
        { 'aria-label': 'forms panel', 'data-can-edit': String(props.canEdit) },
        createElement('button', { type: 'button', onClick: props.onDetect as () => void }, 'detect'),
        createElement('button', { type: 'button', onClick: props.onApply as () => void }, 'apply'),
        createElement(
          'button',
          { type: 'button', onClick: () => (props.goToPage as (page: number) => void)(2) },
          'forms go',
        ),
      );
    },
  };
});
vi.mock('../marks/RedactionSurfaces', async () => {
  const { createElement } = await import('react');
  return {
    RedactionSettings: (props: Props) => {
      captured.redaction = props;
      return createElement('section', {
        'aria-label': 'redaction panel',
        'data-can-edit': String(props.canEdit),
      });
    },
  };
});
vi.mock('../results/ResultsSurfaces', async () => {
  const { createElement } = await import('react');
  return {
    AccessibilityDock: (props: Props) => {
      captured.accessibility = props;
      return createElement(
        'section',
        {
          'aria-label': 'accessibility panel',
          'data-language': String(props.language),
          'data-page': String(props.currentPage),
          'data-can-edit': String(props.canEdit),
        },
        createElement(
          'button',
          { type: 'button', onClick: () => void (props.read as () => unknown)() },
          'read a11y',
        ),
        createElement(
          'button',
          { type: 'button', onClick: () => (props.onGoToPage as (page: number) => void)(8) },
          'a11y go',
        ),
      );
    },
    PdfADock: (props: Props) => {
      captured.pdfa = props;
      return createElement(
        'section',
        { 'aria-label': 'pdfa panel' },
        createElement('button', { type: 'button', onClick: props.onConvert as () => void }, 'convert'),
        createElement(
          'button',
          { type: 'button', onClick: () => void (props.read as () => unknown)() },
          'read pdfa',
        ),
      );
    },
  };
});

const t = createTranslator('en');
const handle = { id: 'handle' } as unknown as PdfDocumentHandle;
let session: SessionStore;
let tabId: string;
let actions: {
  openDialog: Mock;
  stepHistoryNow: Mock;
  startFormDetect: Mock;
  dialogResult: Mock;
  removeTargets: Mock;
  transformTargets: Mock;
  annotationData: { exportAnnotationData: Mock; importAnnotationData: Mock };
  commentReview: { onReply: Mock; onSetState: Mock; onRemoveReply: Mock };
  attachments: { addToDocument: Mock; removeFromDocument: Mock; readOut: Mock };
  results: { applyAccessibility: Mock };
  currentBytes: Mock;
  applyFormDetect: Mock;
  fillField: Mock;
};
let viewer: { document: PdfDocumentHandle; goToPage: Mock };

// The compare panel is a dynamic chunk (mocked here): resolve it once up front so no test races the first import.
beforeAll(async () => {
  await import('pdf-ui/dialog');
  await import('pdf-ui/panels');
}, 120_000);

beforeEach(() => {
  coreStore.set(initialCoreState());
  clearToasts();
  coreStore.set({ compactViewport: false });
  annotationsStore.set(initialAnnotationsState());
  saveStore.set(initialSaveState());
  openStore.set(initialOpenState());
  formsStore.set(initialFormsState());
  dialogsStore.set(initialDialogsState());
  marksStore.set(initialMarksState());
  selectionStore.set(initialSelectionState());
  textToolStore.set(initialTextToolState());
  shellStore.set(initialShellState());
  session = new SessionStore();
  viewer = { document: handle, goToPage: vi.fn() };
  actions = {
    openDialog: vi.fn(),
    stepHistoryNow: vi.fn(async () => undefined),
    startFormDetect: vi.fn(),
    dialogResult: vi.fn(async () => undefined),
    removeTargets: vi.fn(() => true),
    transformTargets: vi.fn(() => true),
    annotationData: {
      exportAnnotationData: vi.fn(async () => undefined),
      importAnnotationData: vi.fn(async () => undefined),
    },
    commentReview: { onReply: vi.fn(), onSetState: vi.fn(), onRemoveReply: vi.fn() },
    attachments: {
      addToDocument: vi.fn(async () => undefined),
      removeFromDocument: vi.fn(async () => undefined),
      readOut: vi.fn(async () => undefined),
    },
    results: { applyAccessibility: vi.fn() },
    currentBytes: vi.fn(async () => new Uint8Array([1])),
    applyFormDetect: vi.fn(),
    fillField: vi.fn(),
  };
});
afterEach(() => {
  cleanup();
  if (tabId !== undefined) dropHandle(tabId);
});

function openTab() {
  const tab = session.openDocument({ name: 'a.pdf', bytes: new Uint8Array([1]), sha256: 'a', pageCount: 3 });
  tabId = tab.id;
  adoptHandle(tab.id, handle);
  return tab;
}

/** An editable document: the viewer shows it, nothing holds it. */
function openEditable() {
  const tab = openTab();
  act(() => viewerChanged(viewer as unknown as ViewerApi));
  return tab;
}

const CONTEXT = {
  name: 'a.pdf',
  pageCount: 3,
  currentPage: 0,
  selectedPages: [],
  bytes: new Uint8Array([1]),
  t,
} as const;
const RESULT = {
  files: [{ name: 'a.pdf', bytes: new Uint8Array([2]), mime: 'application/pdf' }],
  report: {
    engine: 'mupdf',
    steps: [],
    notes: [],
    inputBytes: 1,
    outputBytes: 1,
    pageCount: 3,
    incremental: false,
  },
};

/** An operation form is open on the document, as `openDialog` leaves it. */
function openForm(id = 'split', run: unknown = async () => RESULT) {
  operationDialogOpened({ tabId, workingId: 'w', name: 'a.pdf', pageCount: 3, bytes: new Uint8Array([1]) }, {
    id,
    titleKey: 'split.title',
    confirmKey: 'op.apply',
    resultKind: 'replace',
    fields: [{ id: 'page', kind: 'text', labelKey: 'stamp.token.page', defaultValue: '' }],
    run,
  } as never);
}

function selectShapeMark(id: string) {
  const mark = { ...annotationMark('s1'), kind: 'shapes' as const };
  writeMarks(session, id, { annotations: [mark], measures: [], redactions: [] });
  marksStore.set({ targets: [annotationTarget('s1')] });
  selectionStore.set({ selectedKeys: [markTargetKey('annotation', 's1', 0)] });
}

function renderPanel(command: RightPanelId | null, dialogContext: unknown = null) {
  if (command !== null) openRightPanel(command);
  return render(
    <SidePanel
      session={session}
      tier="desktop"
      t={t}
      dialogContext={dialogContext as SidePanelProps['dialogContext']}
      actions={actions as unknown as SidePanelProps['actions']}
    />,
  );
}

function annotationTarget(id: string): MarkTarget {
  return {
    key: markTargetKey('annotation', id, 0),
    family: 'annotation',
    id,
    pageIndex: 0,
    boxes: [[0, 0, 1, 1]],
    label: 'Note',
  };
}

function annotationsOfActive() {
  return pendingOverlays(session.active).annotations;
}

describe('SidePanel: when it is there', () => {
  it('shows nothing without a document, and nothing while there is nothing to show', () => {
    renderPanel('panel.history');
    expect(screen.queryByRole('region')).toBeNull();
    cleanup();
    openEditable();
    act(closeRightPanel);
    renderPanel(null);
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('shows the settings of the armed tool until the user closes them, and again for another tool', async () => {
    openEditable();
    renderPanel(null);
    act(() => selectTool('ink'));
    expect(screen.getByRole('region', { name: 'Freehand drawing' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Close panel' }));
    expect(screen.queryByRole('region')).toBeNull();
    expect(coreStore.get().canvasTool).toBe('ink');
    act(() => selectTool('shapes'));
    expect(screen.getByRole('region', { name: 'Shape' })).toBeTruthy();
  });

  it('shows the settings of the paragraph being typed in, without taking the keyboard from the page', async () => {
    const tab = openEditable();
    renderPanel(null);
    act(() => selectTool('text'));
    expect(screen.queryByRole('region')).toBeNull();
    // The settings are a chunk: it is there before anything is looked for.
    await act(async () => {
      paragraphOpened(openEdit(tab, 'New words'));
      await import('pdf-ui/text-edit');
    });
    const panel = screen.getByRole('region', { name: t('text.title') });
    const cancel = await within(panel).findByRole('button', { name: t('op.cancel') });
    expect(panel.contains(document.activeElement)).toBe(false);
    await userEvent.click(within(panel).getByRole('checkbox', { name: t('text.hyphenate') }));
    expect(textToolStore.get().edit?.draft).toMatchObject({ text: 'New words', hyphenate: true });
    await userEvent.click(cancel);
    expect(textToolStore.get().edit).toBeNull();
    expect(toastText()).toBe(t('text.discarded'));
    expect(screen.queryByRole('region')).toBeNull();
    expect(coreStore.get().canvasTool).toBe('text');
  });

  it('says why a paragraph cannot be edited, and offers nothing to apply', () => {
    openEditable();
    renderPanel(null);
    act(() => {
      selectTool('text');
      paragraphRefused('textedit.reason.rotated');
    });
    const panel = screen.getByRole('region', { name: t('text.title') });
    expect(within(panel).getByRole('status').textContent).toBe(t('textedit.reason.rotated'));
    expect(within(panel).queryByRole('button', { name: t('op.apply') })).toBeNull();
  });

  it('puts the selected object first, then the settings of the next ones', () => {
    const tab = openEditable();
    selectShapeMark(tab.id);
    renderPanel(null);
    const panel = screen.getByRole('region', { name: 'Shape' });
    expect(
      within(panel)
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual(['Selected shape', 'New shapes']);
  });

  it('leaves the object’s own colour alone: a new colour is for the next shape', () => {
    const tab = openEditable();
    selectShapeMark(tab.id);
    renderPanel(null);
    const next = screen.getByRole('region', { name: 'New shapes' });
    fireEvent.change(within(next).getByLabelText('Color'), { target: { value: '#112233' } });
    expect(annotationsStore.get().styles.shapes.color).toBe('#112233');
    expect(annotationsOfActive()[0]?.color).toBe(annotationMark('s1').color);
  });

  it('opens over the page only when it is asked for, and closing keeps the tool', async () => {
    openEditable();
    coreStore.set({ compactViewport: true });
    renderPanel(null);
    act(() => selectTool('ink'));
    expect(screen.queryByRole('dialog')).toBeNull();
    act(openSettingsPanel);
    expect(await screen.findByRole('dialog', { name: 'Freehand drawing' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'Close panel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(coreStore.get().canvasTool).toBe('ink');
  });

  it('gives a panel tool’s first field the focus, and its opener on closing', async () => {
    openEditable();
    openForm();
    render(<button type="button">opener</button>);
    screen.getByRole('button', { name: 'opener' }).focus();
    renderPanel('page.split', CONTEXT);
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Page' })));
    await userEvent.click(screen.getByRole('button', { name: 'Close panel' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'opener' }));
  });
});

describe('SidePanel: an operation', () => {
  it('shows the open form under its own name and hands its result to the shell', async () => {
    openEditable();
    openForm();
    renderPanel('page.split', CONTEXT);
    expect(screen.getByRole('region', { name: t('split.title') })).toBeTruthy();
    await userEvent.type(await screen.findByRole('textbox', { name: 'Page' }), '2');
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await waitFor(() => expect(actions.dialogResult).toHaveBeenCalledWith(RESULT));
  });

  /** A form at work whose panel has been closed; `settle` ends the work. */
  async function runOutOfSight() {
    openEditable();
    let settle = (_result: typeof RESULT) => {};
    let stopped = (_cause: unknown) => {};
    let signal: AbortSignal | undefined;
    openForm('split', (_params: unknown, context: { signal: AbortSignal }) => {
      signal = context.signal;
      return new Promise((resolve, reject) => {
        settle = resolve;
        stopped = reject;
      });
    });
    renderPanel('page.split', CONTEXT);
    await userEvent.type(await screen.findByRole('textbox', { name: 'Page' }), '2');
    await userEvent.click(screen.getByRole('button', { name: 'Apply' }));
    await userEvent.click(screen.getByRole('button', { name: 'Close panel' }));
    expect(screen.queryByRole('region')).toBeNull();
    return {
      settle: (result: typeof RESULT) => settle(result),
      stopped: () => stopped(new Error('stopped')),
      signal,
    };
  }

  it('goes on working while its panel is closed, holds the document and delivers its result', async () => {
    const { settle, signal } = await runOutOfSight();
    expect(signal?.aborted).toBe(false);
    expect(isBusy()).toBe(true);

    await act(async () => settle(RESULT));
    await waitFor(() => expect(actions.dialogResult).toHaveBeenCalledWith(RESULT));
    expect(isBusy()).toBe(false);
  });

  it('comes back when what it ends in has to be read', async () => {
    const { settle } = await runOutOfSight();
    const lossy = {
      ...RESULT,
      report: { ...RESULT.report, notes: [{ kind: 'lost', key: 'op.note.metadata.producerKept' }] },
    } as unknown as typeof RESULT;
    await act(async () => settle(lossy));
    expect(await screen.findByRole('region', { name: t('split.title') })).toBeTruthy();
    expect(actions.dialogResult).not.toHaveBeenCalled();
  });

  it('is left, and says so, when it is stopped out of sight', async () => {
    const { signal, stopped } = await runOutOfSight();
    act(() => dialogsStore.get().dialogRun?.stop?.());
    expect(signal?.aborted).toBe(true);
    expect(dialogsStore.get().dialogRun?.stopping).toBe(true);
    await act(async () => stopped());
    await waitFor(() => expect(toastText()).toBe(t('progress.stopped')));
    expect(dialogsStore.get().dialogSpec).toBeNull();
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('gives the smaller copy a form of its own, also over the open form of the operation', async () => {
    const own = (await dialogById('compress')) as OperationDialogSpec;
    const run = vi.fn(async () => RESULT);
    const input = { tabId, workingId: 'w', name: 'a.pdf', pageCount: 3, bytes: new Uint8Array([1]) };
    const tab = openEditable();
    operationDialogOpened({ ...input, tabId: tab.id }, own);
    renderPanel('tools.optimize', CONTEXT);
    await userEvent.click(await screen.findByRole('radio', { name: t('optimize.mode.rasterize') }));
    act(() => {
      openRightPanel('download.compressed');
      operationDialogOpened({ ...input, tabId: tab.id }, COMPRESSED_COPY.of({ ...own, run } as never));
    });
    const level = await screen.findByRole('radio', { name: new RegExp(`^${t('export.levelMedium')}`) });
    expect(level.getAttribute('aria-checked') ?? String((level as HTMLInputElement).checked)).toBe('true');
    await userEvent.click(screen.getByRole('button', { name: t('op.result.download') }));
    await waitFor(() => expect(run).toHaveBeenCalledTimes(1));
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ level: 'medium', mode: 'structure', stripMetadata: true }),
      expect.anything(),
    );
    // Neither form holds what was set in the other.
    expect(dialogsStore.get().typed.get(tab.id)?.['compress-copy']).toBeUndefined();
  });

  it('leaves the form when its panel is closed', async () => {
    openEditable();
    openForm();
    renderPanel('page.split', CONTEXT);
    await userEvent.click(screen.getByRole('button', { name: 'Close panel' }));
    expect(toastText()).toBeNull();
    expect(dialogsStore.get()).toMatchObject({ dialogSpec: null, dialogInput: null });
  });

  it.each([
    ['split', 'page.split'],
    ['properties', 'tools.properties'],
  ] as const)('keeps the focus in the field of %s while it is typed in', async (id, command) => {
    openEditable();
    openForm(id);
    renderPanel(command, CONTEXT);
    const field = (await screen.findByRole('textbox', { name: 'Page' })) as HTMLInputElement;
    await userEvent.click(field);
    await userEvent.keyboard('12');
    expect(document.activeElement).toBe(field);
    expect(field.value).toBe('12');
  });

  describe('what was typed in a form', () => {
    /** Type in the form, leave it by `leave`, open it again and say what it holds. */
    async function reopenedAfter(leave: () => unknown): Promise<string> {
      openEditable();
      openForm();
      renderPanel('page.split', CONTEXT);
      await userEvent.type(await screen.findByRole('textbox', { name: 'Page' }), '2');
      await act(async () => void (await leave()));
      expect(dialogsStore.get().dialogSpec).toBeNull();
      act(() => {
        openForm();
        openRightPanel('page.split');
      });
      return ((await screen.findByRole('textbox', { name: 'Page' })) as HTMLInputElement).value;
    }
    const close = () => fireEvent.click(screen.getByRole('button', { name: 'Close panel' }));

    it.each<[string, () => unknown]>([
      ['another task', () => setTask('annotate')],
      ['another tool', () => startCanvasTool('ink')],
      ['another panel', () => openRightPanel('panel.history')],
      ['the close button', close],
      ['a new version of the document', dismissOperationDialog],
    ])('comes back after %s closed it', async (_reason, leave) => {
      expect(await reopenedAfter(leave)).toBe('2');
    });

    it('is dropped by Cancel', async () => {
      expect(await reopenedAfter(() => fireEvent.click(screen.getByRole('button', { name: 'Cancel' })))).toBe(
        '',
      );
    });

    it('is dropped by Escape in the sheet of a narrow window, and kept by its close button', async () => {
      coreStore.set({ compactViewport: true });
      expect(await reopenedAfter(close)).toBe('2');
      await userEvent.keyboard('{Escape}');
      expect(screen.queryByRole('dialog')).toBeNull();
      act(() => {
        openForm();
        openRightPanel('page.split');
      });
      const field = (await screen.findByRole('textbox', { name: 'Page' })) as HTMLInputElement;
      expect(field.value).toBe('');
    });
  });

  it('says in its place that the document’s facts cannot be shown, and keeps the panel and the form', async () => {
    faults.facts = true;
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      openEditable();
      openForm('properties');
      renderPanel('tools.properties', CONTEXT);
      const panel = screen.getByRole('region', { name: t('split.title') });
      expect(await within(panel).findByRole('button', { name: 'Apply' })).toBeTruthy();
      expect(within(panel).getByRole('alert')).toBeTruthy();
    } finally {
      faults.facts = false;
      logged.mockRestore();
    }
  });

  it('is gone once the form is done', () => {
    openEditable();
    openForm();
    renderPanel('page.split', CONTEXT);
    act(dismissOperationDialog);
    expect(screen.queryByRole('region')).toBeNull();
    expect(shellStore.get().rightPanel.command).toBeNull();
  });

  it('shows the document’s facts below the form of its properties, and alone after it', async () => {
    openEditable();
    openForm('properties');
    renderPanel('tools.properties', CONTEXT);
    expect(await screen.findByRole('button', { name: 'Apply' })).toBeTruthy();
    const facts = await screen.findByLabelText('properties panel');
    const region = screen.getByRole('region', { name: t('split.title') });
    // Another version of the document (an undo) leaves the form behind.
    act(dismissOperationDialog);
    expect(screen.queryByRole('button', { name: 'Apply' })).toBeNull();
    // The same panel, not a new one: it compares its lists with what it showed before.
    expect(screen.getByLabelText('properties panel')).toBe(facts);
    expect(screen.getByRole('region', { name: t('properties.title') })).toBe(region);
    expect(region.contains(facts)).toBe(true);
  });
});

describe('SidePanel: history tab', () => {
  it('shows the journal of the open document and steps it on request', async () => {
    const tab = openEditable();
    writeMarks(session, tab.id, { annotations: [annotationMark('a1')], measures: [], redactions: [] });
    renderPanel('panel.history');
    const panel = screen.getByLabelText('history panel');
    expect(panel.dataset.entries).toBe('1');
    expect(panel.dataset.cursor).toBe('1');
    expect(panel.dataset.undoable).toBe('1');
    expect(panel.dataset.redoable).toBe('0');
    await userEvent.click(screen.getByRole('button', { name: 'undo' }));
    expect(actions.stepHistoryNow).toHaveBeenLastCalledWith('undo');
    await userEvent.click(screen.getByRole('button', { name: 'redo' }));
    expect(actions.stepHistoryNow).toHaveBeenLastCalledWith('redo');
  });

  it('counts the steps again each time the history moves while the tab is on screen', () => {
    const tab = openEditable();
    renderPanel('panel.history');
    const counts = () => {
      const { undoable, redoable } = screen.getByLabelText('history panel').dataset;
      return `${undoable} back, ${redoable} forward`;
    };
    expect(counts()).toBe('0 back, 0 forward');
    act(() =>
      writeMarks(session, tab.id, { annotations: [annotationMark('a1')], measures: [], redactions: [] }),
    );
    expect(counts()).toBe('1 back, 0 forward');
    act(() => void session.undo(tab.id));
    expect(counts()).toBe('0 back, 1 forward');
  });
});

describe('SidePanel: comments tab', () => {
  function withAnnotations() {
    const tab = openEditable();
    writeMarks(session, tab.id, {
      annotations: [annotationMark('a1'), annotationMark('a2')],
      measures: [],
      redactions: [redactionMark('r1')],
    });
    marksStore.set({ targets: [annotationTarget('a1'), annotationTarget('a2'), existingTarget('e1')] });
    return tab;
  }

  it('hands the panel the marks, the file’s own annotations and whether editing is off', () => {
    const tab = withAnnotations();
    formsStore.set({
      existingInventory: { tabId: tab.id, bytesKey: 'source', annotations: [fileAnnotation('f1')] },
    });
    renderPanel('panel.comments');
    const panel = screen.getByLabelText('comments panel');
    expect(panel.dataset.marks).toBe('2');
    expect(panel.dataset.existing).toBe('1');
    expect(panel.dataset.disabled).toBe('false');
    expect(seen('comments').onReply).toBe(actions.commentReview.onReply);
    expect(seen('comments').onSetState).toBe(actions.commentReview.onSetState);
    expect(seen('comments').onRemoveReply).toBe(actions.commentReview.onRemoveReply);
  });

  it('disables the panel while the document cannot be edited', () => {
    openTab();
    renderPanel('panel.comments');
    expect(screen.getByLabelText('comments panel').dataset.disabled).toBe('true');
    expect(screen.getByLabelText('comments panel').dataset.existing).toBe('none');
  });

  it('highlights the row of the selected annotation and none for other selections', () => {
    withAnnotations();
    renderPanel('panel.comments');
    expect(screen.getByLabelText('comments panel').dataset.selected).toBe('null');
    act(() => selectionStore.set({ selectedKeys: [markTargetKey('existing', 'e1', 0)] }));
    expect(screen.getByLabelText('comments panel').dataset.selected).toBe('null');
    act(() => selectionStore.set({ selectedKeys: [markTargetKey('annotation', 'a2', 0)] }));
    expect(screen.getByLabelText('comments panel').dataset.selected).toBe('a2');
  });

  it('selects the row the user picks, and clears the selection on the second click', () => {
    withAnnotations();
    renderPanel('panel.comments');
    act(() => call('comments', 'onSelect', 'a2' as never));
    expect(selectionStore.get().selectedKeys).toEqual([markTargetKey('annotation', 'a2', 0)]);
    act(() => call('comments', 'onSelect', null as never));
    expect(selectionStore.get().selectedKeys).toEqual([]);
  });

  it('ignores a row that names no mark', () => {
    withAnnotations();
    selectionStore.set({ selectedKeys: ['kept'] });
    renderPanel('panel.comments');
    act(() => call('comments', 'onSelect', 'ghost' as never));
    expect(selectionStore.get().selectedKeys).toEqual(['kept']);
  });

  it('writes an edited comment into that mark only, as one journal step', () => {
    withAnnotations();
    renderPanel('panel.comments');
    const before = session.active?.journal.entries.length ?? 0;
    act(() => call('comments', 'onEdit', 'a1' as never, 'new text' as never));
    expect(annotationsOfActive().map((mark) => [mark.id, mark.contents])).toEqual([
      ['a1', 'new text'],
      ['a2', ''],
    ]);
    expect(session.active?.journal.entries.length).toBe(before + 1);
  });

  it('removes one mark, or every annotation, through the one removal intent', () => {
    withAnnotations();
    renderPanel('panel.comments');
    act(() => call('comments', 'onRemove', 'a1' as never));
    expect(actions.removeTargets).toHaveBeenLastCalledWith([markTargetKey('annotation', 'a1', 0)]);
    act(() => call('comments', 'onClear'));
    expect(actions.removeTargets).toHaveBeenLastCalledWith([
      markTargetKey('annotation', 'a1', 0),
      markTargetKey('annotation', 'a2', 0),
    ]);
  });

  it('forwards the annotation data export and import', () => {
    withAnnotations();
    renderPanel('panel.comments');
    act(() => call('comments', 'onExportData', 'xfdf' as never));
    expect(actions.annotationData.exportAnnotationData).toHaveBeenCalledWith('xfdf');
    const file = new File(['x'], 'a.xfdf');
    act(() => call('comments', 'onImportData', file as never));
    expect(actions.annotationData.importAnnotationData).toHaveBeenCalledWith(file);
  });

  it('scrolls the viewer to a page the panel names, and does nothing without a viewer', () => {
    openTab();
    renderPanel('panel.comments');
    act(() => call('comments', 'onGoToPage', 4 as never));
    expect(viewer.goToPage).not.toHaveBeenCalled();
    act(() => viewerChanged(viewer as unknown as ViewerApi));
    act(() => call('comments', 'onGoToPage', 4 as never));
    expect(viewer.goToPage).toHaveBeenCalledWith(4);
  });
});

describe('SidePanel: properties tab', () => {
  it('shows the facts of the open document and routes attachment writes and reads', () => {
    openEditable();
    renderPanel('tools.properties');
    expect(screen.getByLabelText('properties panel').dataset.disabled).toBe('false');
    const file = new File(['x'], 'x.txt');
    act(() => call('properties', 'onAddAttachments', [file] as never));
    expect(actions.attachments.addToDocument).toHaveBeenCalledWith([file]);
    act(() => call('properties', 'onRemoveAttachment', 'x.txt' as never));
    expect(actions.attachments.removeFromDocument).toHaveBeenCalledWith('x.txt');
    act(() => call('properties', 'onReadAttachment', 'x.txt' as never));
    expect(actions.attachments.readOut).toHaveBeenCalledWith('x.txt');
  });

  it('asks for the facts to be read again and disables writes while the document cannot be edited', async () => {
    openTab();
    renderPanel('tools.properties');
    expect(screen.getByLabelText('properties panel').dataset.disabled).toBe('true');
    const revision = formsStore.get().inspectionRevision;
    await userEvent.click(screen.getByRole('button', { name: 'retry' }));
    expect(formsStore.get().inspectionRevision).toBe(revision + 1);
  });
});

describe('SidePanel: redaction audit tab', () => {
  it('audits the session with the redaction store’s erased words', () => {
    openTab();
    renderPanel('tools.redaction-audit');
    expect(screen.getByLabelText('audit panel')).toBeTruthy();
    expect(seen('audit').store).toBe(session);
    expect(seen('audit').erasedTerms).toBe(erasedWordsOf);
  });

  it('is told the working version it shows, and starts over when a new version lands', () => {
    const tab = openTab();
    auditMounts.count = 0;
    renderPanel('tools.redaction-audit');
    expect(seen('audit').workingId).toBe(tab.working.id);
    expect(auditMounts.count).toBe(1);

    act(() => session.setOverlays(tab.id, { annotations: [] }, 'ann.engineEdit'));

    const version = session.active?.working.id;
    expect(version).not.toBe(tab.working.id);
    expect(seen('audit').workingId).toBe(version);
    expect(auditMounts.count).toBe(2);
  });
});

describe('SidePanel: compare tab', () => {
  it('names the panel while its chunk loads, then reads the working bytes on request', async () => {
    openEditable();
    const { container } = renderPanel('tools.compare');
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull();
    expect(await screen.findByLabelText('compare panel')).toBeTruthy();
    expect(screen.getByLabelText('compare panel').dataset.disabled).toBe('false');
    await userEvent.click(screen.getByRole('button', { name: 'read' }));
    expect(actions.currentBytes).toHaveBeenCalledTimes(1);
    const operation = actions.currentBytes.mock.calls[0]?.[0] as { signal: AbortSignal };
    expect(operation.signal.aborted).toBe(false);
  });

  it('scrolls the viewer and reports in a message', async () => {
    openEditable();
    renderPanel('tools.compare');
    await screen.findByLabelText('compare panel');
    await userEvent.click(screen.getByRole('button', { name: 'go' }));
    expect(viewer.goToPage).toHaveBeenCalledWith(6);
    await userEvent.click(screen.getByRole('button', { name: 'say' }));
    expect(toastText()).toBe('cmp');
  });

  it('is disabled while the document cannot be edited', async () => {
    openTab();
    renderPanel('tools.compare');
    expect((await screen.findByLabelText('compare panel')).dataset.disabled).toBe('true');
  });
});

describe('SidePanel: accessibility tab', () => {
  it('gives the panel the page, the language and the editing state, and the shell’s writers', async () => {
    const tab = openEditable();
    saveStore.set({ currentPage: 5 });
    renderPanel('tools.accessibility');
    const panel = screen.getByLabelText('accessibility panel');
    expect(panel.dataset.page).toBe('5');
    expect(panel.dataset.language).toBe('en');
    expect(panel.dataset.canEdit).toBe('true');
    call('accessibility', 'onWritten', 'outcome');
    expect(actions.results.applyAccessibility).toHaveBeenCalledExactlyOnceWith('outcome', tab.working.id);
    expect(seen('accessibility').read).toBe(actions.currentBytes);
    await userEvent.click(screen.getByRole('button', { name: 'a11y go' }));
    expect(viewer.goToPage).toHaveBeenCalledWith(8);
  });
});

describe('SidePanel: PDF/A tab', () => {
  it('opens the conversion dialog and reads the working bytes', async () => {
    openEditable();
    renderPanel('tools.pdfa-check');
    await userEvent.click(screen.getByRole('button', { name: 'convert' }));
    expect(actions.openDialog).toHaveBeenCalledWith('pdfa');
    expect(seen('pdfa').read).toBe(actions.currentBytes);
  });
});

describe('SidePanel: forms tab', () => {
  it('wires detection, review and filling to the shell', async () => {
    openEditable();
    renderPanel('tools.form-fields');
    expect(screen.getByLabelText('forms panel').dataset.canEdit).toBe('true');
    await userEvent.click(screen.getByRole('button', { name: 'detect' }));
    expect(actions.startFormDetect).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole('button', { name: 'apply' }));
    expect(actions.applyFormDetect).toHaveBeenCalledTimes(1);
    act(() => call('forms', 'onFill', 'name' as never, true as never));
    expect(actions.fillField).toHaveBeenCalledWith('name', true);
    await userEvent.click(screen.getByRole('button', { name: 'forms go' }));
    expect(viewer.goToPage).toHaveBeenCalledWith(2);
  });
});

describe('SidePanel: the form behind the fields', () => {
  it('leads back to the fields when it is cancelled', async () => {
    openEditable();
    openForm('form-fields');
    renderPanel('tools.form-fields', CONTEXT);
    expect(screen.queryByLabelText('forms panel')).toBeNull();
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(dialogsStore.get().dialogSpec).toBeNull();
    expect(screen.getByLabelText('forms panel')).toBeTruthy();
  });
});

describe('SidePanel: words typed in a panel', () => {
  const write = (panel: string, id: string, value: unknown) =>
    act(() => void call(panel, 'onTyped', id, value));

  it('hands them back to the same panel of the same document only', () => {
    const first = openEditable();
    renderPanel('panel.comments');
    write('comments', 'reply:m1', 'Half');
    act(() => openRightPanel('panel.history'));
    act(() => openRightPanel('panel.comments'));
    expect(seen('comments').typed).toEqual({ 'reply:m1': 'Half' });

    const file = { name: 'b.pdf', bytes: new Uint8Array([2]), sha256: 'b', pageCount: 1 };
    act(() => void session.openDocument(file));
    expect(session.active?.id).not.toBe(first.id);
    expect(seen('comments').typed).toBeUndefined();
    act(() => session.setActive(first.id));
    expect(seen('comments').typed).toEqual({ 'reply:m1': 'Half' });
  });

  it.each([
    ['tools.accessibility', 'accessibility'],
    ['tools.pdfa-check', 'pdfa'],
    ['tools.compare', 'compare'],
  ] as const)('keeps them for %s', async (command, panel) => {
    openEditable();
    renderPanel(command);
    await waitFor(() => expect(captured[panel]).toBeDefined());
    write(panel, 'field', 'mine');
    expect(seen(panel).typed).toEqual({ field: 'mine' });
    write(panel, 'field', undefined);
    expect(seen(panel).typed).toEqual({});
  });
});

describe('SidePanel: redaction', () => {
  describe('started in the strip of a narrow window', () => {
    function erase() {
      openEditable();
      coreStore.set({ compactViewport: true });
      selectTool('redact');
      const { promise, resolve, reject } = Promise.withResolvers<typeof RESULT>();
      openForm('redact', () => promise);
      renderPanel(null, CONTEXT);
      return { settle: resolve, fail: reject };
    }

    it('works without a panel over the page, and opens none when it is done', async () => {
      actions.dialogResult.mockImplementation(async () => operationDialogDone());
      const { settle } = erase();
      await waitFor(() => expect(dialogsStore.get().dialogRun).not.toBeNull());
      expect(screen.queryByRole('dialog')).toBeNull();
      await act(async () => settle(RESULT));
      await waitFor(() => expect(actions.dialogResult).toHaveBeenCalledWith(RESULT));
      expect(shellStore.get().rightPanel.command).toBeNull();
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('opens the panel with the reason when it fails', async () => {
      const { fail } = erase();
      await waitFor(() => expect(dialogsStore.get().dialogRun).not.toBeNull());
      await act(async () => fail(new Error('broken')));
      await waitFor(() => expect(shellStore.get().rightPanel.command).toBe('tools.redact'));
      expect(await screen.findByRole('alert')).toBeTruthy();
    });
  });

  it('keeps its sheet while the areas are erased: its close button is the same one all along', async () => {
    openEditable();
    coreStore.set({ compactViewport: true });
    selectTool('redact');
    openForm('redact', () => new Promise(() => {}));
    renderPanel('tools.redact', CONTEXT);
    const close = await screen.findByRole('button', { name: 'Close panel' });
    act(dismissOperationDialog);
    expect(screen.getByLabelText('redaction panel')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Close panel' })).toBe(close);
  });

  it('shows the marked areas for the armed tool and for the panel that was asked for', () => {
    openEditable();
    renderPanel(null);
    act(() => selectTool('redact'));
    expect(screen.getByLabelText('redaction panel').dataset.canEdit).toBe('true');
    expect(seen('redaction').actions).toBe(actions);
    act(() => selectTool('select'));
    expect(screen.queryByLabelText('redaction panel')).toBeNull();
    act(() => openRightPanel('tools.redact'));
    expect(screen.getByLabelText('redaction panel')).toBeTruthy();
  });
});
