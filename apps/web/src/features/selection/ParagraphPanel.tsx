/** The right panel of the text tool: the settings of the open paragraph, or why it cannot be edited. */

import type { SessionStore } from 'pdf-model';
import type { Translator } from 'pdf-shared';
import { PanelBody } from 'pdf-ui/panel-surface';
import { lazy, Suspense } from 'react';
import { useCore } from '../core/core-store';
import { closeRightPanel } from '../shell/shell-store';
import { applyTextEdit, discardTextEdit, restoreTextEdit } from './text-edit-actions';
import { draftChanged, useTextTool } from './text-tool-store';

const ParagraphSettings = lazy(async () => {
  const module = await import('pdf-ui/text-edit');
  return { default: module.ParagraphSettings };
});

export function ParagraphPanel({ session, t }: { readonly session: SessionStore; readonly t: Translator }) {
  const { edit, applying, refusal, discarded } = useTextTool((state) => state);
  const compact = useCore((state) => state.compactViewport);
  if (edit === null) {
    return <PanelBody>{refusal === null ? null : <p role="status">{t(refusal)}</p>}</PanelBody>;
  }
  const left = discarded[edit.tabId];
  const apply = () => {
    // Over the page the sheet would hide the text and what is said about it.
    if (compact) closeRightPanel();
    void applyTextEdit({ session, t });
  };
  return (
    <Suspense fallback={null}>
      <ParagraphSettings
        t={t}
        target={edit.target}
        draft={edit.draft}
        busy={applying}
        // The message that offers it first is gone in seconds, and with the next message.
        onRestore={
          left?.workingId === edit.workingId ? () => restoreTextEdit({ session, t }, left) : undefined
        }
        onChange={draftChanged}
        onDelete={() => {
          draftChanged({ text: '' });
          apply();
        }}
        onCancel={() => discardTextEdit({ session, t })}
        onApply={apply}
      />
    </Suspense>
  );
}
