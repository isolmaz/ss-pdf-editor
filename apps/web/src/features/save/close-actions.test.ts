// @vitest-environment happy-dom
/**
 * Closing a document: what a discard releases, when the close question is asked and who gets the
 * focus back, and what each answer does.
 */

import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import { SessionStore, type SessionTab } from 'pdf-model';
import type { Translator } from 'pdf-shared';
import type { OperationDialogSpec } from 'pdf-ui/ui';
import { afterEach, beforeEach, describe, expect, it, type Mock, vi } from 'vitest';
import { keepOpenText, openTextOf } from '../annotations/open-text-boxes';
import { coreStore, initialCoreState, operationRunning } from '../core/core-store';
import { toastText } from '../core/toast.fixtures';
import { clearToasts } from '../core/toast-store';
import { dialogsStore, initialDialogsState } from '../dialogs/dialogs-store';
import { initialOpenState, lockTab, openStore } from '../open/open-store';
import { openEdit } from '../selection/text-edit-fixtures';
import { initialTextToolState, paragraphOpened, textToolStore } from '../selection/text-tool-store';
import {
  type CloseHost,
  cancelClose,
  closeTab,
  discardAndClose,
  discardDocument,
  keepOpen,
  saveAndClose,
} from './close-actions';
import { initialSaveState, saveStore } from './save-store';

const mocks = vi.hoisted(() => ({
  dropHandle: vi.fn(),
  handleFor: vi.fn(),
  hasEngineEdits: vi.fn(),
  releaseEngineValues: vi.fn(),
  redactedWordsForgotten: vi.fn(),
}));
vi.mock('../core/handles', () => ({ dropHandle: mocks.dropHandle, handleFor: mocks.handleFor }));
vi.mock('../../operations', () => ({ hasEngineEdits: mocks.hasEngineEdits }));
vi.mock('../annotations/annotations-store', () => ({ releaseEngineValues: mocks.releaseEngineValues }));
vi.mock('../marks/redaction-store', () => ({ redactedWordsForgotten: mocks.redactedWordsForgotten }));

const t = ((key: string) => key) as Translator;
let session: SessionStore;

function open(name = 'a.pdf'): SessionTab {
  return session.openDocument({ name, bytes: new Uint8Array([1]), sha256: name, pageCount: 1 });
}

