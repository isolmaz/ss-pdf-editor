/**
 * The text tool on the page: an outline around every paragraph, and the one being typed in. It wears
 * its own layer rather than sharing the annotation one: it reads the page's structured text (an engine
 * call), and the annotation layer's gesture set has nothing to do with it. It is inert unless its own
 * tool is armed, and it only mounts once its bytes are in hand — anything else would outline a
 * document nobody asked for.
 */

import type { SessionStore } from 'pdf-model';
import type { Translator } from 'pdf-shared';
import type { ViewerApi } from 'pdf-ui/viewer';
import { lazy, Suspense, useEffect } from 'react';
import { useCore } from '../core/core-store';
import { applyTextEdit, remindOfWaiting } from './text-edit-actions';
import {
  draftChanged,
  draftOf,
  paragraphOpened,
  paragraphRefused,
  textToolStore,
  useTextTool,
} from './text-tool-store';
import { useKeyboardInset } from './use-keyboard-inset';

// A dynamic chunk: the shell's first paint must not carry the text engine (the entry budget is locked).
const TextLayer = lazy(async () => {
  const module = await import('pdf-ui/text-edit');
  return { default: module.TextLayer };
});
const ParagraphEditor = lazy(async () => {
  const module = await import('pdf-ui/text-edit');
  return { default: module.ParagraphEditor };
});

const inEditor = (target: EventTarget | null) =>
  target instanceof Element && target.closest('[data-paragraph-editor]') !== null;

export function TextToolSurface({
  session,
  viewer,
  layout,
  currentPage,
  t,
}: {
  readonly session: SessionStore;
  readonly viewer: ViewerApi | null;
  /** The shell's layout revision, for the paragraphs to be placed again at each layout. */
  readonly layout: number;
  readonly currentPage: number;
  readonly t: Translator;
}) {
  const armed = useCore((state) => state.canvasTool === 'text');
  const bytes = useTextTool((state) => state.bytes);
  const edit = useTextTool((state) => state.edit);
  const applying = useTextTool((state) => state.applying);
  const typing = armed && edit !== null;
  useKeyboardInset(typing);

  // A click on the pages outside the paragraph applies it. A drag that scrolls or selects does not.
  useEffect(() => {
    if (!typing) return;
    let pressedInside = false;
    const onPress = (event: PointerEvent) => {
      pressedInside = inEditor(event.target);
    };
    const onClick = ({ target }: globalThis.MouseEvent) => {
      if (pressedInside || inEditor(target)) return;
      if (target instanceof Element && target.closest('[data-page-scroller]') !== null) {
        void applyTextEdit({ session, t });
      }
    };
    window.addEventListener('pointerdown', onPress, true);
    window.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('pointerdown', onPress, true);
      window.removeEventListener('click', onClick, true);
    };
  }, [typing, session, t]);

  if (!armed || viewer === null || bytes === null) return null;
  return (
    <Suspense fallback={null}>
      <TextLayer
        t={t}
        viewer={viewer}
        layout={layout}
        bytes={bytes}
        pageIndex={currentPage}
        editing={edit?.target.pageIndex === currentPage ? edit.target.block.id : null}
        onSelect={({ editable, reasonKey, caret, pageIndex, block, model, fonts }) => {
          const tab = session.active;
          const { edit: open, bytesVersion } = textToolStore.get();
          // The click that applies a paragraph can fall on another one, whose turn has not come yet.
          if (tab === null || bytesVersion === null || open !== null) return;
          // A document has one text at a time: one that is on its way or waits for its paragraph is first.
          if (textToolStore.get().waiting[tab.id] !== undefined) {
            remindOfWaiting({ session, t }, tab.id);
            return;
          }
          const target = { pageIndex, block, model, fonts };
          if (editable) {
            paragraphOpened({
              tabId: tab.id,
              // The outlines can be of the version before; the paragraph is found in this one then.
              version: bytesVersion,
              target,
              draft: draftOf(target),
              caret,
            });
          } else paragraphRefused(reasonKey);
        }}
      />
      {edit === null ? null : (
        <ParagraphEditor
          key={`${edit.target.pageIndex}:${edit.target.block.id}`}
          t={t}
          viewer={viewer}
          layout={layout}
          target={edit.target}
          draft={edit.draft}
          caret={edit.caret}
          busy={applying}
          onText={(text) => draftChanged({ text })}
          onApply={() => void applyTextEdit({ session, t })}
        />
      )}
    </Suspense>
  );
}
