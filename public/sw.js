/**
 * Service Worker for SsPdfEditor.
 * Scoped to `/editor/` with same-origin static asset caching only.
 *
 * Security Invariants:
 *  - Only same-origin static assets (`/editor/*`, `/engines/*`, `/fonts/*`).
 *  - Non-GET requests are ignored and passed through untouched.
 *  - Document data or user bytes are NEVER stored in CacheStorage.
 *  - Cached responses maintain CORP/COOP/COEP headers to keep cross-origin isolation intact.
 *
 * ## Versioning
 *
 * `CACHE_NAME` is stamped at build time by `tools/assemble-dist.mjs`, which reads the same
 * `apps/web/src/offline-packages.json` this worker serves readiness for. The stamp is the
 * release version (`tools/release-version.mjs`): the package version, a digest of every pinned
 * byte and a digest of the editor build itself (`dist/editor/index.html`, every hashed file
 * of the build, the manifest). A deploy that changes only code therefore changes this file
 * too, which is what makes the browser install a new worker and the page offer the update.
 * Three consequences, and all are the point:
 *
 *  - **A new release never reads the previous release's cache.** The name changes, so the
 *    entries are absent and every request goes to the network. A cache lookup tries this
 *    release's cache first, and a previous release's only for what this one lacks. The old
 *    cache is deleted only when no editor window is open besides the one a navigation creates
 *    (`pruneStaleCaches`), since any window may still run that release: a page the new worker
 *    took over keeps its old code until it reloads, and the lazy chunks that code has not loaded
 *    yet are no longer on the origin. A reload does not delete it: the window it replaces still
 *    counts while the new page loads.
 *  - **An engine can never be served under a shell that expects another build of it.**
 *    `/engines/**` is cached by the browser as immutable for a year, so an engine's URL names
 *    its pinned version (`/engines/<engine>/v<digest>/<file>`, `pdf-core`'s `assets.ts`): the
 *    `fetch` that fills this cache cannot be answered with an older build's bytes, and the
 *    readiness check below, a containment test over the manifest's URLs, reports a cached
 *    entry of another version as missing. The worker also answers `matchesBuild: false` (and
 *    nothing ready) when the manifest names another release than the one it was stamped with.
 *  - **A previous version stays usable until the new one activates.** `install` fills the
 *    new cache without touching the old one, so an interrupted preparation (a closed tab, a
 *    dropped connection) leaves the working version exactly as it was.
 *
 * ## What fills the cache
 *
 *  - `install`: the shell, its fonts and the interface catalogues.
 *  - `FILL_CACHE`, which every page start sends once the browser is idle: what the named
 *    capabilities still lack (`fillCache`). It gives way to pages, to Prepare and to an update.
 *  - `PREPARE_PACKAGE`, which the user asks for in the settings.
 *  - Whatever a page loads through this worker.
 *
 * The `__CACHE_VERSION__` placeholder is replaced at build time; a worker served straight
 * from `public/` in development keeps the literal, which is a valid — if unversioned —
 * name.
 */

const CACHE_VERSION = '__CACHE_VERSION__';
const CACHE_PREFIX = 'pdf-editor-static-';
const CACHE_NAME = `${CACHE_PREFIX}${CACHE_VERSION}`;
const MANIFEST_URL = '/offline-manifest.json';

const CORE_SHELL_URLS = [
  '/editor/',
  '/editor/index.html',
  '/theme-boot.js',
  '/favicon.svg',
  '/manifest.webmanifest',
];

/** The manifest `response` carries, or `null` when it carries none. */
async function manifestOf(response) {
  if (!response?.ok) return null;
  const data = await response.json();
  if (typeof data !== 'object' || data === null) return null;
  if (typeof data.version !== 'string' || typeof data.capabilities !== 'object') return null;
  return data;
}

/**
 * The manifest the build wrote, or `null` when there is none to read: this worker is running
 * unbuilt, or the network is away and this release's list is not in its cache. The list of this
 * very release is kept beside the files it names, so that offline the worker can still tell which
 * of them are missing; `store: false` only reads it.
 */
