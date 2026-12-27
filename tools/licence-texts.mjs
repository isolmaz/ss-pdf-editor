/**
 * The licence texts the distribution ships, and the two questions the gates ask of them.
 *
 * MIT, BSD, Apache-2.0, OFL-1.1 and AGPL-3.0 all require the notice to accompany the
 * copies that are distributed, and a minifier strips the comments that would otherwise
 * carry it. The sources are the **installed packages** — the same bytes the engines come
 * from — rather than the pin table: `tools/asset-pins.json` exists to guarantee the
 * *runtime* engine bytes, and mixing licence texts into it would blur what that gate
 * proves. Each entry names the package it came from, so the copy is checkable.
 *
 * `check-licenses.mjs` fails when a listed text cannot be found; `assemble-dist.mjs` fails for
 * that too, and when the editor's bundle holds a package that is not listed.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

/**
 * @typedef {object} LicenceSource
 * @property {string} component What the text covers: a package name, with ` (part)` for a second text of it.
 * @property {string} [package] The package that holds the text, when `component` does not name it.
 * @property {string} file The text, relative to that package.
 * @property {string} [notice] Words the shipped copy puts before the text.
 */

/** @type {readonly LicenceSource[]} */
export const LICENCE_SOURCES = [
  { component: 'mupdf', file: 'LICENSE' },
  // PDF/A conversion (`pdf-core/ops/pdfa.ts`): Ghostscript compiled to WebAssembly.
  { component: '@bentopdf/gs-wasm', file: 'LICENSE' },
  { component: 'tesseract.js', file: 'LICENSE.md' },
  { component: 'tesseract.js-core', file: 'LICENSE' },
  { component: '@fontsource/space-grotesk', file: 'LICENSE' },
  { component: '@fontsource/dm-sans', file: 'LICENSE' },
  { component: '@fontsource/dancing-script', file: 'LICENSE' },
  { component: '@fontsource/great-vibes', file: 'LICENSE' },
  { component: '@expo-google-fonts/noto-sans', file: 'LICENSE' },
  { component: '@expo-google-fonts/noto-sans (font)', file: 'LICENSE_FONT' },
  // The OCR font catalog (`pdf-core/ops/ocr-font-catalog.ts`): open families a scanned page can be set in.
  { component: '@expo-google-fonts/roboto', file: 'LICENSE' },
  { component: '@expo-google-fonts/roboto (font)', file: 'LICENSE_FONT' },
  { component: '@expo-google-fonts/open-sans', file: 'LICENSE' },
  { component: '@expo-google-fonts/open-sans (font)', file: 'LICENSE_FONT' },
  { component: '@expo-google-fonts/montserrat', file: 'LICENSE' },
  { component: '@expo-google-fonts/montserrat (font)', file: 'LICENSE_FONT' },
  { component: '@expo-google-fonts/inter', file: 'LICENSE' },
  { component: '@expo-google-fonts/inter (font)', file: 'LICENSE_FONT' },
  { component: '@expo-google-fonts/source-sans-3', file: 'LICENSE' },
  { component: '@expo-google-fonts/source-sans-3 (font)', file: 'LICENSE_FONT' },
  { component: '@expo-google-fonts/poppins', file: 'LICENSE' },
  { component: '@expo-google-fonts/poppins (font)', file: 'LICENSE_FONT' },
  { component: '@expo-google-fonts/merriweather', file: 'LICENSE' },
  { component: '@expo-google-fonts/merriweather (font)', file: 'LICENSE_FONT' },
  { component: '@expo-google-fonts/noto-serif', file: 'LICENSE' },
  { component: '@expo-google-fonts/noto-serif (font)', file: 'LICENSE_FONT' },
  { component: '@expo-google-fonts/roboto-mono', file: 'LICENSE' },
  { component: '@expo-google-fonts/roboto-mono (font)', file: 'LICENSE_FONT' },
  { component: 'pdfjs-dist', file: 'LICENSE' },
  // The files pdf.js loads at run time (`engines/pdfjs/`) keep their own authors' terms: the
  // character maps, the standard fonts, and the image and colour decoders with Mozilla's wrappers.
  { component: 'pdfjs-dist (cmaps)', file: 'cmaps/LICENSE' },
  { component: 'pdfjs-dist (foxit)', file: 'standard_fonts/LICENSE_FOXIT' },
  { component: 'pdfjs-dist (liberation)', file: 'standard_fonts/LICENSE_LIBERATION' },
  { component: 'pdfjs-dist (jbig2)', file: 'wasm/LICENSE_JBIG2' },
  { component: 'pdfjs-dist (jbig2_wrapper)', file: 'wasm/LICENSE_PDFJS_JBIG2' },
  { component: 'pdfjs-dist (openjpeg)', file: 'wasm/LICENSE_OPENJPEG' },
  { component: 'pdfjs-dist (openjpeg_wrapper)', file: 'wasm/LICENSE_PDFJS_OPENJPEG' },
  { component: 'pdfjs-dist (qcms)', file: 'wasm/LICENSE_QCMS' },
  { component: 'pdfjs-dist (qcms_wrapper)', file: 'wasm/LICENSE_PDFJS_QCMS' },
  { component: 'pkijs', file: 'LICENSE' },
  { component: '@noble/hashes', file: 'LICENSE' },
  { component: 'asn1js', file: 'LICENSE' },
  { component: 'bytestreamjs', file: 'LICENSE' },
  { component: 'pvtsutils', file: 'LICENSE' },
  { component: 'pvutils', file: 'LICENSE' },
  { component: 'react', file: 'LICENSE' },
  { component: 'react-dom', file: 'LICENSE' },
  { component: 'scheduler', file: 'LICENSE' },
  { component: 'use-sync-external-store', file: 'LICENSE' },
  { component: '@cloudflare/kumo', file: 'LICENSE' },
  { component: '@phosphor-icons/react', file: 'LICENSE' },
  // The converter to PDF (`pdf-core/ops/convert*.ts`): mammoth and what it bundles in.
  { component: 'mammoth', file: 'LICENSE' },
  { component: 'lop', file: 'LICENSE' },
  { component: 'option', file: 'LICENSE' },
  { component: 'underscore', file: 'LICENSE' },
  { component: 'xmlbuilder', file: 'LICENSE' },
  { component: 'dingbat-to-unicode', file: 'LICENSE' },
  { component: 'base64-js', file: 'LICENSE' },
  { component: '@xmldom/xmldom', file: 'LICENSE' },
  { component: 'jszip', file: 'LICENSE.markdown' },
  // jszip's browser build (`dist/jszip.min.js`) carries pako inside it, and says so in its header.
  { component: 'pako', file: 'LICENSE' },
  // Built into Kumo's own files, so the bundler names only Kumo.
  { component: '@base-ui/react', file: 'LICENSE' },
  { component: '@base-ui/utils', file: 'LICENSE' },
  { component: '@floating-ui/core', file: 'LICENSE' },
  { component: '@floating-ui/dom', file: 'LICENSE' },
  { component: '@floating-ui/react-dom', file: 'LICENSE' },
  { component: '@floating-ui/utils', file: 'LICENSE' },
  { component: 'cnfast', file: 'LICENSE' },
  // Built into the tesseract.js worker, whose first line names the notice file beside it.
  { component: 'tesseract.js (worker)', file: 'dist/worker.min.js.LICENSE.txt' },
  { component: 'bmp-js', file: 'LICENSE' },
  { component: 'idb-keyval', file: 'LICENCE' },
  { component: 'is-url', file: 'LICENSE-MIT' },
  { component: 'regenerator-runtime', file: 'LICENSE' },
  { component: 'wasm-feature-detect', file: 'LICENSE' },
  { component: 'zlibjs', file: 'LICENSE' },
  // The `@tesseract.js-data/*` packages carry no licence text. The models are the Tesseract
  // project's, under the same Apache-2.0 text as the engine core.
  {
    component: 'Tesseract language models',
    package: 'tesseract.js-core',
    file: 'LICENSE',
    notice:
      'The files under engines/tesseract/<version>/lang/ are trained language models of the Tesseract\n' +
      'OCR project (https://github.com/tesseract-ocr/tessdata), taken from the npm packages\n' +
      '@tesseract.js-data/<language> (https://github.com/naptha/tessdata). They are licensed under the\n' +
      'Apache License, Version 2.0:\n\n',
  },
];

