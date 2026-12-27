#!/usr/bin/env node
/**
 * Build the deployable static layout into `dist/`.
 *
 *   dist/editor/          <- apps/web/dist  (the PWA, base /editor/)
 *   dist/{_headers,404.html,manifest.webmanifest,favicon.svg,theme-boot.js,sw.js}
 *   dist/en/404.html      <- the English not-found page (`public/en/404.html`)
 *   dist/engines/**       <- pinned engine builds (fetched, never committed)
 *
 * One Cloudflare Worker (static assets) serves this tree. The `deploy` job of ci.yml publishes
 * it on every push to `main`; `pnpm worker:deploy` is the same publish by hand. The landing
 * and legal pages of the same host (`/`, `/en/`, `/gizlilik`, …) are another Worker, built from
 * the ss-pdf-editor-site repository.
 */
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { basename, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { catalogueChunks } from './catalogue-chunks.mjs';
import { engineVersions, printReport, verifyAssets } from './fetch-engines.mjs';
import { bundledPackages, licenceTexts, unlistedPackages } from './licence-texts.mjs';
import { splitChunks } from './offline-chunks.mjs';
import { releaseVersion } from './release-version.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const out = join(root, 'dist');

function copyInto(from, to, options = {}) {
  if (!existsSync(from)) {
    console.error(`assemble-dist: missing ${relative(root, from)} — run the build first`);
    process.exit(1);
  }
  mkdirSync(to, { recursive: true });
  cpSync(from, to, { recursive: true, ...options });
}

function sizeOf(path) {
  const stats = statSync(path);
  if (stats.isFile()) return stats.size;
  let total = 0;
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    total += sizeOf(join(path, entry.name));
  }
  return total;
}

// What `public/engines/**` and `public/fonts/**` hold is what ships, so it is checked first: a missing or altered
// pinned file, a file no pin names (a local `worker:deploy` runs no other gate), or a
// version record that no longer matches the pins stops the assembly.
const verification = verifyAssets();
if (verification.problems.length > 0) {
  printReport(verification, { action: 'assemble-dist' });
  console.error(
    'assemble-dist: public/engines/** or public/fonts/** does not match the pins — refusing to assemble',
  );
  process.exit(1);
}

rmSync(out, { recursive: true, force: true });
// `.vite` holds the build's own record, which no page asks for.
copyInto(join(root, 'apps/web/dist'), join(out, 'editor'), {
  filter: (source) => basename(source) !== '.vite',
});
const publicDir = join(root, 'public');
copyInto(publicDir, out, { filter: (source) => relative(publicDir, source) !== 'engines' });

/**
 * The engines go to `dist/engines/<engine>/<version>/`, the directory their URLs name
 * (`packages/pdf-core/src/assets.ts`): `/engines/*` is cached as immutable, so a rebuilt
 * engine has to be a different URL.
 */
const pins = JSON.parse(readFileSync(join(root, 'tools/asset-pins.json'), 'utf8'));
const versions = engineVersions(pins);
for (const [engine, version] of Object.entries(versions)) {
  copyInto(join(publicDir, 'engines', engine), join(out, 'engines', engine, version));
}

/**
 * The offline identity: one version for the cache name, the manifest and the worker
 * (`tools/release-version.mjs`), derived from the pinned asset hashes, the release stamp and
 * the editor build. Deriving it here — from `tools/asset-pins.json`, the same table
 * `verify-assets` enforces, and from the build's own files — is what makes "the cached copy
 * belongs to this shell" a checkable fact instead of an assumption: change a pin or the
 * code, and every cache name in the distribution changes with it.
 */
const pinned = Object.values(pins.engines).flatMap((engine) => engine.files);
const stamp =
  readFileSync(join(root, 'package.json'), 'utf8').match(/"version":\s*"([^"]+)"/)?.[1] ?? '0.0.0';

const packages = JSON.parse(readFileSync(join(root, 'apps/web/src/offline-packages.json'), 'utf8'));

/**
 * `/engines/<engine>/<file>` as the packages list writes it, at the URL the build serves it
 * from (`/engines/<engine>/<version>/<file>`; `servedEnginePath` in `assets.ts` does the same
 * for the page). An engine with no version is a defect in the list.
 */
function servedPath(path) {
  const match = /^\/engines\/([^/]+)\/(.+)$/.exec(path);
  if (match === null) return path;
  const version = versions[match[1]];
  if (version === undefined) {
    console.error(`assemble-dist: ${path} names an engine the pins do not serve`);
    process.exit(1);
  }
  return `/engines/${match[1]}/${version}/${match[2]}`;
}
const served = Object.fromEntries(
  Object.entries(packages.capabilities).map(([name, list]) => [name, list.map(servedPath)]),
);

/**
 * The interface catalogues, as the paths the build gave them. Each language is a chunk of
 * its own that the entry fetches at run time, so the worker's crawl of `index.html` never
 * sees one — and a shell reloaded offline without its catalogue paints raw message keys.
 */
const shell = catalogueChunks(join(root, 'apps/web/dist/assets')).map((name) => `/editor/assets/${name}`);

/**
 * The editor's own code: every file of the editor build the browser can be asked for, so a
 * prepared device needs the network for none of it. What only the file conversions load is the
 * `convert` capability, and the rest is `app` (`offline-chunks.mjs`). The page loads
 * its entry before the worker controls it, imports each tool's chunk only when the tool is
 * opened, and the install crawl names neither — so without this list a first-visit user
 * is told "ready" and then cannot open a PDF offline. The names are hashed, which is why
 * this list cannot live in `offline-packages.json`: it is read from the build itself, the
 * way the catalogues above are. Source maps are development aids the page never requests,
 * and the start page is already `core`.
 */
