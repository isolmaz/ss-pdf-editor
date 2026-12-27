// @vitest-environment happy-dom
/**
 * The properties tab: what the panel is handed from the facts and the trust stores, where each of
 * its controls leads, and the retry alert a failed read puts in its place.
 *
 * The panel itself (`pdf-ui`) is replaced by a stand-in that shows what it was handed and exposes
 * each callback as a button: the certificate and CRL parsers it owns need real certificates and
 * are covered with the panel.
 */

import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { revocationListFrom, SessionStore, trustRootFrom, workingBytesKey } from 'pdf-model';
import { createTranslator, ToolError } from 'pdf-shared';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { toastText } from '../core/toast.fixtures';
import { clearToasts } from '../core/toast-store';
import { type DocumentFacts, factsFailed, factsRead, factsReading } from './facts-store';
import { PropertiesFacts } from './PropertiesFacts';
import { trustStore } from './trust-store';

const files = vi.hoisted(() => ({ read: vi.fn(), write: vi.fn() }));
vi.mock('../../drafts', () => ({ readAppFile: files.read, writeAppFile: files.write }));
vi.mock('pdf-ui/panels', () => ({
  PropertiesPanel: (props: {
    fonts: readonly unknown[] | null;
    attachments: readonly unknown[];
    signatures: readonly unknown[];
    security: { encrypted: boolean } | null;
    loading: boolean;
    disabled: boolean;
    trustRoots: readonly { label: string }[];
    revocationLists: readonly { label: string }[];
    onRemoveTrustRoot: (id: string) => void;
    onImportTrustRoots: (roots: unknown[]) => void;
    onRemoveRevocationList: (id: string) => void;
    onImportRevocationLists: (lists: unknown[]) => void;
    onAddAttachments: (files: File[]) => void;
    onRemoveAttachment: (name: string) => void;
    onReadAttachment: (name: string) => void;
  }) => (
    <section aria-label="stand-in">
      <p>
        {props.loading ? 'loading' : 'loaded'}
        {props.disabled ? ' disabled' : ' enabled'}
      </p>
      <p>{`fonts:${props.fonts === null ? 'none' : props.fonts.length}`}</p>
      <p>{`attachments:${props.attachments.length} signatures:${props.signatures.length}`}</p>
      <p>{`security:${props.security === null ? 'none' : String(props.security.encrypted)}`}</p>
      <p>{`roots:${props.trustRoots.map((root) => root.label).join(',')}`}</p>
      <p>{`lists:${props.revocationLists.map((list) => list.label).join(',')}`}</p>
      <button type="button" onClick={() => props.onImportTrustRoots([rootB])}>
        import root
      </button>
      <button type="button" onClick={() => props.onRemoveTrustRoot(rootA.id)}>
        remove root
      </button>
      <button type="button" onClick={() => props.onImportRevocationLists([listB])}>
        import list
      </button>
      <button type="button" onClick={() => props.onRemoveRevocationList(listA.id)}>
        remove list
      </button>
      <button type="button" onClick={() => props.onAddAttachments([new File(['x'], 'x.txt')])}>
        add attachment
      </button>
      <button type="button" onClick={() => props.onRemoveAttachment('x.txt')}>
        remove attachment
      </button>
      <button type="button" onClick={() => props.onReadAttachment('x.txt')}>
        read attachment
      </button>
    </section>
  ),
}));

const t = createTranslator('en');
// Stored entries shorter than a certificate or a CRL are dropped on read.
const der = (length: number, fill: number) => new Uint8Array(length).fill(fill);
const rootA = await trustRootFrom(der(64, 1), 'Root A', 1);
const rootB = await trustRootFrom(der(64, 2), 'Root B', 2);
const summary = { thisUpdate: null, nextUpdate: null, revokedCount: 0, delta: false };
const listA = await revocationListFrom(der(32, 7), 'CRL A', summary, 1);
const listB = await revocationListFrom(der(32, 9), 'CRL B', summary, 2);
const empty = trustStore.get();
/** The settings directory of the origin. */
const stored = new Map<string, unknown>();
const tab = new SessionStore().openDocument({
  name: 'a.pdf',
  bytes: new Uint8Array([1]),
  sha256: 'a',
  pageCount: 1,
});

const facts: DocumentFacts = {
  tabId: tab.id,
  bytesKey: workingBytesKey(tab),
  fonts: [{ baseFont: 'Helvetica' } as never],
  attachments: [{ id: 'a.txt', name: 'a.txt', description: '', size: 1 }],
  signatures: [],
  security: { encrypted: false, permissions: [] },
};

function view(overrides: Partial<Parameters<typeof PropertiesFacts>[0]> = {}) {
  const handlers = {
    onRetry: vi.fn(),
    onAddAttachments: vi.fn(),
    onRemoveAttachment: vi.fn(),
    onReadAttachment: vi.fn(),
  };
  render(<PropertiesFacts t={t} tab={tab} disabled={false} {...handlers} {...overrides} />);
  return handlers;
}

