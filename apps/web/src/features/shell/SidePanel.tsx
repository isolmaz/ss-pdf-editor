/**
 * The right panel: the surface of the panel tool that is open, else the settings of the armed tool or
 * of the selected marks. It is there only while there is something to show; `right-panel.ts` decides
 * what that is. A window with no room beside the page gets the same content as a modal sheet.
 */

import type { SessionStore } from 'pdf-model';
import type { DeviceTier, MessageKey, Translator } from 'pdf-shared';
import { PanelBody, PanelSurface } from 'pdf-ui/panel-surface';
import type { OperationRunContext, OpRunResult } from 'pdf-ui/ui';
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useCore } from '../core/core-store';
import { showProblem, showResult } from '../core/toast-store';
import {
  dialogRunChanged,
  dismissOperationDialog,
  fieldTyped,
  forgetTyped,
  operationDialogDone,
  typedInForm,
  useDialogs,
} from '../dialogs/dialogs-store';
import type { MarkActions } from '../marks/use-mark-actions';
import { ParagraphPanel } from '../selection/ParagraphPanel';
import { focusCanvas } from './canvas-focus';
import { PanelView, type PanelViewActions } from './PanelView';
import {
  formBelongsTo,
  hideRightPanel,
  isSpent,
  type PanelSubject,
  panelOfDialog,
  type SettingsTool,
  usePanelSubject,
  useRightPanelOpen,
  type ViewPanelId,
} from './right-panel';
import { SettingsView, useSelectedKind } from './SettingsView';
import { PanelBoundary } from './SurfaceBoundaries';
import {
  closeRightPanel,
  openRightPanel,
  type RightPanelId,
  rightPanelShown,
  shellStore,
  useShell,
} from './shell-store';
import { useEditState } from './use-edit-state';

const OperationForm = lazy(async () => {
  const module = await import('pdf-ui/dialog');
  return { default: module.OperationForm };
});

export interface SidePanelProps {
  readonly session: SessionStore;
  readonly tier: DeviceTier;
  readonly t: Translator;
  /** What an operation runs against; frozen when its form opened. */
  readonly dialogContext: OperationRunContext | null;
  readonly actions: PanelViewActions & {
    readonly dialogResult: (result: OpRunResult) => Promise<void>;
    readonly transformTargets: MarkActions['transformTargets'];
  };
}

const VIEW_TITLES: Readonly<Record<ViewPanelId, MessageKey>> = {
  'panel.history': 'panel.history',
  'panel.comments': 'tool.panel.comments.label',
  'download.details': 'download.details',
  'tools.form-fields': 'tool.tools.form-fields.label',
  'tools.form-detect': 'formDetect.panel.start',
  'tools.properties': 'properties.title',
  'tools.redact': 'tool.tools.redact.label',
  'tools.redaction-audit': 'tool.tools.redaction-audit.label',
  'tools.compare': 'tool.tools.compare.label',
  'tools.accessibility': 'panel.accessibility',
  'tools.pdfa-check': 'pdfa.command.check',
};

const TOOL_TITLES: Readonly<Record<SettingsTool, MessageKey>> = {
  highlight: 'context.highlight',
  underline: 'context.underline',
  strikeout: 'tool.tools.strikeout.label',
  squiggly: 'ann.tool.squiggly',
  ink: 'ann.kind.ink',
  shapes: 'ann.kind.shapes',
  note: 'ann.kind.note',
  freetext: 'ann.kind.freetext',
  measure: 'toolbar.measure',
  redact: 'tool.tools.redact.label',
};

/** The document's facts are in the panel: below the form of its properties, or alone. */
function showsFacts(subject: PanelSubject): boolean {
  return subject.kind === 'operation'
    ? subject.spec.id === 'properties'
    : subject.kind === 'view' && subject.command === 'tools.properties';
}

/** What the panel is about, as one string: another subject is another panel. */
function identityOf(subject: PanelSubject | null): string | null {
  if (subject === null) return null;
  // The facts of the document stay when the form above them goes.
  if (showsFacts(subject)) return 'tools.properties';
  // Erasing the marked areas begins and ends in their panel, which stays where it is.
  if (subject.kind === 'operation' && subject.spec.id === 'redact') return 'tools.redact';
  if (subject.kind === 'tool' && subject.tool === 'redact') return 'tools.redact';
  if (subject.kind === 'operation') return `form:${subject.spec.id}`;
  if (subject.kind === 'view') return subject.command;
  return subject.kind === 'tool' ? subject.tool : subject.kind;
}

/**
 * The place in the panel for an element that outlasts it. The element is moved only when its place is
 * another one: a node that is appended again, even where it already is, loses the focus inside it.
 */
function HostSlot({ host }: { readonly host: HTMLElement }) {
  const takeIn = useCallback((slot: HTMLDivElement | null) => slot?.append(host), [host]);
  return <div ref={takeIn} className="contents" />;
}

/** While it is mounted the left panel gives way where only one fits. */
function BesidePage() {
  useEffect(() => rightPanelShown(), []);
  return null;
}

