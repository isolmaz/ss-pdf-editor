/** The writer and mark handlers bound to the shell's host. */

import type { OperationOutcome } from 'pdf-core';
import type { MarkTransform } from 'pdf-core/ops/annotation-transform';
import type { LayerWriteRequest } from 'pdf-core/ops/layer-write';
import type { MessageKey } from 'pdf-shared';
import { useMemo } from 'react';
import type { DocumentWrite } from '../core/write-document';
import { writeFileAnnotation } from './file-annotation';
import type { MarksHost, WriteFileAnnotation, WriterHost } from './host';
import { removeTargets } from './remove-targets';
import { transformTargets } from './transform-targets';
import { applyWriterOutcome, writeLayers } from './writer';

export interface WriterActions {
  readonly applyWriterOutcome: (
    write: DocumentWrite,
    outcome: OperationOutcome,
    labelKey: MessageKey,
  ) => Promise<void>;
  readonly writeLayers: (request: LayerWriteRequest) => Promise<void>;
}

/** The writer pipeline, rebuilt only when what it runs on changes. */
export function useWriterActions(host: WriterHost): WriterActions {
  const { session, t } = host;
  return useMemo(() => {
    const bound: WriterHost = { session, t };
    return {
      applyWriterOutcome: (write, outcome, labelKey) => applyWriterOutcome(bound, write, outcome, labelKey),
      writeLayers: (request) => writeLayers(bound, request),
    };
  }, [session, t]);
}

export interface MarkActions {
  /** Remove the marks named by the keys: one journal step. `false`: nothing was removed. */
  readonly removeTargets: (keys: readonly string[]) => boolean;
  /** Move or rotate the marks named by the keys. `false`: nothing started. */
  readonly transformTargets: (keys: readonly string[], transform: MarkTransform) => boolean;
  readonly writeFileAnnotation: WriteFileAnnotation;
}

/** The mark handlers, rebuilt only when what they run on changes. */
export function useMarkActions(host: MarksHost): MarkActions {
  const { session, t, checkpointEngineValues } = host;
  return useMemo(() => {
    const bound: MarksHost = { session, t, checkpointEngineValues };
    return {
      removeTargets: (keys) => removeTargets(bound, keys),
      transformTargets: (keys, transform) => transformTargets(bound, keys, transform),
      writeFileAnnotation: (label, write, done, selectOnPage, written, pending) =>
        writeFileAnnotation(bound, label, write, done, selectOnPage, written, pending),
    };
  }, [session, t, checkpointEngineValues]);
}
