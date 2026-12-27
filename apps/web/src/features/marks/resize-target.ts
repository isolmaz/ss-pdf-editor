/** A corner handle's drop or arrow key: the mark gets the new box, as one journal step. */

import { type JsonValue, type SessionTab, workingBytesKey } from 'pdf-model';
import type { MarkRect } from 'pdf-ui/tools';
import { resizedMark } from '../../annotation-interaction';
import { coreStore, isBusy } from '../core/core-store';
import { canEdit } from '../core/document';
import { saveStore } from '../save/save-store';
import { resizeStamp } from '../stamps/stamp-actions';
import type { MarksHost, WriteFileAnnotation } from './host';
import { currentMarkTargets, marksStore } from './marks-store';
import { editableOverlays } from './overlays';

type ResizeHost = Pick<MarksHost, 'session' | 't'> & { readonly writeFileAnnotation: WriteFileAnnotation };

/** A picture in the file whose new size is being written, until the page lists it again. */
interface PictureResize {
  readonly tabId: string;
  readonly key: string;
  /** The size asked for last. */
  wanted: MarkRect;
}

let current: PictureResize | null = null;

/**
 * Write `rect` as the box of the picture `key`. A size asked for before the document takes another
 * write waits, and only the last one is written: it carries every step before it.
 */
function resizePicture(host: ResizeHost, tab: SessionTab | null, key: string, rect: MarkRect): void {
  const { session, t } = host;
  let started = false;
  resizeStamp(key, rect, {
    targets: currentMarkTargets(),
    writeFileAnnotation: (...write) => {
      started = host.writeFileAnnotation(...write);
      return started;
    },
    t,
  });
  // Text being typed on the page can refuse the write: then nothing holds the document, and nothing ends.
  if (!started || tab === null || !isBusy()) return;

  const resize: PictureResize = { tabId: tab.id, key, wanted: rect };
  current = resize;
  const before = workingBytesKey(tab);
  let written: string | null = null;
  const settle = (): void => {
    const now = session.active;
    const version = now?.id === tab.id ? workingBytesKey(now) : null;
    if (version !== null && version !== before) written ??= version;
    // The write was given up, or the document went on to another version or is no longer in front.
    const isOver = version === null || (written !== null && version !== written);
    if (!isOver) {
      if (!canEdit(session)) return;
      if (written !== null && !currentMarkTargets().some((target) => target.key === key)) return;
    }
    for (const stop of stops) stop();
    current = null;
    if (!isOver && written !== null && resize.wanted !== rect) resizePicture(host, now, key, resize.wanted);
  };
  const stops = [coreStore, saveStore, marksStore].map((store) => store.subscribe(settle));
}

/** A mark of this session changes in place; a picture the file carries is written by `resizeStamp`. */
export function resizeTarget(host: ResizeHost, key: string, rect: MarkRect): void {
  const { session } = host;
  const tab = session.active;
  if (current !== null && current.key === key && current.tabId === tab?.id) {
    current.wanted = rect;
    return;
  }
  const target = currentMarkTargets().find((candidate) => candidate.key === key);
  if (target?.family !== 'annotation' && target?.family !== 'redaction') {
    resizePicture(host, tab, key, rect);
    return;
  }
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
