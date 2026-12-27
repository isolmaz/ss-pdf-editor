export const enginesPart = {
  'op.note.security.encryptionApplied': 'AES-256 encryption applied.',
  'op.note.security.opensWithoutPassword':
    'Document opens without password; permissions are restricted by owner password only.',
  'op.note.security.ownerPasswordGenerated':
    'Owner password was left empty; a random owner password was generated and not stored. Permissions cannot be changed with the open password.',
  'op.note.security.signatureInvalidated':
    'The document carries a digital signature. Encrypting rewrites the file, so the signature is no longer valid.',
  'op.note.security.signatureInvalidatedUnlock':
    'The document carries a digital signature. Removing the password rewrites the file, so the signature is no longer valid.',
  'op.note.security.verified': 'Output reopened and encryption verified.',
  'op.note.security.protectionRemoved': 'Password removed; output is unprotected.',
  'op.note.security.alreadyUnprotected': 'Document is already unencrypted; file unchanged.',
  'op.note.redact.contentErased': 'Targeted content deleted from document.',
  'op.note.redact.verified': 'Redaction verified: no content remains in marked areas.',
  'op.note.redact.singleRevision': 'Output is a single revision; prior version not retained in file.',
  'op.note.redact.imagesUntouched': 'Images untouched; only marked areas erased.',
  'op.note.redact.imagesLeft':
    'Images remain under the marks (page {pages}); what they show is still in the file.',
  'op.note.redact.copies.bookmarks': 'The erased words also stand in {count} bookmark title(s).',
  'op.note.redact.copies.destinations': 'The erased words also stand in the names of {count} link target(s).',
  'op.note.redact.copies.labels': 'The erased words also stand in {count} page label(s).',
  'op.note.redact.copies.articles': 'The erased words also stand in {count} article detail(s).',
  'op.note.redact.copies.properties': 'The erased words also stand in {count} document propert(ies).',
  'op.note.redact.copies.tags': 'The erased words also stand in the text of {count} accessibility tag(s).',
  'op.note.redact.copies.comments':
    'The erased words also stand in {count} comment or form field value(s) outside the marks.',
  'op.note.redact.emptyMarks':
    'Warning: mark on page {pages} did not overlap any content; no content erased in those areas.',
  'op.note.redact.metadataCleared':
    'Metadata cleared: every document property, custom ones and dates included, the XMP packets and the private application data.',
  'op.note.redact.producerKept': 'Producer string preserved.',
  'op.note.redact.attachmentsRemoved': '{count} attachment(s) removed.',
  'op.note.redact.tagTextRemoved':
    '{count} alternative or replacement text(s) of the tags on the redacted pages removed; they repeated the page text.',
  'op.note.redact.privateDataRemoved':
    '{count} metadata packet(s) and private application record(s) of the redacted pages removed; they can repeat the page text.',
  'op.note.redact.fieldsRemoved': '{count} form field(s) under the marked areas removed.',
  'op.note.redact.xfaDropped':
    'The XFA form definition and data were dropped: they still held the values of the removed fields. The remaining form fields keep their values.',
  'op.note.redact.annotationsRemoved':
    '{count} annotation(s) (comments, markup, links) under the marked areas removed.',
  'op.progress.encrypt': 'Encrypting document',
  'op.progress.decrypt': 'Removing password',
  'op.progress.redact': 'Erasing areas',
  'op.progress.redact.save': 'Rewriting document',
  'op.progress.ocr.detect': 'Detecting scanned pages',
  'op.progress.ocr.save': 'Writing text layer',
  'op.note.ocr.layerAdded': 'Invisible text layer of {words} word(s) added to {pages} page(s) ({dpi} DPI).',
  'op.note.ocr.skippedPages': '{count} page(s) with text skipped.',
  'op.note.ocr.overwriteIsAdditive':
    '"Read again" does not delete existing text; the recognised words are added as a new layer.',
  'op.note.ocr.lowConfidence': 'Page {page}: low recognition confidence ({confidence}%).',
  'op.note.ocr.hiddenLayer': 'Text layer rendered invisibly; text is selectable and searchable.',
  'op.note.ocr.bestModel':
    'Some of the chosen languages ship only the best-quality model, so recognition used it (slower, more accurate).',
} as const;