// The panel is a dynamic chunk (mocked here): resolve it once up front so no test races the first import.
beforeAll(async () => {
  await import('pdf-ui/panels');
}, 120_000);
beforeEach(() => {
  factsReading();
  trustStore.set(empty);
  clearToasts();
  stored.clear();
  files.read.mockReset().mockImplementation(async (name: string) => stored.get(name) ?? null);
  files.write.mockReset().mockImplementation(async (name: string, value: unknown) => {
    stored.set(name, value);
  });
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: { request: (_name: string, work: () => unknown) => work() },
  });
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, 'locks');
});

describe('PropertiesFacts', () => {
  it('shows the panel as loading until the facts of the tab are read, then what they hold', async () => {
    view({ disabled: true });
    expect(await screen.findByText('loading disabled')).toBeTruthy();
    expect(screen.getByText('fonts:none')).toBeTruthy();
    expect(screen.getByText('security:none')).toBeTruthy();

    act(() => factsRead(facts));

    expect(screen.getByText('loaded disabled')).toBeTruthy();
    expect(screen.getByText('fonts:1')).toBeTruthy();
    expect(screen.getByText('attachments:1 signatures:0')).toBeTruthy();
    expect(screen.getByText('security:false')).toBeTruthy();
  });

  it('hands the panel the imported roots and lists, and stores what the user imports or removes', async () => {
    const user = userEvent.setup();
    trustStore.set({ roots: [rootA], lists: [listA] });
    stored.set('trust-roots.json', { version: 1, roots: [rootA] });
    stored.set('revocation-lists.json', { version: 1, lists: [listA] });
    view();
    expect(await screen.findByText('roots:Root A')).toBeTruthy();
    expect(screen.getByText('lists:CRL A')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'import root' }));
    expect(await screen.findByText(/^roots:Root A,Root B$/)).toBeTruthy();
    expect(toastText()).toBe(t('props.sig.roots.added', { count: 1 }));

    await user.click(screen.getByRole('button', { name: 'remove root' }));
    expect(await screen.findByText('roots:Root B')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'import list' }));
    expect(await screen.findByText('lists:CRL A,CRL B')).toBeTruthy();
    expect(toastText()).toBe(t('props.sig.crls.added', { count: 1 }));

    await user.click(screen.getByRole('button', { name: 'remove list' }));
    expect(await screen.findByText('lists:CRL B')).toBeTruthy();
    expect(files.write).toHaveBeenCalledTimes(4);
  });

  it('passes the attachment actions through to the shell', async () => {
    const user = userEvent.setup();
    const handlers = view();
    await user.click(await screen.findByRole('button', { name: 'add attachment' }));
    await user.click(screen.getByRole('button', { name: 'remove attachment' }));
    await user.click(screen.getByRole('button', { name: 'read attachment' }));

    expect(handlers.onAddAttachments).toHaveBeenCalledWith([expect.objectContaining({ name: 'x.txt' })]);
    expect(handlers.onRemoveAttachment).toHaveBeenCalledWith('x.txt');
    expect(handlers.onReadAttachment).toHaveBeenCalledWith('x.txt');
  });

  it('keeps the panel and says what could not be read, with a retry button, when only the fonts or attachments failed', async () => {
    const user = userEvent.setup();
    const handlers = view();
    await screen.findByText('loading enabled');

    act(() => factsRead({ ...facts, fonts: [], attachments: [], unread: ['fonts', 'attachments'] }));

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain(t('inspection.fonts.failed'));
    expect(alert.textContent).toContain(t('inspection.attachments.failed'));
    expect(screen.getByText('loaded enabled')).toBeTruthy();
    // An unread font list is not an empty one.
    expect(screen.getByText('fonts:none')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: t('inspection.retry') }));
    expect(handlers.onRetry).toHaveBeenCalledTimes(1);

    act(() => factsRead(facts));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('puts an alert with a retry button in place of the panel when the facts could not be read', async () => {
    const user = userEvent.setup();
    const failure = new ToolError('internal', { engine: 'model' });
    const handlers = view();
    await screen.findByText('loading enabled');

    act(() => factsFailed({ tabId: tab.id, bytesKey: workingBytesKey(tab), error: failure }));

    const alert = screen.getByRole('alert');
    expect(alert.textContent).toContain(`${t(failure.messageKey)} ${t(failure.hintKey)}`);
    expect(screen.queryByRole('region', { name: 'stand-in' })).toBeNull();
    await user.click(screen.getByRole('button', { name: t('inspection.retry') }));
    expect(handlers.onRetry).toHaveBeenCalledTimes(1);
  });
});
