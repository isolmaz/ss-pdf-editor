// @vitest-environment happy-dom
/** What people type into the library, and the tool that has to come first, with the real commands. */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createTranslator, loadLocale } from 'pdf-shared';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { recordingHost } from '../../command-host.fixtures';
import { buildCommands } from '../../commands';
import type { PlacedId } from '../../task-table';
import { LibrarySurface } from './LibrarySurface';

type Query = readonly [query: string, first: PlacedId];

const QUERIES: Readonly<Record<'en' | 'tr', readonly Query[]>> = {
  en: [
    ['Delete pages', 'page.delete'],
    ['pages delete', 'page.delete'],
    ['Extract pages', 'page.extract'],
    ['Rotate pages', 'page.rotate-left'],
    ['rotate rght', 'page.rotate-right'],
    ['rotating right', 'page.rotate-right'],
    ['Export text', 'tools.export-text'],
    ['Export images', 'tools.export-images'],
    ['export', 'file.export'],
    ['Change history', 'panel.history'],
    ['history', 'panel.history'],
    ['Bookmarks', 'view.outline'],
    ['edit bookmarks', 'tools.outline-edit'],
    ['Page boxes', 'page.boxes'],
    ['Two-page', 'view.book'],
    ['add page', 'page.insert'],
    ['insert a blank page', 'page.insert'],
    ['copy page', 'page.duplicate'],
    ['move pages', 'page.organize'],
    ['remove blank pages', 'page.remove-blank'],
    ['page numbers', 'tools.numbering'],
    ['compress', 'tools.optimize'],
    ['reduce size', 'tools.optimize'],
    ['pdf to word', 'tools.export-office'],
    ['convert pdf to word', 'tools.export-office'],
    ['word to pdf', 'file.convert'],
    ['pdf to jpg', 'tools.export-images'],
    ['combine files', 'file.merge'],
    ['password', 'tools.security'],
    ['remove password', 'tools.unlock'],
    ['signature', 'tools.signature-simple'],
    ['digital signature', 'tools.sign'],
    ['text', 'tools.text-edit'],
    ['fill form', 'tools.form-fields'],
    ['black out', 'tools.redact'],
    ['ocr', 'tools.ocr'],
    ['pdf/a', 'tools.pdfa-check'],
    ['save pdf/a', 'tools.pdfa'],
    ['compress pdf', 'tools.optimize'],
    ['split pdf', 'page.split'],
    ['save', 'file.save'],
    ['zoom', 'view.zoom-in'],
    ['sayfa sil', 'page.delete'],
  ],
  tr: [
    ['sayfaları sil', 'page.delete'],
    ['sayfa sil', 'page.delete'],
    ['SAYFALARI SİL', 'page.delete'],
    ['sayfaları ayıkla', 'page.extract'],
    ['sayfaları döndür', 'page.rotate-left'],
    ['sayfa döndürme', 'page.rotate-left'],
    ['saga dondr', 'page.rotate-right'],
    ['metni dışa aktar', 'tools.export-text'],
    ['görselleri dışa aktar', 'tools.export-images'],
    ['değişiklik geçmişi', 'panel.history'],
    ['geçmiş', 'panel.history'],
    ['yer imleri', 'view.outline'],
    ['sayfa kutuları', 'page.boxes'],
    ['sayfa boyutu', 'page.boxes'],
    ['iki sayfa', 'view.book'],
    ['boş sayfa ekle', 'page.insert'],
    ['sayfa numarası', 'tools.numbering'],
    ['KUCULT', 'tools.optimize'],
    ['sıkıştırma', 'tools.optimize'],
    ['dosyayı kucutl', 'tools.optimize'],
    ['word’e dönüştür', 'tools.export-office'],
    ['pdf birleştirme', 'file.merge'],
    ['şifre', 'tools.security'],
    ['parolayı kaldır', 'tools.unlock'],
    ['imza', 'tools.signature-simple'],
    ['e-imza', 'tools.signature-simple'],
    ['karartma', 'tools.redact'],
    ['formu doldurma', 'tools.form-fields'],
    ['yazdırma', 'file.print'],
    ['pdf sıkıştır', 'tools.optimize'],
    ['belge böl', 'page.split'],
    ['yorum', 'panel.comments'],
    ['delete pages', 'page.delete'],
    ['rotate right', 'page.rotate-right'],
  ],
};

/** The words name a tool that removes something, but not by its whole name: Enter does nothing yet. */
const HELD: Readonly<Record<'en' | 'tr', readonly Query[]>> = {
  en: [
    ['delete stored', 'settings.purge-document'],
    ['sensitive', 'settings.sensitive-session'],
    ['delete mark', 'edit.delete-mark'],
  ],
  tr: [
    ['sayfa silme', 'page.delete'],
    ['kayıtlı kopya', 'settings.purge-document'],
    ['hassas', 'settings.sensitive-session'],
  ],
};

beforeAll(async () => {
  await Promise.all([loadLocale('tr'), loadLocale('en')]);
});

describe.each(['en', 'tr'] as const)('in %s', (locale) => {
  const t = createTranslator(locale);
  const commands = buildCommands(recordingHost({ t }).host);
  const field = () => screen.getByRole('combobox');

  beforeAll(async () => {
    render(<LibrarySurface t={t} commands={commands} onClose={vi.fn()} onChoose={vi.fn()} />);
    // The names in the other language arrive a moment later.
    fireEvent.change(field(), { target: { value: locale === 'en' ? 'filigran' : 'watermark' } });
    await waitFor(() => expect(screen.queryAllByRole('option')).toHaveLength(1));
    return cleanup;
  });

  function answer(query: string) {
    fireEvent.change(field(), { target: { value: query } });
    const [first] = screen.queryAllByRole('option');
    return { first: first?.dataset.tool, forEnter: first?.getAttribute('aria-selected') === 'true' };
  }

  it.each(QUERIES[locale])('“%s” finds %s first, ready for Enter', (query, first) => {
    expect(answer(query)).toEqual({ first, forEnter: true });
  });

  it.each(HELD[locale])('“%s” finds %s, and Enter alone does not run it', (query, first) => {
    expect(answer(query)).toEqual({ first, forEnter: false });
  });

  it('puts each command first when its whole name is typed', () => {
    const missed = commands
      // The command that opens the library is not in it.
      .filter(({ id }) => id !== 'help.palette')
      .map(({ id, labelKey }) => ({ id, ...answer(t(labelKey)) }))
      .filter(({ id, first, forEnter }) => first !== id || !forEnter);
    expect(missed).toEqual([]);
  });
});
