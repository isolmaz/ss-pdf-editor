/** The document's name in the top bar, with the menu of what is open and what happens to this one. */

import {
  CaretDown,
  ClockCounterClockwise,
  FilePdf,
  FolderOpen,
  GearSix,
  House,
  PencilSimple,
  X,
} from '@phosphor-icons/react';
import type { SessionStore, SessionTab } from 'pdf-model';
import type { Translator } from 'pdf-shared';
import type { Command } from 'pdf-ui';
import { Menu, MenuGroup, MenuIconItem, MenuItem, MenuSeparator } from 'pdf-ui/menu';
import { useEffect, useRef } from 'react';
import { shortcutHint } from '../../useShortcuts';
import { cancelOperationSaying } from '../core/core-store';
import { showResult } from '../core/toast-store';
import { PHONE_QUERY, useMediaQuery } from '../core/use-media-query';
import { clearPageSelection, showStartScreen } from '../open/open-store';
import { isSaveLocked } from '../save/save-store';
import { SettingsItems } from './SettingsMenu';
import type { ShellActions } from './shell-actions';
import { openRightPanel, openSettings, renameTab, useShell } from './shell-store';

export interface DocumentMenuProps {
  readonly session: SessionStore;
  readonly t: Translator;
  readonly tab: SessionTab;
  readonly tabs: readonly SessionTab[];
  /** The document has changes that no download or save holds yet. */
  readonly notDownloaded: boolean;
  readonly commands: readonly Command[];
  readonly actions: Pick<ShellActions, 'openViaPicker' | 'closeTab'>;
}

export function DocumentMenu({ session, t, tab, tabs, notDownloaded, commands, actions }: DocumentMenuProps) {
  const renaming = useShell((state) => state.renamingId) === tab.id;
  const phone = useMediaQuery(PHONE_QUERY);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  /** The name was being edited with the keyboard: its button gets the focus back. */
  const returnFocus = useRef(false);
  useEffect(() => {
    if (renaming || !returnFocus.current) return;
    returnFocus.current = false;
    triggerRef.current?.focus();
  }, [renaming]);

  if (renaming) {
    return (
      <NameField
        t={t}
        name={tab.name}
        onDone={(next, byKey) => {
          returnFocus.current = byKey;
          renameTab(null);
          if (next === null || next === '' || next === tab.name) return;
          session.renameTab(tab.id, next);
          showResult(t('shell.rename.done', { name: next }));
        }}
      />
    );
  }
  const show = (id: string) => {
    // A save or an export is bound to the tab it started for and finishes behind the new one;
    // any other operation belongs to the document on screen.
    if (session.active?.id !== id && !isSaveLocked()) cancelOperationSaying(t('op.cancelledBySwitch'));
    session.setActive(id);
    clearPageSelection();
  };
  return (
    <Menu
      t={t}
      label={t('doc.menu')}
      trigger={
        <button
          ref={triggerRef}
          type="button"
          title={tab.name}
          className="flex h-pdf-control max-w-64 min-w-0 items-center gap-2 rounded-pdf-control px-2 text-base font-semibold hover:bg-kumo-tint"
        >
          <span className="truncate">{tab.name}</span>
          {notDownloaded ? (
            <span className="shrink-0 xl:hidden">
              <span aria-hidden="true" className="block size-2 rounded-full bg-pdf-accent" />
              <span className="sr-only">{t('shell.notDownloaded')}</span>
            </span>
          ) : null}
          <CaretDown aria-hidden="true" className="size-3.5 shrink-0 text-kumo-subtle" />
        </button>
      }
    >
      <MenuGroup label={t('shell.openTabs')}>
        {tabs.map((item) => (
          <div key={item.id} role="none" className="flex items-center">
            <div role="none" className="min-w-0 flex-1">
              <MenuItem
                icon={FilePdf}
                label={item.name}
                kind="radio"
                checked={item.id === tab.id}
                onSelect={() => show(item.id)}
              />
            </div>
            <MenuIconItem
              icon={X}
              label={t('doc.closeNamed', { name: item.name })}
              onSelect={() => actions.closeTab(item.id)}
            />
          </div>
        ))}
      </MenuGroup>
      <MenuSeparator />
      <MenuItem
        icon={FolderOpen}
        label={t('doc.openFile')}
        shortcut={shortcutHint('file.open')}
        onSelect={() => void actions.openViaPicker()}
      />
      <MenuItem icon={House} label={t('shell.home')} onSelect={showStartScreen} />
      <MenuSeparator />
      <MenuItem icon={PencilSimple} label={t('doc.rename')} onSelect={() => renameTab(tab.id)} />
      <MenuItem
        icon={ClockCounterClockwise}
        label={t('doc.history')}
        onSelect={() => openRightPanel('panel.history')}
      />
      <MenuItem icon={X} label={t('tool.file.close.label')} onSelect={() => actions.closeTab(tab.id)} />
      {phone ? (
        <>
          <MenuSeparator />
          <MenuItem icon={GearSix} label={t('settings.open')} onSelect={openSettings} />
          <SettingsItems t={t} commands={commands} />
        </>
      ) : null}
    </Menu>
  );
}

function NameField({
  t,
  name,
  onDone,
}: {
  readonly t: Translator;
  readonly name: string;
  /** The new name, or `null` when it was dropped, and whether a key ended it. */
  readonly onDone: (name: string | null, byKey: boolean) => void;
}) {
  /** Set by the key that ended the edit, so that the blur after it does not end it again. */
  const ended = useRef(false);
  const end = (next: string | null, byKey: boolean) => {
    if (ended.current) return;
    ended.current = true;
    onDone(next, byKey);
  };
  return (
    <input
      // biome-ignore lint/a11y/noAutofocus: the field replaces the name because renaming was asked for.
      autoFocus
      type="text"
      defaultValue={name}
      aria-label={t('shell.rename.prompt')}
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
        event.preventDefault();
        event.stopPropagation();
        end(event.key === 'Enter' ? event.currentTarget.value.trim() : null, true);
      }}
      onBlur={(event) => end(event.currentTarget.value.trim(), false)}
      className="h-pdf-control w-64 max-w-full min-w-0 rounded-pdf-control border border-pdf-control-line bg-kumo-base px-2 text-base"
    />
  );
}
