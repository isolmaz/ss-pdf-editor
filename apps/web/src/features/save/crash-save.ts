/**
 * Saving the open documents once the shell has crashed: the engine handles and the session outlive
 * the components, so the current version of each document can still be written. This is a download
 * without the checks and questions of an Export, which need the shell.
 */

import { decodeEngineValues, type SessionStore } from 'pdf-model';
import type { Translator } from 'pdf-shared';
import { downloadFiles, hasEngineEdits, materializeBase, pendingOverlays } from '../../operations';
import { heldEngineValues } from '../annotations/annotations-store';
import { documentContext } from '../core/document';
import { handleFor } from '../core/handles';
import { editableOverlays } from '../marks/overlays';
import { pdfName } from './save-actions';

/** An open document with changes no file holds. */
export interface UnsavedDocument {
  readonly name: string;
  /** Its redaction marks are still intents: a copy holds the content under them. */
  readonly unappliedRedactions: boolean;
  /** Download the current version, with the pending marks and form values written in. */
  readonly download: (t: Translator) => Promise<void>;
}

export function unsavedDocuments(session: SessionStore): readonly UnsavedDocument[] {
  return session.getSnapshot().tabs.flatMap((tab) => {
    const handle = handleFor(tab.id);
    if (handle === undefined || !(tab.dirty || hasEngineEdits(handle))) return [];
    return {
      name: tab.name,
      unappliedRedactions: pendingOverlays(tab).redactions.length > 0,
      download: async (t: Translator) => {
        // A restored draft's form values wait for its first viewer, which the crash took away.
        const held = heldEngineValues(tab.id);
        for (const [key, value] of held === undefined ? [] : decodeEngineValues(held)) {
          handle.raw.annotationStorage.setValue(key, value);
        }
        const bytes = await materializeBase(
          documentContext(session, t, tab, handle),
          undefined,
          undefined,
          editableOverlays(tab),
        );
        downloadFiles([{ name: pdfName(tab.name), bytes, mime: 'application/pdf' }]);
      },
    };
  });
}