export function SidePanel({ session, tier, t, dialogContext, actions }: SidePanelProps) {
  const { activeTab } = useEditState(session, tier);
  const command = useShell((state) => state.rightPanel.command);
  const spec = useDialogs((state) => state.dialogSpec);
  const typed = useDialogs(typedInForm);
  const compact = useCore((state) => state.compactViewport);
  const subject = usePanelSubject();
  const open = useRightPanelOpen();
  const kind = useSelectedKind(session, activeTab);
  const identity = identityOf(subject);
  const run = useDialogs((state) => state.dialogRun);
  const lastRun = useRef(run);
  /** The panel the open form was asked for in. */
  const formPanel = useRef<RightPanelId | null>(null);
  /** Holds the form while its panel is closed; the panel takes it in when it is open. */
  const [formHost] = useState(() => {
    const host = document.createElement('div');
    host.className = 'flex min-h-0 flex-1 flex-col';
    return host;
  });
  /** Holds the document's facts, which outlast the form they are shown below. */
  const [factsHost] = useState(() => {
    const host = document.createElement('div');
    host.className = 'contents';
    return host;
  });
  const factsSlot = <HostSlot host={factsHost} />;

  useEffect(() => {
    if (isSpent(command, subject)) closeRightPanel();
  }, [command, subject]);
  // A form whose panel is gone is left, but not while it works: that goes on out of sight. What it ends
  // in brings the panel back, unless the user stopped it.
  useEffect(() => {
    if (spec === null) {
      formPanel.current = null;
      lastRun.current = null;
      return;
    }
    if (command !== null && formBelongsTo(command, spec)) formPanel.current = command;
    else if (run === null) {
      const ended = lastRun.current;
      // Erasing asked for in the strip has no panel: its run is about to start.
      if (ended === null && formPanel.current === null && spec.id === 'redact') return;
      const panel = formPanel.current ?? panelOfDialog(spec.id);
      if (ended !== null && !ended.stopping && panel !== undefined) openRightPanel(panel);
      else {
        if (ended !== null) showResult(t('progress.stopped'));
        dismissOperationDialog();
      }
    }
    lastRun.current = run;
  }, [command, run, spec, t]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: another subject is what brings closed settings back
  useEffect(() => {
    shellStore.set({ settingsClosed: false });
  }, [identity]);

  if (activeTab === null) return null;
  const leaveForm = () => {
    // The fields of the form and the marked areas are behind their forms.
    if (command !== 'tools.form-fields' && spec?.id !== 'redact') hideRightPanel();
    operationDialogDone();
  };
  const view = (id: ViewPanelId) => (
    <PanelView view={id} tab={activeTab} session={session} tier={tier} t={t} actions={actions} />
  );
  const form =
    spec === null || dialogContext === null
      ? null
      : createPortal(
          <PanelBoundary t={t}>
            <Suspense
              fallback={
                <p aria-busy="true" className="px-4 text-kumo-subtle">
                  {t(spec.titleKey)}
                </p>
              }
            >
              <OperationForm
                key={spec.id}
                t={t}
                spec={spec}
                context={dialogContext}
                inPanel
                // The panel of the marks has asked for everything; its button starts the run.
                startNow={spec.id === 'redact'}
                after={spec.id === 'properties' ? factsSlot : undefined}
                typed={typed}
                onTyped={fieldTyped}
                onClose={leaveForm}
                onResult={actions.dialogResult}
                onRunChange={dialogRunChanged}
                onDropped={() => showProblem(t('op.runDropped'))}
                renderTitle={() => null}
                renderIntro={(intro) => <p className="text-kumo-subtle">{intro}</p>}
              />
            </Suspense>
          </PanelBoundary>,
          formHost,
        );
  if (subject === null || !open) return form;

  const title =
    subject.kind === 'operation'
      ? t(subject.spec.titleKey)
      : subject.kind === 'view'
        ? t(VIEW_TITLES[subject.command])
        : subject.kind === 'tool'
          ? t(TOOL_TITLES[subject.tool])
          : subject.kind === 'paragraph'
            ? t('text.title')
            : t(kind.nameKey);
  return (
    <>
      {form}
      {showsFacts(subject)
        ? // The portal is a child of this component, not of the panel it is shown in.
          createPortal(<PanelBoundary t={t}>{view('tools.properties')}</PanelBoundary>, factsHost)
        : null}
      <PanelSurface
        key={identity}
        t={t}
        title={title}
        sheet={compact}
        takesFocus={identity !== 'tools.redact' && (subject.kind === 'operation' || subject.kind === 'view')}
        onFocusLost={focusCanvas}
        onClose={(byEscape) => {
          if (byEscape) forgetTyped();
          hideRightPanel();
        }}
      >
        {compact ? null : <BesidePage />}
        {/* A panel that cannot load (offline, a replaced chunk) is a sentence in its place. */}
        <PanelBoundary t={t}>
          {subject.kind === 'operation' ? (
            <HostSlot host={formHost} />
          ) : subject.kind === 'view' ? (
            subject.command === 'tools.redact' ? (
              view(subject.command)
            ) : (
              <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
                {showsFacts(subject) ? factsSlot : view(subject.command)}
              </div>
            )
          ) : subject.kind === 'tool' && subject.tool === 'redact' ? (
            view('tools.redact')
          ) : subject.kind === 'paragraph' ? (
            <ParagraphPanel session={session} t={t} />
          ) : (
            <PanelBody>
              <SettingsView
                t={t}
                session={session}
                tier={tier}
                tool={subject.kind === 'tool' ? subject.tool : null}
                actions={actions}
              />
            </PanelBody>
          )}
        </PanelBoundary>
      </PanelSurface>
    </>
  );
}
