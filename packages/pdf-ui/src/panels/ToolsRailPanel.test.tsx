// @vitest-environment happy-dom
/**
 * The tools rail: tool groups that fold open and shut (page, export and signing tools open by
 * default), each tool reaching the shell by the route it is wired to, the simple mode's subset
 * of groups, and the inline runner that replaces the rail while a tool is open: a way back, the
 * tool's own settings, and its result handed to the shell.
 */

import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createTranslator } from 'pdf-shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OperationDialogSpec, OperationRunContext, OpRunResult } from '../dialogs/types';
import { ToolsRailPanel, type ToolsRailPanelProps } from './ToolsRailPanel';

afterEach(cleanup);

const t = createTranslator('en');

function show(props: Partial<ToolsRailPanelProps> = {}) {
  const handlers = {
    onSelectTool: vi.fn(),
    onBackToTools: vi.fn(),
    onResult: vi.fn(),
    onOpenDialog: vi.fn(),
    onPageAction: vi.fn(),
    onArmTool: vi.fn(),
    onOpenLibrary: vi.fn(),
    onExportModal: vi.fn(),
  };
  render(<ToolsRailPanel t={t} {...handlers} {...props} />);
  return { ...handlers, user: userEvent.setup() };
}

const group = (name: string) => screen.getByRole('button', { name, expanded: undefined });

describe('ToolsRailPanel: the rail', () => {
  it('opens the page, export and signing groups and keeps security and numbering shut', () => {
    show();
    const state = (title: string) =>
      screen.getByRole('button', { name: title }).getAttribute('aria-expanded');
    // The dock tab above is already called Tools; a second heading would only repeat it.
    expect(screen.queryByRole('heading', { name: 'All tools' })).toBeNull();
    expect(state('Organize pages')).toBe('true');
    expect(state('Convert and export')).toBe('true');
    expect(state('Fill and sign')).toBe('true');
    expect(state('Security and redaction')).toBe('false');
    expect(state('Numbering and watermark')).toBe('false');
    expect(screen.getByRole('button', { name: 'Rotate pages' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Protect with password' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add watermark' })).toBeNull();
  });

  it('folds a group shut and a shut group open again', async () => {
    const { user } = show();
    await user.click(group('Organize pages'));
    expect(group('Organize pages').getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('button', { name: 'Rotate pages' })).toBeNull();

    await user.click(group('Security and redaction'));
    expect(group('Security and redaction').getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('button', { name: 'Protect with password' })).toBeTruthy();
    await user.click(group('Numbering and watermark'));
    expect(screen.getByRole('button', { name: 'Add watermark' })).toBeTruthy();
  });

  it('lists the tools of each group, the export options marked as new', async () => {
    const { user } = show();
    await user.click(group('Security and redaction'));
    await user.click(group('Numbering and watermark'));
    const titles = (name: string) => {
      const section = screen.getByRole('button', { name }).parentElement as HTMLElement;
      return within(section)
        .getAllByRole('button')
        .slice(1)
        .map((button) => button.textContent);
    };
    expect(titles('Organize pages')).toEqual([
      'Rotate pages',
      'Delete pages',
      'Extract pages',
      'Split document',
      'Add document',
    ]);
    expect(titles('Convert and export')).toEqual([
      'Export options',
      'Reduce file size',
      'Export pages as images',
      'Export text',
      'Export to Word, Excel or CSV',
      'Save as PDF/A',
    ]);
    expect(titles('Fill and sign')).toEqual(['Sign document', 'Fill form fields', 'Add form field']);
    expect(titles('Security and redaction')).toEqual([
      'Protect with password',
      'Remove password',
      'Sanitize document',
      'Permanent redaction',
    ]);
    expect(titles('Numbering and watermark')).toEqual(['Page numbers and headers/footers', 'Add watermark']);
  });

  it('sends page actions, the export modal and the tool library to the shell', async () => {
    const { user, onPageAction, onExportModal, onOpenLibrary, onSelectTool } = show();
    await user.click(screen.getByRole('button', { name: 'Rotate pages' }));
    await user.click(screen.getByRole('button', { name: 'Delete pages' }));
    expect(onPageAction.mock.calls).toEqual([[{ kind: 'rotate', direction: 'right' }], [{ kind: 'delete' }]]);

    await user.click(screen.getByRole('button', { name: /Export options/ }));
    expect(onExportModal).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', { name: 'Search all commands (Ctrl+K)' }));
    expect(onOpenLibrary).toHaveBeenCalledOnce();
    expect(onSelectTool).not.toHaveBeenCalled();
  });

  it('selects the tool a row names, arming the redaction tool first', async () => {
    const { user, onSelectTool, onArmTool, onOpenDialog } = show();
    await user.click(group('Security and redaction'));
    await user.click(group('Numbering and watermark'));
    const rows: [string, string][] = [
      ['Extract pages', 'extract-pages'],
      ['Split document', 'split'],
      ['Add document', 'add-document'],
      ['Reduce file size', 'compress'],
      ['Export pages as images', 'export-images'],
      ['Export text', 'export-text'],
      ['Export to Word, Excel or CSV', 'export-office'],
      ['Save as PDF/A', 'pdfa'],
      ['Sign document', 'sign'],
      ['Fill form fields', 'form-fields'],
      ['Add form field', 'form-create-field'],
      ['Protect with password', 'protect'],
      ['Remove password', 'unlock'],
      ['Sanitize document', 'sanitize'],
      ['Page numbers and headers/footers', 'page-numbers'],
      ['Add watermark', 'watermark'],
    ];
    for (const [title] of rows) await user.click(screen.getByRole('button', { name: title }));
    expect(onSelectTool.mock.calls).toEqual(rows.map(([, id]) => [id]));
    expect(onArmTool).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: 'Permanent redaction' }));
    expect(onArmTool).toHaveBeenCalledExactlyOnceWith('redact');
    expect(onSelectTool).toHaveBeenLastCalledWith('redact');
    expect(onOpenDialog).not.toHaveBeenCalled();
  });

  it('opens the tool as a dialog when the shell has no inline runner', async () => {
    const { user, onOpenDialog } = show({ onSelectTool: undefined });
    await user.click(screen.getByRole('button', { name: 'Split document' }));
    expect(onOpenDialog).toHaveBeenCalledExactlyOnceWith('split');
  });

  it('offers only the groups the mode keeps', () => {
    show({ visibleGroups: ['pages', 'sign'] });
    expect(screen.getByRole('button', { name: 'Organize pages' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Fill and sign' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Convert and export' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Security and redaction' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Numbering and watermark' })).toBeNull();
  });
});