/** The package that holds an entry's text. */
const packageOf = (entry) => entry.package ?? entry.component.replace(/ \(\w+\)$/, '');

/**
 * The installed directory of a dependency, resolved the way Node does.
 *
 * pnpm keeps a flat store under `node_modules/.pnpm/<name>@<version>/node_modules/<name>`
 * and links only the packages a workspace actually declares, so a transitive dependency
 * (`pvtsutils`, `scheduler`) has no top-level link at all. Reading
 * `node_modules/<name>` would therefore report "not installed" for packages that are
 * installed and bundled. `require.resolve` walks the real resolution path from each
 * workspace that consumes the dependency, which is the only answer that matches what the
 * bundler actually pulls in.
 */
function packageDir(name) {
  const from = [
    join(root, 'apps', 'web'),
    join(root, 'packages', 'pdf-core'),
    join(root, 'packages', 'pdf-ui'),
    join(root, 'packages', 'pdf-model'),
    join(root, 'packages', 'shared'),
    root,
  ];
  for (const base of from) {
    const require = createRequire(join(base, 'package.json'));
    // `resolve('<name>/package.json')` is the direct answer, but a package may refuse
    // that subpath in its `exports` map (`mupdf` does). Resolving the entry point and
    // walking up to the directory that owns `package.json` works either way, because
    // every entry point lives inside the package it belongs to.
    try {
      return dirname(require.resolve(`${name}/package.json`));
    } catch {
      // Fall through to the entry-point walk.
    }
    try {
      let current = dirname(require.resolve(name));
      for (let depth = 0; depth < 8; depth += 1) {
        if (existsSync(join(current, 'package.json'))) return current;
        const parent = dirname(current);
        if (parent === current) break;
        current = parent;
      }
    } catch {
      // Not resolvable from this workspace; try the next one.
    }
  }
  // A purely transitive dependency has no link to resolve through (`scheduler` arrives under
  // `react-dom`, `bytestreamjs` under `pkijs`). pnpm's store names each package directory
  // `<name>@<version>`, so the last resort is an exact-name scan of that store — still a
  // real installed copy, never a download.
  const store = join(root, 'node_modules', '.pnpm');
  const flat = name.replace('/', '+');
  if (existsSync(store)) {
    const prefix = `${flat}@`;
    const match = readdirSync(store)
      .filter(
        (entry) => entry === flat || entry.startsWith(prefix) || entry.startsWith(`${prefix.slice(0, -1)}_`),
      )
      .sort()
      .pop();
    if (match !== undefined) {
      const candidate = join(store, match, 'node_modules', name);
      if (existsSync(join(candidate, 'package.json'))) return candidate;
    }
  }
  return null;
}

