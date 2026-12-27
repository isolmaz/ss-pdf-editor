/** The bar of the start screen. An open document has its own (`TopBar`, in the editor chunk). */

import type { SessionStore } from 'pdf-model';
import type { DeviceTier, Translator } from 'pdf-shared';
import { StartHeader } from '../open/OpenSurfaces';
import { useEditorSurfaces } from './editor-store';
import { openLibrary, openSettings } from './shell-store';
import { PRODUCT_TITLE } from './use-document-effects';
import { useEditState } from './use-edit-state';

export interface ShellHeaderProps {
  readonly session: SessionStore;
  readonly tier: DeviceTier;
  readonly t: Translator;
}

export function ShellHeader({ session, tier, t }: ShellHeaderProps) {
  const { activeTab, isHome } = useEditState(session, tier);
  // It stays until the editor chunk is here, so bar and body switch in one commit.
  if (useEditorSurfaces() !== null && activeTab !== null && !isHome) return null;
  return (
    <StartHeader
      t={t}
      title={PRODUCT_TITLE}
      activeDocumentName={activeTab === null ? null : activeTab.name}
      onSettings={openSettings}
      onLibrary={openLibrary}
    />
  );
}
