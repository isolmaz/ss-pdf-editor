/**
 * The strip under the page of a narrow window. The page has to stay free while someone marks it, so
 * the settings do not open by themselves there: the strip says what the armed tool waits for or what
 * is selected, and holds the way to the settings and the main action. Areas marked for redaction stay
 * named in a line above that until they are erased or taken back: their content is still in the file.
 */

import type { SessionStore } from 'pdf-model';
import type { DeviceTier, MessageKey, Translator } from 'pdf-shared';
import type { CanvasToolId } from 'pdf-ui/tools';
import type { ReactNode } from 'react';
import { styledToolOf } from '../annotations/annotation-style';
import { useToolStyle } from '../annotations/annotations-store';
import { selectTool, useCore } from '../core/core-store';
import { applyRedactions, reviewRedactions, useRedactionMarks } from '../marks/redaction';
import type { MarkActions } from '../marks/use-mark-actions';
import { useSelection } from '../selection/selection-store';
import { applyTextEdit, discardTextEdit } from '../selection/text-edit-actions';
import { useTextTool } from '../selection/text-tool-store';
import { focusCanvas } from './canvas-focus';
import { LinkButton, LinkDetails, useSelectedLink } from './LinkActions';
import { openSettingsPanel, usePanelSubject } from './right-panel';
import { useSelectedKind } from './SettingsView';
import type { ShellActions } from './shell-actions';
import { useShell } from './shell-store';
import { useEditState } from './use-edit-state';
import { useRunningWork } from './use-running-work';

const HINTS: Readonly<Partial<Record<CanvasToolId, MessageKey>>> = {
  text: 'tool.tools.text-edit.hint',
  freetext: 'tool.tools.freetext.hint',
  link: 'tool.tools.link.hint',
  highlight: 'tool.tools.highlight.hint',
  underline: 'tool.tools.underline.hint',
  strikeout: 'tool.tools.strikeout.hint',
  squiggly: 'tool.tools.squiggly.hint',
  note: 'tool.tools.note.hint',
  ink: 'tool.tools.ink.hint',
  shapes: 'tool.tools.shapes.hint',
  measure: 'tool.tools.measure-distance.hint',
  stamp: 'tool.hint.stamp',
  redact: 'tool.tools.redact.hint',
};

export interface ToolStripProps {
  readonly session: SessionStore;
  readonly tier: DeviceTier;
  readonly t: Translator;
  readonly actions: Pick<MarkActions, 'removeTargets'> & Pick<ShellActions, 'openDialog'>;
}

function StripButton({
  danger = false,
  outlined = false,
  disabled = false,
  onClick,
  children,
}: {
  readonly danger?: boolean;
  readonly outlined?: boolean;
  readonly disabled?: boolean;
  readonly onClick: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onClick}
      className={`flex h-pdf-control shrink-0 items-center rounded-pdf-control px-3 font-medium hover:bg-kumo-tint ${
        danger ? 'text-kumo-danger' : ''
      } ${outlined ? 'border border-pdf-control-line' : ''}`}
    >
      {children}
    </button>
  );
}

/** One line of the strip: what is the case, and what can be done about it. */
function StripRow({ text, children }: { readonly text: string; readonly children: ReactNode }) {
  return (
    <div className="flex h-12 items-center gap-1 ps-4 pe-1">
      <p aria-live="polite" className="min-w-0 flex-1 truncate font-medium">
        {text}
      </p>
      {children}
    </div>
  );
}