function editorFiles(dir) {
  const found = [];
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (!entry.name.endsWith('.map')) found.push(relative(dir, path).split(sep).join('/'));
    }
  };
  walk(dir);
  return found.filter((path) => path !== 'index.html').sort();
}
const editor = editorFiles(join(out, 'editor'));
const own = Object.fromEntries(
  Object.entries(
    splitChunks({
      graph: JSON.parse(readFileSync(join(root, 'apps/web/dist/.vite/manifest.json'), 'utf8')),
      root: 'apps/web',
      files: editor,
      onRequest: packages.onRequest,
    }),
  ).map(([name, files]) => [name, files.map((file) => `/editor/${file}`)]),
);
for (const [name, files] of Object.entries(own)) {
  if (packages.capabilities[name]?.length === 0 && files.length > 0) continue;
  console.error(
    `assemble-dist: the \`${name}\` capability is part of the editor build itself — empty in offline-packages.json, never empty in the build`,
  );
  process.exit(1);
}
/**
 * The release version covers the pinned bytes *and* the editor build — its entry page and the
 * hashed name of every file in the manifest — so a deploy that changed only code changes the
 * worker's stamp too, and the browser installs it and offers the update.
 */
const manifestBody = { capabilities: { ...served, ...own }, shell };
const version = releaseVersion({
  stamp,
  pins: pinned,
  editorHtml: readFileSync(join(root, 'apps/web/dist/index.html')),
  manifest: manifestBody,
});
writeFileSync(
  join(out, 'offline-manifest.json'),
  `${JSON.stringify({ version, ...manifestBody }, null, 2)}\n`,
);

/**
 * The project's own licence ships **with** the distribution, not only in the repository:
 * the licence text is what tells a recipient what they may do with the copy they were
 * given, and a minifier strips the comments that would otherwise carry it.
 *
 * `LICENSE` is the only hand-written notice the distribution needs; every third-party
 * obligation travels as the bundled licence texts under `dist/licenses/` below.
 */
const licenceFile = join(root, 'LICENSE');
if (!existsSync(licenceFile)) {
  console.error('assemble-dist: missing LICENSE — the distribution must carry its licence');
  process.exit(1);
}
copyFileSync(licenceFile, join(out, 'LICENSE'));

/**
 * Every bundled licence text, copied into `dist/licenses/` (`tools/licence-texts.mjs` lists them).
 *
 * A missing licence file is a hard failure, and so is a package in the editor's bundle that has no
 * entry in the list. Shipping the code without its notice is the one outcome this step exists to
 * prevent. No source maps at all is a failure too: the audit would otherwise pass by seeing nothing.
 */
const licenceDir = join(out, 'licenses');
mkdirSync(licenceDir, { recursive: true });
const licenceIndex = [];
const { texts, missing: missingLicences } = licenceTexts();
for (const { component, source, target, notice } of texts) {
  writeFileSync(join(licenceDir, target), `${notice}${readFileSync(source, 'utf8')}`);
  licenceIndex.push({ component, file: `licenses/${target}` });
}
const editorBundle = bundledPackages(join(root, 'apps/web/dist'));
if (editorBundle.maps === 0)
  missingLicences.push('apps/web/dist: no source maps to audit the bundle against');
for (const name of unlistedPackages(editorBundle.names))
  missingLicences.push(`${name}: bundled into the editor, no entry in LICENCE_SOURCES`);
if (missingLicences.length > 0) {
  console.error('assemble-dist: bundled licence texts are missing:');
  for (const entry of missingLicences) console.error(`  - ${entry}`);
  process.exit(1);
}
writeFileSync(
  join(licenceDir, 'INDEX.json'),
  `${JSON.stringify(
    {
      note: 'Licence texts bundled with this distribution. Generated by tools/assemble-dist.mjs.',
      components: licenceIndex,
    },
    null,
    2,
  )}\n`,
);
console.log(`assemble-dist: ${licenceIndex.length} bundled licence text(s) copied to dist/licenses/`);

const workerPath = join(out, 'sw.js');
const worker = readFileSync(workerPath, 'utf8');
if (!worker.includes('__CACHE_VERSION__')) {
  console.error(
    'assemble-dist: sw.js has no __CACHE_VERSION__ placeholder — refusing to ship an unversioned worker',
  );
  process.exit(1);
}
writeFileSync(workerPath, worker.replaceAll('__CACHE_VERSION__', version));
console.log(
  `assemble-dist: offline manifest ${version} (${pinned.length} pinned asset(s), ${editor.length} editor file(s))`,
);

const rows = [
  ['/editor/     (editor)', join(out, 'editor/index.html')],
  ['/engines/    (pinned engines)', join(out, 'engines')],
];
console.log('assemble-dist: dist/ ready');
for (const [label, path] of rows) {
  if (!existsSync(path)) {
    console.error(`  ${label} — MISSING (${relative(root, path)})`);
    process.exit(1);
  }
  console.log(`  ${label} — ${(sizeOf(path) / 1048576).toFixed(2)} MiB`);
}
console.log(`  total — ${(sizeOf(out) / 1048576).toFixed(2)} MiB`);
