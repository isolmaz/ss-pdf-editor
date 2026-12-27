/** Test-only: the document held as an operation holds it, and the context a write is given. */

import type { DocumentContext, WriteContext } from '../../operations';
import { beginOperation } from './core-store';

/** Take the free document for an operation. */
export function holdDocument(): AbortController {
  const controller = beginOperation();
  if (controller === null) throw new Error('an operation holds the document already');
  return controller;
}

export const writeContext = (context: DocumentContext): WriteContext => context as WriteContext;
