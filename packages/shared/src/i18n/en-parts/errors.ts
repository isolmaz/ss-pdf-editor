export const errorsPart = {
  'error.pending-redactions.message':
    'Redaction marks are not applied yet. Until then you cannot save, download, print or create another file, nor insert, replace or crop pages. You can still rotate, move and delete pages.',
  'error.pending-redactions.hint':
    'Nothing was written. Apply the redactions or clear the marks and try again; a file delivered with unapplied marks still carries the content to be removed.',
  'error.range-invalid.message': 'Page range could not be parsed.',
  'error.range-invalid.hint': 'Enter a range like 1-3, 5 or 8-10.',
  'error.value-out-of-range.message': 'A field value is outside the allowed range.',
  'error.value-out-of-range.hint': 'Enter a value between the minimum and maximum allowed limits.',
  'error.selection-empty.message': 'Select pages first.',
  'error.selection-empty.hint': 'Select one or more pages from the Pages panel.',
  'error.input-missing.message': 'This operation has nothing to work with yet.',
  'error.input-missing.hint':
    'Choose the file or images it asks for in the panel, or scan a page, then run it again.',
  'error.no-text.message': 'The selected pages hold no readable text.',
  'error.no-text.hint': 'The pages look scanned; run OCR first and try again.',
  'error.no-match.message': 'The search text was not found on the selected pages.',
  'error.no-match.hint':
    'Check the spelling, or turn off match case and whole word and try again. Scanned pages need OCR first.',
  'error.no-xfa.message': 'This document has no XFA form.',
  'error.no-xfa.hint': 'This operation only works on PDF forms that contain XFA.',
  'error.no-bookmarks.message': 'This document has no bookmarks to split at.',
  'error.no-bookmarks.hint': 'Choose another way to split the document.',
  'error.xfa-dynamic.message': 'This is a dynamic XFA form: its content exists only in the XFA template.',
  'error.xfa-dynamic.hint': 'Open it with “Fill XFA form”, or use “Convert XFA to normal PDF”.',
  'error.xfa-static.message': 'This is a static XFA form: its pages are already in the PDF.',
  'error.xfa-static.hint':
    'Use “Flatten form fields”, or “Remove XFA” to keep only the standard form fields.',
  'error.text-overflow.message': 'The new text runs off the bottom of the page.',
  'error.text-overflow.hint':
    'Shorten the text, or choose a smaller font size or line spacing. Your document is unchanged.',
  'error.ocr-language-empty.message': 'No recognition language is chosen.',
  'error.ocr-language-empty.hint': 'Choose at least one language and try again.',
  'error.text-present.message': 'All of the chosen pages already have text.',
  'error.text-present.hint':
    'There was nothing to read. To read them anyway, choose “Read again” under “Existing text”.',
  'error.glyph-missing.message': 'The text has characters that none of the available fonts contain: {chars}',
  'error.glyph-missing.hint':
    'Remove these characters from the text or replace them with ones the font has. Nothing was written; your document is unchanged.',
  'error.replacement-invalid.message':
    'The replacement text has line breaks, tabs or invisible characters that cannot be placed: {chars}',
  'error.replacement-invalid.hint':
    'Write the replacement on one line and remove these characters. Nothing was written; your document is unchanged.',
  'error.text-empty.message': 'There is no text to put on the page.',
  'error.text-empty.hint': 'Fill in the text field of the form, then run it again.',
  'error.certificate-unreadable.message':
    'The certificate file could not be opened: the password is wrong or the file is damaged.',
  'error.certificate-unreadable.hint':
    'Type the password that was set when the file was exported, or pick another .p12 or .pfx file.',
  'error.data-file-invalid.message': 'This data file could not be read.',
  'error.data-file-invalid.hint':
    'It is damaged or of another kind. Pick a data file exported from this app or another PDF reader.',
  'error.line-invalid.message': 'Line {line} must start with a name and an equals sign.',
  'error.line-invalid.hint':
    'Write one entry per line: name=value, or total = price * quantity to calculate.',
  'error.field-unknown.message': 'The form has no field with this name: {names}',
  'error.field-unknown.hint':
    'Check the spelling of the names in the calculation. Nothing was written; your document is unchanged.',
  'error.field-name-taken.message': 'The document already has a field named “{name}”.',
  'error.field-name-taken.hint': 'Give the new field another name.',
  'error.field-name-invalid.message': 'A field name cannot be empty or contain a period.',
  'error.field-name-invalid.hint': 'Type a name without periods, for example total_1.',
  'error.options-missing.message': 'This field type needs at least one option.',
  'error.options-missing.hint': 'Type the options separated by commas, for example Yes, No.',
  'error.password-policy.message': 'Operation halted by password policy.',
  'error.password-policy.hint':
    'The open password cannot be empty, and passwords cannot contain = or a comma.',
} as const;
