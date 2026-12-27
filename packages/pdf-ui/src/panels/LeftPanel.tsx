/**
 * The left panel: one view of the document at a time, named by the menu in its head. The pages view
 * has its actions beside the name; they act on the selected pages, or on the page on screen when
 * none is selected.
 *
 * Every view reads the `PdfDocumentHandle` the shell already owns, when it is shown and not before,
 * and navigates through the viewer's imperative API.
 *
 * `overlay` puts the same panel over the page as a modal surface, for a window with no room beside it.
 */

import { Dialog } from '@cloudflare/kumo/primitives/dialog';
import {
  ArrowClockwise,
  CaretDown,
  CheckSquare,
  Files,
  type Icon,
  ListBullets,
  ListMagnifyingGlass,
  Paperclip,
  SealCheck,
  StackSimple,
  Trash,
  X,
} from '@phosphor-icons/react';
import type { PdfDocumentHandle } from 'pdf-core';
import type { AnnotationMark } from 'pdf-core/ops/annotations';
import type { LayerWriteRequest } from 'pdf-core/ops/layer-write';
import type { MessageKey, Translator } from 'pdf-shared';
import { type ReactNode, useRef, useState } from 'react';
import { Menu, MenuItem } from '../components/Menu';
import { Tooltip } from '../components/Tooltip';
import { AttachmentsPanel } from './AttachmentsPanel';
import { LayersPanel } from './LayersPanel';
import { OutlinePanel } from './OutlinePanel';
import { type PageMoveAction, PagesPanel } from './PagesPanel';
import { SearchResultsPanel } from './SearchResultsPanel';
import { SignaturesPanel } from './SignaturesPanel';

export type LeftPanelView = 'pages' | 'outline' | 'layers' | 'attachments' | 'signatures' | 'searchResults';

/** The views in the order of the title menu. */
const VIEWS: readonly { readonly id: LeftPanelView; readonly label: MessageKey; readonly icon: Icon }[] = [
  { id: 'pages', label: 'panel.pages', icon: Files },
  { id: 'outline', label: 'panel.outline', icon: ListBullets },
  { id: 'layers', label: 'panel.layers', icon: StackSimple },
  { id: 'attachments', label: 'panel.attachments', icon: Paperclip },
  { id: 'signatures', label: 'panel.signatures', icon: SealCheck },
  { id: 'searchResults', label: 'panel.search', icon: ListMagnifyingGlass },
];

export interface LeftPanelProps {
  readonly document: PdfDocumentHandle;
  /** Which document this is, the same for all its versions; a picture stays only within it. */
  readonly documentId: string;
  readonly t: Translator;
  readonly view: LeftPanelView;
  readonly onViewChange: (view: LeftPanelView) => void;
  readonly overlay: boolean;
  readonly onClose: () => void;
  /** Current page (0-based): the lists follow it. */
  readonly currentPage: number;
  readonly onGoToPage: (pageIndex: number) => void;
  /** The page list's controlled selection, in the shell's state. */
  readonly selectedPages: readonly number[];
  readonly onSelectionChange: (pages: readonly number[]) => void;
  /** Structural page changes (rotate, delete, move), applied by the shell. */
  readonly onPageAction: (action: PageMoveAction) => void;
  /** False in viewing mode: the page list still selects, every action is disabled. */
  readonly editing: boolean;
  /** Receives already-translated text: a view that fails also carries its own message. */
  readonly onNotice: (message: string) => void;
  /** The word the result list starts with. */
  readonly searchQuery: string;
  /** Marks the query on the pages and selects the result the user clicked on its page. */
  readonly onHighlightQuery: (query: string, occurrence: number) => void;
  /** Layer visibility changed in the engine: the viewer has to repaint. */
  readonly onLayersChanged: () => void;
  readonly onEditOutline: () => void;
  readonly version?: string;
  /** The session's unwritten marks, drawn on the page thumbnails. */
  readonly marks?: readonly AnnotationMark[];
  /** Writes the layer state the panel shows into the file; the shell holds the bytes. */
  readonly onWriteLayers: (request: LayerWriteRequest) => void;
  readonly onAddAttachments: (files: readonly File[]) => void;
  /** Remove embedded files by their name-tree keys. */
  readonly onRemoveAttachments: (ids: readonly string[]) => void;
}

const HEAD_BUTTON =
  'flex size-7 shrink-0 items-center justify-center rounded-pdf-control hover:bg-kumo-tint aria-pressed:bg-pdf-accent-tint aria-pressed:text-pdf-accent aria-disabled:cursor-default aria-disabled:opacity-45 aria-disabled:hover:bg-transparent pointer-coarse:size-11 max-phone:size-11';

function HeadButton({
  label,
  icon: Glyph,
  pressed,
  disabled = false,
  onClick,
}: {
  readonly label: string;
  readonly icon: Icon;
  readonly pressed?: boolean;
  readonly disabled?: boolean;
  readonly onClick: () => void;
}) {
  return (
    <Tooltip label={label} side="bottom">
      <button
        type="button"
        aria-label={label}
        aria-pressed={pressed}
        // It keeps the focus while the change it made is written, for the next press.
        aria-disabled={disabled}
        onClick={disabled ? undefined : onClick}
        className={HEAD_BUTTON}
      >
        <Glyph aria-hidden="true" className="size-4.5" />
      </button>
    </Tooltip>
  );
}

