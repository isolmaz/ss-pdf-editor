/**
 * What the shell's layout components and command host need from the feature hooks `App.tsx`
 * composes. The state they read, they read from the stores; this is only the handlers, which are
 * built from the translator, the session and the document context and so cannot be a store.
 */

import type { Translator } from 'pdf-shared';
import type { FieldValue } from 'pdf-ui';
import type { OperationDialogSpec } from 'pdf-ui/ui';
import type { OptionalCapability } from '../../offline';
import type { PageAction } from '../../operations';
import type { MarkActions } from '../marks/use-mark-actions';
import type { SaveOptions } from '../save/save-actions';

export interface ShellActions {
  readonly t: Translator;
  readonly openViaPicker: () => Promise<void>;
  readonly saveActive: (tabId?: string, options?: SaveOptions) => Promise<boolean>;
  readonly exportActive: (tabId?: string) => Promise<void>;
  readonly closeTab: (id: string) => void;
  readonly openDialog: (
    id: string,
    presets?: Readonly<Record<string, FieldValue>>,
    adapt?: (spec: OperationDialogSpec) => OperationDialogSpec,
  ) => void;
  readonly showShortcuts: () => void;
  readonly runPageAction: (action: PageAction) => void;
  readonly stepHistoryNow: (direction: 'undo' | 'redo') => boolean;
  readonly openPrint: () => void;
  readonly openSnapshotMenu: () => void;
  readonly openXfaForm: () => void;
  readonly startFormDetect: () => void;
  readonly openSignature: () => void;
  readonly pickImage: () => void;
  readonly deleteMarkSelection: () => boolean;
  /** Move or rotate marks. `false`: nothing started. */
  readonly transformTargets: MarkActions['transformTargets'];
  readonly selectAllMarks: () => boolean;
  readonly toggleSensitiveSession: () => void;
  readonly purgeActiveDocument: () => Promise<void>;
  readonly deleteLocalData: () => Promise<void>;
  readonly checkOffline: () => Promise<void>;
  readonly prepareOfflinePackages: (extra?: OptionalCapability) => Promise<void>;
  /** Open an unlocked copy of a document that was opened with its password, in a new tab. */
  readonly unlockActiveCopy: () => Promise<void>;
}