async function readManifest({ store = true } = {}) {
  try {
    const response = await fetch(MANIFEST_URL, { cache: 'no-store' });
    const copy = response.clone();
    const manifest = await manifestOf(response);
    if (store && manifest?.version === CACHE_VERSION) await remember(MANIFEST_URL, copy);
    if (manifest !== null) return manifest;
  } catch {
    // Offline, or an answer that is not the manifest: the kept list is the only one there is.
  }
  return manifestOf(await caches.match(MANIFEST_URL, { cacheName: CACHE_NAME }));
}

/**
 * The build's own interface catalogues (`shell` in the manifest). The entry fetches its
 * language at run time, so the crawl of `index.html` never names it, and a shell reloaded
 * offline without one paints raw message keys. Only `/editor/assets/` paths are taken.
 *
 * This is the part of the editor's code that install itself must hold. Every other chunk of
 * the build belongs to a capability: `app` holds the editing tools, `convert` what only the
 * file conversions load.
 */
function shellPathsOf(manifest) {
  const list = manifest?.shell;
  if (!Array.isArray(list)) return [];
  return list.filter((path) => typeof path === 'string' && path.startsWith('/editor/assets/'));
}

/**
 * The paths the named capabilities need, or every capability's when no names are given, so
 * one preparation pass can fill the whole cache. The page asks by name and never by URL: the
 * `app` capability is the editor's own hashed chunks, which only the build's manifest can
 * list, and a name that is not in the manifest asks for nothing.
 */
function pathsOf(manifest, names) {
  const paths = new Set();
  for (const [name, list] of Object.entries(manifest?.capabilities ?? {})) {
    if (names !== undefined && !names.includes(name)) continue;
    if (!Array.isArray(list)) continue;
    for (const path of list) if (typeof path === 'string') paths.add(path);
  }
  return [...paths];
}

/**
 * Drops the editor chunks this build no longer ships. The cache name carries the whole release
 * (a code-only deploy changes it), so a release starts from an empty cache; this removes what a
 * run-time load of an unlisted chunk left in it. What stays is exactly what the
 * manifest names — every capability's chunks and the interface catalogues. A manifest that lists
 * no `app` chunk (a build that did not write them) prunes nothing rather than everything.
 */
async function pruneSupersededChunks(cache, manifest) {
  if (pathsOf(manifest, ['app']).length === 0) return;
  const current = new Set([...pathsOf(manifest), ...shellPathsOf(manifest)]);
  for (const key of await cache.keys()) {
    const path = new URL(key.url).pathname;
    if (path.startsWith('/editor/assets/') && !current.has(path)) await cache.delete(key);
  }
}

/** Ends the install when the origin names another release; a build without a list has nothing to compare. */
function requireThisRelease(manifest) {
  if (manifest !== null && manifest.version !== CACHE_VERSION) {
    throw new Error(`the origin serves release ${manifest.version}, not ${CACHE_VERSION}`);
  }
}

/** A file and its whole body, or `null` when it cannot be had. */
async function download(path, signal) {
  try {
    const response = await fetch(path, { signal });
    if (!response.ok) return null;
    await response.clone().arrayBuffer();
    return response;
  } catch {
    return null;
  }
}

/**
 * Stores the shell. Its pages and fonts keep their address from release to release, so they are
 * stored only when the origin still names this release after the last of them has arrived. If it
 * names another one, the install fails with nothing stored, and the browser's next look at
 * `sw.js` finds that release's own worker. It fails as well when a page stops it to delete the
 * cache: a worker without its shell could not start the editor offline.
 */
