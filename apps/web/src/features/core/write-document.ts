/**
 * The one way into the document's bytes. Whatever writes them runs through here, so what a write owes the
 * rest of the editor holds for all of them: the text being typed is in the document first, one
 * operation holds the document at a time, and the version written to is the one the write started from.
 */

import type { PdfDocumentHandle } from 'pdf-core/engines/pdfjs-handle';
import type { SessionStore, SessionTab } from 'pdf-model';
import type { Translator } from 'pdf-shared';
import type { WriteContext } from '../../operations';
import { refuseBesideText, withText } from '../selection/settle-text';
import { documentContext } from './document';
import { runGatedOperation } from './gated-operation';
import { handleFor } from './handles';
import { overtaken } from './overtaken';
import { showProblem } from './toast-store';

/** The document a write works on, as it is once the write holds it. */
export interface DocumentWrite {
  readonly tab: SessionTab;
  readonly handle: PdfDocumentHandle;
  readonly context: WriteContext;
  /** The running operation's: a Stop pressed before the bytes land keeps them out of the document. */
  readonly signal: AbortSignal;
}

/** The version a result was made from, when it was made before the write. */
export interface MadeFrom {
  readonly tabId: string;
  readonly workingId: string;
}

/** Run `work` on document `asked` as the one operation that holds it; it `repeats` when overtaken. */
async function runWrite(
  { session, t }: { readonly session: SessionStore; readonly t: Translator },
  asked: string,
  work: (write: DocumentWrite) => Promise<void>,
  repeats: boolean,
): Promise<boolean> {
  let done = false;
  await runGatedOperation(t, async (signal) => {
    for (;;) {
      const tab = session.active;
      const handle = handleFor(asked);
      if (tab?.id !== asked || handle === undefined) {
        showProblem(t('op.runDropped'));
        return;
      }
      try {
        await work({
          tab,
          handle,
          context: documentContext(session, t, tab, handle) as WriteContext,
          signal,
        });
        done = !signal.aborted;
        return;
      } catch (error) {
        if (!repeats || signal.aborted || !overtaken(error, session, tab)) throw error;
      }
    }
  });
  return done;
}

/**
 * Run `work` on the document in front and resolve with whether it ran to its end. Text being typed is
 * written first; when it cannot be, nothing runs and the user is told. A result that is `madeFrom` a
 * version is refused instead while there is such text, and once the document is another version.
 *
 * `work` runs again when a form value or a mark came in while it ran: those leave the bytes alone, and
 * the write has to carry them.
 */
export async function writeDocument(
  host: { readonly session: SessionStore; readonly t: Translator },
  work: (write: DocumentWrite) => Promise<void>,
  madeFrom?: MadeFrom,
): Promise<boolean> {
  const { session, t } = host;
  const asked = madeFrom?.tabId ?? session.active?.id;
  if (asked === undefined || handleFor(asked) === undefined) return false;
  if (madeFrom === undefined) return withText(host, () => runWrite(host, asked, work, true));
  if (session.active?.id !== asked || session.active.working.id !== madeFrom.workingId) {
    showProblem(t('op.runDropped'));
    return false;
  } else if (refuseBesideText(host, asked)) return false;
  return runWrite(host, asked, work, false);
}
