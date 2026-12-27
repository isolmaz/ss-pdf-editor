// @vitest-environment happy-dom
/** The library filled from the real commands and the real task table, in Turkish. */

import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createTranslator, loadLocale } from 'pdf-shared';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';
import { recordingHost } from '../../command-host.fixtures';
import { buildCommands, type CommandHost } from '../../commands';
import { LibrarySurface } from './LibrarySurface';

const t = createTranslator('tr');

beforeAll(async () => {
  await loadLocale('tr');
});
afterEach(cleanup);

function show(state: Partial<CommandHost> = {}) {
  const onChoose = vi.fn();
  const commands = buildCommands(recordingHost({ t, ...state }).host);
  render(<LibrarySurface t={t} commands={commands} onClose={vi.fn()} onChoose={onChoose} />);
  return onChoose;
}

const field = () => screen.getByRole('combobox');
const option = (name: string) => screen.getByRole('option', { name });
const reasonOf = (row: HTMLElement) =>
  document.getElementById(row.getAttribute('aria-describedby') ?? '')?.textContent;

it('lists the six tasks, then what starts, downloads and shows a document', () => {
  show();
  expect(screen.getAllByRole('group').map((group) => group.getAttribute('aria-labelledby'))).toHaveLength(9);
  for (const [group, name] of [
    ['Düzenle', 'Metni düzenle'],
    ['Belge araçları', 'Dosyayı küçült'],
    ['Yeni belge', 'PDF’leri birleştir'],
    ['İndir', 'Yazdır'],
    ['Görünüm', 'Katmanlar'],
  ] as const) {
    expect(within(screen.getByRole('group', { name: group })).getByRole('option', { name })).toBeTruthy();
  }
});

it('runs the tool found by a word typed without Turkish letters', async () => {
  const onChoose = show();
  await userEvent.type(field(), 'KUCULT{Enter}');
  expect(onChoose.mock.calls).toEqual([['tools.optimize']]);
});

it('finds a tool by its name in the other language', async () => {
  show();
  await userEvent.type(field(), 'watermark');
  await waitFor(() => expect(option('Filigran ekle')).toBeTruthy());
  await userEvent.clear(field());
  await userEvent.type(field(), 'rotate left');
  await waitFor(() => expect(option('Sola döndür')).toBeTruthy());
});

it.each([
  ['stamp', 'Görsel ekle'],
  ['damga', 'Görsel ekle'],
  ['kaşe', 'Görsel ekle'],
  ['hyperlink', 'Bağlantı ekle'],
  ['köprü', 'Bağlantı ekle'],
  ['wavy', 'Dalgalı çizgi'],
  ['dalgalı', 'Dalgalı çizgi'],
  ['pen', 'Serbest çizim'],
  ['kalem', 'Serbest çizim'],
  ['calculate', 'Formu doldur'],
  ['hesapla', 'Formu doldur'],
  ['lock fields', 'Formu doldur'],
  ['alanları kilitle', 'Formu doldur'],
  ['fill form fields', 'Formu doldur'],
  ['form alanlarını doldur', 'Formu doldur'],
  ['import comments', 'Yorumlar'],
  ['yorumları içe aktar', 'Yorumlar'],
  ['export comments', 'Yorumlar'],
  ['yorumları dışa aktar', 'Yorumlar'],
])('finds by the word “%s” the tool “%s”', async (word, name) => {
  show();
  await userEvent.type(field(), word);
  expect(option(name)).toBeTruthy();
});

it('says where a tool of the "More" panel is, and lists by search what has no row of its own', async () => {
  show();
  expect(screen.queryByRole('option', { name: 'Sayfaya sığdır' })).toBeNull();
  await userEvent.type(field(), 'sayfa');
  expect(within(option('Sayfa etiketleri')).getByText('Sayfalar › Daha fazla')).toBeTruthy();
  expect(within(option('Sayfaya sığdır')).getByText('Alt çubuk')).toBeTruthy();
});

it('gives the reason of an XFA tool on a document without an XFA form', () => {
  show({ hasXfa: false });
  const row = option('XFA formunu doldur');
  expect(row.getAttribute('aria-disabled')).toBe('true');
  expect(reasonOf(row)).toContain(t('error.no-xfa.message'));
});

it('keeps a tool that only lacks a document available: choosing it asks for the file', async () => {
  const onChoose = show({ hasDocument: false, canEdit: false, protection: 'none', hasXfa: true });
  const row = option('Dosyayı küçült');
  expect(row.hasAttribute('aria-disabled')).toBe(false);
  await userEvent.click(row);
  expect(onChoose.mock.calls).toEqual([['tools.optimize']]);
});
