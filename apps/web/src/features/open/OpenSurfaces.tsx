/**
 * The surfaces that belong to opening a document: the start screen's header, the password
 * question and the hidden file input of the plain-input path — wired to the open store.
 */

import { ArrowLeft, FilePdf, GearSix, SquaresFour } from '@phosphor-icons/react';
import { CONVERT_ACCEPT } from 'pdf-core/ops/convert-formats';
import type { Translator } from 'pdf-shared';
import { lazy, useEffect } from 'react';
import { shortcutHint, withShortcut } from '../../useShortcuts';
import { DialogBoundary } from '../shell/SurfaceBoundaries';
import { fileInput } from './open-actions';
import { dismissPasswordPrompt, dropHomeCommand, hideStartScreen, useOpen } from './open-store';

const PasswordDialog = lazy(async () => {
  const module = await import('pdf-ui/dialog');
  return { default: module.PasswordDialog };
});

export interface StartHeaderProps {
  readonly t: Translator;
  /** The product's name, shown beside the mark. */
  readonly title: string;
  /** The open document's name, or `null` when none is: the way back to it is offered only then. */
  readonly activeDocumentName: string | null;
  readonly onSettings: () => void;
  readonly onLibrary: () => void;
}

const BAR_BUTTON =
  'flex h-pdf-control min-w-pdf-control shrink-0 items-center justify-center gap-2 rounded-pdf-control px-2 text-sm font-medium hover:bg-kumo-tint';

/** The bar above the start screen. */
export function StartHeader({ t, title, activeDocumentName, onSettings, onLibrary }: StartHeaderProps) {
  return (
    <header className="flex h-pdf-topbar shrink-0 items-center gap-2 border-b border-kumo-line bg-kumo-base px-4 text-kumo-default select-none max-phone:pe-2">
      <span
        aria-hidden="true"
        className="flex size-7 shrink-0 items-center justify-center rounded-pdf-control bg-pdf-accent text-pdf-on-accent"
      >
        <FilePdf className="size-4.5" />
      </span>
      <span className="min-w-0 shrink-0 truncate text-base font-semibold max-phone:shrink">{title}</span>
      <div className="ms-auto flex min-w-0 items-center gap-1">
        {activeDocumentName === null ? null : (
          <button
            type="button"
            onClick={hideStartScreen}
            title={activeDocumentName}
            className={`${BAR_BUTTON} min-w-0 shrink`}
          >
            <ArrowLeft aria-hidden="true" className="size-4.5 shrink-0" />
            <span className="truncate">{t('shell.backToDocument')}</span>
          </button>
        )}
        <button
          type="button"
          onClick={onLibrary}
          title={withShortcut(t('library.title'), shortcutHint('help.palette'))}
          className={BAR_BUTTON}
        >
          <SquaresFour aria-hidden="true" className="size-4.5" />
          {t('library.title')}
        </button>
        <button
          type="button"
          onClick={onSettings}
          aria-label={t('settings.open')}
          title={t('settings.open')}
          className={BAR_BUTTON}
        >
          <GearSix aria-hidden="true" className="size-4.5" />
        </button>
      </div>
    </header>
  );
}

export interface PasswordPromptHostProps {
  readonly t: Translator;
  /** Open the file again with the password the user typed. */
  readonly onSubmit: (file: File, handle: FileSystemFileHandle | undefined, password: string) => void;
  /** The question about this file was closed after a refused password. */
  readonly onGivenUp: (name: string) => void;
}

/** Mounted only while a protected file waits for its password. */
export function PasswordPromptHost({ t, onSubmit, onGivenUp }: PasswordPromptHostProps) {
  const prompt = useOpen((state) => state.passwordPrompt);
  const promptsAnswered = useOpen((state) => state.promptsAnswered);
  if (prompt === null) return null;
  const cancel = () => {
    dropHomeCommand();
    dismissPasswordPrompt();
    if (prompt.incorrect) onGivenUp(prompt.file.name);
  };
  return (
    // The next file's question starts with an empty field, and is asked although this one could not be.
    <DialogBoundary key={promptsAnswered} t={t} onClose={cancel}>
      <PasswordDialog
        t={t}
        name={prompt.file.name}
        incorrect={prompt.incorrect}
        onCancel={cancel}
        onSubmit={(password) => {
          dismissPasswordPrompt();
          onSubmit(prompt.file, prompt.handle, password);
        }}
      />
    </DialogBoundary>
  );
}

export interface OpenFileInputProps {
  /** The files picked, never an empty list. */
  readonly onFiles: (files: readonly File[]) => void;
}

/**
 * The hidden file input. The browser gives the picked files to the element that opened its file
 * dialog, so this one stays mounted whatever the shell shows: a restored draft can take the place of
 * the start screen while the user is still picking. Its own "cancel" drops the tool the start screen
 * was waiting to run, so it cannot run on a document opened later for another reason.
 */
export function OpenFileInput({ onFiles }: OpenFileInputProps) {
  useEffect(() => {
    // Mounted with the component: a child's ref is attached before its effects run.
    const input = fileInput.current as HTMLInputElement;
    input.addEventListener('cancel', dropHomeCommand);
    return () => input.removeEventListener('cancel', dropHomeCommand);
  }, []);
  return (
    <input
      ref={fileInput}
      type="file"
      accept={`application/pdf,.pdf,${CONVERT_ACCEPT}`}
      multiple
      className="hidden"
      onChange={(event) => {
        const files = Array.from(event.target.files ?? []);
        event.target.value = '';
        if (files.length > 0) onFiles(files);
      }}
    />
  );
}
