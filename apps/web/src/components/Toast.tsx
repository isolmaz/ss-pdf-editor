import { X } from '@phosphor-icons/react';
import type { SessionStore } from 'pdf-model';
import type { Translator } from 'pdf-shared';
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useCore } from '../features/core/core-store';
import { useOpenPanelSteps } from '../features/core/panel-steps';
import { closeToast, historyPlace, type Toast, useToast } from '../features/core/toast-store';
import { focusCanvas } from '../features/shell/canvas-focus';
import { placeToast } from './toast-place';

const FADE_MS = 150;
const REGION = 'flex max-w-full justify-center';

/** How long a message stays. A problem stays until it is closed. */
export const TOAST_MS = { change: 8000, result: 6000 } as const;

const ACTION =
  'min-h-7 shrink-0 rounded-pdf-control px-2 font-semibold text-pdf-accent hover:bg-kumo-tint pointer-coarse:min-h-11 max-phone:min-h-11';

export interface ToastHostProps {
  readonly t: Translator;
  readonly session: SessionStore;
  /** The history step behind Ctrl+Z. */
  readonly onUndo: () => void;
}

/**
 * The message at the bottom of the page area (`toast-place.ts`). Both live regions stay in the document,
 * because one that arrives with its text is not read out.
 */
export function ToastHost({ t, session, onUndo }: ToastHostProps) {
  const current = useToast((state) => state.toast);
  /** The message on screen; a closed one stays while it fades. */
  const [toast, setToast] = useState(current);
  if (current !== null && current !== toast) setToast(current);
  const leaving = current === null && toast !== null;
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => setToast(null), FADE_MS);
    return () => clearTimeout(timer);
  }, [leaving]);
  const ref = useRef<HTMLDivElement>(null);
  const shown = toast !== null;
  useLayoutEffect(() => (shown ? placeToast(ref.current as HTMLDivElement) : undefined), [shown]);
  const alert = toast?.kind === 'problem';
  const card =
    toast === null ? null : (
      <ToastCard t={t} toast={toast} leaving={leaving} session={session} onUndo={onUndo} />
    );
  return (
    <div
      ref={ref}
      className="pointer-events-none absolute inset-x-0 bottom-4 z-60 flex justify-center px-3 text-sm"
    >
      <div role="status" className={REGION}>
        {alert ? null : card}
      </div>
      <div role="alert" className={REGION}>
        {alert ? card : null}
      </div>
    </div>
  );
}

interface ToastCardProps extends ToastHostProps {
  readonly toast: Toast;
  readonly leaving: boolean;
}

function ToastCard({ t, toast, leaving, session, onUndo }: ToastCardProps) {
  const undoable = useUndoable(session, toast);
  const [held, setHeld] = useState({ pointer: false, focus: false });
  const paused = held.pointer || held.focus;
  const lifetime = toast.kind === 'problem' ? null : TOAST_MS[toast.kind];
  /** The time the message on screen has left. */
  const left = useRef({ toast, ms: lifetime ?? 0 });
  useEffect(() => {
    if (left.current.toast !== toast) left.current = { toast, ms: lifetime ?? 0 };
    if (lifetime === null || paused || leaving) return;
    const time = left.current;
    const since = performance.now();
    const timer = setTimeout(closeToast, time.ms);
    return () => {
      clearTimeout(timer);
      time.ms -= performance.now() - since;
    };
  }, [toast, lifetime, paused, leaving]);
  const close = () => {
    closeToast();
    // The button that had the focus is gone.
    if (held.focus) focusCanvas();
  };
  const actions =
    toast.kind === 'change' ? (undoable ? [{ label: t('op.undo'), run: onUndo }] : []) : toast.actions;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the pointer and the focus only stop the clock
    <div
      inert={leaving}
      onPointerEnter={() => setHeld((now) => ({ ...now, pointer: true }))}
      onPointerLeave={() => setHeld((now) => ({ ...now, pointer: false }))}
      onFocus={() => setHeld((now) => ({ ...now, focus: true }))}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setHeld((now) => ({ ...now, focus: false }));
      }}
      className="pointer-events-auto flex w-fit max-w-[min(36rem,100%)] items-center gap-2 rounded-pdf-panel border border-kumo-line bg-kumo-elevated py-2 ps-4 pe-2 text-kumo-default shadow-pdf-overlay max-phone:items-start max-phone:py-1 max-phone:pe-1 transition-opacity duration-150 inert:opacity-0 starting:opacity-0"
    >
      <div className="flex min-w-0 items-center gap-x-2 max-phone:flex-wrap">
        <p className="min-w-0 break-words max-phone:py-3">{toast.text}</p>
        {actions.map((action) => (
          <button
            key={action.label}
            type="button"
            onClick={() => {
              close();
              action.run();
            }}
            className={`${ACTION} max-phone:first-of-type:-ms-2`}
          >
            {action.label}
          </button>
        ))}
      </div>
      <button
        type="button"
        aria-label={t('op.close')}
        onClick={close}
        className="flex size-7 shrink-0 items-center justify-center rounded-pdf-control hover:bg-kumo-tint pointer-coarse:size-11 max-phone:size-11"
      >
        <X aria-hidden="true" className="size-4" />
      </button>
    </div>
  );
}

/**
 * Whether the step of `toast` is still the one Undo takes back in the document in front. While an open
 * panel has edits that are not applied, Undo takes those back.
 */
function useUndoable(session: SessionStore, toast: Toast): boolean {
  const busy = useCore((state) => state.busy || state.formRunning);
  const panelEdits = useOpenPanelSteps()?.pending === true;
  const snapshot = useSyncExternalStore(session.subscribe, session.getSnapshot);
  if (toast.kind !== 'change' || toast.step === null || snapshot.reach.undo === 0) return false;
  const now = historyPlace(snapshot.tabs.find((tab) => tab.id === snapshot.activeId));
  return !busy && !panelEdits && now?.tabId === toast.step.tabId && now.entryId === toast.step.entryId;
}
