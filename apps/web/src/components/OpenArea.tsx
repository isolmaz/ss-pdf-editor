import { FolderOpen, Lock, Warning, Wrench } from '@phosphor-icons/react';
import type { Translator } from 'pdf-shared';
import { ProgressView, useLasting } from 'pdf-ui/progress';
import { type ReactNode, useEffect, useRef } from 'react';
import type { OpenFailure, Opening } from '../features/open/open-store';

export interface OpenAreaProps {
  readonly t: Translator;
  /** Files are being dragged over the window. */
  readonly dropping: boolean;
  /** The file being opened, or `null`. */
  readonly opening: Opening | null;
  /** The files that did not open. */
  readonly failures: readonly OpenFailure[];
  readonly onChoose: () => void;
  readonly onRepair: (file: File) => void;
}

const BIG_BUTTON =
  'flex h-12 items-center gap-2 rounded-pdf-control px-6 text-lg font-semibold disabled:hover:bg-transparent';
const SOLID = `${BIG_BUTTON} bg-pdf-accent text-pdf-on-accent hover:bg-pdf-accent-hover`;
const OUTLINE = `${BIG_BUTTON} border border-pdf-control-line bg-kumo-base font-medium hover:bg-kumo-tint`;

/**
 * Where a document comes in: it takes a dropped file, has the button that asks for one, and says how
 * the file being opened gets on. Only the button acts; the area is a drop target (the whole window is).
 */
export function OpenArea({ t, dropping, opening, failures, onChoose, onRepair }: OpenAreaProps) {
  let content: ReactNode;
  if (dropping) content = <DropNow t={t} />;
  else if (opening !== null) content = <OpeningFile key={opening.name} t={t} opening={opening} />;
  else if (failures.length > 0) {
    content = (
      <Failed key={failures[0]?.name} t={t} failures={failures} onChoose={onChoose} onRepair={onRepair} />
    );
  } else {
    content = (
      <>
        <Heading>
          {/* Nothing is dragged with a finger. */}
          <span className="pointer-coarse:hidden max-phone:hidden">{t('start.heading')}</span>
          <span className="hidden pointer-coarse:inline max-phone:inline">{t('start.headingTouch')}</span>
        </Heading>
        <p className="mt-2 text-base text-balance text-kumo-subtle">{t('start.other')}</p>
        <button type="button" onClick={onChoose} className={`${SOLID} mt-6`}>
          <FolderOpen aria-hidden="true" className="size-4.5" />
          {t('dialog.field.chooseFile')}
        </button>
      </>
    );
  }
  return (
    <Area t={t} dropping={dropping}>
      {content}
    </Area>
  );
}

/** The area with nothing but its request to drop the dragged files. */
export function DropArea({ t }: Pick<OpenAreaProps, 't'>) {
  return (
    <Area t={t} dropping>
      <DropNow t={t} />
    </Area>
  );
}

function DropNow({ t }: Pick<OpenAreaProps, 't'>) {
  return <Heading>{t('start.dropNow')}</Heading>;
}

function Area({
  t,
  dropping,
  children,
}: Pick<OpenAreaProps, 't' | 'dropping'> & { readonly children: ReactNode }) {
  return (
    <div
      data-dropping={dropping || undefined}
      className="flex min-h-92 flex-col items-center justify-center rounded-pdf-panel border-[1.5px] border-dashed border-pdf-control-line bg-kumo-base px-4 py-8 text-center text-kumo-default data-dropping:border-solid data-dropping:border-pdf-accent max-phone:min-h-73"
    >
      {children}
      <p className="mt-6 flex items-center gap-1.5 text-base font-medium">
        <Lock aria-hidden="true" className="size-4.5 shrink-0" />
        {t('start.private')}
      </p>
    </div>
  );
}

function Heading({ children }: { readonly children: ReactNode }) {
  return (
    <h1 className="max-w-full text-display leading-tight font-semibold text-balance break-words">
      {children}
    </h1>
  );
}

function OpeningFile({ t, opening }: Pick<OpenAreaProps, 't'> & { readonly opening: Opening }) {
  const lasting = useLasting(true);
  const { name, repairing, cancel } = opening;
  return (
    <>
      <div
        aria-hidden="true"
        className="h-32 w-24 rounded-xs border border-kumo-line bg-pdf-paper shadow-pdf-page"
      />
      <div className="mt-4 flex min-h-24 w-full max-w-80 flex-col items-stretch">
        {lasting ? (
          <ProgressView
            t={t}
            label={t(repairing ? 'start.repairing' : 'start.opening', { name })}
            stopping={false}
            onStop={cancel}
            stopLabel={t('op.cancel')}
          />
        ) : null}
      </div>
    </>
  );
}

function Failed({
  t,
  failures,
  onChoose,
  onRepair,
}: Pick<OpenAreaProps, 't' | 'failures' | 'onChoose' | 'onRepair'>) {
  const first = failures[0] as OpenFailure;
  const alone = failures.length === 1;
  const damaged = alone ? first.damaged : undefined;
  const actions = useRef<HTMLDivElement>(null);
  useEffect(() => actions.current?.querySelector('button')?.focus(), []);
  return (
    <>
      <div role="alert" className="flex w-full flex-col items-center">
        <Warning aria-hidden="true" className="mb-2 size-7 text-kumo-danger" />
        <Heading>
          {alone
            ? t('start.failed', { name: first.name })
            : t('start.failedMany', { count: failures.length })}
        </Heading>
        {alone ? (
          <p className="mt-2 max-w-[40rem] text-base text-balance text-kumo-subtle">{first.reason}</p>
        ) : (
          <ul className="mt-2 max-w-[40rem] text-base text-kumo-subtle">
            {failures.map(({ name, reason }, index) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: two files may share a name, and the list never changes
              <li key={index} className="break-words">
                <span className="font-medium text-kumo-default">{name}</span>: {reason}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div ref={actions} className="mt-6 flex flex-wrap justify-center gap-2">
        {damaged === undefined ? null : (
          <button type="button" onClick={() => onRepair(damaged)} className={SOLID}>
            <Wrench aria-hidden="true" className="size-4.5" />
            {t('start.repair')}
          </button>
        )}
        <button type="button" onClick={onChoose} className={damaged === undefined ? SOLID : OUTLINE}>
          {t('start.chooseOther')}
        </button>
      </div>
    </>
  );
}