async function installShell(signal) {
  const manifest = await readManifest({ store: false });
  requireThisRelease(manifest);
  // The interface's own fonts are the shell too: the first visit fetched them before this worker
  // controlled the page, so nothing else would cache them, and a reload offline would fall back
  // to system fonts.
  const paths = [...new Set([...CORE_SHELL_URLS, ...pathsOf(manifest, ['core'])])];
  const files = new Map(await Promise.all(paths.map(async (path) => [path, await download(path, signal)])));
  const lost = CORE_SHELL_URLS.filter((path) => files.get(path) === null);
  if (lost.length > 0) throw new Error(`the shell is incomplete: ${lost.join(', ')}`);
  signal.throwIfAborted();
  requireThisRelease(await readManifest());

  const html = await files.get('/editor/index.html').clone().text();
  const cache = await caches.open(CACHE_NAME);
  await Promise.all(CORE_SHELL_URLS.map((path) => cache.put(path, files.get(path))));
  // A font, a catalogue or a script missed here is cached by the next online load that fetches it.
  const linked = [...html.matchAll(/(?:src|href)="(\/editor\/assets\/[^"]+\.(?:js|css))"/g)].map(
    (match) => match[1],
  );
  const rest = new Set([...paths, ...shellPathsOf(manifest), ...linked]);
  for (const path of CORE_SHELL_URLS) rest.delete(path);
  await Promise.all(
    [...rest].map(async (path) => {
      const response = files.get(path) ?? (await download(path, signal));
      if (response !== null) await cache.put(path, response).catch(() => undefined);
    }),
  );
  signal.throwIfAborted();
}

self.addEventListener('install', (event) => {
  event.waitUntil(startCopy(installShell).done);
});

/**
 * Deletes the caches of this application's previous releases, unless a window may still run one
 * of them: a page left on its old code (an update waits for unsaved work) loads its remaining
 * chunks through the worker that took it over, and the previous release's cache is where those
 * chunks still are. `except` names the windows that do not count: the one a navigation creates.
 * No browser tells the worker which window a reload replaces, so that window still counts, and
 * its release's cache goes at the next navigation or activation with no other window open. Only this application's caches are touched — the namespace is shared
 * by the whole origin, so an unfiltered delete would reach another app's storage.
 */
async function pruneStaleCaches(except = []) {
  // Uncontrolled windows count too: at activation the windows are still the old worker's. Only
  // those inside the scope do — the origin's other pages never run this application's code.
  const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  const scope = self.registration.scope;
  if (windows.some((client) => client.url.startsWith(scope) && !except.includes(client.id))) return;
  const keys = await caches.keys();
  await Promise.all(
    keys.filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME).map((key) => caches.delete(key)),
  );
}

self.addEventListener('activate', (event) => {
  event.waitUntil(pruneStaleCaches().then(() => self.clients.claim()));
});

/** The cached answer for `request`: this release's cache first, then a previous release's that is still around. */
async function cachedMatch(request) {
  const current = await caches.match(request, { cacheName: CACHE_NAME });
  if (current) return current;
  // Only this application's previous releases. `CacheStorage` is shared by the whole origin,
  // and an unscoped `caches.match` would answer with another application's entry (the landing
  // pages live on this host); that entry would then be served as the editor's own document.
  for (const name of await caches.keys()) {
    if (name === CACHE_NAME || !name.startsWith(CACHE_PREFIX)) continue;
    const previous = await caches.match(request, { cacheName: name });
    if (previous) return previous;
  }
  return undefined;
}

function isCacheable(request) {
  if (request.method !== 'GET') return false;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return false;
  const path = url.pathname;
  return (
    path.startsWith('/editor/') ||
    path.startsWith('/engines/') ||
    path.startsWith('/fonts/') ||
    path === '/theme-boot.js' ||
    path === '/favicon.svg' ||
    path === '/manifest.webmanifest'
  );
}

