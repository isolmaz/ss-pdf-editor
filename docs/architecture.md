# Architecture

This document holds the rules the code depends on and the reasons that one file cannot show. How a feature
works is described in the header comment of its module. For use and setup see the [README](../README.md), for
checks and CI see [CONTRIBUTING.md](../CONTRIBUTING.md).

## Principles

1. **No document leaves the device.** There is no server code. Engines and fonts come from the app's own
   origin, and the content security policy blocks every other connection.
2. **An operation takes bytes and returns a whole new PDF with a report.** It never edits the bytes it is
   given.
3. **A result is checked before it is offered.** An operation that promises something reads its own output
   back, and throws instead of returning a file that breaks the promise.
4. **A report never claims what was not checked.** A loss, a skipped check and an unknown are each said in
   words.

## Packages

```mermaid
graph LR
    web["apps/web"] --> ui["pdf-ui"] --> core["pdf-core"] --> text["pdf-text-engine"] --> shared
    web --> core
    web --> model["pdf-model"] --> shared
    ui --> model
```

- Dependencies point one way. `packages/pdf-core` does not know the interface or the session.
  `packages/pdf-model` and `packages/pdf-text-engine` use neither an engine nor the DOM, so they run in Node.
- The packages have no build step: their exports point at the TypeScript sources and Vite compiles them.
- Text for the user, errors included, goes through the message keys and `ToolError` of `packages/shared`.
- `packages/pdf-ui` gets everything through props. State lives in `apps/web`, in one store per feature. The
  list of open documents lives only in the `SessionStore` of `packages/pdf-model`.
- **First load.** `BUILD_BUDGETS` in `packages/shared/src/limits.ts` caps the scripts of the first paint, the
  larger language catalogue included. Import `pdf-ui` through its subpath exports, because its root export
  pulls every panel into the first load. Signing stays out of `packages/pdf-core/src/ops/index.ts` for the
  same reason.
- **React Compiler.** A compiled component keeps its output until an input changes. The viewer is one
  long-lived object whose answers move with every zoom and resize, so a component that reads it while
  rendering must take `layoutRevision` as an input, or its marks stay where they were. The compiled scope is
  in `apps/web/react-compiler.ts`.

## Engines

| Engine | Used for |
|---|---|
| pdf.js | Display, text reading, form input, page composition, checking what MuPDF wrote |
| MuPDF | All other writing: annotations, forms, text, redaction, encryption, repair |
| Tesseract | OCR |
| Ghostscript | PDF/A only |

- Engines are loaded and called through the adapters in `packages/pdf-core/src/engines/`. The exceptions are
  the viewer and the XFA form in `packages/pdf-ui`, which draw with pdf.js's viewer layer, and
  `packages/pdf-core/src/text-source.ts`, which needs its operator list.
- An engine gets a copy of the bytes, never the master: pdf.js may detach the buffer it is given.
- Tesseract looks for its files on a CDN by default. Every path is therefore passed explicitly, and its own
  model cache is off, because it stores the fast and the best model of a language under one name.

These MuPDF 1.28.1 traps give a damaged file or a crash without an error:

- **Never save with `garbage=compact`, `deduplicate` or `clean` after an edit.** Renumbering loses streams.
  Use `MUPDF_REWRITE_OPTIONS` (`packages/pdf-core/src/engines/mupdf-write.ts`).
- **Never call `resolve()` on an object that may be a stream** (`packages/pdf-core/src/ops/sanitize-graph.ts`).
- A plain JavaScript string is written as a PDF name, not as text. A missing key is a shared null object
  that throws when it is used (`packages/pdf-core/src/engines/mupdf-write.ts`).
- Saving an encrypted file without a valid password writes unreadable pages. Encrypting and unlocking
  therefore re-open their output (`packages/pdf-core/src/ops/security.ts`).
- MuPDF memory is not garbage-collected. Whoever opens a document destroys it.

pdf.js composes pages for insert, delete, move, rotate, split and merge. It drops layers, document settings,
some tags and, with a second source, page labels. `packages/pdf-core/src/ops/compose-restore.ts` puts back
what it can and the report names the rest.

