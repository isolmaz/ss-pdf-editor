import { Switch } from '@cloudflare/kumo/components/switch';
import { type DeviceTier, formatBytes, type Translator } from 'pdf-shared';
import { type ReactNode, useState } from 'react';
import { Button } from '../components/Button';
import { DialogFrame } from '../components/DialogFrame';
import { LanguageSelector } from '../components/LanguageSelector';
import { ThemeSelector } from '../components/ThemeSelector';

/**
 * Settings, in one place: language and theme, the author of new marks, the privacy switches, offline
 * preparation and what this device allows, each with the sentence that says what it changes.
 */

/** A tool too large to fetch for offline use unasked: text recognition, PDF/A conversion. */
export type OfflineExtra = 'tesseract' | 'pdfa';

export interface SettingsDialogProps {
  readonly t: Translator;
  readonly onClose: () => void;
  /** Who new marks and notes are by; one global value, kept on this device. */
  readonly author: string;
  readonly onAuthorChange: (author: string) => void;
  /** The open document's privacy state; `null` when nothing is open. */
  readonly sensitive: boolean | null;
  readonly onToggleSensitive: () => void;
  readonly onPurgeDocument: () => void;
  /** Runs only after the user has confirmed it here. */
  readonly onDeleteLocalData: () => void;
  /** Fetch what offline editing needs, and `extra` when its own button was pressed. */
  readonly onPrepareOffline: (extra?: OfflineExtra) => void;
  readonly onCheckOffline: () => void;
  readonly onShowShortcuts: () => void;
  /** What the open documents hold in memory and what they may, once it has been measured. */
  readonly memory?: { readonly usedBytes: number; readonly budgetBytes: number } | undefined;
  /** The profile the size and page limits of a document come from. */
  readonly tier: DeviceTier;
}

function Section({ title, children }: { readonly title: string; readonly children: ReactNode }) {
  return (
    <section className="flex flex-col gap-1">
      <h3 className="text-sm font-semibold">{title}</h3>
      <div className="flex flex-col divide-y divide-kumo-line">{children}</div>
    </section>
  );
}

/** A setting: its control stands beside the name, and below it in a narrow window. */
function Row({
  label,
  hint,
  children,
}: {
  readonly label: string;
  readonly hint?: string;
  readonly children: ReactNode;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-2 py-3 min-[30em]:flex-row min-[30em]:items-center min-[30em]:gap-6">
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm">{label}</span>
        {hint === undefined ? null : <span className="text-xs text-kumo-subtle">{hint}</span>}
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2 min-[30em]:shrink-0">{children}</div>
    </div>
  );
}

const ACTION = 'h-pdf-control min-w-pdf-control px-3 text-sm';

