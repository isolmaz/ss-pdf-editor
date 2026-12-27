/** Test-only: a paragraph as the text tool hands it over, and one open for typing. */

import { type SessionTab, workingBytesKey } from 'pdf-model';
import type { TextEditTarget } from 'pdf-ui/text-edit';
import { draftOf, type TextEdit } from './text-tool-store';

const block = {
  id: 'b1',
  rect: [10, 20, 90, 32],
  text: 'Old words',
  align: 'left',
  lines: [],
  style: { fontSize: 12, leading: 14, color: '#000000' },
};
export const paragraph = {
  pageIndex: 0,
  block,
  model: { width: 100, height: 200, blocks: [block] },
  fonts: { catalog: { candidates: [] }, metrics: {} },
} as unknown as TextEditTarget;

/** The paragraph of `tab`, open, with `text` typed in it. */
export const openEdit = (tab: SessionTab, text = 'Old words'): TextEdit => ({
  tabId: tab.id,
  version: workingBytesKey(tab),
  target: paragraph,
  draft: { ...draftOf(paragraph), text },
  caret: 0,
});