## Coordinate spaces

| Space | Origin | Used by |
|---|---|---|
| App space | Unrotated page, top left, y down, points | Overlays, `PageRect`, redaction marks, the text engine |
| PDF user space | Bottom left, y up, points | Everything written into the file |
| MuPDF page space | Page as displayed, `/Rotate` and `/UserUnit` applied, top left, y down | MuPDF search, text and annotation rectangles |
| Client pixels | Window | Pointer events and overlay drawing |

- **The wrong space fails silently.** MuPDF accepts a rectangle in the wrong space and removes nothing.
- App space differs from user space only by the flip at the top edge of the page box, so an offset CropBox
  adds nothing.
- Test geometry on pages turned by 90, 180 and 270 degrees, with an offset CropBox and with `/UserUnit` 2.
- pdf.js sizes pages as `content-box`. With `border-box` the canvas drifts away from the text and the hit
  areas.

## Document state

- **Source:** the bytes that were opened. They are never overwritten.
- **Working version:** the newest bytes an operation produced, plus marks not yet written into them.
- **Output:** what a Save or an Export wrote, with its hash and the result of its checks.

The journal (`packages/pdf-model/src/journal.ts`) is one chronological list for all engines. Undo returns to
an earlier version's bytes; nothing is replayed.

- Entries are plain data, because a draft stores them.
- `id` names a transition and `stateId` names a state. A state has the same `stateId` after undo and redo.
- A new step drops the redo steps first, and only then is the memory budget applied. In the other order,
  versions nobody can reach push out versions the user can still return to.
- The shown version and the one the next undo returns to are kept whatever the budget says.

## Operations

- `packages/pdf-core/src/ops/types.ts` defines the contract: bytes in, bytes and a report out, cancellable
  through an `AbortSignal`.
- The report lists step ids. Each id needs an entry in `OPERATION_TABLE` (`apps/web/src/operations.ts`) that
  says which facts the step may change. An id without one makes the save read as unverified.
- Notes of kind `lost` and `warning` are always shown. Only `changed` and `preserved` may be folded away.
- Applying a result checks that the document is still the version the operation started from. If not, the
  result is dropped and the user is told.

## Saving

```mermaid
flowchart TD
    A["Save"] --> B["Take the save lock, then ask for permission or a target file"]
    B --> C{"Unapplied redaction marks?"}
    C -->|yes| X["Refuse, write nothing"]
    C -->|no| D["Choose the base bytes, write pending marks into them"]
    D --> E{"Does the save break a signature?"}
    E -->|yes| F["Ask the user"]
    E -->|no| G["verifyForWrite"]
    F -->|confirmed| G
    G --> H{"Has the target file changed on disk?"}
    H -->|yes| I["Ask: overwrite, save as or cancel"]
    H -->|no| J["Write, then record the output"]
```

- **The base bytes** are, in this order: what pdf.js holds if it has unsaved form values, else the newest
  produced bytes, else the source. Any other order loses a value the user has just typed
  (`materializeBase` in `apps/web/src/operations.ts`).
- **The lock comes before the file picker.** The picker can stay open for minutes, and a second Save would
  write the same document again.
- **Write permission is asked for in the click.** The browser grants it only during a user gesture.
- **The change check belongs to the file about to be written**, not to the file that was opened.
- **Redaction marks refuse the save** and every other way the bytes leave the tab, print and snapshot
  included. The file would otherwise still hold what the user asked to remove.
- **A file handle is attached only after its write succeeded.** A failed write leaves the document unsaved.
- **An export is a copy**, unless the document has no file and the browser can only download.
- `incremental` means that the output starts with every byte of the opened file. It is measured.

`verifyForWrite` compares the output with the open document on twelve facts: page count, page order, page
content, text content, rotation, crop box, form field count, form field values, annotations, outlines, page
labels and signatures.

- A change the run's own steps did not declare stops the save. After a step the table does not know, it is
  reported instead.
- `annotations` and `signatures` are always reported as not checked: the open document cannot serve as a
  reference for them.
