/**
 * Download: the button writes the current PDF at once, its menu holds the other ways out of the
 * editor. On the phone the button opens the menu, which then starts with the PDF.
 */

import {
  ArrowsIn,
  CaretDown,
  DownloadSimple,
  FileDoc,
  FileImage,
  FileText,
  FloppyDisk,
  FolderOpen,
  Printer,
} from '@phosphor-icons/react';
import type { Translator } from 'pdf-shared';
import type { Command } from 'pdf-ui';
import { Menu, MenuItem, MenuSeparator } from 'pdf-ui/menu';
import { withShortcut } from '../../useShortcuts';
import { PHONE_QUERY, useMediaQuery } from '../core/use-media-query';
import { COMPRESSED_COPY } from '../export/compressed-copy';
import { saveModeFor } from '../save/save-mode';
import { useSave } from '../save/save-store';
import { commandOf } from './command-of';
import type { ShellActions } from './shell-actions';

export interface DownloadButtonProps {
  readonly t: Translator;
  readonly commands: readonly Command[];
  /** The document came from a file the browser can write to. */
  readonly hasFile: boolean;
  readonly actions: Pick<ShellActions, 'saveActive' | 'openDialog'>;
}

const PRIMARY =
  'flex h-pdf-control items-center gap-2 bg-pdf-accent text-sm font-semibold text-pdf-on-accent hover:bg-pdf-accent-hover';

export function DownloadButton({ t, commands, hasFile, actions }: DownloadButtonProps) {
  const phone = useMediaQuery(PHONE_QUERY);
  const writing = useSave((state) => state.saveLock);
  const download = commandOf(commands, 'file.export');
  const save = commandOf(commands, 'file.save');
  const print = commandOf(commands, 'file.print');
  const off = {
    disabled: download.disabled,
    disabledReason: download.disabledReason === undefined ? undefined : t(download.disabledReason),
  };
  const saveAs = () => void actions.saveActive(undefined, { saveAs: true });
  const mode = saveModeFor(hasFile);
  const face = (
    <>
      <DownloadSimple aria-hidden="true" className="size-4.5" />
      {t('op.result.download')}
    </>
  );
  const rows = (
    <>
      {phone ? (
        <MenuItem
          icon={DownloadSimple}
          label={t('tool.file.export.label')}
          {...off}
          onSelect={download.run}
        />
      ) : null}
      {mode === 'save' ? (
        <MenuItem
          icon={FloppyDisk}
          label={t('download.overwrite')}
          shortcut={save.shortcut}
          {...off}
          onSelect={save.run}
        />
      ) : null}
      {mode === 'none' ? null : (
        <MenuItem
          icon={FolderOpen}
          label={t('shell.saveAs')}
          shortcut={mode === 'saveAs' ? save.shortcut : undefined}
          {...off}
          onSelect={saveAs}
        />
      )}
      {phone || mode !== 'none' ? <MenuSeparator /> : null}
      <MenuItem
        icon={ArrowsIn}
        label={t('download.compressed')}
        {...off}
        onSelect={() => actions.openDialog('compress', undefined, COMPRESSED_COPY)}
      />
      <MenuItem
        icon={FileImage}
        label={t('download.images')}
        detail={t('download.images.detail')}
        {...off}
        onSelect={() => actions.openDialog('export-images')}
      />
      <MenuItem
        icon={FileText}
        label={t('download.text')}
        detail={t('download.text.detail')}
        {...off}
        onSelect={() => actions.openDialog('export-text')}
      />
      <MenuItem
        icon={FileDoc}
        label={t('download.office')}
        {...off}
        onSelect={() => actions.openDialog('export-office')}
      />
      <MenuSeparator />
      <MenuItem
        icon={Printer}
        label={t('download.print')}
        shortcut={print.shortcut}
        disabled={print.disabled}
        onSelect={print.run}
      />
    </>
  );
  if (phone) {
    return (
      <Menu
        t={t}
        label={t('op.result.download')}
        align="end"
        trigger={
          <button type="button" aria-busy={writing} className={`${PRIMARY} rounded-pdf-control px-3`}>
            {face}
          </button>
        }
      >
        {rows}
      </Menu>
    );
  }
  return (
    <div className="flex shrink-0 gap-px">
      <button
        type="button"
        // `disabled` would take the focus from the reader whose press started the download.
        aria-disabled={download.disabled === true}
        aria-busy={writing}
        title={off.disabledReason ?? withShortcut(t('tool.file.export.label'), download.shortcut)}
        onClick={download.disabled === true ? undefined : download.run}
        className={`${PRIMARY} rounded-s-pdf-control px-3 aria-disabled:cursor-default aria-disabled:opacity-45 aria-disabled:hover:bg-pdf-accent`}
      >
        {face}
      </button>
      <Menu
        t={t}
        label={t('op.result.download')}
        align="end"
        trigger={
          <button
            type="button"
            aria-label={t('download.more')}
            title={t('download.more')}
            className={`${PRIMARY} w-7.5 justify-center rounded-e-pdf-control pointer-coarse:w-11`}
          >
            <CaretDown aria-hidden="true" className="size-3.5" />
          </button>
        }
      >
        {rows}
      </Menu>
    </div>
  );
}
