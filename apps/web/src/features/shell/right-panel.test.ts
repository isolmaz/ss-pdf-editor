/** What the right panel is named after, and what Shift+F4 makes of it. */

import { DIALOG_IDS, dialogById } from 'pdf-ui/ui';
import { beforeEach, describe, expect, it } from 'vitest';
import { recordingHost } from '../../command-host.fixtures';
import { buildCommands } from '../../commands';
import { coreStore, initialCoreState, selectTool } from '../core/core-store';
import { initialSelectionState, selectionStore } from '../selection/selection-store';
import { initialTextToolState, paragraphRefused, textToolStore } from '../selection/text-tool-store';
import { panelOfDialog, toggleRightPanel } from './right-panel';
import { initialShellState, setTask, shellStore } from './shell-store';

/** The tool opens the panel of the fields; this form is behind a button there, whose name it has. */
const BEHIND_A_PANEL = ['form-fields'];

describe('the name of a form', () => {
  it('is the name of its tool', async () => {
    const tools = buildCommands(recordingHost().host);
    const forms = DIALOG_IDS.filter((id) => panelOfDialog(id) !== undefined && !BEHIND_A_PANEL.includes(id));
    const named = await Promise.all(forms.map(async (id) => [id, (await dialogById(id))?.titleKey] as const));
    expect(named).toEqual(
      forms.map((id) => [id, tools.find((tool) => tool.id === panelOfDialog(id))?.labelKey]),
    );
  });
});

describe('toggleRightPanel', () => {
  beforeEach(() => {
    coreStore.set({ ...initialCoreState(), compactViewport: false });
    selectionStore.set(initialSelectionState());
    textToolStore.set(initialTextToolState());
    shellStore.set(initialShellState());
  });
  /** The panel that is asked for, and whether the settings that stand there by themselves are closed. */
  const press = () => {
    toggleRightPanel();
    const { rightPanel, settingsClosed } = shellStore.get();
    return [rightPanel.command, settingsClosed];
  };
  const subjects: readonly (readonly [string, () => void, string])[] = [
    ['an armed tool', () => selectTool('highlight'), 'tools.highlight'],
    ['a selected mark', () => selectionStore.set({ selectedKeys: ['annotation:a:0'] }), 'edit.delete-mark'],
    [
      'a paragraph',
      () => {
        selectTool('text');
        paragraphRefused('textedit.reason.type3');
      },
      'tools.text-edit',
    ],
  ];

  it.each(subjects)('closes the settings of %s beside the page, and brings them back', (_name, choose) => {
    choose();
    expect(press()).toEqual([null, true]);
    expect(press()).toEqual([null, false]);
  });

  it.each(subjects)('opens the settings of %s over the page of a narrow window', (_name, choose, panel) => {
    coreStore.set({ compactViewport: true });
    choose();
    expect(press()).toEqual([panel, false]);
    expect(press()).toEqual([null, true]);
  });

  it('opens the comments where nothing has settings', () => {
    expect(press()[0]).toBe('panel.comments');
    expect(press()[0]).toBeNull();
    // The text tool has none before a paragraph is pointed at, and the organiser covers the marks.
    selectTool('text');
    expect(press()[0]).toBe('panel.comments');
    shellStore.set(initialShellState());
    setTask('pages');
    selectionStore.set({ selectedKeys: ['annotation:a:0'] });
    expect(press()[0]).toBe('panel.comments');
  });
});