- Above 64 pages the page contents are sampled. Above 64 MiB only the page count, rotation and crop box are
  compared. The result says so.

## Local storage

Drafts and document copies live in the origin's private file system, which all windows share.

- **When in doubt, keep.** A stored copy is deleted only when every draft could be read and no draft, open
  document or other window refers to it.
- A window's silence proves nothing. Each window holds a Web Lock, and a clean-up waits until every living
  window has answered. Without that knowledge nothing is deleted
  (`apps/web/src/vault-channel.ts`).
- A draft belongs to the window that holds its lock. Only that window restores or writes it.
- Take the vault lock first and the window's write queue inside it. The other order can deadlock.
- One unreadable journal entry makes the whole draft unreadable. Skipping it would shift every later step.
- Phones store the current version without its history, because their storage is small.
- A sensitive session stores no draft, no copy, no file handle and no recent entry. A document made from it
  is sensitive too.
- Deleting does not overwrite the disk. The interface never calls it secure erasure.
- Imported certificates are written to storage first and applied afterwards, one window at a time. A trust
  decision on screen is therefore always the stored one.

## Redaction

- Text and pictures are erased from the content, not covered. The page is not turned into a picture.
- MuPDF's `applyRedactions` leaves much behind. These are removed separately: annotations and form fields
  under a mark with their popups and replies, vector drawing, page thumbnails, tag text, and the XFA data of
  a removed field.
- On a turned page a note's icon is drawn beside its `/Rect`. A mark over either one removes the note.
- The output is a full rewrite with a single revision. An incremental save would keep the erased content.
- The output is opened again and the marked areas are searched. Text left there, or text in a tiling pattern
  or soft mask, stops the operation.
- MuPDF filters a form as if it stood alone: it drops what the form inherits from the page around it. Before
  the marks are applied, each form is replaced by a copy that sets the colours, line style, text state and
  resources it inherits.
- MuPDF compares only the numbers of a colour with the last ones it wrote, not their colour space, and drops an
  equal colour after a change of space. The content is prepared so that such a colour is written out.
- `/PieceInfo` and the `/Metadata` of marked pages and their forms are always removed: applications keep whole
  copies of a page there.
- A tiling pattern under a mark is accepted only if a whole cell of it also shows outside the marks. Otherwise
  its drawing would stay in the file, and the operation stops.
- Erased words that also stand in bookmarks, properties, other comments or the accessibility tags of
  unmarked pages are counted and reported, not removed.
- The separate audit reads the file without decompressing it. It cannot prove that compressed content is
  clean, and says so.

## Sanitize

- One function counts and removes. It then runs on the output, where every chosen category must count zero.
- It visits every object by number, because unreachable objects can still hold data.

## Signatures

- **A signed file is extended, never rewritten.** Every rewrite breaks its signatures. A file MuPDF had to
  repair cannot be extended; the report then says that earlier signatures are lost.
- Signing is the last step on a file.
- Four answers are given separately: integrity, trust, revocation, and changes after signing. There is no
  single "valid" badge.
- Trust comes only from certificates the user imports. There is no built-in list.
- A revocation list counts only when the certificate's real issuer, or a responder that issuer authorised,
  signed it. An issuer with the right name is not enough, since a PDF can carry a forged one.
- With no usable list the answer is "unknown", never "not revoked".
- The signer's own time proves nothing. Only a timestamp from a trusted and cleared authority is used to
  judge a signature.
- A check that cannot be finished is `indeterminate`, not `untrusted`. Certificate policies are not processed.

## Forms and XFA

- A static XFA form stores each value twice. Every write to a field also updates the XFA data, or Acrobat
  shows the old value.
- The main viewer never turns on pdf.js's XFA mode: the page list would come from the form template and
  differ from the PDF's. Only the XFA form and its flattening use it.
- XFA scripts never run.
- pdf.js saves a value without a drawing when the field's font lacks a letter, as Helvetica does for `ğ` and
  `ş`. `packages/pdf-core/src/ops/form-appearance.ts` draws it.

## Text

