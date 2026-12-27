/**
 * The run every write that holds the document follows, so no handler spells it out again: an
 * operation already holding the document is refused out loud, the controller its Cancel aborts is
 * registered as the running one, the busy gate is held until the work settles, and a failure is
 * a notice rather than an unhandled rejection.
 */

import type { Translator } from 'pdf-shared';
import { beginOperation, endOperation, refuseBusy } from './core-store';
import { showFailure } from './toast-store';

/**
 * Run `work` holding the busy gate with a Cancel the user can press. `work` receives the signal
 * of the registered controller and passes it to every engine call it makes: that is what makes
 * Cancel stop it. A run Cancel aborted ends silently — the user asked for that; any other failure
 * is a notice.
 */
export async function runGatedOperation(
  t: Translator,
  work: (signal: AbortSignal) => Promise<void>,
): Promise<void> {
  const controller = beginOperation();
  if (controller === null) {
    refuseBusy(t);
    return;
  }
  try {
    await work(controller.signal);
  } catch (error) {
    if (!controller.signal.aborted) showFailure(error, t);
  } finally {
    endOperation(controller);
  }
}