function withIsolationHeaders(response, isNavigate = false) {
  if (response?.status !== 200) return response;
  const headers = new Headers(response.headers);
  headers.set('Cross-Origin-Resource-Policy', 'same-origin');
  if (isNavigate || response.url.includes('/editor/')) {
    headers.set('Cross-Origin-Opener-Policy', 'same-origin');
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  } else if (response.url.includes('/engines/')) {
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

const OFFLINE_MISSING_TEXT = {
  tr: 'Çevrimdışı: Bu parça henüz bu cihazda yok. Bir kez internete bağlanın ya da Ayarlar > Çevrimdışı paketler > Hazırla yolunu kullanın.',
  en: 'Offline: this part is not on this device yet. Connect to the internet once, or use Settings > Offline packages > Prepare.',
};

/**
 * The language of the offline answer: the first of the browser's languages the interface has,
 * else Turkish, the interface's default. A worker has no `localStorage`, so the language the
 * user chose in the editor is not known here; the browser's own list is the nearest thing.
 */
function offlineLanguage() {
  for (const tag of self.navigator.languages) {
    const primary = String(tag).split('-')[0].toLowerCase();
    if (primary === 'tr' || primary === 'en') return primary;
  }
  return 'tr';
}

/** The one offline answer: an explicit, un-cacheable failure rather than a hang. */
function offlineMissing() {
  return new Response(OFFLINE_MISSING_TEXT[offlineLanguage()], {
    status: 503,
    statusText: 'Service Unavailable (Offline Missing)',
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Offline-Missing': 'true',
      'Cache-Control': 'no-store',
      'Cross-Origin-Resource-Policy': 'same-origin',
    },
  });
}

/** A cache write that must not become an unhandled rejection when it fails. */
function remember(request, response) {
  return caches
    .open(CACHE_NAME)
    .then((cache) => cache.put(request, response))
    .catch(() => undefined);
}

/** The answers to pages that are still arriving; the automatic preparation lets them pass. */
const pageTransfers = new Set();

/** How long no page may have asked for anything before the automatic preparation goes on. */
const PAGE_QUIET_MS = 1000;
let pageServedAt = -PAGE_QUIET_MS;

/**
 * The network's answer to a page, which is also stored under `key`. The files of the shell are not:
 * install stored this release's, and while an update waits the network already answers with the
 * next release's page, which names chunks this cache does not hold.
 */
function fromNetwork(event, request, key) {
  const answer = fetch(request);
  const transfer = answer
    .then((response) => {
      if (!response.ok || CORE_SHELL_URLS.includes(new URL(request.url).pathname)) return undefined;
      return remember(key, response.clone());
    })
    .catch(() => undefined)
    .finally(() => {
      pageTransfers.delete(transfer);
      pageServedAt = performance.now();
    });
  pageTransfers.add(transfer);
  event.waitUntil(transfer);
  return answer;
}

/**
 * The search parameter `loadMupdf` adds to import a module again after a failed attempt
 * (`engines/mupdf.ts`: the browser remembers a failed import under its URL). It names the
 * same file, so an engine is stored and looked up without it: otherwise the retry would
 * never match the cached copy and would fail again offline.
 */
const RETRY_PARAM = 'retry';

/** What an `/engines/` response is cached under: the request's URL minus the retry parameter. */
function engineKey(request) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/engines/') || !url.searchParams.has(RETRY_PARAM)) return request;
  url.searchParams.delete(RETRY_PARAM);
  return url.href;
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (!isCacheable(request)) return;

  const url = new URL(request.url);
  const isNavigate =
    request.mode === 'navigate' || url.pathname === '/editor/' || url.pathname === '/editor/index.html';
  const key = engineKey(request);

  // A navigation is where a page moves onto the current release: with no other window of the
  // editor open, nothing can still need an older release's cache.
  if (request.mode === 'navigate') {
    event.waitUntil(pruneStaleCaches([event.resultingClientId]).catch(() => undefined));
  }

  // User performed a force refresh (Ctrl+F5 / Ctrl+Shift+R): bypass cache completely.
  if (request.cache === 'reload') {
    event.respondWith(
      fromNetwork(event, request, key)
        .then((response) => withIsolationHeaders(response, isNavigate))
        .catch(async () => {
          const cached = await cachedMatch(key);
          // Offline: the cached answer, else the offline page.
          return cached ? withIsolationHeaders(cached, isNavigate) : offlineMissing();
        }),
    );
    return;
  }

  const isImmutable = url.pathname.startsWith('/engines/') || url.pathname.startsWith('/fonts/');

  if (isImmutable) {
    // Cache-first for pinned engines and fonts: an engine's URL names its pinned version and
    // the cache *name* carries the release, so a hit is always this build's bytes. A module
    // retry (`?retry=N`) is looked up, and stored, under the URL without the parameter.
    event.respondWith(
      caches.match(key, { cacheName: CACHE_NAME }).then((cached) => {
        if (cached) return withIsolationHeaders(cached);
        return fromNetwork(event, request, key).catch(async () => {
          const previous = await cachedMatch(key);
          return previous ? withIsolationHeaders(previous) : offlineMissing();
        });
      }),
    );
    return;
  }

  // Network-first for the editor shell and bundle assets, fallback to cache when offline.
  // "Offline" is not only a network error: a 404 or 503 for a file this build's cache holds
  // (a hashed chunk the origin no longer serves after a deploy, an origin that is down) must
  // not beat the copy, or a page that is still running would lose a lazy chunk it already
  // fetched once and show a white screen where the cached one would have loaded.
  event.respondWith(
    fromNetwork(event, request, request)
      .then(async (response) => {
        if (response.ok) return response;
        const cached = await cachedMatch(request);
        return cached ? withIsolationHeaders(cached, isNavigate) : response;
      })
      .catch(async () => {
        const cached = await cachedMatch(request);
        if (cached) return withIsolationHeaders(cached, isNavigate);
        if (isNavigate) {
          const fallback = await cachedMatch('/editor/index.html');
          if (fallback) return withIsolationHeaders(fallback, true);
        }
        return offlineMissing();
      }),
  );
});

