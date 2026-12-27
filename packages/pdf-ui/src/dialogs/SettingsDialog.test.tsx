// @vitest-environment happy-dom
/**
 * Settings: deleting everything stored asks first, because it cannot be undone; the large offline
 * tools are fetched only by their own button; what this device allows is told.
 */

import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createTranslator } from 'pdf-shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SettingsDialog } from './SettingsDialog';

afterEach(cleanup);

const t = createTranslator('en');

const MEMORY = { usedBytes: 50 * 1024 * 1024, budgetBytes: 512 * 1024 * 1024 };

function show(measured = true) {
  const onDeleteLocalData = vi.fn();
  const onPrepareOffline = vi.fn();
  render(
    <SettingsDialog
      t={t}
      onClose={vi.fn()}
      author=""
      onAuthorChange={vi.fn()}
      sensitive={null}
      onToggleSensitive={vi.fn()}
      onPurgeDocument={vi.fn()}
      onDeleteLocalData={onDeleteLocalData}
      onPrepareOffline={onPrepareOffline}
      onCheckOffline={vi.fn()}
      onShowShortcuts={vi.fn()}
      memory={measured ? MEMORY : undefined}
      tier="mobile"
    />,
  );
  return { onDeleteLocalData, onPrepareOffline, user: userEvent.setup() };
}

const start = () => screen.getByRole('button', { name: t('settings.deleteAll.action') });

describe('Delete all local data', () => {
  it('deletes only after the question is answered, and asks again the next time', async () => {
    const { onDeleteLocalData, user } = show();
    await user.click(start());
    expect(onDeleteLocalData).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('cannot be undone');
    await user.click(screen.getByRole('button', { name: t('settings.deleteAll.confirm') }));
    expect(onDeleteLocalData).toHaveBeenCalledOnce();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(start()).toBeTruthy();
  });

  it('deletes nothing when the question is declined', async () => {
    const { onDeleteLocalData, user } = show();
    await user.click(start());
    await user.click(screen.getByRole('button', { name: t('op.cancel') }));
    expect(onDeleteLocalData).not.toHaveBeenCalled();
    expect(start()).toBeTruthy();
  });
});

describe('Offline use', () => {
  it('prepares the editor alone, and each large tool only when its own button is pressed', async () => {
    const { onPrepareOffline, user } = show();
    const prepare = t('settings.offline.prepare');
    await user.click(screen.getByRole('button', { name: prepare }));
    expect(onPrepareOffline.mock.lastCall).toEqual([]);
    await user.click(screen.getByRole('button', { name: `${prepare}: ${t('settings.offline.ocr')}` }));
    expect(onPrepareOffline.mock.lastCall).toEqual(['tesseract']);
    await user.click(screen.getByRole('button', { name: `${prepare}: ${t('settings.offline.pdfa')}` }));
    expect(onPrepareOffline.mock.lastCall).toEqual(['pdfa']);
    expect(onPrepareOffline).toHaveBeenCalledTimes(3);
  });
});

describe('This device', () => {
  it('tells the memory in use against its budget, and the profile of the document limits', () => {
    show();
    expect(screen.getByText('50.0 MB / 512.0 MB')).toBeTruthy();
    expect(screen.getByText(t('shell.deviceTier.mobile'))).toBeTruthy();
    expect(screen.getByText(t('shell.deviceTier.mobileHint'))).toBeTruthy();
  });

  it('says nothing about the memory before it has been measured', () => {
    show(false);
    expect(screen.queryByText(t('shell.status.memory'))).toBeNull();
    expect(screen.getByText(t('shell.deviceTier.mobile'))).toBeTruthy();
  });
});
