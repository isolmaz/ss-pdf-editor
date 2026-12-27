/**
 * Page composition, split and image operations — the notes and progress
 * sentences of `ops/compose.ts`, `ops/split.ts` and `ops/images.ts`.
 *
 * Why these are their own part: every entry is a *measurement* the operation
 * reports back (what the engine carried, what it dropped, what it is doing right
 * now), so the wording is part of the product's honesty contract rather
 * than UI decoration. `op.note.compose.catalog` is shared by `composeDocument`
 * and `mergeDocuments` because both put back the same document settings and
 * therefore cannot keep the same ones.
 *
 * `tr.ts` includes this part.
 */

export const pageopsPart = {
  // Progress: real units, never a synthetic percentage.
  'op.progress.compose.extract': 'Sayfalar bileştiriliyor…',
  // Counts belong to the banner's own template (`op.progress`): a label that also interpolates them
  // prints the placeholder twice — "Döndürme uygulanıyor:
  // {done}/{total} (1/1)" — because the label is translated with no params.
  'op.progress.compose.rotate': 'Döndürme uygulanıyor',
  'op.progress.merge.documents': 'Belgeler birleştiriliyor…',
  'op.progress.split.parts': 'Parça üretiliyor',
  'op.progress.images.embed': 'Görseller ekleniyor',
  'op.progress.images.render': 'Sayfalar görüntüye dönüştürülüyor',

  // composeDocument
  'op.note.compose.storage': 'Açıklamalar ve form değerleri belgenin kendi deposundan taşındı.',
  'op.note.compose.catalog':
    'Korunamayanlar: betikler, makale dizileri, ek form verisi, adlandırılmış bağlantı hedefleri ya da belgenin açıldığı sayfa.',
  'op.note.compose.attachments': 'Belgenin {count} eki yeni dosyada yok.',
  'op.note.compose.sharedFields':
    'Eklenen ya da yinelenen sayfalardaki {count} form alanı başka bir alanla aynı adı taşır ve onun değerini gösterir.',
  'op.note.compose.rotation': '{count} sayfaya döndürme uygulandı (kaynak döndürme + istenen açı).',
  'op.note.compose.outlineCopies':
    'Bazı yer imlerinin hedefi okunamadığı için çoğaltılan sayfalar bunları en fazla {copies} kez yinelemiş olabilir.',
  'op.note.compose.verified': 'Bileşim doğrulandı: {pages} sayfa.',

  // mergeDocuments
  'op.note.merge.metadata': 'Eklenen belgelerin üst verisi taşınmadı; Info ve XMP taban belgeden alındı.',
  'op.note.merge.encryptionDropped':
    'Birleştirilen belgelerin parola koruması taşınmadı; birleştirilmiş dosya korumasızdır.',
  'op.note.merge.structure':
    'Birleşen yapı ölçüldü: {outline} yer imi, {labels} sayfa etiketi kaydı, {fields} form alanı.',
  'op.note.merge.labels':
    'Sayfa etiketleri: her sayfa kendi belgesinin verdiği etiketi korudu; sayfa etiketi olmayan bir belgeden eklenen sayfalar kendi belgesi içinde 1, 2, … diye numaralandı.',
  'op.note.merge.labelsLost':
    'Sayfa etiketleri {expected} aralık olarak planlandı, ancak sonuçta {actual} aralık kaldı.',
  'op.note.merge.outlineLost': 'Taban belgede {expected} yer imi vardı, sonuçta {actual} kaldı.',
  'op.note.merge.sharedFields':
    '{count} form alanı adı birden fazla birleştirilen belgede geçiyor; aynı adı taşıyan alanlar artık tek bir değeri paylaşır.',
  'op.note.merge.fieldsRenamed':
    'Adı başka bir alanla aynı, değeri, türü veya ayarı farklı olan form alanlarına yeni ad verildi: {names}.',
  'op.note.merge.verified': 'Birleştirme doğrulandı: {pages} sayfa.',
  'op.note.merge.interleaved': 'Ön ve arka yüzler sırayla birleştirildi: {fronts} ön, {backs} arka sayfa.',
  'op.note.merge.backsReversed': 'Arka yüzler son sayfadan ilk sayfaya doğru alındı.',
  'op.note.merge.unequalFronts':
    'Ön yüzlerde arka yüzlerden {count} sayfa fazla var; fazla sayfalar sona eklendi.',
  'op.note.merge.unequalBacks':
    'Arka yüzlerde ön yüzlerden {count} sayfa fazla var; fazla sayfalar sona eklendi.',

  // imagesToPdf
  'op.note.images.unsupported': 'Desteklenmeyen görsel atlandı: {name}',
  'op.note.images.failed': 'Görsel eklenemedi (bozuk olabilir) ve atlandı: {name}',
  'op.note.images.exif': '{count} görselde EXIF yönü uygulandı.',
} as const;