/**
 * Waits until the pages are served. Opening a document asks for one file after another, so a
 * moment without a request is not the end of it yet.
 */
async function pagesQuiet(signal) {
  for (;;) {
    signal.throwIfAborted();
    const rest = pageServedAt + PAGE_QUIET_MS - performance.now();
    if (pageTransfers.size > 0) await Promise.all(pageTransfers);
    else if (rest > 0) await new Promise((resolve) => setTimeout(resolve, rest));
    else return;
  }
}

/**
 * Fetches what the named capabilities still lack, one file at a time. A cache that is complete costs
 * the manifest and nothing else, and one that an interruption left half filled is completed.
 *
 * Only this very release's files are taken: during an update the origin already serves the next
 * release's. A page's own requests go first, and the priority is the lowest there is, so a file
 * that is on its way when the user opens a document does not compete with it either.
 */
async function fillCache(names, signal) {
  const manifest = await readManifest();
  if (manifest?.version !== CACHE_VERSION) return;
  const cache = await caches.open(CACHE_NAME);
  for (const path of pathsOf(manifest, names)) {
    if (await cache.match(path)) continue;
    await pagesQuiet(signal);
    const response = await fetch(path, { priority: 'low', signal });
    if (response.ok) await cache.put(path, response);
  }
}

/** What is writing into the cache, the install included: the end of each, and what stops it. */
const copies = new Set();

function startCopy(write) {
  const stop = new AbortController();
  const copy = { stop, done: write(stop.signal).finally(() => copies.delete(copy)) };
  copies.add(copy);
  return copy;
}

/** The automatic preparation in progress, or `null`: several windows ask for the same one. */
let filling = null;

const stopFilling = () => filling?.stop.abort();

// The browser activates an update only when the running worker has no work left, so the
// preparation of a release that is about to be replaced must not go on.
self.registration.addEventListener('updatefound', stopFilling);

/** Reads back what this build's cache actually holds, as pathnames. */
async function cachedPaths() {
  const cache = await caches.open(CACHE_NAME);
  const keys = await cache.keys();
  return new Set(keys.map((key) => new URL(key.url).pathname));
}