const REPORT = {
  pageCount: 3,
  inputBytes: 10,
  outputBytes: 12,
  engine: 'mupdf' as const,
  incremental: true,
  steps: [],
  // A warning, so that the result is read before it is applied.
  notes: [{ kind: 'warning' as const, key: 'op.note.stamp.noPrint' as const }],
};
const RESULT: OpRunResult = {
  files: [{ name: 'a.pdf', bytes: new Uint8Array(), mime: 'application/pdf' }],
  report: REPORT,
};

const SPEC: OperationDialogSpec = {
  id: 'probe',
  titleKey: 'op.scope',
  introKey: 'redact.intro',
  confirmKey: 'op.result.download',
  resultKind: 'replace',
  fields: [],
  run: async () => RESULT,
};

const CONTEXT: OperationRunContext = {
  bytes: new Uint8Array(),
  pageCount: 3,
  name: 'a.pdf',
  currentPage: 0,
  selectedPages: [],
  t,
};

describe('ToolsRailPanel: the inline runner', () => {
  it('replaces the rail with the tool, named by its title, and goes back to the rail', async () => {
    const { user, onBackToTools } = show({ activeSpec: SPEC, context: CONTEXT });
    const runner = screen.getByRole('region', { name: 'Page range' });
    expect(within(runner).getByRole('heading', { name: 'Page range' })).toBeTruthy();
    expect(
      within(runner).getByText(
        'Text and graphics in marked areas are permanently deleted from the document.',
      ),
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Organize pages' })).toBeNull();

    await user.click(within(runner).getByRole('button', { name: 'Back to all tools' }));
    expect(onBackToTools).toHaveBeenCalledOnce();
    await user.click(within(runner).getByRole('button', { name: 'Cancel' }));
    expect(onBackToTools).toHaveBeenCalledTimes(2);
  });

  it('puts the focus on the open tool’s title, and back on the tool’s row once it is closed', async () => {
    const at = (spec: OperationDialogSpec | null) => (
      <ToolsRailPanel t={t} activeSpec={spec} context={CONTEXT} onBackToTools={vi.fn()} />
    );
    const titled = (id: string, titleKey: OperationDialogSpec['titleKey']) => ({ ...SPEC, id, titleKey });
    const user = userEvent.setup();
    const { rerender } = render(at(null));
    expect(document.activeElement).toBe(document.body);
    rerender(at(titled('split', 'split.title')));
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'Split document' }));

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    rerender(at(null));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Split document' }));

    // The watermark's group is folded: the panel's first control stands in for its row.
    rerender(at(titled('watermark', 'watermark.title')));
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    rerender(at(null));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Organize pages' }));
  });

  it('leaves the focus where the user put it while a tool opens or closes', () => {
    const at = (spec: OperationDialogSpec | null) => (
      <>
        <button type="button">elsewhere</button>
        <ToolsRailPanel t={t} activeSpec={spec} context={CONTEXT} />
      </>
    );
    const { rerender } = render(at(SPEC));
    const elsewhere = screen.getByRole('button', { name: 'elsewhere' });
    elsewhere.focus();
    rerender(at(null));
    expect(document.activeElement).toBe(elsewhere);
  });

  it('runs the tool and hands its result to the shell', async () => {
    const { user, onResult, onBackToTools } = show({ activeSpec: SPEC, context: CONTEXT });
    await user.click(screen.getByRole('button', { name: 'Download' }));
    await user.click(await screen.findByRole('button', { name: 'Apply to document' }));
    expect(onResult).toHaveBeenCalledExactlyOnceWith(RESULT);
    // Going back as well would cancel the apply that has just started.
    expect(onBackToTools).not.toHaveBeenCalled();
  });

  it('tells the shell while the tool runs, and that the run was dropped when the panel goes away', async () => {
    const onRunningChange = vi.fn();
    const onRunDropped = vi.fn();
    const spec: OperationDialogSpec = { ...SPEC, run: () => new Promise(() => undefined) };
    const { user } = show({ activeSpec: spec, context: CONTEXT, onRunningChange, onRunDropped });
    await user.click(screen.getByRole('button', { name: 'Download' }));
    expect(onRunningChange).toHaveBeenLastCalledWith(true);
    cleanup();
    expect(onRunningChange).toHaveBeenLastCalledWith(false);
    expect(onRunDropped).toHaveBeenCalledOnce();
  });

  it('keeps the tool open as the reader moves on: a field seeded from the page follows it until it is edited', async () => {
    const spec: OperationDialogSpec = {
      ...SPEC,
      initialValues: (context) => ({ page: `page ${context.currentPage + 1}` }),
      fields: [{ kind: 'text', id: 'page', labelKey: 'op.scope', defaultValue: '' }],
    };
    const handlers = { onBackToTools: vi.fn(), onResult: vi.fn() };
    const view = render(
      <ToolsRailPanel t={t} activeSpec={spec} context={{ ...CONTEXT, currentPage: 4 }} {...handlers} />,
    );
    const box = () => screen.getByRole('textbox', { name: 'Page range' }) as HTMLInputElement;
    expect(box().value).toBe('page 5');

    view.rerender(
      <ToolsRailPanel t={t} activeSpec={spec} context={{ ...CONTEXT, currentPage: 8 }} {...handlers} />,
    );
    expect(box().value).toBe('page 9');

    await userEvent.clear(box());
    await userEvent.type(box(), 'mine');
    view.rerender(
      <ToolsRailPanel t={t} activeSpec={spec} context={{ ...CONTEXT, currentPage: 1 }} {...handlers} />,
    );
    expect(box().value).toBe('mine');
  });

  it('shows the rail when there is a tool but no document to run it on, or a document but no tool', () => {
    const first = render(<ToolsRailPanel t={t} activeSpec={SPEC} context={null} />);
    expect(screen.getByRole('button', { name: 'Organize pages' })).toBeTruthy();
    first.unmount();
    render(<ToolsRailPanel t={t} activeSpec={null} context={CONTEXT} />);
    expect(screen.getByRole('button', { name: 'Organize pages' })).toBeTruthy();
  });
});
