/** The export store: the context menu it holds. */

import { beforeEach, describe, expect, it } from 'vitest';
import { closeContextMenu, exportStore, initialExportState, openContextMenu } from './export-store';

beforeEach(() => exportStore.set(initialExportState()));

describe('the export store', () => {
  it('starts with no context menu', () => {
    expect(exportStore.get()).toEqual({ contextMenu: null });
  });

  it('holds the place and the selection the context menu opened with until it closes', () => {
    const anchor = { x: 10, y: 20, pageIndex: 1, hasSelection: true, selectedText: 'words' };
    openContextMenu(anchor);
    expect(exportStore.get().contextMenu).toBe(anchor);
    closeContextMenu();
    expect(exportStore.get().contextMenu).toBeNull();
  });
});
