/** The settings of the armed tool and what can be done with the selected marks. */

import type { AnnotationKind } from 'pdf-core';
import type { SessionStore, SessionTab } from 'pdf-model';
import type { DeviceTier, MessageKey, Translator } from 'pdf-shared';
import { SelectedMarks, SettingsGroup, type StyledMarkTool, ToolSettings } from 'pdf-ui/tools';
import { chooseStyle, useToolStyle } from '../annotations/annotations-store';
import { selectShape, selectTool, useCore } from '../core/core-store';
import { useExistingAnnotations } from '../forms/forms-store';
import { useMarks } from '../marks/marks-store';
import { useVisibleMarks } from '../marks/overlays';
import type { MarkActions } from '../marks/use-mark-actions';
import { MeasureToolSettings } from '../measure/MeasureToolSettings';
import { useSelection } from '../selection/selection-store';
import { LinkButton, LinkDetails, useSelectedLink } from './LinkActions';
import { nudgeSelection } from './nudge';
import type { SettingsTool } from './right-panel';
import { useEditState } from './use-edit-state';

interface SelectedKind {
  /** The kind on its own, for the head of the panel. */
  readonly nameKey: MessageKey;
  /** The kind as a selection, for the section. */
  readonly titleKey: MessageKey;
  /** The tool that makes more of them, when its look is still to be chosen. */
  readonly tool: 'shapes' | 'ink' | 'freetext' | null;
}

const OBJECT: SelectedKind = { nameKey: 'ann.tool.selection', titleKey: 'mark.selected.object', tool: null };
const KINDS: Readonly<Partial<Record<AnnotationKind, SelectedKind>>> = {
  highlight: { nameKey: 'ann.kind.highlight', titleKey: 'mark.selected.highlight', tool: null },
  underline: { nameKey: 'ann.kind.underline', titleKey: 'mark.selected.line', tool: null },
  strikeout: { nameKey: 'ann.kind.strikeout', titleKey: 'mark.selected.line', tool: null },
  squiggly: { nameKey: 'ann.kind.squiggly', titleKey: 'mark.selected.line', tool: null },
  ink: { nameKey: 'ann.kind.ink', titleKey: 'mark.selected.ink', tool: 'ink' },
  shapes: { nameKey: 'ann.kind.shapes', titleKey: 'mark.selected.shape', tool: 'shapes' },
  note: { nameKey: 'ann.kind.note', titleKey: 'mark.selected.note', tool: null },
  freetext: { nameKey: 'ann.kind.freetext', titleKey: 'mark.selected.text', tool: 'freetext' },
};
const FAMILIES: Readonly<Record<'measure' | 'redaction', SelectedKind>> = {
  measure: { nameKey: 'toolbar.measure', titleKey: 'mark.selected.measure', tool: null },
  redaction: { nameKey: 'tool.tools.redact.label', titleKey: 'mark.selected.redaction', tool: null },
};

/** What the selection is: the kind of its one mark, or a number of them. */
export function useSelectedKind(session: SessionStore, tab: SessionTab | null): SelectedKind {
  const keys = useSelection((state) => state.selectedKeys);
  const targets = useMarks((state) => state.targets);
  const { annotations } = useVisibleMarks(tab ?? session.active);
  const existing = useExistingAnnotations(tab);
  if (keys.length > 1) return { ...OBJECT, titleKey: 'mark.selected.many' };
  const target = targets.find((candidate) => candidate.key === keys[0]);
  if (target === undefined) return OBJECT;
  if (target.family === 'measure' || target.family === 'redaction') return FAMILIES[target.family];
  const kind =
    target.family === 'annotation'
      ? annotations.find((mark) => mark.id === target.id)?.kind
      : existing?.find((item) => item.id === target.id && item.pageIndex === target.pageIndex)?.kind;
  return (kind == null ? undefined : KINDS[kind]) ?? OBJECT;
}

const NEXT_MARKS: Readonly<
  Partial<Record<SettingsTool, { readonly title: MessageKey; readonly help: MessageKey }>>