beforeEach(() => {
  vi.clearAllMocks();
  coreStore.set(initialCoreState());
  clearToasts();
  saveStore.set(initialSaveState());
  dialogsStore.set(initialDialogsState());
  openStore.set(initialOpenState());
  textToolStore.set(initialTextToolState());
  session = new SessionStore();
  mocks.handleFor.mockReturnValue(undefined);
  mocks.hasEngineEdits.mockReturnValue(false);
  document.body.innerHTML = '';
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('discardDocument', () => {
  let forgetTabDraft: Mock<CloseHost['forgetTabDraft']>;
  let host: CloseHost;
  const flush = () => Promise.resolve().then(() => Promise.resolve());

  beforeEach(async () => {
    forgetTabDraft = vi.fn(async () => []);
    host = { session, translator: { current: t }, forgetTabDraft };
    const { draftWrites } = await import('../persistence/persistence-store');
    draftWrites.current = Promise.resolve();
  });

  it('drops the tab from the session and everything the shell keeps for it', async () => {
    const tab = open();
    discardDocument(host, tab.id);
    expect(session.getSnapshot().tabs).toHaveLength(0);
    expect(mocks.dropHandle).toHaveBeenCalledWith(tab.id);
    expect(mocks.releaseEngineValues).toHaveBeenCalledWith(tab.id);
    expect(mocks.redactedWordsForgotten).toHaveBeenCalledWith(tab.id);
    const { draftWrites } = await import('../persistence/persistence-store');
    await draftWrites.current;
    expect(forgetTabDraft).toHaveBeenCalledWith(tab.id);
    expect(toastText()).toBeNull();
  });

  it('forgets the password the closed tab was opened with, and keeps the other tabs’', () => {
    const closed = open('locked.pdf');
    const kept = open('kept.pdf');
    const plain = open('plain.pdf');
    lockTab(closed.id, 'secret');
    lockTab(kept.id, 'other');

    discardDocument(host, closed.id);
    expect([...openStore.get().lockedTabs]).toEqual([[kept.id, 'other']]);
    discardDocument(host, plain.id);
    expect([...openStore.get().lockedTabs]).toEqual([[kept.id, 'other']]);
    discardDocument(host, kept.id);
    expect(openStore.get().lockedTabs.size).toBe(0);
  });

  it('cancels the operation running for the active tab, and only that tab', () => {
    const first = open('a.pdf');
    const second = open('b.pdf');
    const controller = new AbortController();
    coreStore.set({ operation: controller });
    discardDocument(host, first.id);
    expect(controller.signal.aborted).toBe(false);
    discardDocument(host, second.id);
    expect(controller.signal.aborted).toBe(true);
  });

  it('closes the active tab without an operation to cancel', () => {
    const tab = open();
    discardDocument(host, tab.id);
    expect(operationRunning()).toBe(false);
  });

  it('destroys the abandoned engine handle, and reports a handle that would not shut down', async () => {
    const tab = open();
    const destroy = vi.fn(async () => undefined);
    mocks.dropHandle.mockReturnValueOnce({ destroy } as unknown as PdfDocumentHandle);
    discardDocument(host, tab.id);
    expect(destroy).toHaveBeenCalledTimes(1);
    await flush();
    expect(toastText()).toBeNull();

    const other = open('b.pdf');
    mocks.dropHandle.mockReturnValueOnce({
      destroy: async () => {
        throw new Error('stuck');
      },
    } as unknown as PdfDocumentHandle);
    discardDocument(host, other.id);
    await flush();
    expect(toastText()).toBe('notice.engineReleaseFailed');
  });

  it('says that a copy may stay when the vault inventory was incomplete', async () => {
    const tab = open();
    forgetTabDraft.mockResolvedValue(null);
    discardDocument(host, tab.id);
    const { draftWrites } = await import('../persistence/persistence-store');
    await draftWrites.current;
    expect(toastText()).toBe('vault.copyUnchecked');
  });

  it('says so when forgetting the draft failed', async () => {
    const tab = open();
    forgetTabDraft.mockRejectedValue(new Error('quota'));
    discardDocument(host, tab.id);
    const { draftWrites } = await import('../persistence/persistence-store');
    await draftWrites.current;
    expect(toastText()).toBe('error.write-failed.message');
  });
});

describe('closeTab', () => {
  let discardTab: Mock<(id: string) => void>;
  const host = () => ({ session, t, discardTab });

  beforeEach(() => {
    discardTab = vi.fn();
  });

  it.each([
    ['an operation is running', () => coreStore.set({ busy: true })],
    ['a save holds the controller', () => coreStore.set({ operation: new AbortController() })],
    [
      'the operation in the right panel is running',
      () => dialogsStore.set({ dialogRun: { progress: null, stopping: false, stop: null } }),
    ],
  ])('is refused while %s', (_what, arrange) => {
    const tab = open();
    arrange();
    closeTab(host(), tab.id);
    expect(toastText()).toBe('op.busy');
    expect(discardTab).not.toHaveBeenCalled();
    expect(saveStore.get().closeRequest).toBeNull();
  });

  it('closes the tab while an operation form is open and idle', () => {
    const tab = open();
    dialogsStore.set({ dialogSpec: { id: 'compress' } as unknown as OperationDialogSpec });
    closeTab(host(), tab.id);
    expect(discardTab).toHaveBeenCalledWith(tab.id);
    expect(toastText()).toBeNull();
  });

  it('ignores a tab that is gone', () => {
    closeTab(host(), 'gone');
    expect(discardTab).not.toHaveBeenCalled();
    expect(toastText()).toBeNull();
  });

  it('discards a tab with nothing unsaved at once', () => {
    const tab = open();
    mocks.handleFor.mockReturnValue({});
    closeTab(host(), tab.id);
    expect(discardTab).toHaveBeenCalledWith(tab.id);
    expect(saveStore.get().closeRequest).toBeNull();
  });

  it('asks first when the tab holds bytes no file holds, although nothing was edited in it', () => {
    const made = session.openDocument({
      name: 'made.pdf',
      bytes: new Uint8Array([1]),
      sha256: 'made',
      pageCount: 1,
      unwritten: true,
    });

    closeTab(host(), made.id);

    expect(discardTab).not.toHaveBeenCalled();
    expect(saveStore.get().closeRequest).toBe(made.id);
  });

  it('asks first when the tab holds unsaved overlay edits, remembering what had the focus', () => {
    const first = open('a.pdf');
    const second = open('b.pdf');
    session.setOverlays(first.id, { annotations: ['edit'] }, 'ann.engineEdit');
    expect(session.active?.id).toBe(second.id);
    const button = document.body.appendChild(document.createElement('button'));
    button.focus();

    closeTab(host(), first.id);

    expect(discardTab).not.toHaveBeenCalled();
    expect(session.active?.id).toBe(first.id);
    expect(saveStore.get()).toMatchObject({ closeRequest: first.id, closeTrigger: button });
  });

  it('asks first when a text box still has words in it, and forgets them with the document', () => {
    const tab = open();
    keepOpenText(tab.id, { text: '10 → 20', pageIndex: 0, x: 1, y: 1, width: 220, refused: null });
    closeTab(host(), tab.id);
    expect(discardTab).not.toHaveBeenCalled();
    expect(saveStore.get().closeRequest).toBe(tab.id);
    discardDocument({ session, translator: { current: t }, forgetTabDraft: async () => [] }, tab.id);
    expect(openTextOf(tab.id)).toBeNull();
  });

  it('asks first when a paragraph has words the file does not, open or waiting for its document', () => {
    const tab = open();
    const typed = openEdit(tab, 'New words');
    paragraphOpened(typed);
    closeTab(host(), tab.id);
    expect(discardTab).not.toHaveBeenCalled();
    expect(saveStore.get().closeRequest).toBe(tab.id);

    saveStore.set(initialSaveState());
    textToolStore.set({ ...initialTextToolState(), waiting: { [tab.id]: typed } });
    closeTab(host(), tab.id);
    expect(discardTab).not.toHaveBeenCalled();
    expect(saveStore.get().closeRequest).toBe(tab.id);
  });

  it('closes at once when a paragraph is open as the file has it', () => {
    const tab = open();
    paragraphOpened(openEdit(tab));
    closeTab(host(), tab.id);
    expect(discardTab).toHaveBeenCalledWith(tab.id);
  });

  it('asks first when only the engine holds unsaved edits', () => {
    const tab = open();
    mocks.handleFor.mockReturnValue({});
    mocks.hasEngineEdits.mockReturnValue(true);
    vi.spyOn(document, 'activeElement', 'get').mockReturnValue(null);
    closeTab(host(), tab.id);
    expect(saveStore.get()).toMatchObject({ closeRequest: tab.id, closeTrigger: null });
  });
});

describe('cancelClose', () => {
  beforeEach(() => vi.stubGlobal('requestAnimationFrame', (callback: () => void) => callback()));

  it('ends the question and gives the focus back to what had it', () => {
    const trigger = document.body.appendChild(document.createElement('button'));
    saveStore.set({ closeRequest: 'tab-1', closeTrigger: trigger });
    cancelClose();
    expect(saveStore.get().closeRequest).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('focuses the open document tab when what had the focus is gone', () => {
    const gone = document.createElement('button');
    const tabButton = document.body.appendChild(document.createElement('button'));
    tabButton.setAttribute('data-document-tab', '');
    tabButton.setAttribute('aria-current', 'true');
    saveStore.set({ closeTrigger: gone });
    cancelClose();
    expect(document.activeElement).toBe(tabButton);
  });

  it('falls back to the first button of the main region, and to nothing when there is none', () => {
    saveStore.set({ closeTrigger: null });
    const main = document.body.appendChild(document.createElement('main'));
    const button = main.appendChild(document.createElement('button'));
    cancelClose();
    expect(document.activeElement).toBe(button);
    document.body.innerHTML = '';
    expect(() => cancelClose()).not.toThrow();
  });
});

describe('the answers to the close question', () => {
  let discardTab: Mock<(id: string) => void>;
  let saveActive: Mock<(id: string) => Promise<boolean>>;
  beforeEach(() => {
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => callback());
    discardTab = vi.fn();
    saveActive = vi.fn();
    saveStore.set({ closeRequest: 'tab-1' });
  });

  it('Cancel stops what is running and keeps the document open', () => {
    const controller = new AbortController();
    coreStore.set({ operation: controller });
    keepOpen();
    expect(controller.signal.aborted).toBe(true);
    expect(saveStore.get().closeRequest).toBeNull();
    expect(() => {
      coreStore.set({ operation: null });
      keepOpen();
    }).not.toThrow();
  });

  it('Discard closes the document, unless an operation is running', () => {
    coreStore.set({ busy: true });
    discardAndClose({ discardTab }, 'tab-1');
    expect(discardTab).not.toHaveBeenCalled();
    expect(saveStore.get().closeRequest).toBe('tab-1');
    coreStore.set({ busy: false });
    discardAndClose({ discardTab }, 'tab-1');
    expect(discardTab).toHaveBeenCalledWith('tab-1');
    expect(saveStore.get().closeRequest).toBeNull();
  });

  describe('Save and close', () => {
    const remindOfWaiting = vi.fn();
    const host = () => ({ session, discardTab, saveActive, remindOfWaiting });

    it('closes the document once the save left it clean', async () => {
      const tab = open();
      saveStore.set({ closeRequest: tab.id });
      saveActive.mockResolvedValue(true);
      await saveAndClose(host(), tab.id);
      expect(saveActive).toHaveBeenCalledWith(tab.id);
      expect(discardTab).toHaveBeenCalledWith(tab.id);
      expect(saveStore.get().closeRequest).toBeNull();
    });

    it('keeps the document open when the save did not happen', async () => {
      const tab = open();
      saveActive.mockResolvedValue(false);
      await saveAndClose(host(), tab.id);
      expect(discardTab).not.toHaveBeenCalled();
    });

    it('keeps the document open when it was edited again while the save ran', async () => {
      const tab = open();
      saveActive.mockImplementation(async () => {
        session.setOverlays(tab.id, { annotations: ['newer'] }, 'ann.engineEdit');
        return true;
      });
      await saveAndClose(host(), tab.id);
      expect(discardTab).not.toHaveBeenCalled();
      expect(saveStore.get().closeRequest).toBe('tab-1');
    });

    it('keeps the document open when words were typed in a paragraph while the save ran', async () => {
      const tab = open();
      saveStore.set({ closeRequest: tab.id });
      saveActive.mockImplementation(async () => {
        paragraphOpened(openEdit(tab, 'Newer words'));
        return true;
      });
      await saveAndClose(host(), tab.id);
      expect(discardTab).not.toHaveBeenCalled();
      expect(saveStore.get().closeRequest).toBe(tab.id);
      expect(remindOfWaiting).toHaveBeenCalledWith(tab.id);
    });

    it('does nothing for a tab that went away while the save ran', async () => {
      saveActive.mockResolvedValue(true);
      await saveAndClose(host(), 'gone');
      expect(discardTab).not.toHaveBeenCalled();
    });
  });
});
