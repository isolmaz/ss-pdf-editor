import { Camera, File, FileArrowUp, type Icon, Images, ListChecks, Stack } from '@phosphor-icons/react';
import type { MessageKey, Translator } from 'pdf-shared';
import { useId } from 'react';
import type { RecentDocumentItem } from '../recent';
import { OpenArea, type OpenAreaProps } from './OpenArea';
import { RecentFiles } from './RecentFiles';

/**
 * The other ways to begin, in the order they are listed. The icons are named here and not read from
 * `tool-icons.ts`: that table holds every tool's icon and is not part of the first paint.
 */
const WAYS = [
  ['file.new', File, 'home.start.blank.title'],
  ['file.convert', FileArrowUp, 'home.start.convert.title'],
  ['file.create-images', Images, 'home.start.images.title'],
  ['file.scan', Camera, 'home.start.scan.title'],
  ['file.merge', Stack, 'home.start.merge.title'],
  ['file.batch', ListChecks, 'home.start.batch.title'],
] as const satisfies readonly (readonly [string, Icon, MessageKey])[];
export type StartWay = (typeof WAYS)[number][0];

export interface StartScreenProps extends Omit<OpenAreaProps, 't'> {
  readonly t: Translator;
  readonly onSelectRecent: (item: RecentDocumentItem) => void;
  readonly onStart: (way: StartWay) => void;
  /** Recent entries open in a tab right now, by id. */
  readonly openIds: ReadonlySet<string>;
  readonly busy: boolean;
}

/** The screen without a document: open a file, take up a recent one, or begin in another way. */
export function StartScreen({ t, onSelectRecent, onStart, openIds, busy, ...area }: StartScreenProps) {
  const waysId = useId();
  return (
    <main className="h-full overflow-y-auto bg-kumo-base text-kumo-default">
      <div className="mx-auto grid w-full max-w-[71rem] grid-cols-[minmax(0,1fr)_21.25rem] gap-x-12 gap-y-8 px-8 py-8 max-compact:grid-cols-1 max-phone:px-4 max-phone:py-4">
        <div className="col-span-full">
          <OpenArea t={t} {...area} />
        </div>
        <RecentFiles t={t} onSelect={onSelectRecent} openIds={openIds} busy={busy} />
        <section aria-labelledby={waysId}>
          <h2
            id={waysId}
            className="flex min-h-[calc(var(--spacing-pdf-control)+0.625rem)] items-center pb-1.5 text-lg font-semibold"
          >
            {t('start.ways')}
          </h2>
          <ul className="-mx-2.5 max-compact:grid max-compact:grid-cols-2 max-phone:grid-cols-1">
            {WAYS.map(([way, WayIcon, titleKey]) => (
              <li key={way}>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => onStart(way)}
                  className="flex min-h-12 w-full items-center gap-3 rounded-pdf-control px-2.5 py-1 text-start hover:bg-kumo-tint"
                >
                  <WayIcon aria-hidden="true" className="size-4.5 shrink-0 text-kumo-subtle" />
                  <span className="min-w-0">
                    <span className="block text-sm font-medium">{t(titleKey)}</span>
                    <span className="block text-xs text-kumo-subtle">{t(`tool.${way}.desc`)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </main>
  );
}