self.addEventListener('message', (event) => {
  const data = event.data;
  if (!data || typeof data !== 'object') return;

  if (data.type === 'SKIP_WAITING') {
    self.skipWaiting();
    return;
  }

  if (data.type === 'FILL_CACHE') {
    if (filling === null) {
      const names = Array.isArray(data.capabilities) ? data.capabilities : [];
      // A lost connection, a full disk or an update ends it early, and so does a page
      // that deletes the cache: the next start goes on from there.
      filling = startCopy((signal) =>
        fillCache(names, signal)
          .catch(() => undefined)
          .finally(() => {
            filling = null;
          }),
      );
    }
    event.waitUntil(filling.done);
    return;
  }

  if (data.type === 'STOP_COPIES') {
    // Answered once nothing is written any more: the page deletes the cache next.
    const ends = [...copies].map(({ stop, done }) => {
      stop.abort();
      return done;
    });
    event.waitUntil(
      Promise.allSettled(ends).then(() => event.ports[0]?.postMessage({ type: 'COPIES_STOPPED' })),
    );
    return;
  }

  if (data.type === 'PREPARE_PACKAGE') {
    // It fetches all of the automatic preparation's files itself.
    stopFilling();
    // Registered synchronously: work started in a message handler without `waitUntil`
    // can be terminated with the event.
    event.waitUntil(
      startCopy(async (signal) => {
        const manifest = await readManifest();
        if (manifest === null) {
          event.ports[0]?.postMessage({ type: 'PREPARE_FAILED', error: 'offline manifest unavailable' });
          return;
        }
        // An older worker still serving while an update waits must not fill its cache from the
        // new release's list: the cache would hold files of a build it is not.
        if (manifest.version !== CACHE_VERSION) {
          event.ports[0]?.postMessage({
            type: 'PREPARE_FAILED',
            error: 'offline manifest belongs to another release',
          });
          return;
        }
        // Only the build's own list: the page names capabilities, never URLs, so an
        // arbitrary URL from a page can never put a response into this origin's static cache.
        const requested = pathsOf(manifest, Array.isArray(data.capabilities) ? data.capabilities : undefined);
        const cache = await caches.open(CACHE_NAME);
        let count = 0;
        const failed = [];
        for (const url of requested) {
          try {
            const res = await fetch(url, { signal });
            if (res.ok) {
              await cache.put(url, res);
              count++;
            } else {
              failed.push(url);
            }
          } catch {
            // An interrupted preparation is reported, never hidden: the readiness answer
            // is what the caller must trust, and it is computed from the cache itself.
            failed.push(url);
          }
          if (signal.aborted) {
            event.ports[0]?.postMessage({ type: 'PREPARE_STOPPED' });
            return;
          }
        }
        await pruneSupersededChunks(cache, manifest);
        event.ports[0]?.postMessage({
          type: 'PREPARE_DONE',
          version: manifest.version,
          count,
          failed,
        });
      }).done.catch((error) => {
        event.ports[0]?.postMessage({ type: 'PREPARE_FAILED', error: String(error) });
      }),
    );
    return;
  }

  if (data.type === 'CHECK_READINESS') {
    event.waitUntil(
      (async () => {
        const manifest = await readManifest();
        if (manifest === null) {
          event.ports[0]?.postMessage({
            type: 'READINESS_STATUS',
            version: null,
            matchesBuild: false,
            capabilities: {},
          });
          return;
        }
        const held = await cachedPaths();
        // Whether this worker is the release the manifest describes. During an update the old
        // worker still serves while the network already answers with the new manifest: its cache
        // was filled for a build that list no longer names, so it vouches for nothing.
        const matchesBuild = manifest.version === CACHE_VERSION;
        const capabilities = {};
        for (const [name, list] of Object.entries(manifest.capabilities)) {
          const required = Array.isArray(list) ? list.filter((path) => typeof path === 'string') : [];
          const missing = matchesBuild ? required.filter((path) => !held.has(path)) : required;
          capabilities[name] = { ready: matchesBuild && missing.length === 0, missing };
        }
        event.ports[0]?.postMessage({
          type: 'READINESS_STATUS',
          version: manifest.version,
          matchesBuild,
          capabilities,
        });
      })().catch(() => {
        event.ports[0]?.postMessage({
          type: 'READINESS_STATUS',
          version: null,
          matchesBuild: false,
          capabilities: {},
        });
      }),
    );
  }
});
