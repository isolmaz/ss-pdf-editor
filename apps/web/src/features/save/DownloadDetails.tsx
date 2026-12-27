import type { Translator } from 'pdf-shared';
import { verificationGroups } from '../../notices';
import { useSave, type WrittenFile } from './save-store';

/** What was checked in the file written last, and how large it is. The message of a written file opens it. */
export function DownloadDetails({ t }: { readonly t: Translator }) {
  const written = useSave((state) => state.written) as WrittenFile;
  return (
    <div className="flex flex-col gap-4 px-4 pb-4 text-sm">
      <div>
        <p className="font-medium break-words">{written.name}</p>
        <p className="text-kumo-subtle tabular-nums">
          {t('download.size', { before: written.before, after: written.after })}
        </p>
      </div>
      <p className="text-kumo-subtle">{t('download.compared')}</p>
      {verificationGroups(written.verification).map(({ key, facts }) => (
        <section key={key}>
          <h3 className="font-semibold">{t(key)}</h3>
          <ul className="mt-1 flex flex-col gap-1">
            {facts.map((fact) => (
              <li key={fact.key}>
                <span className="inline-block first-letter:uppercase">{t(fact.key)}</span>
                {fact.reason === undefined ? null : (
                  <span className="block text-xs text-kumo-subtle first-letter:uppercase">
                    {t(fact.reason, fact.reasonParams ?? {})}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
