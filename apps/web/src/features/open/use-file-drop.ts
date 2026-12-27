import { type DragEvent, useMemo } from 'react';
import { filesDragged } from './open-store';

const carriesFiles = (event: DragEvent): boolean => event.dataTransfer.types.includes('Files');

export type DroppedFiles = (
  files: readonly File[],
  handles: readonly (FileSystemFileHandle | null)[],
) => Promise<void>;

/** The window as a drop target: the handlers for its root element. */
export function useFileDrop(onFiles: DroppedFiles) {
  return useMemo(
    () => ({
      onDragEnter: (event: DragEvent) => {
        if (carriesFiles(event)) filesDragged(true);
      },
      onDragOver: (event: DragEvent) => event.preventDefault(),
      onDragLeave: (event: DragEvent) => {
        // Between two elements of the window there is always a next one.
        if (event.relatedTarget === null) filesDragged(false);
      },
      onDrop: (event: DragEvent) => {
        event.preventDefault();
        filesDragged(false);
        // Chromium hands a dropped file's handle too, which is what lets it be saved in place
        // and reopened from the recent list. It must be asked for inside the event.
        const pending = Array.from(event.dataTransfer.items)
          .filter((item) => item.kind === 'file')
          .map((item) => item.getAsFileSystemHandle?.().catch(() => null) ?? Promise.resolve(null));
        const files = Array.from(event.dataTransfer.files);
        void Promise.all(pending).then((found) =>
          onFiles(
            files,
            found.map((item) =>
              typeof FileSystemFileHandle !== 'undefined' && item instanceof FileSystemFileHandle
                ? item
                : null,
            ),
          ),
        );
      },
    }),
    [onFiles],
  );
}