export function SettingsDialog({
  t,
  onClose,
  author,
  onAuthorChange,
  sensitive,
  onToggleSensitive,
  onPurgeDocument,
  onDeleteLocalData,
  onPrepareOffline,
  onCheckOffline,
  onShowShortcuts,
  memory,
  tier,
}: SettingsDialogProps) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  return (
    <DialogFrame t={t} title={t('settings.title')} description={t('settings.intro')} onClose={onClose}>
      <div className="flex flex-col gap-6">
        <Section title={t('settings.section.appearance')}>
          <Row label={t('settings.language')}>
            <LanguageSelector t={t} className="w-full min-[30em]:w-auto" />
          </Row>
          <Row label={t('settings.theme')}>
            <ThemeSelector t={t} className="w-full min-[30em]:w-auto" />
          </Row>
        </Section>

        <Section title={t('settings.section.annotations')}>
          <Row label={t('settings.author')} hint={t('settings.author.hint')}>
            <input
              type="text"
              value={author}
              aria-label={t('settings.author')}
              onChange={(event) => onAuthorChange(event.target.value)}
              className="h-pdf-control w-full min-w-0 rounded-pdf-control border border-pdf-control-line bg-kumo-base px-2 text-sm min-[30em]:w-52"
            />
          </Row>
        </Section>

        <Section title={t('settings.section.privacy')}>
          <Row label={t('settings.sensitive')} hint={t('settings.sensitive.hint')}>
            {/* The switch is lower than a target may be; the label around it takes the press too. */}
            {/* biome-ignore lint/a11y/noLabelWithoutControl: the switch inside is the control */}
            <label className="flex h-pdf-control min-w-pdf-control items-center">
              <Switch
                aria-label={t('settings.sensitive')}
                checked={sensitive === true}
                disabled={sensitive === null}
                onCheckedChange={onToggleSensitive}
              />
            </label>
          </Row>
          <Row label={t('setting.purgeDocument')} hint={t('settings.purge.hint')}>
            <Button
              className={ACTION}
              variant="secondary-destructive"
              disabled={sensitive === null}
              onClick={onPurgeDocument}
            >
              {t('settings.purge.action')}
            </Button>
          </Row>
          <Row label={t('settings.deleteAll')} hint={t('settings.deleteAll.hint')}>
            {confirmDelete ? (
              <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-kumo-default">
                {t('settings.deleteAll.question')}
                <Button className={ACTION} variant="outline" onClick={() => setConfirmDelete(false)}>
                  {t('op.cancel')}
                </Button>
                <Button
                  className={ACTION}
                  variant="secondary-destructive"
                  onClick={() => {
                    setConfirmDelete(false);
                    onDeleteLocalData();
                  }}
                >
                  {t('settings.deleteAll.confirm')}
                </Button>
              </div>
            ) : (
              <Button
                className={ACTION}
                variant="secondary-destructive"
                onClick={() => setConfirmDelete(true)}
              >
                {t('settings.deleteAll.action')}
              </Button>
            )}
          </Row>
        </Section>

        <Section title={t('settings.section.offline')}>
          <Row label={t('settings.offline')} hint={t('settings.offline.hint')}>
            <Button className={ACTION} variant="outline" onClick={onCheckOffline}>
              {t('settings.offline.check')}
            </Button>
            <Button className={ACTION} variant="outline" onClick={() => onPrepareOffline()}>
              {t('settings.offline.prepare')}
            </Button>
          </Row>
          <Row label={t('settings.offline.ocr')} hint={t('settings.offline.ocr.hint')}>
            <Button
              className={ACTION}
              variant="outline"
              aria-label={`${t('settings.offline.prepare')}: ${t('settings.offline.ocr')}`}
              onClick={() => onPrepareOffline('tesseract')}
            >
              {t('settings.offline.prepare')}
            </Button>
          </Row>
          <Row label={t('settings.offline.pdfa')} hint={t('settings.offline.pdfa.hint')}>
            <Button
              className={ACTION}
              variant="outline"
              aria-label={`${t('settings.offline.prepare')}: ${t('settings.offline.pdfa')}`}
              onClick={() => onPrepareOffline('pdfa')}
            >
              {t('settings.offline.prepare')}
            </Button>
          </Row>
        </Section>

        <Section title={t('settings.section.help')}>
          <Row label={t('shell.shortcuts.title')}>
            <Button className={ACTION} variant="outline" onClick={onShowShortcuts}>
              {t('settings.shortcuts.open')}
            </Button>
          </Row>
        </Section>

        <Section title={t('settings.section.device')}>
          {memory === undefined ? null : (
            <Row label={t('shell.status.memory')}>
              <span className="text-sm text-kumo-subtle tabular-nums">
                {formatBytes(memory.usedBytes, t.locale)} / {formatBytes(memory.budgetBytes, t.locale)}
              </span>
            </Row>
          )}
          <Row
            label={t('settings.device.limits')}
            hint={t(tier === 'mobile' ? 'shell.deviceTier.mobileHint' : 'shell.deviceTier.desktopHint')}
          >
            <span className="text-sm text-kumo-subtle">
              {t(tier === 'mobile' ? 'shell.deviceTier.mobile' : 'shell.deviceTier.desktop')}
            </span>
          </Row>
        </Section>
      </div>
    </DialogFrame>
  );
}