export function LeftPanel(props: LeftPanelProps) {
  const { document, t, view, onViewChange, overlay, onClose, selectedPages, onPageAction, editing } = props;
  /** A click on a page adds or removes it. */
  const [several, setSeveral] = useState(false);
  const current = VIEWS.find((entry) => entry.id === view) as (typeof VIEWS)[number];
  const acting = Math.max(selectedPages.length, 1);
  return (
    <Frame t={t} overlay={overlay} onClose={onClose}>
      <header className="flex min-h-10 shrink-0 flex-wrap items-center ps-2 pe-1.5">
        {/* Where the buttons leave the title no room, they go under it. */}
        <h2 className="min-w-24 flex-1">
          <Menu
            t={t}
            label={t('place.leftPanel')}
            trigger={
              <button
                type="button"
                className="flex min-h-pdf-control max-w-full items-center gap-2 rounded-pdf-control px-2 text-sm font-semibold hover:bg-kumo-tint"
              >
                <span className="truncate">{t(current.label)}</span>
                <CaretDown aria-hidden="true" className="size-3 shrink-0 text-kumo-subtle" />
              </button>
            }
          >
            {/* The result list belongs to a search: it is in the menu while it is on screen. */}
            {VIEWS.filter(({ id }) => id !== 'searchResults' || view === id).map(({ id, label, icon }) => (
              <MenuItem
                key={id}
                label={t(label)}
                icon={icon}
                kind="radio"
                checked={id === view}
                onSelect={() => onViewChange(id)}
              />
            ))}
          </Menu>
        </h2>
        <div className="ms-auto flex gap-0.5">
          {view === 'pages' ? (
            <>
              <HeadButton
                label={t('pages.rotate.right')}
                icon={ArrowClockwise}
                disabled={!editing}
                onClick={() => onPageAction({ kind: 'rotate', direction: 'right' })}
              />
              <HeadButton
                label={t('pages.delete')}
                icon={Trash}
                // Deleting every page would leave no document, so the button never offers it.
                disabled={!editing || acting >= document.pageCount}
                onClick={() => onPageAction({ kind: 'delete' })}
              />
              <HeadButton
                label={t('organize.selectMode')}
                icon={CheckSquare}
                pressed={several}
                onClick={() => setSeveral((on) => !on)}
              />
            </>
          ) : null}
          {overlay ? <HeadButton label={t('panel.close')} icon={X} onClick={onClose} /> : null}
        </div>
      </header>
      <View {...props} several={several} />
    </Frame>
  );
}

function Frame({
  t,
  overlay,
  onClose,
  children,
}: Pick<LeftPanelProps, 't' | 'overlay' | 'onClose'> & { readonly children: ReactNode }) {
  const popupRef = useRef<HTMLDivElement>(null);
  if (!overlay) {
    return (
      <section
        aria-label={t('place.leftPanel')}
        className="flex h-full w-pdf-panel-left shrink-0 flex-col border-e border-kumo-line bg-kumo-base text-kumo-default"
      >
        {children}
      </section>
    );
  }
  return (
    // Nothing in the dialog opens it: the only change it asks for is to close.
    <Dialog.Root open onOpenChange={() => onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-pdf-scrim" />
        <Dialog.Popup
          ref={popupRef}
          initialFocus={popupRef}
          aria-label={t('place.leftPanel')}
          className="fixed inset-y-0 start-0 z-50 flex w-80 flex-col border-e border-kumo-line bg-kumo-elevated text-kumo-default shadow-pdf-overlay outline-none transition-transform duration-180 ease-out data-starting-style:-translate-x-full rtl:data-starting-style:translate-x-full max-phone:inset-x-0 max-phone:top-6 max-phone:w-auto max-phone:rounded-t-pdf-panel max-phone:border-e-0 max-phone:border-t max-phone:data-starting-style:translate-x-0 max-phone:data-starting-style:translate-y-full"
        >
          {children}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function View({
  document,
  t,
  view,
  currentPage,
  onGoToPage,
  selectedPages,
  onSelectionChange,
  onPageAction,
  editing,
  several,
  documentId,
  version,
  marks,
  onNotice,
  searchQuery,
  onHighlightQuery,
  onLayersChanged,
  onEditOutline,
  onWriteLayers,
  onAddAttachments,
  onRemoveAttachments,
}: LeftPanelProps & { readonly several: boolean }) {
  switch (view) {
    case 'pages':
      return (
        <PagesPanel
          document={document}
          t={t}
          currentPage={currentPage}
          selectedPages={selectedPages}
          onSelectionChange={onSelectionChange}
          onGoToPage={onGoToPage}
          onPageAction={onPageAction}
          editing={editing}
          several={several}
          documentId={documentId}
          version={version}
          marks={marks}
        />
      );
    case 'outline':
      return (
        <OutlinePanel
          document={document}
          t={t}
          currentPage={currentPage}
          onGoToPage={onGoToPage}
          onEdit={onEditOutline}
          disabled={!editing}
        />
      );
    case 'layers':
      return (
        <LayersPanel
          document={document}
          t={t}
          onNotice={onNotice}
          onLayersChanged={onLayersChanged}
          disabled={!editing}
          onWriteDocument={onWriteLayers}
        />
      );
    case 'attachments':
      return (
        <AttachmentsPanel
          document={document}
          t={t}
          onNotice={onNotice}
          disabled={!editing}
          onAdd={onAddAttachments}
          onRemove={onRemoveAttachments}
        />
      );
    case 'signatures':
      return <SignaturesPanel document={document} t={t} onGoToPage={onGoToPage} onNotice={onNotice} />;
    case 'searchResults':
      return (
        <SearchResultsPanel
          document={document}
          t={t}
          initialQuery={searchQuery}
          currentPage={currentPage}
          onGoToPage={onGoToPage}
          onHighlightQuery={onHighlightQuery}
          onNotice={onNotice}
        />
      );
  }
}