- The text engine is pure: plain data in, plain data out, in app space.
- A font found in the document is reused only for characters it already draws there, because an embedded
  subset holds nothing else.
- The standard 14 fonts cannot spell `ğ ş ı İ`. Noto Sans is the fallback.
- Upper and lower case follow Turkish: `İ` matches `i` and `I` matches `ı`. The result list and the
  highlights on the page share one comparison.
- OCR renders the page as displayed and maps each word back once, so `/Rotate` cancels out.

## PDF/A

- Ghostscript converts because MuPDF cannot convert colours, embed a font the file lacks, or flatten
  transparency.
- Ghostscript drops form fields and annotations that do not print, and loses the text mapping of some fonts.
  `packages/pdf-core/src/ops/pdfa-prepare.ts` handles each case first.
- A file that fails a rule, or has a rule that could not run, is not offered.
- The checker covers a part of veraPDF's rules and does not replace it.

## Pictures and Word files

- A JPEG's EXIF orientation is applied to the page and then reset in the embedded copy. Readers based on
  MuPDF would otherwise turn the picture twice.
- LibreOffice ignores the rotation of a text box. The Word export writes text turned by a quarter as a
  vertical text box, which Word and LibreOffice both draw.

## Viewer and marks

- pdf.js's own annotation editors stay off. The app draws, selects and edits marks itself.
- A rewritten document loads in a second viewer slot. The old pages stay on screen until the new one has
  painted.
- A mark written by the editor carries `pdf-editor-ann:<id>` in `/NM`. The pending mark and its copy in the
  file are the same mark.
- Marks cannot be edited until the file's own annotations have been read. An unread list is not an empty one.
- Removing an annotation never touches page content. Form fields are refused, because the form would lose
  them.

## Offline use

- `public/sw.js` caches static files only, never documents.
- An engine's address contains a hash of its files, so it can be cached for good. Fonts keep their address and
  are revalidated.
- The cache name covers the pinned files and the build. An old cache is deleted only when no open window can
  still need it.
- After the first load the worker stores by itself what editing needs: the editor's own files, pdf.js, MuPDF
  and the document fonts. The page asks for it at every start once the browser is idle, so a copy that was
  interrupted is completed at the next start. It does not ask when the browser is set to save data.
- That copy gives way. It fetches one file at a time at low priority, waits while a page is loading something,
  and stops when an update is found, because a worker that still has work holds the update back. An update
  that waits stores its own copy before it takes over. Deleting all local data first ends
  a copy under way, one made by Prepare included.
- Every pinned file is in a capability, or `apps/web/src/offline.test.ts` gives the reason why a prepared
  device can do without it.
- A cache holds one release. The worker copies nothing while the server offers another release, and does not
  store a newer start page over its own. If a release arrives while a worker is being installed, the install fails
  with nothing stored, and the browser installs the new release's worker at its next check.
- File conversion, text recognition and PDF/A wait for **Prepare** in the settings.
- "Ready" means that every file of a capability is in this build's cache. The lists are in
  `apps/web/src/offline-packages.json`. The build adds the editor's own files: `tools/offline-chunks.mjs`
  follows the build's own graph from the modules listed under `onRequest`, and only what nothing else loads
  waits for Prepare.
- The page sends the worker names of capabilities, never addresses.

## Build and hosting

- `tools/asset-pins.json` pins the hash of every engine and font file. `tools/assemble-dist.mjs` stops when a
  file or a licence text is missing.
- `public/_headers` is the only place for the security headers. The development server, the preview and the
  live host all use it. The development server alone also allows inline scripts, which React's refresh needs.
- `/editor/*` is cross-origin isolated, so everything it loads must come from the same origin.
- The host is a Cloudflare Worker that serves `dist/` and runs no code. The start and legal pages of the same
  domain belong to a second Worker, built from a private repository. It claims its paths with routes.
- Playwright's bundled Chromium 153 kills an off-the-record page that reads a file handle from IndexedDB.
  Chrome 154 and Edge 154 do not. A browser test therefore cannot reopen a document through its stored handle.