/**
 * The text of each source: the installed file, the name it ships under in `dist/licenses/` and the
 * words to put before it. `missing` names the ones that cannot be found.
 */
export function licenceTexts(sources = LICENCE_SOURCES) {
  const texts = [];
  const missing = [];
  for (const entry of sources) {
    const { component, file, notice = '' } = entry;
    const base = packageDir(packageOf(entry));
    if (base === null) {
      missing.push(`${component}: package not installed`);
      continue;
    }
    const source = join(base, file);
    if (!existsSync(source)) {
      missing.push(`${component}: ${file} not found in the package`);
      continue;
    }
    const target = `${component.toLowerCase().replace(/[@()]/g, '').replace(/[/ ]/g, '-')}.txt`;
    texts.push({ component, source, target, notice });
  }
  return { texts, missing };
}

/**
 * Every npm package an editor build carries. The build writes source maps, and their `sources`
 * name each package a chunk came from — the bundler's own record, so a new transitive dependency
 * is seen here. A package that was itself bundled (Kumo) keeps `#region` comments naming what went
 * into each of its files; those packages count too.
 */
export function bundledPackages(dir) {
  const names = new Set();
  let maps = 0;
  const named = /node_modules\/(?:\.pnpm\/[^/\s]+\/node_modules\/)?((?:@[^/\s]+\/)?[^/\s]+)/;
  for (const entry of readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.name.endsWith('.map')) continue;
    maps += 1;
    const map = JSON.parse(readFileSync(join(entry.parentPath, entry.name), 'utf8'));
    const regions = (map.sourcesContent ?? []).flatMap((code) => code?.match(/^\/\/#region .+$/gm) ?? []);
    for (const path of [...map.sources, ...regions]) {
      const name = named.exec(path)?.[1];
      if (name !== undefined) names.add(name);
    }
  }
  return { names, maps };
}

/** The packages of a build that no entry of `LICENCE_SOURCES` covers, sorted. */
export function unlistedPackages(names) {
  const listed = new Set(LICENCE_SOURCES.map(packageOf));
  return [...names].filter((name) => !listed.has(name)).sort();
}
