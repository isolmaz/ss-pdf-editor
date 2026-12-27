/** A corner handle's drop: the mark gets the new box, as one journal step. */

import type { JsonValue } from 'pdf-model';
import type { MarkRect } from 'pdf-ui/tools';
import { resizedMark } from '../../annotation-interaction';
import { canEdit } from '../core/document';
import { resizeStamp } from '../stamps/stamp-actions';
import type { MarksHost, WriteFileAnnotation } from './host';
import { currentMarkTargets } from './marks-store';
import { editableOverlays } from './overlays';

/** A mark of this session changes in place; a picture the file carries is written by `resizeStamp`. */
export function resizeTarget(
  host: Pick<MarksHost, 'session' | 't'> & { readonly writeFileAnnotation: WriteFileAnnotation },
  key: string,
  rect: MarkRect,
): void {
  const { session, t, writeFileAnnotation } = host;
  const targets = currentMarkTargets();
  const target = targets.find((candidate) => candidate.key === key);
  if (target?.family !== 'annotation' && target?.family !== 'redaction') {
    resizeStamp(key, rect, { targets, writeFileAnnotation, t });
    return;
  }
  const tab = session.active;
  if (tab === null || !canEdit(session)) return;
  const before = editableOverlays(tab);
  const after =
    target.family === 'annotation'
      ? {
          ...before,
          annotations: before.annotations.map((mark) =>
            mark.id === target.id ? resizedMark(mark, rect) : mark,
          ),
        }
      : {
          ...before,
          redactions: before.redactions.map((item) =>
            item.id === target.id ? { ...item, mark: { ...item.mark, rect } } : item,
          ),
        };
  session.setOverlays(tab.id, after as unknown as JsonValue, 'stamp.resize');
}
