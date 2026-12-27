/**
 * The command list: each entry must do exactly what its id says (a menu item that opens the
 * wrong dialog is invisible to every other test) and be disabled for the states the host reports.
 */

import { createTranslator, loadLocale } from 'pdf-shared';
import type { Command } from 'pdf-ui';
import type { CanvasToolId } from 'pdf-ui/tools';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { type Call, recordingHost } from './command-host.fixtures';
import { buildCommands, type CommandHost, SOURCE_URL, STANDALONE_COMMAND_IDS } from './commands';
import { PLACED_COMMANDS, TASKS } from './task-table';

const dialog = (id: string): Call => ['openDialog', id];
const tool = (id: CanvasToolId): Call => ['armTool', id];

/** What running each command must ask of the host, for a document at 100% zoom with the select tool armed. */
const EXPECTED: Readonly<Record<string, Call>> = {
  'file.new': dialog('new-document'),
  'file.open': ['openFile'],
  'file.merge': dialog('merge-files'),
  'file.convert': dialog('convert-to-pdf'),
  'file.repair': dialog('repair'),
  'file.save': ['save'],
  'file.export': ['exportDocument'],
  'file.add': dialog('add-document'),
  'file.batch': ['openBatch'],
  'file.create-images': dialog('images-to-pdf'),
  'file.scan': dialog('scan-camera'),
  'file.print': ['print'],
  'file.close': ['closeTab'],
  'edit.undo': ['undo'],
  'edit.redo': ['redo'],
  'edit.select-all-pages': ['selectAllPages'],
  'edit.clear-selection': ['clearSelection'],
  'edit.delete-mark': ['deleteMarkSelection'],
  'edit.select-all-marks': ['selectAllMarks'],
  'edit.find-replace': dialog('find-replace'),
  'edit.rename': ['rename'],
  'view.zoom-in': ['setZoom', 1.1],
  'view.zoom-out': ['setZoom', 0.9],
  'view.zoom-reset': ['setZoom', 1],
  'view.fit-width': ['setZoom', 'page-width'],
  'view.fit-page': ['setZoom', 'page-fit'],
  'view.single': ['setSpread', 'single'],
  'view.book': ['setSpread', 'book'],
  'view.fullscreen': ['toggleFullscreen'],
  'view.reading': ['toggleReading'],
  'view.magnifier': ['toggleMagnifier'],
  'view.snapshot': ['openSnapshot'],
  'view.layers': ['openLeftTab', 'layers'],
  'view.outline': ['openLeftTab', 'outline'],
  'view.left-dock': ['toggleLeftDock'],
  'view.right-dock': ['toggleRightPanel'],
  'page.rotate-left': ['pageAction', { kind: 'rotate', direction: 'left' }],
  'page.rotate-right': ['pageAction', { kind: 'rotate', direction: 'right' }],
  'page.duplicate': ['pageAction', { kind: 'duplicate' }],
  'page.delete': ['pageAction', { kind: 'delete' }],
  'page.organize': ['openOrganize'],
  'page.extract': dialog('extract-pages'),
  'page.insert': dialog('insert-pages'),
  'page.replace': dialog('replace-pages'),
  'page.split': dialog('split'),
  'page.reverse': ['pageAction', { kind: 'reverse' }],
  'page.remove-blank': dialog('remove-blank-pages'),
  'page.split-two-up': dialog('split-two-up'),
  'page.boxes': dialog('page-boxes'),
  'page.deskew': dialog('deskew'),
  'page.labels': dialog('page-labels'),
  'tools.numbering': dialog('page-numbers'),
  'tools.watermark': dialog('watermark'),
  'tools.optimize': dialog('compress'),
  'tools.redact': tool('redact'),
  'tools.security': dialog('protect'),
  'tools.unlock': dialog('unlock'),
  'tools.sanitize': dialog('sanitize'),
  'tools.properties': dialog('properties'),
  'tools.export-images': dialog('export-images'),
  'tools.export-text': dialog('export-text'),
  'tools.export-office': dialog('export-office'),
  'tools.pdfa': dialog('pdfa'),
  'tools.pdfa-check': ['openPanel', 'tools.pdfa-check'],
  'tools.outline-edit': dialog('outline-edit'),
  'tools.impose': dialog('impose'),
  'tools.ocr': dialog('ocr'),
  'tools.select': tool('select'),
  'tools.hand': tool('hand'),
  'tools.highlight': tool('highlight'),
  'tools.text-edit': tool('text'),
  'tools.underline': tool('underline'),
  'tools.strikeout': tool('strikeout'),
  'tools.squiggly': tool('squiggly'),
  'tools.ink': tool('ink'),
  'tools.shapes': tool('shapes'),
  'tools.note': tool('note'),
  'tools.link': tool('link'),
  'tools.image-edit': dialog('image-edit'),
  'tools.measure-distance': ['measure', 'distance'],
  'tools.measure-perimeter': ['measure', 'perimeter'],
  'tools.measure-area': ['measure', 'area'],
  'tools.compare': ['openPanel', 'tools.compare'],
  'tools.accessibility': ['openPanel', 'tools.accessibility'],
  'tools.sign': dialog('sign'),
  'tools.signature-simple': ['openSignature'],
  'tools.image-add': ['addImage'],
  'tools.form-fields': ['openPanel', 'tools.form-fields'],
  'tools.form-create': dialog('form-create-field'),
  'tools.form-detect': ['detectFormFields'],
  'tools.form-data': dialog('form-data'),
  'tools.xfa-fill': ['openXfaForm'],
  'tools.xfa-remove': dialog('xfa-remove'),
  'tools.xfa-flatten': dialog('xfa-flatten'),
  'tools.xfa-data': dialog('xfa-data'),
  'tools.redaction-audit': ['openPanel', 'tools.redaction-audit'],
  'settings.open': ['openSettings'],
  'settings.theme.light': ['setTheme', 'light'],
  'settings.theme.dark': ['setTheme', 'dark'],
  'settings.theme.system': ['setTheme', 'system'],
  'settings.sensitive-session': ['toggleSensitiveSession'],
  'settings.purge-document': ['purgeActiveDocument'],
  'help.palette': ['openLibrary'],
  'help.shortcuts': ['showShortcuts'],
  'help.offline': ['checkOffline'],
  'help.prepare-offline': ['prepareOfflinePackages'],
  'panel.attachments': ['openLeftTab', 'attachments'],
  'panel.signatures': ['openLeftTab', 'signatures'],
  'panel.comments': ['openPanel', 'panel.comments'],
  'panel.history': ['openPanel', 'panel.history'],
  'tools.freetext': tool('freetext'),
};