export function ToolStrip({ session, tier, t, actions }: ToolStripProps) {
  const { activeTab, canEdit } = useEditState(session, tier);
  const compact = useCore((state) => state.compactViewport);
  const tool = useCore((state) => state.canvasTool);
  const { color } = useToolStyle(styledToolOf(tool));
  const selectedKeys = useSelection((state) => state.selectedKeys);
  const organizing = useShell((state) => state.task === 'pages');
  const typing = useTextTool((state) => state.edit !== null);
  const refusal = useTextTool((state) => state.refusal);
  const kind = useSelectedKind(session, activeTab);
  const subject = usePanelSubject();
  const waiting = useRedactionMarks(session).redactionMarks.length;
  const working = useRunningWork(session, t);
  const selectedLink = useSelectedLink(session, tier);
  if (!compact || activeTab === null) return null;
  if (working !== null) {
    return (
      <section
        aria-label={t('progress.label')}
        className="flex h-12 shrink-0 items-center border-t border-kumo-line bg-kumo-base ps-4 pe-1 text-kumo-default"
      >
        {working}
      </section>
    );
  }

  const hint = HINTS[tool];
  // The page organiser covers the marks.
  const keys = organizing ? [] : selectedKeys;
  let text: string | null = null;
  let controls: ReactNode = null;
  let details: ReactNode = null;
  if (tool === 'redact' && waiting > 0) {
    text = t('redact.count', { count: waiting });
    controls = (
      <>
        <StripButton onClick={reviewRedactions}>{t('redact.review')}</StripButton>
        <StripButton
          danger
          disabled={!canEdit}
          onClick={() => {
            // The strip shows the run in place of this button.
            focusCanvas();
            applyRedactions(session, actions.openDialog);
          }}
        >
          {t('op.apply')}
        </StripButton>
      </>
    );
  } else if (tool === 'text' && typing) {
    text = t('text.title');
    controls = (
      <>
        <StripButton onClick={openSettingsPanel}>{t('shell.menu.settings')}</StripButton>
        <StripButton onClick={() => discardTextEdit({ session, t })}>{t('op.cancel')}</StripButton>
        <StripButton outlined onClick={() => void applyTextEdit({ session, t })}>
          {t('op.apply')}
        </StripButton>
      </>
    );
  } else if (tool === 'text' && refusal !== null) {
    text = t(refusal);
    controls = <StripButton onClick={() => selectTool('select')}>{t('op.cancel')}</StripButton>;
  } else if (keys.length > 0 && tool !== 'text') {
    text = t(kind.titleKey, { count: keys.length });
    if (selectedLink !== null && selectedLink.target.kind !== 'page') {
      details = <LinkDetails t={t} target={selectedLink.target} />;
    }
    controls = (
      <>
        {selectedLink === null ? null : <LinkButton t={t} link={selectedLink} />}
        <StripButton onClick={openSettingsPanel}>{t('shell.menu.settings')}</StripButton>
        <StripButton danger disabled={!canEdit} onClick={() => void actions.removeTargets(keys)}>
          {t('mark.delete')}
        </StripButton>
      </>
    );
  } else if (hint !== undefined) {
    text = t(hint);
    controls =
      subject?.kind === 'tool' ? (
        <>
          {tool === 'redact' ? null : (
            <span
              aria-hidden="true"
              className="size-4 shrink-0 rounded-xs border border-pdf-control-line"
              style={{ backgroundColor: color }}
            />
          )}
          <StripButton onClick={openSettingsPanel}>{t('shell.menu.settings')}</StripButton>
        </>
      ) : (
        <StripButton onClick={() => selectTool('select')}>{t('op.cancel')}</StripButton>
      );
  }
  // The row of the redaction tool counts them itself.
  const reminds = waiting > 0 && tool !== 'redact';
  if (text === null && !reminds) return null;

  return (
    <section
      aria-label={t('panel.toolSettings')}
      className="shrink-0 border-t border-kumo-line bg-kumo-base text-sm text-kumo-default"
    >
      {reminds ? (
        <StripRow text={t('redact.waiting', { count: waiting })}>
          <StripButton onClick={reviewRedactions}>{t('redact.review')}</StripButton>
        </StripRow>
      ) : null}
      {details === null ? null : <div className="px-4 pt-2">{details}</div>}
      {text === null ? null : <StripRow text={text}>{controls}</StripRow>}
    </section>
  );
}
