/**
 * The redaction feature's two pieces of the shell's markup: the layer the user draws areas to
 * erase on, and the panel of the areas that wait to be erased.
 */

import type { SessionStore, SessionTab } from 'pdf-model';
import type { Translator } from 'pdf-shared';
import { markTargetKey } from 'pdf-ui/tools';
import { RedactionLayer, wordsUnderMark } from 'pdf-ui/ui';
import type { ViewerApi } from 'pdf-ui/viewer';
import { lazy, Suspense, useEffect } from 'react';
import { useCore } from '../core/core-store';
import { currentViewer, useSave } from '../save/save-store';
import type { ShellActions } from '../shell/shell-actions';
import { useMarks } from './marks-store';
import { applyRedactions, useRedactionMarks, writeRedactions } from './redaction';
import {
  markedWordsRead,
  redactionChoicesChanged,
  useMarkedWords,
  useRedactionChoices,
  wordsAt,
} from './redaction-store';

const RedactionPanel = lazy(async () => {
  const module = await import('pdf-ui/panels');
  return { default: module.RedactionPanel };
});

/**
 * The layer a drag on a page marks an area to erase with; nothing unless the redact tool is
 * armed and marking is allowed (`enabled` is `false` on a protected or viewing-only document). While
 * an operation holds the document it is `suspended`: a new mark would change the version the
 * operation runs on, and its result would be dropped.
 */
export function RedactionMarkLayer({
  t,
  viewer,
  session,
  enabled,
  suspended,
}: {
  readonly t: Translator;
  readonly viewer: ViewerApi;
  readonly session: SessionStore;
  readonly enabled: boolean;
  readonly suspended: boolean;
}) {
  const armed = useCore((state) => state.canvasTool === 'redact');
  const currentPage = useSave((state) => state.currentPage);
  const layout = useSave((state) => state.layoutRevision);
  if (!armed || !enabled) return null;
  return (
    <RedactionLayer
      t={t}
      viewer={viewer}
      layout={layout}
      currentPage={currentPage}
      suspended={suspended}
      onMark={(mark, words) => {
        const id = crypto.randomUUID();
        // The layer is on the pages of the document in front.
        markedWordsRead((session.active as SessionTab).id, id, mark, words);
        writeRedactions(session, (marks) => [...marks, { id, mark }]);
      }}
    />
  );
}

const isTextLayer = (node: Node): boolean => node instanceof Element && node.classList.contains('textLayer');

/** The panel of the marked areas: each removable, how they are erased, and the button that erases. */
export function RedactionSettings({
  t,
  session,
  canEdit,
  actions,
}: {
  readonly t: Translator;
  readonly session: SessionStore;
  readonly canEdit: boolean;
  readonly actions: {
    /** The one removal intent (`removeTargets`). */
    readonly removeTargets: (keys: readonly string[]) => boolean;
    readonly openDialog: ShellActions['openDialog'];
  };
}) {
  const { redactionMarks } = useRedactionMarks(session);
  // The panel is open only beside a document.
  const tabId = (session.active as SessionTab).id;
  const words = useMarkedWords(tabId);
  const choices = useRedactionChoices(tabId);
  const layout = useSave((state) => state.layoutRevision);
  // Moving, resizing and undoing change what a mark covers. The words are read again from its page,
  // and until that page is on the screen the row names the page alone. A page action changes the marks
  // before the viewer shows the new pages: until the document can be edited again, the words on the
  // screen are those of the old ones.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new layout moves the words of a page.
  useEffect(() => {
    const viewer = currentViewer();
    if (viewer === null || !canEdit) return;
    const unread = redactionMarks.filter(({ id, mark }) => wordsAt(words?.get(id), mark) === undefined);
    if (unread.length === 0) return;
    const read = () => {
      for (const { id, mark } of unread) markedWordsRead(tabId, id, mark, wordsUnderMark(viewer, mark));
    };
    read();
    // A page is drawn before its text, which comes in one piece.
    const observer = new MutationObserver((changes) => {
      if (changes.some(({ addedNodes }) => [...addedNodes].some(isTextLayer))) read();
    });
    for (const pages of document.querySelectorAll('[data-active-viewer]')) {
      observer.observe(pages, { childList: true, subtree: true });
    }
    return () => observer.disconnect();
  }, [canEdit, layout, redactionMarks, tabId, words]);
  const targets = useMarks((state) => state.targets);
  return (
    <Suspense
      fallback={
        <p aria-busy="true" className="px-4 text-kumo-subtle">
          {t('tool.tools.redact.label')}
        </p>
      }
    >
      <RedactionPanel
        t={t}
        marks={redactionMarks.map(({ id, mark }) => ({
          id,
          pageIndex: mark.pageIndex,
          words: wordsAt(words?.get(id), mark),
        }))}
        choices={choices}
        onChoicesChange={(next) => redactionChoicesChanged(tabId, next)}
        canEdit={canEdit}
        onRemove={(id) => void actions.removeTargets([markTargetKey('redaction', id, 0)])}
        onClear={() =>
          void actions.removeTargets(
            targets.filter((target) => target.family === 'redaction').map((target) => target.key),
          )
        }
        onGoToPage={(pageIndex) => currentViewer()?.goToPage(pageIndex)}
        onApply={() => applyRedactions(session, actions.openDialog)}
      />
    </Suspense>
  );
}