const byId = (commands: readonly Command[], id: string): Command => {
  const found = commands.find((command) => command.id === id);
  if (found === undefined) throw new Error(`no command ${id}`);
  return found;
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('buildCommands', () => {
  it('lists each id once, and exactly the ids this table knows (plus the source link)', () => {
    const ids = buildCommands(recordingHost().host).map((command) => command.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect([...ids].sort()).toEqual([...Object.keys(EXPECTED), 'help.source'].sort());
  });

  it('runs, for every command, exactly the host call its id names', () => {
    for (const [id, expected] of Object.entries(EXPECTED)) {
      const { host, calls } = recordingHost();
      byId(buildCommands(host), id).run();
      expect(calls, id).toEqual([expected]);
    }
  });

  describe('in each language', () => {
    beforeAll(async () => {
      await loadLocale('tr');
      await loadLocale('en');
    });

    it.each(['tr', 'en'] as const)('gives no two commands of a menu the same %s label', (locale) => {
      const translate = createTranslator(locale);
      const commands = buildCommands(recordingHost({ t: translate }).host);
      const seen = new Map<string, string>();
      for (const command of commands) {
        const key = `${command.group}/${translate(command.labelKey)}`;
        expect(seen.get(key), `${command.id} repeats the label of ${seen.get(key)}`).toBeUndefined();
        seen.set(key, command.id);
      }
    });

    it.each(['tr', 'en'] as const)('never prints a command shortcut inside its %s label', (locale) => {
      const translate = createTranslator(locale);
      const commands = buildCommands(recordingHost({ t: translate }).host);
      const withShortcut = commands.filter((command) => command.shortcut !== undefined);
      // The Help menu's library entry must not read "Tüm araçlar (Ctrl+K) Ctrl+K".
      expect(withShortcut.map((command) => command.id)).toContain('help.palette');
      for (const command of withShortcut) {
        const label = translate(command.labelKey);
        expect(label, command.id).not.toMatch(/Ctrl|⌘|Alt\+|Shift\+/);
        const shortcut = command.shortcut as string;
        // A single tool letter is a substring of many labels ("Hand"), so for it the printed form
        // that matters is the parenthesised one the tool row's tooltip uses.
        expect(label, command.id).not.toContain(shortcut.length === 1 ? `(${shortcut})` : shortcut);
      }
      expect(translate(byId(commands, 'help.palette').labelKey)).toBe(
        locale === 'tr' ? 'Tüm araçlar' : 'All tools',
      );
    });

    it.each(['tr', 'en'] as const)(
      'tells more in the description of a tool than its %s name says',
      (locale) => {
        const translate = createTranslator(locale);
        const commands = buildCommands(recordingHost({ t: translate }).host);
        // Words are compared by their first four letters, so that "çizim" and "çizin" count as one.
        const stems = (text: string) =>
          text
            .toLocaleLowerCase(locale)
            .split(/[^\p{L}\p{N}]+/u)
            .filter((word) => word.length > 3)
            .map((word) => word.slice(0, 4));
        const repeated = [...TASKS.flatMap((task) => task.tools), ...PLACED_COMMANDS]
          .filter((entry) => {
            if (entry.descriptionKey === undefined) return false;
            const name = stems(translate(byId(commands, entry.id).labelKey));
            return stems(translate(entry.descriptionKey)).every((stem) => name.includes(stem));
          })
          .map((entry) => entry.id);
        expect(repeated).toEqual([]);
      },
    );

    it('names the three zoom entries by what each one does', () => {
      const labels = (locale: 'tr' | 'en') => {
        const translate = createTranslator(locale);
        const commands = buildCommands(recordingHost().host);
        return ['view.zoom-in', 'view.zoom-out', 'view.zoom-reset'].map((id) =>
          translate(byId(commands, id).labelKey),
        );
      };
      expect(labels('tr')).toEqual(['Yakınlaştır', 'Uzaklaştır', 'Gerçek boyut (%100)']);
      expect(labels('en')).toEqual(['Zoom in', 'Zoom out', 'Actual size (100%)']);
    });
  });

  it('opens the source repository in a new tab without handing it the opener', () => {
    const opened: unknown[][] = [];
    vi.stubGlobal('window', { open: (...args: unknown[]) => opened.push(args) });
    byId(buildCommands(recordingHost().host), 'help.source').run();
    expect(opened).toEqual([[SOURCE_URL, '_blank', 'noopener,noreferrer']]);
  });

  it('zooms in and out to the standard stops, never past 400% or under 25%', () => {
    const zoomed = (id: string, zoom: number) => {
      const { host, calls } = recordingHost({ zoom: () => zoom });
      byId(buildCommands(host), id).run();
      return calls[0]?.[1];
    };
    expect(zoomed('view.zoom-in', 0.65)).toBe(0.67);
    expect(zoomed('view.zoom-in', 0.9)).toBe(1);
    expect(zoomed('view.zoom-out', 1)).toBe(0.9);
    expect(zoomed('view.zoom-in', 3.9)).toBe(4);
    expect(zoomed('view.zoom-in', 4)).toBe(4);
    expect(zoomed('view.zoom-out', 0.3)).toBe(0.25);
    expect(zoomed('view.zoom-out', 0.25)).toBe(0.25);
  });

  it('puts an armed tool away when its command runs again, and arms it otherwise', () => {
    for (const [id, name] of [
      ['tools.highlight', 'highlight'],
      ['tools.text-edit', 'text'],
      ['tools.hand', 'hand'],
    ] as const) {
      const armed = recordingHost({ activeTool: name });
      byId(buildCommands(armed.host), id).run();
      expect(armed.calls, id).toEqual([tool('select')]);
      const other = recordingHost({ activeTool: name === 'hand' ? 'ink' : 'hand' });
      byId(buildCommands(other.host), id).run();
      expect(other.calls, id).toEqual([tool(name)]);
    }
  });

  it('answers the optional host callbacks with nothing when the host has none', () => {
    const { host, calls } = recordingHost({ detectFormFields: undefined, openXfaForm: undefined });
    const commands = buildCommands(host);
    byId(commands, 'tools.form-detect').run();
    byId(commands, 'tools.xfa-fill').run();
    expect(calls).toEqual([]);
    expect(byId(commands, 'tools.form-detect').disabled).toBe(true);
  });

  it('disables document commands without a document, and edits when editing is not allowed', () => {
    const none = buildCommands(recordingHost({ hasDocument: false, canEdit: false }).host);
    for (const id of [
      'file.close',
      'view.zoom-in',
      'view.outline',
      'page.organize',
      'tools.pdfa-check',
      'tools.xfa-fill',
    ]) {
      expect(byId(none, id).disabled, id).toBe(true);
    }
    for (const id of ['page.split', 'page.deskew', 'tools.ocr', 'tools.impose', 'tools.measure-area']) {
      expect(byId(none, id).disabled, id).toBe(true);
    }
    // Starting a document, help and settings never need one.
    for (const id of ['file.new', 'file.open', 'help.shortcuts', 'help.palette', 'settings.open']) {
      expect(byId(none, id).disabled, id).toBeFalsy();
    }

    const viewing = buildCommands(recordingHost({ canEdit: false }).host);
    expect(byId(viewing, 'view.zoom-in').disabled).toBeFalsy();
    expect(byId(viewing, 'tools.ocr').disabled).toBe(true);
    expect(byId(viewing, 'page.deskew').disabled).toBe(true);
    // Redaction rewrites the file: a protected (read-only) tab refuses it from the tool library
    // exactly as the tool row does.
    expect(byId(viewing, 'tools.redact').disabled).toBe(true);
  });

  it('exports in another format wherever Download works, also from a document that cannot be edited', () => {
    const exports = ['file.export', 'tools.export-images', 'tools.export-text', 'tools.export-office'];
    const states = (overrides: Partial<CommandHost>) => {
      const commands = buildCommands(recordingHost(overrides).host);
      return exports.map((id) => [byId(commands, id).disabled, byId(commands, id).disabledReason]);
    };
    expect(states({ canEdit: false })).toEqual(exports.map(() => [false, undefined]));
    expect(states({ canExport: false })).toEqual(exports.map(() => [true, 'cmd.reason.notReady']));
  });

  it('follows undo, redo, save and export state, the page selection and the mark selection', () => {
    const idle = buildCommands(
      recordingHost({
        canUndo: false,
        canRedo: false,
        canSave: false,
        canExport: false,
        selectedPages: [],
        selectedMarkCount: 0,
      }).host,
    );
    for (const id of [
      'edit.undo',
      'edit.redo',
      'file.save',
      'file.export',
      'edit.delete-mark',
      'edit.clear-selection',
    ]) {
      expect(byId(idle, id).disabled, id).toBe(true);
    }
    const ready = buildCommands(recordingHost().host);
    for (const id of [
      'edit.undo',
      'edit.redo',
      'file.save',
      'file.export',
      'edit.delete-mark',
      'edit.clear-selection',
    ]) {
      expect(byId(ready, id).disabled, id).toBeFalsy();
    }
  });

  it('never offers to delete every page, and says why', () => {
    const remove = (selectedPages: number[], pageCount: number) =>
      byId(buildCommands(recordingHost({ selectedPages, pageCount }).host), 'page.delete');
    expect(remove([0, 1], 3).disabled).toBeFalsy();
    for (const command of [remove([0, 1, 2], 3), remove([], 1)]) {
      expect(command).toMatchObject({ disabled: true, disabledReason: 'cmd.reason.everyPage' });
    }
  });

  it('keeps the page commands available with no page selected, so they act on the page on screen', () => {
    const ids = [
      'page.rotate-left',
      'page.rotate-right',
      'page.duplicate',
      'page.delete',
      'page.extract',
      'page.replace',
      'page.reverse',
      'page.remove-blank',
      'page.split-two-up',
    ];
    const unselected = buildCommands(recordingHost({ selectedPages: [] }).host);
    for (const id of ids) {
      expect(byId(unselected, id).disabled, id).toBeFalsy();
    }
    // Editing not being allowed still turns them off.
    const viewing = buildCommands(recordingHost({ selectedPages: [], canEdit: false }).host);
    for (const id of ids) {
      expect(byId(viewing, id).disabled, id).toBe(true);
    }
    const { host, calls } = recordingHost({ selectedPages: [] });
    byId(buildCommands(host), 'page.rotate-left').run();
    expect(calls).toEqual([['pageAction', { kind: 'rotate', direction: 'left' }]]);
  });

  it('labels the three measurements as commands that say they measure', () => {
    const commands = buildCommands(recordingHost().host);
    expect(
      ['tools.measure-distance', 'tools.measure-perimeter', 'tools.measure-area'].map(
        (id) => byId(commands, id).labelKey,
      ),
    ).toEqual(['cmd.measureDistance.label', 'cmd.measurePerimeter.label', 'cmd.measureArea.label']);
  });

  it('says why a command is unavailable: no document, no right to edit, nothing selected', () => {
    const reason = (commands: readonly Command[], id: string) => byId(commands, id).disabledReason;
    const none = buildCommands(recordingHost({ hasDocument: false, canEdit: false }).host);
    for (const id of [
      'page.organize',
      'page.rotate-left',
      'edit.rename',
      'edit.find-replace',
      'edit.select-all-pages',
    ]) {
      expect(reason(none, id), id).toBe('cmd.reason.noDocument');
    }
    const viewing = buildCommands(recordingHost({ canEdit: false }).host);
    expect(reason(viewing, 'page.delete')).toBe('cmd.reason.cannotEdit');
    expect(reason(viewing, 'edit.find-replace')).toBe('cmd.reason.cannotEdit');
    expect(reason(viewing, 'edit.clear-selection')).toBe('cmd.reason.cannotEdit');
    expect(reason(viewing, 'edit.delete-mark')).toBe('cmd.reason.cannotEdit');
    expect(reason(viewing, 'tools.form-detect')).toBe('cmd.reason.cannotEdit');

    const idle = buildCommands(
      recordingHost({
        canUndo: false,
        canRedo: false,
        selectedPages: [],
        selectedMarkCount: 0,
        activeTool: 'ink',
      }).host,
    );
    expect(reason(idle, 'edit.undo')).toBe('cmd.reason.nothingToUndo');
    expect(reason(idle, 'edit.redo')).toBe('cmd.reason.nothingToRedo');
    expect(reason(idle, 'edit.clear-selection')).toBe('cmd.reason.noPages');
    expect(reason(idle, 'edit.delete-mark')).toBe('cmd.reason.noMarks');
    expect(reason(idle, 'edit.select-all-marks')).toBe('cmd.reason.selectTool');
    expect(reason(none, 'edit.select-all-marks')).toBe('cmd.reason.noDocument');

    // An available command that needs a document or the right to edit carries no reason, and
    // neither does a disabled one with no reason to give.
    const ready = buildCommands(recordingHost().host);
    for (const id of ['edit.undo', 'edit.redo', 'page.delete', 'edit.rename']) {
      expect(reason(ready, id), id).toBeUndefined();
    }
    const noDetect = buildCommands(recordingHost({ detectFormFields: undefined }).host);
    expect(byId(noDetect, 'tools.form-detect').disabled).toBe(true);
    expect(reason(noDetect, 'tools.form-detect')).toBeUndefined();
  });

  it('keeps the XFA tools for a document with an XFA form, and says so on any other', () => {
    const xfa = ['tools.xfa-fill', 'tools.xfa-flatten', 'tools.xfa-data', 'tools.xfa-remove'];
    const states = (overrides: Partial<CommandHost>) => {
      const commands = buildCommands(recordingHost(overrides).host);
      return xfa.map((id) => [byId(commands, id).disabled === true, byId(commands, id).disabledReason]);
    };
    expect(states({ hasXfa: true })).toEqual(xfa.map(() => [false, undefined]));
    expect(states({ hasXfa: false })).toEqual(xfa.map(() => [true, 'error.no-xfa.message']));
    // No document outranks no form: opening one may bring the form.
    expect(states({ hasXfa: true, hasDocument: false, canEdit: false })).toEqual(
      xfa.map(() => [true, 'cmd.reason.noDocument']),
    );
  });

  it('says why a file cannot be written: no document, protected, not ready yet, or a browser without file access', () => {
    const save = (overrides: Partial<CommandHost>) =>
      byId(buildCommands(recordingHost(overrides).host), 'file.save').disabledReason;
    expect(save({})).toBeUndefined();
    expect(save({ canSave: false })).toBe('cmd.reason.noSaveInPlace');
    expect(save({ canSave: false, canExport: false })).toBe('cmd.reason.notReady');
    expect(save({ canSave: false, canExport: false, readFailed: true })).toBe('inspection.failed');
    expect(save({ canSave: false, canExport: false, protection: 'password' })).toBe('cmd.reason.locked');
    expect(save({ canSave: false, canExport: false, hasDocument: false })).toBe('cmd.reason.noDocument');
  });

  it('checks the measure, theme and tool entries from the host state', () => {
    const commands = buildCommands(
      recordingHost({ measureMode: 'area', theme: 'dark', activeTool: 'ink' }).host,
    );
    expect(byId(commands, 'tools.measure-area').checked).toBe(true);
    expect(byId(commands, 'tools.measure-perimeter').checked).toBe(false);
    expect(byId(commands, 'settings.theme.dark').checked).toBe(true);
    expect(byId(commands, 'settings.theme.system').checked).toBe(false);
    expect(byId(commands, 'tools.ink').checked).toBe(true);
    const perimeter = buildCommands(recordingHost({ measureMode: 'perimeter', theme: 'system' }).host);
    expect(byId(perimeter, 'tools.measure-perimeter').checked).toBe(true);
    expect(byId(perimeter, 'settings.theme.system').checked).toBe(true);
  });

  it('checks the picture tool that placed what the pointer carries', () => {
    const checked = (stamp: CommandHost['stamp']) => {
      const commands = buildCommands(recordingHost({ stamp }).host);
      return ['tools.signature-simple', 'tools.image-add'].map((id) => byId(commands, id).checked);
    };
    expect(checked('signature')).toEqual([true, false]);
    expect(checked('initials')).toEqual([true, false]);
    expect(checked('image')).toEqual([false, true]);
    expect(checked(null)).toEqual([false, false]);
  });
});

describe('standalone commands', () => {
  it('names the commands that need no document, and each of them is available without one', () => {
    const none = buildCommands(recordingHost({ hasDocument: false, canEdit: false }).host);
    const available = none.filter((command) => command.disabled !== true).map((command) => command.id);
    expect([...STANDALONE_COMMAND_IDS].filter((id) => !available.includes(id))).toEqual([]);
    for (const id of ['file.new', 'file.open', 'file.merge', 'settings.open', 'help.shortcuts']) {
      expect(STANDALONE_COMMAND_IDS.has(id), id).toBe(true);
    }
  });
});

describe('removing the password', () => {
  const unlock = (overrides: Partial<CommandHost>) => {
    const { host, calls } = recordingHost(overrides);
    return { command: byId(buildCommands(host), 'tools.unlock'), calls };
  };

  it('makes an unlocked copy of a document opened with its password, which is read-only here', () => {
    const { command, calls } = unlock({ protection: 'password', canEdit: false });
    expect(command.disabled).toBe(false);
    command.run();
    expect(calls).toEqual([['unlockCopy']]);
  });

  it('asks for the password of a document that only restricts what may be done with it', () => {
    const { command, calls } = unlock({ protection: 'permissions' });
    expect(command.disabled).toBe(false);
    command.run();
    expect(calls).toEqual([dialog('unlock')]);
    const busy = unlock({ protection: 'permissions', canEdit: false }).command;
    expect([busy.disabled, busy.disabledReason]).toEqual([true, 'cmd.reason.cannotEdit']);
  });

  it('is off for a document without protection, and says so', () => {
    const { command } = unlock({ protection: 'none' });
    expect([command.disabled, command.disabledReason]).toEqual([true, 'cmd.reason.notProtected']);
    const none = unlock({ protection: 'none', hasDocument: false, canEdit: false }).command;
    expect([none.disabled, none.disabledReason]).toEqual([true, 'cmd.reason.noDocument']);
  });
});

describe('a command that is off', () => {
  const nothing = { selectedPages: [], selectedMarkCount: 0, canUndo: false, canRedo: false };
  const noDocument = { ...nothing, hasDocument: false, canEdit: false, canSave: false, canExport: false };
  it.each<[string, Partial<CommandHost>]>([
    ['without a document', noDocument],
    ['in a document with nothing selected and nothing to undo', nothing],
    [
      'while the document cannot be written',
      { ...nothing, canEdit: false, canSave: false, canExport: false },
    ],
    ['without XFA and without protection', { hasXfa: false, protection: 'none' }],
    ['in a document opened with a password', { protection: 'password', canEdit: false, canExport: false }],
    ['with another tool active', { activeTool: 'ink' }],
  ])('says why %s', (_state, state) => {
    const off = buildCommands(recordingHost(state).host).filter(({ disabled }) => disabled === true);
    expect(off.length).toBeGreaterThan(0);
    expect(off.filter(({ disabledReason }) => disabledReason === undefined).map(({ id }) => id)).toEqual([]);
  });
});
