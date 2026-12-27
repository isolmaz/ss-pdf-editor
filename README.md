# SsPdfEditor

[![CI](https://github.com/isolmaz/ss-pdf-editor/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/isolmaz/ss-pdf-editor/actions/workflows/ci.yml?query=branch%3Amain)

A free PDF editor that runs entirely in the browser. Documents are opened, edited and saved on
your device and are never uploaded. The interface is in Turkish and English.

[Open the editor](https://pdf.isolmaz.com/editor/) ·
[Website](https://pdf.isolmaz.com/) ·
[Report a bug](https://github.com/isolmaz/ss-pdf-editor/issues/new/choose)

![The editor with an open report: tasks and tools at the top, page thumbnails on the left](docs/images/editor.webp)

## Features

- **Read:** search, thumbnails, outline, tabs, book and full-screen views, reading mode with
  read-aloud.
- **Annotate:** highlight, underline, strike-out, squiggly, ink, shapes, notes, typed text, links,
  measurements; comment replies and review status; XFDF, FDF and JSON import and export.
- **Edit text:** retype a paragraph in place, find and replace across the document.
- **Pages:** insert, delete, duplicate, reorder, rotate, extract, split, merge, replace, crop,
  straighten scans, split two-up scans, remove blank pages, page labels.
- **Forms:** fill, create, detect fields on a flat page, calculate, flatten, import and export data,
  XFA forms.
- **Sign:** place a drawn, typed or photographed signature; sign with a PKCS#12 certificate
  (PAdES B-B); check existing signatures.
- **Protect:** redact, sanitize, encrypt with AES-256, remove a known password.
- **Convert to PDF:** images, camera scans, Word, Excel, PowerPoint, HTML, text, CSV, EPUB, FB2.
- **Convert from PDF:** Word, Excel, CSV, text, Markdown, images, PDF/A.
- **OCR:** makes scans searchable in 27 languages.
- **Document tools:** outline, attachments, layers, properties, headers and footers, Bates numbers,
  watermarks, image replacement, compression, repair, comparison, batch processing, accessibility
  and PDF/UA checks, tag editing.
- **Print:** several pages per sheet, booklet, poster.

## Privacy

- There is no upload, no account, no telemetry and no server code. The host serves static files.
- Engines and fonts come from the same origin. The content security policy
  ([`public/_headers`](public/_headers)) lets the page connect only to that origin.

The browser keeps these on your device:

- drafts, and copies of the documents you open, so that unsaved work survives a closed tab;
- the recent files list (name, size, page count, time, star, and a SHA-256 fingerprint of the content)
  and, in Chromium-based browsers, a link that reopens the file after asking you;
- signature pictures you choose to remember, and certificates and revocation lists you import;
- preferences, including the author name of new marks;
- the editor's own files, for offline use.

A **sensitive session** keeps no draft, no document copy and no recent entry. A document opened with
a password starts one, and Settings turns it on for any other document.

To delete what is stored, use **Settings → Privacy and storage**: it removes the copies of the open
document or, with **Delete all local data**, everything. Close other editor windows first. A browser
without the Web Locks API cannot tell whether they are closed; there, clear the site data in the
browser instead. Your original files and downloads are not touched. Deleting is not secure erasure:
the bytes on the disk are not overwritten.

## Limits

| | Desktop | Phone or tablet |
|---|---|---|
| Largest document | 2,000 pages, 300 MB | 2,000 pages, 300 MB |
| Editable up to | the same | 300 pages, 64 MB |

- **Saving:** only Chromium-based browsers can write over the opened file. Others download a copy.
- **Redaction** checks the marked areas. If an erased word also stands in a bookmark, a property, a
  comment or an accessibility tag elsewhere, the report says so and leaves it to you.
- **Signatures you draw, type or photograph** are pictures. They prove nothing about who signed.
- **Certificate signatures** carry no timestamp. Trust and revocation are judged only from
  certificates and lists you import or the PDF contains; nothing is looked up online.
- **PDF/A, PDF/UA and accessibility checks** cover a part of each standard. Passing is not a
  certificate.
- **Conversion** is approximate in both directions, and each report says what was lost. DOC, XLS, PPT,
  OpenDocument and RTF files are not supported.
- **Text editing** works on horizontal text. A font that cannot be reused is replaced by a similar one.
- **XFA** scripts never run.
- **Password-protected documents** open read-only. An unlocked copy can be edited.
- **Repair** cannot bring back content that is missing from the file.
- **Offline:** after the first visit the editor downloads by itself what opening, editing, printing and saving
  need, about 9 MB; stay online until it is done. File conversion, OCR and PDF/A need **Prepare** under
  **Settings → Offline packages**. With the browser's data saver on, everything does.

## Setup

You need Node 26 or later and pnpm 9.15.9.

```bash
pnpm install --frozen-lockfile
pnpm fetch:engines --sync   # copies the engines and fonts out of the installed packages
pnpm dev                    # http://localhost:5173/editor/
```

The engines and fonts are not in the repository, so a fresh clone needs the second step.

## Commands

| Command | What it does |
|---|---|
| `pnpm dev` | Development server |
| `pnpm build` | Builds the editor into `apps/web/dist` |
| `pnpm assemble:dist` | Puts the build, engines and licence texts together in `dist/` |
| `pnpm preview` | Serves `dist/` with the production headers on port 4178 |
| `pnpm check`, `pnpm typecheck` | Lint and format check, type check |
| `pnpm unit` | Unit tests |
| `pnpm e2e` | Browser tests against `dist/` |
| `pnpm ci:verify` | The checks of the `verify` job in CI |

To deploy by hand (Cloudflare credentials are needed for the last step):

```bash
pnpm build
pnpm worker:deploy:dry      # assembles dist/ and shows what would be published
pnpm worker:deploy          # publishes it
```

## More

- [CONTRIBUTING.md](CONTRIBUTING.md): checks, CI, tests, translations, wording rules.
- [docs/architecture.md](docs/architecture.md): the rules the code depends on.
- [docs/ocr-evaluation.md](docs/ocr-evaluation.md): why Tesseract is the OCR engine.
- [SECURITY.md](SECURITY.md): how to report a vulnerability.
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)

## License

Copyright (C) 2026 isolmaz <info@isolmaz.com>. Licensed under the GNU Affero General Public License,
version 3 or later; see [LICENSE](LICENSE). It comes without any warranty.

The distribution contains MuPDF (AGPL-3.0-or-later) and Ghostscript (AGPL-3.0-only), so the combined
work is distributed under version 3. **Settings and help → Source code** in the editor links to this
repository, as section 13 of the licence requires.

The licence texts of every bundled engine, library and font ship in `dist/licenses/`, listed in its
`INDEX.json`. Their sources are named in [`tools/licence-texts.mjs`](tools/licence-texts.mjs).