> = {
  shapes: { title: 'mark.newShapes', help: 'mark.newShapes.help' },
  ink: { title: 'mark.newInk', help: 'mark.newInk.help' },
  freetext: { title: 'mark.newText', help: 'mark.newText.help' },
};

function StyleSettings({ t, tool }: { readonly t: Translator; readonly tool: StyledMarkTool }) {
  const style = useToolStyle(tool);
  const shape = useCore((state) => state.shape);
  return (
    <ToolSettings
      t={t}
      tool={tool}
      color={style.color}
      opacity={style.opacity}
      thickness={style.thickness}
      fontSize={style.fontSize}
      shape={shape}
      onColor={(color) => chooseStyle(tool, { color })}
      onOpacity={(opacity) => chooseStyle(tool, { opacity })}
      onThickness={(thickness) => chooseStyle(tool, { thickness })}
      onFontSize={(fontSize) => chooseStyle(tool, { fontSize })}
      onShape={selectShape}
      onTool={selectTool}
    />
  );
}

export function SettingsView({
  t,
  session,
  tier,
  tool,
  actions,
}: {
  readonly t: Translator;
  readonly session: SessionStore;
  readonly tier: DeviceTier;
  /** The armed tool; `null` while the selected marks are all there is. */
  readonly tool: SettingsTool | null;
  readonly actions: {
    readonly removeTargets: MarkActions['removeTargets'];
    readonly transformTargets: MarkActions['transformTargets'];
  };
}) {
  const { activeTab, canEdit } = useEditState(session, tier);
  const keys = useSelection((state) => state.selectedKeys);
  const targets = useMarks((state) => state.targets);
  const existing = useExistingAnnotations(activeTab);
  const kind = useSelectedKind(session, activeTab);
  const measureStyle = useToolStyle('measure');
  /** The tool whose settings stand under the selected marks, for the marks to come. */
  const next = tool ?? kind.tool;
  const heading = next === null || keys.length === 0 ? undefined : NEXT_MARKS[next];
  const look =
    next === 'measure' ? (
      <MeasureToolSettings
        t={t}
        color={measureStyle.color}
        onColor={(color) => chooseStyle('measure', { color })}
        opacity={measureStyle.opacity}
        onOpacity={(opacity) => chooseStyle('measure', { opacity })}
        thickness={measureStyle.thickness}
        onThickness={(thickness) => chooseStyle('measure', { thickness })}
      />
    ) : next === null || next === 'redact' ? null : (
      <StyleSettings t={t} tool={next} />
    );
  const link = useSelectedLink(session, tier);
  const settings = (
    <SettingsGroup
      label={t('panel.toolSettings')}
      disabled={!canEdit || (tool === null && existing === null)}
    >
      {keys.length === 0 ? null : (
        <SelectedMarks
          t={t}
          titleKey={kind.titleKey}
          count={keys.length}
          resizable={
            keys.length === 1 && targets.find((target) => target.key === keys[0])?.resizable !== undefined
          }
          onRotate={() => void actions.transformTargets(keys, { dx: 0, dy: 0, rotation: 90 })}
          onDelete={() => void actions.removeTargets(keys)}
          onNudge={(direction) => void nudgeSelection(direction, actions.transformTargets)}
        />
      )}
      {heading === undefined ? (
        <>
          {tool === null || tool === 'measure' || tool === 'redact' ? null : (
            <p className="text-kumo-subtle">{t('panel.nextMarks')}</p>
          )}
          {look}
        </>
      ) : (
        <section aria-label={t(heading.title)} className="flex flex-col gap-3 border-t border-kumo-line pt-4">
          <div className="flex flex-col gap-1">
            <h3 className="font-semibold">{t(heading.title)}</h3>
            <p className="text-kumo-subtle">{t(heading.help)}</p>
          </div>
          {look}
        </section>
      )}
    </SettingsGroup>
  );
  return (
    <>
      {/* Outside the group: following a link changes nothing, so it does not wait for the document. */}
      {link === null ? null : (
        <div className="flex flex-col items-start gap-3">
          <LinkDetails t={t} target={link.target} />
          <LinkButton t={t} link={link} />
        </div>
      )}
      {settings}
    </>
  );
}
