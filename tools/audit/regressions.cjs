#!/usr/bin/env node
/**
 * Focused source-level regressions. No browser, PDF engine, or Vitest is emulated.
 * TypeScript (already a devDependency) only transpiles the actual modules; Node
 * assertions exercise them with explicit storage/engine boundary doubles.
 *
 * Run: node tools/audit/regressions.cjs [--root /path/to/another/checkout]
 * These checks complement, and do not replace, the full build and browser suite.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

const rootArg = process.argv.indexOf('--root');
const ROOT = rootArg < 0 ? path.resolve(__dirname, '../..') : path.resolve(process.argv[rootArg + 1]);
const compilerOptions = {
  target: ts.ScriptTarget.ES2022,
  module: ts.ModuleKind.CommonJS,
  esModuleInterop: true,
};
const compile = (source, fileName) => ts.transpileModule(source, { compilerOptions, fileName }).outputText;

function loader(mocks = {}) {
  const cache = new Map();
  function load(specifier, parent = path.join(ROOT, 'entry.cjs')) {
    if (Object.hasOwn(mocks, specifier)) return mocks[specifier];
    const aliases = {
      'pdf-model': 'packages/pdf-model/src',
      'pdf-shared': 'packages/shared/src',
      'pdf-core': 'packages/pdf-core/src',
      'pdf-text-engine': 'packages/pdf-text-engine/src',
    };
    const alias = Object.keys(aliases).find((key) => specifier === key || specifier.startsWith(`${key}/`));
    let base;
    if (alias) base = path.join(ROOT, aliases[alias], specifier.slice(alias.length));
    else if (specifier.startsWith('.') || path.isAbsolute(specifier))
      base = path.resolve(path.dirname(parent), specifier);
    else return require(specifier);
    const filename = [base, `${base}.ts`, `${base}.tsx`, path.join(base, 'index.ts')].find(
      (candidate) => fs.existsSync(candidate) && fs.statSync(candidate).isFile(),
    );
    if (!filename) throw new Error(`Cannot resolve ${specifier} from ${parent}`);
    if (cache.has(filename)) return cache.get(filename).exports;
    if (filename.endsWith('.json')) {
      // Data files (`engine-versions.json`) are read, not transpiled.
      const data = JSON.parse(fs.readFileSync(filename, 'utf8'));
      cache.set(filename, { exports: data });
      return data;
    }
    const module = { exports: {} };
    cache.set(filename, module);
    const source = compile(fs.readFileSync(filename, 'utf8'), filename);
    const run = vm.runInThisContext(
      `(function(require,module,exports,__filename,__dirname){\n${source}\n})`,
      { filename },
    );
    run((id) => load(id, filename), module, module.exports, filename, path.dirname(filename));
    return module.exports;
  }
  return load;
}

const load = loader();
const model = load('pdf-model');
const _appNotices = load(path.join(ROOT, 'apps/web/src/notices.ts'));
const _recentHandles = load(path.join(ROOT, 'apps/web/src/recent-handles.ts'));

/**
 * The shell binds each feature function to its session in a one-line callback (`App.tsx`):
 * `saveActive`, `discardTab`, `prepareOutput`, `forgetTabDraft` and `persistTabDraft`. The harnesses below build those bindings here, with the arguments the shell
 * passes, over the real feature functions. They do not read the bindings out of `App.tsx`'s
 * source: an audit about the features must not break because the shell renamed a variable, and
 * a binding the shell got wrong is the shell's own tests' to catch.
 */
function bindSaveActive({ store, saveDocument, t, prepareOutput }) {
  return (tabId) => saveDocument({ session: store, t, prepareOutput }, tabId ?? store.active?.id);
}
function bindPersistTabDraft({ store, tier, persistDraft }) {
  return (tabId) => persistDraft(store, tabId, tier);
}
function bindForgetTabDraft({ store, forgetDraft }) {
  return (tabId) => forgetDraft(store, tabId);
}
function bindPrepareOutput({ store, t, prepareDocumentOutput }) {
  return (tabId, controller, executedSteps = []) =>
    prepareDocumentOutput({ session: store, t }, tabId, controller, executedSteps);
}
function bindDiscardTab({ store, tRef, forgetTabDraft, discardDocument }) {
  return (id) => discardDocument({ session: store, translator: tRef, forgetTabDraft }, id);
}

/**
 * The persistence feature's modules (`features/persistence`), loaded from source with the
 * notice line and any other boundary replaced by doubles. Every call builds a fresh module graph,
 * so each harness owns its vault state.
 */
function persistenceModules(mocks = {}) {
  const modules = loader({
    // The store helper's React side is never rendered here.
    react: { useSyncExternalStore: () => undefined },
    '../core/core-store': {},
    ...mocks,
  });
  return (name) => modules(path.join(ROOT, 'apps/web/src/features/persistence', name));
}
/**
 * The save feature's modules (`features/save`), loaded from source with the shell's boundaries
 * (the notice line and busy flag, the handles, the facts and the heavy byte operations) replaced
 * by doubles. Every call builds a fresh module graph, so each harness owns its save store.
 */
function saveModules(mocks = {}) {
  const modules = loader({
    // The store helper's React side is never rendered here.
    react: { useSyncExternalStore: () => undefined, useRef: () => ({ current: undefined }) },
    ...mocks,
  });
  return (name) => modules(path.join(ROOT, 'apps/web/src/features/save', name));
}
/**
 * Record what `modules` tells the user into `notices`: every message their toast store takes, with
 * the lines `details` finds behind its button.
 */
function recordToasts(modules, notices, details = () => []) {
  const { toastStore } = modules('../core/toast-store.ts');
  const told = new Set();
  toastStore.subscribe(() => {
    const { toast, waiting } = toastStore.get();
    for (const item of toast === null ? waiting : [toast, ...waiting]) {
      if (told.has(item)) continue;
      told.add(item);
      notices.push([item.text, ...details()].join(' '));
    }
  });
}
const results = [];
// Report detached failures too, including when auditing the original checkout.
const unhandled = [];
const recordUnhandled = (error) => unhandled.push(String(error?.stack ?? error));
process.on('unhandledRejection', recordUnhandled);
async function check(name, run) {
  try {
    await run();
    results.push({ name, ok: true });
    console.log(`PASS ${name}`);
  } catch (error) {
    results.push({ name, ok: false, error: String(error?.stack ?? error) });
    console.error(`FAIL ${name}: ${error?.message ?? error}`);
  }
}
const tick = () => new Promise((resolve) => setImmediate(resolve));
/** The release version the harness's manifest names; the worker under test is stamped `v1`. */
let swManifestVersion = 'v1';
const documentInput = (extra = {}) => ({
  name: 'sample.pdf',
  bytes: new Uint8Array([1, 2, 3]),
  sha256: 'source-hash',
  pageCount: 1,
  ...extra,
});
function validDraft() {
  return model.draftFor({
    id: 'draft',
    name: 'test.pdf',
    sourceKey: 'src-hash',
    pageCount: 1,
    size: 3,
    dirty: true,
    journal: [],
    now: 1,
  });
}
/**
 * A file handle. `permission` is what `queryPermission` answers (a handle read back from
 * IndexedDB says `prompt`), `asked` what the user answers when asked; without write access
 * the browser refuses to read or write, as Chromium does.
 */
function fakeFile(initial = [1, 2, 3], { permission = 'granted', asked = 'granted' } = {}) {
  let bytes = new Uint8Array(initial);
  const calls = { opened: 0, written: 0, closed: 0, aborted: 0, requests: 0 };
  let state = permission;
  const refuse = () => {
    if (state !== 'granted') throw new DOMException('no access', 'NotAllowedError');
  };
  const file = {
    name: 'selected.pdf',
    async queryPermission() {
      return state;
    },
    async requestPermission() {
      calls.requests += 1;
      state = asked;
      return state;
    },
    async getFile() {
      refuse();
      return new Blob([bytes]);
    },
    async createWritable() {
      refuse();
      calls.opened += 1;
      let pending;
      return {
        async write(value) {
          calls.written += 1;
          pending = value.slice();
        },
        async close() {
          calls.closed += 1;
          bytes = pending;
        },
        async abort() {
          calls.aborted += 1;
        },
      };
    },
  };
  return {
    file,
    calls,
    bytes: () => bytes,
    replace: (value) => {
      bytes = new Uint8Array(value);
    },
  };
}
async function saveHarness({ target, picker, prepare, saveAs = false } = {}) {
  const store = new model.SessionStore();
  const bytes = new Uint8Array([1, 2, 3]);
  // In-place saves start from a document that already has its file; Save As starts from one
  // that does not, which is what makes the picker (and the destination baseline) matter.
  const sourceHandle = saveAs ? undefined : target?.file;
  const tab = store.openDocument(
    documentInput({
      bytes,
      sha256: await model.sha256Hex(bytes),
      ...(sourceHandle === undefined ? {} : { handle: sourceHandle }),
    }),
  );
  store.setOverlays(tab.id, { annotations: ['edit'] }, 'ann.engineEdit');
  const notices = [];
  const downloads = [];
  const busyRef = { current: false };
  // The running operation's controller: the core's `beginOperation` / `endOperation`, in a variable.
  let operation = null;
  // `saveActive` is the shell's binding over the real `features/save` save path; the notice
  // line, the busy flag and the download are the doubles. The save lock is the real store's.
  const modules = saveModules({
    '../core/core-store': {
      setBusy: (value) => {
        busyRef.current = value;
      },
      isBusy: () => busyRef.current,
      refuseBusy: () => notices.push('busy'),
      beginOperation: () => {
        operation = new AbortController();
        return operation;
      },
      endOperation: (controller) => {
        if (operation !== controller) return false;
        operation = null;
        return true;
      },
    },
    '../../operations': { downloadFiles: (files) => downloads.push(...files) },
  });
  const saveStore = modules('save-store.ts');
  // "Details" lists what was compared in the written file (`DownloadDetails.tsx`).
  recordToasts(modules, notices, () => {
    const { written } = saveStore.saveStore.get();
    return written ? _appNotices.verificationGroups(written.verification).map(({ key }) => key) : [];
  });
  const saveLock = {
    get current() {
      return saveStore.isSaveLocked();
    },
  };
  const bindings = {
    store,
    saveDocument: modules('save-actions.ts').saveDocument,
    t: (key) => key,
    prepareOutput: async () => {
      if (prepare) return prepare(store);
      const current = store.active;
      const output = new Uint8Array([4, 5, 6]);
      return {
        tab: current,
        bytes: output,
        outputProtection: { encrypted: false },
        outputHash: await model.sha256Hex(output),
        execution: { steps: [], appliedSteps: [], plan: { incremental: false } },
        verification: { state: 'verified', checks: [], declared: [] },
      };
    },
  };
  // The module reads the browser's `window` for the file picker: it is present for the length of a run.
  const saveActive = bindSaveActive(bindings);
  const run = async (...args) => {
    const had = Object.hasOwn(globalThis, 'window');
    const previous = globalThis.window;
    globalThis.window = picker ? { showSaveFilePicker: picker } : {};
    try {
      return await saveActive(...args);
    } finally {
      if (had) globalThis.window = previous;
      else delete globalThis.window;
    }
  };
  return {
    run,
    store,
    tab,
    notices,
    downloads,
    saveLock,
    saveStore: saveStore.saveStore,
    busyRef,
    bindings,
  };
}

function swHarness({
  online = true,
  cacheFailure = false,
  networkStatus = 200,
  languages = ['tr-TR'],
  windows = [],
  capabilities = {
    core: ['/engines/core.js'],
    app: ['/editor/assets/index-1.js', '/editor/assets/pdf-1.js'],
  },
} = {}) {
  const handlers = new Map();
  const cached = new Map();
  /** Per URL, the promise its answer waits for: a file that is still on its way. */
  const held = new Map();
  /** The options of each request the worker made with any, by URL. */
  const options = new Map();
  const registrationHandlers = new Map();
  /** What the cache of the previous release (`pdf-editor-static-old`) holds, which answers before this one in creation order. */
  const stale = new Map();
  /** Another application's cache on the same origin (`another-app-v1`), created before both. */
  const foreign = new Map();
  const deleted = [];
  const requests = [];
  let claims = 0;
  const cache = {
    async match(request) {
      return cached.get(typeof request === 'string' ? request : request.url)?.clone();
    },
    async put(request, response) {
      if (cacheFailure) throw new Error('quota');
      cached.set(typeof request === 'string' ? request : request.url, response.clone());
    },
    async keys() {
      return [...cached.keys()].map((url) => ({ url: new URL(url, 'https://local.test').href }));
    },
    async delete(request) {
      const key = [...cached.keys()].find((url) => new URL(url, 'https://local.test').href === request.url);
      return cached.delete(key);
    },
  };
  const context = {
    URL,
    Request,
    Response,
    Headers,
    AbortController,
    performance,
    setTimeout,
    console,
    self: {
      location: { origin: 'https://local.test' },
      navigator: { languages },
      addEventListener: (kind, fn) => handlers.set(kind, fn),
      registration: {
        scope: 'https://local.test/editor/',
        addEventListener: (kind, fn) => registrationHandlers.set(kind, fn),
      },
      clients: {
        claim: async () => {
          claims += 1;
        },
        matchAll: async () => windows,
      },
      skipWaiting: async () => {},
    },
    caches: {
      open: async () => cache,
      match: async (request, { cacheName } = {}) => {
        const key = typeof request === 'string' ? request : request.url;
        if (cacheName === 'pdf-editor-static-v1') return cache.match(request);
        const named =
          cacheName === 'pdf-editor-static-old' ? stale : cacheName === 'another-app-v1' ? foreign : null;
        if (cacheName !== undefined) return named?.get(key)?.clone();
        // Real `CacheStorage.match` walks every cache of the origin, in creation order.
        return foreign.get(key)?.clone() ?? stale.get(key)?.clone() ?? cache.get(key);
      },
      keys: async () => ['another-app-v1', 'pdf-editor-static-old', 'pdf-editor-static-v1'],
      delete: async (key) => {
        deleted.push(key);
        return true;
      },
    },
    fetch: async (request, init) => {
      const url = typeof request === 'string' ? request : request.url;
      requests.push(url);
      if (init !== undefined) options.set(url, init);
      if (!online) throw new Error('offline');
      if (held.has(url)) {
        const stopped = new Promise((_, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal.reason));
        });
        await Promise.race([held.get(url), stopped]);
      }
      // The build's manifest is what the worker reads before it is willing to cache
      // anything: only paths listed there may enter the static cache.
      if (String(url).includes('/offline-manifest.json')) {
        return new Response(
          JSON.stringify({
            version: swManifestVersion,
            capabilities,
            shell: ['/editor/assets/en-1.js', 'https://remote.test/x.js', '/elsewhere/tr.js'],
          }),
          {
            headers: { 'Content-Type': 'application/json' },
          },
        );
      }
      return new Response('network', { status: networkStatus });
    },
  };
  // The build stamps the worker with the release version the manifest carries (`assemble-dist`).
  const source = fs.readFileSync(path.join(ROOT, 'public/sw.js'), 'utf8');
  const stamped = source.replaceAll('__CACHE_VERSION__', 'v1');
  vm.runInNewContext(stamped, context, {
    filename: 'public/sw.js',
  });
  function dispatch(kind, fields = {}) {
    const lifetimes = [];
    let response;
    handlers.get(kind)({
      ...fields,
      waitUntil: (work) => lifetimes.push(work),
      respondWith: (work) => {
        response = work;
      },
    });
    return { lifetimes, response: () => response };
  }
  const goOffline = () => {
    online = false;
  };
  const goOnline = () => {
    online = true;
  };
  return {
    dispatch,
    cached,
    stale,
    foreign,
    deleted,
    requests,
    held,
    options,
    goOffline,
    goOnline,
    claims: () => claims,
    updateFound: () => registrationHandlers.get('updatefound')(),
  };
}

async function main() {
  await check('Save As writes a newly selected empty file', async () => {
    const target = fakeFile([]);
    const h = await saveHarness({ picker: async () => target.file, saveAs: true });
    assert.equal(await h.run(), true);
    assert.deepEqual([...target.bytes()], [4, 5, 6]);
    assert.equal(h.store.active.source.handle, target.file);
  });
  await check('save keeps external-change conflict protection for the existing file', async () => {
    const target = fakeFile([9]);
    const h = await saveHarness({ target });
    assert.equal(await h.run(), false);
    assert.equal(target.calls.opened, 0);
    assert.equal(h.store.active.dirty, true);
    // A changed file is a question the dialog asks (overwrite / save as / cancel), not a failure line.
    assert.equal(h.saveStore.get().conflict?.tabId, h.tab.id);
    assert.equal(h.saveStore.get().conflict?.target, target.file);
  });
  await check(
    'an in-place save over a handle read back from storage asks for write access first',
    async () => {
      const target = fakeFile([1, 2, 3], { permission: 'prompt' });
      const h = await saveHarness({ target });
      assert.equal(await h.run(), true);
      assert.equal(target.calls.requests, 1);
      assert.deepEqual([...target.bytes()], [4, 5, 6]);
      // Granted once, it is not asked again.
      h.store.setOverlays(h.tab.id, { annotations: ['again'] }, 'ann.engineEdit');
      assert.equal(await h.run(), true);
      assert.equal(target.calls.requests, 1);
    },
  );
  await check('a refused write permission writes nothing and says why', async () => {
    const target = fakeFile([1, 2, 3], { permission: 'prompt', asked: 'denied' });
    const h = await saveHarness({ target });
    assert.equal(await h.run(), false);
    assert.equal(target.calls.opened, 0);
    assert.deepEqual([...target.bytes()], [1, 2, 3]);
    assert.equal(h.store.active.dirty, true);
    assert.ok(h.notices.some((notice) => String(notice).includes('error.permission-denied.message')));
  });
  await check(
    'marking a document sensitive, or purging it, forgets the handle that reopens its file',
    async () => {
      // `null` is the answer of a browser that cannot say which windows are open.
      for (const [name, otherWindows] of [
        ['toggleSensitiveSession', false],
        ['purgeActiveDocument', false],
        ['purgeActiveDocument', null],
      ]) {
        const store = new model.SessionStore();
        const tab = store.openDocument(documentInput());
        const forgotten = [];
        const modules = persistenceModules({
          '../../recent-handles': {
            deleteRecentHandle: async (id) => {
              forgotten.push(id);
            },
          },
        });
        const persistence = modules('persistence-store.ts');
        persistence.persistenceStore.set({
          channel: {
            runExclusive: (work) => work(),
            peerReferences: () => [],
            otherWindowsOpen: async () => otherWindows,
          },
          draftStorage: {
            readDraftInventory: async () => ({ drafts: [], unreadable: [] }),
            hasSource: async () => false,
            deleteDraft: async () => {},
            deleteSource: async () => {},
          },
        });
        const run =
          name === 'toggleSensitiveSession'
            ? modules('draft-persist.ts').toggleSensitiveSession
            : modules('draft-vault.ts').purgeActiveDocument;
        await run(store, (key) => key);
        await persistence.draftWrites.current;
        assert.deepEqual(forgotten, [tab.id], `${name}, other windows: ${otherWindows}`);
      }
    },
  );
  await check('a failed Save As does not attach an unwritten destination', async () => {
    const target = fakeFile([]);
    const h = await saveHarness({ picker: async () => target.file, prepare: async () => null, saveAs: true });
    assert.equal(await h.run(), false);
    assert.equal(h.store.active.source.handle, undefined);
  });
  await check('save lock covers the native picker await', async () => {
    let pick;
    let count = 0;
    const target = fakeFile([]);
    const h = await saveHarness({
      picker: () => {
        count += 1;
        return new Promise((resolve) => {
          pick = resolve;
        });
      },
      saveAs: true,
    });
    const first = h.run();
    await tick();
    assert.equal(h.saveLock.current, true);
    assert.equal(await h.run(), false);
    assert.equal(count, 1);
    pick(target.file);
    await first;
    assert.equal(h.saveLock.current, false);
  });
  await check('save commits the prepared state rather than an obsolete captured state', async () => {
    const h = await saveHarness();
    h.bindings.prepareOutput = async () => {
      h.store.setOverlays(h.tab.id, { annotations: ['newer'] }, 'ann.engineEdit');
      return {
        tab: h.store.active,
        bytes: new Uint8Array([4]),
        outputProtection: { encrypted: false },
        outputHash: 'hash',
        execution: { steps: [], appliedSteps: [], plan: { incremental: false } },
        verification: { state: 'verified', checks: [], declared: [] },
      };
    };
    const save = bindSaveActive(h.bindings);
    assert.equal(await save(), true);
    assert.equal(h.store.active.dirty, false);
    assert.equal(h.store.active.outputs[0].fromWorkingVersion, h.store.active.working.id);
  });
  await check('picker cancellation releases the save lock without writing', async () => {
    const h = await saveHarness({
      picker: async () => {
        throw new DOMException('cancelled', 'AbortError');
      },
      saveAs: true,
    });
    assert.equal(await h.run(), false);
    assert.equal(h.saveLock.current, false);
    assert.equal(h.busyRef.current, false);
    assert.equal(h.downloads.length, 0);
  });

  await check('malformed draft page counts are rejected', () => {
    // The model accepts a non-negative safe integer (`isCount`, shared with `size`, `seq`
    // and `timestamp`); anything that is not a count at all cannot name a document.
    for (const pageCount of [-1, 1.5, NaN, Infinity, '2', null])
      assert.equal(model.parseDraft({ ...validDraft(), pageCount }), null);
  });
  await check('malformed journal entries are rejected rather than shifting the cursor', () => {
    assert.equal(model.parseDraft({ ...validDraft(), journal: [null], journalCursor: 1 }), null);
  });
  await check('out-of-bounds and fractional journal cursors are rejected', () => {
    for (const journalCursor of [-1, 0.5, 1, NaN])
      assert.equal(model.parseDraft({ ...validDraft(), journalCursor }), null);
  });
  await check('valid draft JSON round trip preserves data', () => {
    const draft = validDraft();
    const parsed = model.parseDraft(JSON.parse(JSON.stringify(draft)));
    assert.equal(parsed.id, draft.id);
    assert.equal(parsed.journalCursor, 0);
    assert.equal(parsed.sourceKey, draft.sourceKey);
  });
  await check('draft encoder rejects typed arrays instead of changing their representation', async () => {
    const result = await model.encodeEngineValues([['field', { bytes: new Uint8Array([1, 2]) }]]);
    assert.equal(result.dropped, 1);
    assert.equal(result.entries.length, 0);
  });
  await check('draft encoder does not consume the next entry budget when dropping an entry', async () => {
    const result = await model.encodeEngineValues(
      [
        ['bad', { bitmap: new Blob(['1234']), unsupported: () => {} }],
        ['good', { bitmap: new Blob(['1234']) }],
      ],
      4,
    );
    assert.equal(result.dropped, 1);
    assert.equal(result.entries[0]?.key, 'good');
  });
  await check('draft engine values preserve plain values and Blob payloads', async () => {
    const encoded = await model.encodeEngineValues([
      ['field', { value: 'Merhaba', bitmap: new Blob(['abc'], { type: 'text/plain' }) }],
    ]);
    const decoded = model.decodeEngineValues(encoded);
    assert.equal(decoded[0][1].value, 'Merhaba');
    assert.equal(await decoded[0][1].bitmap.text(), 'abc');
  });
  await check('journal snapshots remain stable after subsequent appends', () => {
    const journal = new model.OperationJournal();
    journal.append({ labelKey: 'first', engine: 'model', op: { kind: 'x', payload: null } });
    const snapshot = journal.toJSON();
    journal.append({ labelKey: 'second', engine: 'model', op: { kind: 'x', payload: null } });
    assert.equal(snapshot.entries.length, 1);
    assert.equal(snapshot.cursor, 1);
  });
  await check('branching discards obsolete PDF snapshots before budget eviction', () => {
    const store = new model.SessionStore();
    const tab = store.openDocument(documentInput());
    const apply = () =>
      store.applyOperation({
        tabId: tab.id,
        bytes: new Uint8Array(23 * 1024 * 1024),
        pageCount: 1,
        labelKey: 'ann.engineEdit',
        engine: 'test',
        steps: [],
        overlays: null,
      });
    const first = apply();
    apply();
    apply();
    store.undo(tab.id);
    store.undo(tab.id);
    const replacement = apply();
    assert.deepEqual(
      store.snapshotsFor(tab.id).map((item) => item.id),
      [first.id, replacement.id],
    );
    const result = store.undo(tab.id);
    assert.equal(result.step.kind, 'document');
    assert.equal(result.step.produced.id, first.id);
  });
  await check('overlay edits discard abandoned redo snapshot bytes', () => {
    const store = new model.SessionStore();
    const tab = store.openDocument(documentInput());
    store.applyOperation({
      tabId: tab.id,
      bytes: new Uint8Array([2]),
      pageCount: 1,
      labelKey: 'ann.engineEdit',
      engine: 'test',
      steps: [],
      overlays: null,
    });
    store.undo(tab.id);
    store.setOverlays(tab.id, { annotations: [] }, 'ann.engineEdit');
    assert.equal(store.snapshotsFor(tab.id).length, 0);
  });

  await check('offline hard refresh without a cache produces an HTTP 503 response', async () => {
    const h = swHarness({ online: false });
    const event = h.dispatch('fetch', {
      request: { method: 'GET', url: 'https://local.test/editor/missing.js', cache: 'reload', mode: 'cors' },
    });
    const response = await event.response();
    assert.equal(response.status, 503);
  });
  await check('the offline answer is worded in the first browser language the interface has', async () => {
    const answer = async (languages) => {
      const h = swHarness({ online: false, languages });
      const event = h.dispatch('fetch', {
        request: {
          method: 'GET',
          url: 'https://local.test/editor/missing.js',
          cache: 'reload',
          mode: 'cors',
        },
      });
      const response = await event.response();
      assert.equal(response.status, 503);
      assert.equal(response.headers.get('X-Offline-Missing'), 'true');
      return response.text();
    };
    // What is missing, and the two ways to get it.
    const turkish =
      'Çevrimdışı: Bu parça henüz bu cihazda yok. Bir kez internete bağlanın ya da Ayarlar > Çevrimdışı paketler > Hazırla yolunu kullanın.';
    const english =
      'Offline: this part is not on this device yet. Connect to the internet once, or use Settings > Offline packages > Prepare.';
    assert.equal(await answer(['en-GB', 'tr']), english);
    assert.equal(await answer(['de-DE', 'EN-us', 'tr']), english);
    assert.equal(await answer(['tr-TR', 'en']), turkish);
    assert.equal(await answer(['de', 'fr']), turkish);
    assert.equal(await answer([]), turkish);
  });
  await check('a foreign cache on the origin cannot answer the editor', async () => {
    const h = swHarness({ online: false });
    h.foreign.set('/editor/index.html', new Response('another application shell'));
    const event = h.dispatch('fetch', {
      request: { method: 'GET', url: 'https://local.test/editor/', cache: 'default', mode: 'navigate' },
    });
    const response = await event.response();
    // Only `pdf-editor-static-*` may answer: the landing pages' cache is not an editor build.
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('X-Offline-Missing'), 'true');
    assert.notEqual(await response.text(), 'another application shell');
  });
  await check('offline hard refresh preserves cached content and isolation', async () => {
    const h = swHarness({ online: false });
    const url = 'https://local.test/editor/';
    h.cached.set(url, new Response('cached'));
    const event = h.dispatch('fetch', { request: { method: 'GET', url, cache: 'reload', mode: 'navigate' } });
    const response = await event.response();
    assert.equal(await response.text(), 'cached');
    assert.equal(response.headers.get('Cross-Origin-Opener-Policy'), 'same-origin');
  });
  await check('service-worker activation preserves other applications caches', async () => {
    const h = swHarness();
    const event = h.dispatch('activate');
    await Promise.all(event.lifetimes);
    assert.equal(h.deleted.includes('another-app-v1'), false);
    assert.equal(h.deleted.includes('pdf-editor-static-old'), true);
  });
  await check(
    'service-worker activation keeps the previous release cache while a window may still run it',
    async () => {
      const h = swHarness({ windows: [{ id: 'held', url: 'https://local.test/editor/' }] });
      const event = h.dispatch('activate');
      await Promise.all(event.lifetimes);
      assert.deepEqual(h.deleted, []);
      assert.equal(h.claims(), 1);
      // A page of the origin that is not part of the editor does not run its code.
      const landing = swHarness({ windows: [{ id: 'landing', url: 'https://local.test/' }] });
      const landed = landing.dispatch('activate');
      await Promise.all(landed.lifetimes);
      assert.deepEqual(landing.deleted, ['pdf-editor-static-old']);
    },
  );
  await check(
    'a navigation with no other editor window open deletes an older release cache, and one beside another window keeps it',
    async () => {
      const navigate = async (h) => {
        const event = h.dispatch('fetch', {
          request: { method: 'GET', url: 'https://local.test/editor/', cache: 'default', mode: 'navigate' },
          resultingClientId: 'new-page',
        });
        await event.response();
        await Promise.all(event.lifetimes);
      };
      const editor = 'https://local.test/editor/';
      const alone = swHarness({ windows: [{ id: 'new-page', url: editor }] });
      await navigate(alone);
      assert.deepEqual(alone.deleted, ['pdf-editor-static-old']);
      const held = swHarness({
        windows: [
          { id: 'old-page', url: editor },
          { id: 'held', url: editor },
        ],
      });
      await navigate(held);
      assert.deepEqual(held.deleted, []);
    },
  );
  await check(
    'a previous release cache that is still around answers a page only after this release cache',
    async () => {
      const shell = '/editor/index.html';
      const offline = swHarness({ online: false });
      offline.stale.set(shell, new Response('previous shell'));
      offline.cached.set(shell, new Response('current shell'));
      const request = {
        method: 'GET',
        url: 'https://local.test/editor/',
        cache: 'default',
        mode: 'navigate',
      };
      assert.equal(await (await offline.dispatch('fetch', { request }).response()).text(), 'current shell');
      offline.cached.delete(shell);
      assert.equal(await (await offline.dispatch('fetch', { request }).response()).text(), 'previous shell');

      // A chunk the origin no longer serves is still there for the page that holds the old code.
      const chunk = 'https://local.test/editor/assets/chunk-old.js';
      const deployed = swHarness({ networkStatus: 404 });
      deployed.stale.set(chunk, new Response('old chunk'));
      const asked = deployed.dispatch('fetch', {
        request: { method: 'GET', url: chunk, cache: 'default', mode: 'cors' },
      });
      assert.equal(await (await asked.response()).text(), 'old chunk');
    },
  );
  /** One request/response with the worker, as the page makes it: the reply arrives on the port. */
  async function askWorker(h, data) {
    const messages = [];
    const event = h.dispatch('message', {
      data,
      ports: [{ postMessage: (message) => messages.push(message) }],
    });
    await Promise.all(event.lifetimes);
    await tick();
    return messages[0];
  }
  const fetchedBeyondManifest = (h) =>
    h.requests.filter((url) => !String(url).includes('/offline-manifest.json'));
  await check('offline preparation takes capability names, never a page-supplied URL', async () => {
    const h = swHarness();
    const reply = await askWorker(h, {
      type: 'PREPARE_PACKAGE',
      capabilities: ['app', 'unknown', { bad: true }],
      urls: ['https://remote.test/x.js', '/engines/core.js'],
    });
    // The worker reads the build's manifest first and resolves the names against it: a
    // page-supplied URL, cross-origin or not, must never reach the fetch loop, and a name the
    // manifest does not have asks for nothing.
    assert.deepEqual(fetchedBeyondManifest(h), ['/editor/assets/index-1.js', '/editor/assets/pdf-1.js']);
    assert.equal(reply.count, 2);
  });
  await check('offline preparation without names fills every capability of the manifest', async () => {
    const h = swHarness();
    const reply = await askWorker(h, { type: 'PREPARE_PACKAGE' });
    assert.deepEqual(fetchedBeyondManifest(h), [
      '/engines/core.js',
      '/editor/assets/index-1.js',
      '/editor/assets/pdf-1.js',
    ]);
    assert.equal(reply.count, 3);
  });
  const PARTS = {
    core: ['/engines/core.js'],
    app: ['/editor/assets/index-1.js', '/editor/assets/pdf-1.js'],
    convert: ['/editor/assets/office-1.js'],
  };
  const pathsHeld = (h) =>
    [...h.cached.keys()]
      .map((url) => new URL(url, 'https://local.test').pathname)
      .filter((path) => path !== '/offline-manifest.json')
      .sort();
  const fill = (h) => h.dispatch('message', { data: { type: 'FILL_CACHE', capabilities: ['core', 'app'] } });
  await check(
    'the automatic preparation fetches only what the named capabilities lack, behind everything else',
    async () => {
      const h = swHarness({ capabilities: PARTS });
      h.cached.set('/editor/assets/index-1.js', new Response('held'));
      await Promise.all(fill(h).lifetimes);
      assert.deepEqual(fetchedBeyondManifest(h), ['/engines/core.js', '/editor/assets/pdf-1.js']);
      assert.equal(h.options.get('/editor/assets/pdf-1.js').priority, 'low');
      assert.deepEqual(pathsHeld(h), [...PARTS.app, ...PARTS.core].sort());
      // A complete copy costs no file at the next start.
      await Promise.all(fill(h).lifetimes);
      assert.equal(fetchedBeyondManifest(h).length, 2);
    },
  );
  await check('the automatic preparation of two windows fetches each file once', async () => {
    const h = swHarness({ capabilities: PARTS });
    await Promise.all([...fill(h).lifetimes, ...fill(h).lifetimes]);
    assert.deepEqual(fetchedBeyondManifest(h), [...PARTS.core, ...PARTS.app]);
  });
  await check('the automatic preparation that lost its connection goes on at the next start', async () => {
    const h = swHarness({ capabilities: PARTS });
    const answer = Promise.withResolvers();
    h.held.set('/editor/assets/index-1.js', answer.promise);
    const first = fill(h);
    await tick();
    h.goOffline();
    answer.reject(new TypeError('network error'));
    await Promise.all(first.lifetimes);
    assert.deepEqual(pathsHeld(h), ['/engines/core.js']);
    h.held.clear();
    h.goOnline();
    await Promise.all(fill(h).lifetimes);
    assert.deepEqual(pathsHeld(h), [...PARTS.app, ...PARTS.core].sort());
  });
  await check(
    'the automatic preparation takes no file from an origin that serves another release',
    async () => {
      const h = swHarness({ capabilities: PARTS });
      swManifestVersion = 'v2';
      try {
        await Promise.all(fill(h).lifetimes);
      } finally {
        swManifestVersion = 'v1';
      }
      assert.deepEqual(fetchedBeyondManifest(h), []);
      assert.deepEqual(pathsHeld(h), []);
    },
  );
  await check('the automatic preparation lets a page finish its own request first', async () => {
    const h = swHarness({ capabilities: PARTS });
    const url = 'https://local.test/engines/viewer.js';
    const answer = Promise.withResolvers();
    h.held.set(url, answer.promise);
    const page = h.dispatch('fetch', { request: { method: 'GET', url, cache: 'default', mode: 'cors' } });
    await tick();
    const filling = fill(h);
    await tick();
    assert.deepEqual(fetchedBeyondManifest(h), [url]);
    answer.resolve();
    assert.equal(await (await page.response()).text(), 'network');
    await Promise.all(page.lifetimes);
    // The page asks for its next file only once it has read this one: that one goes first too.
    const next = 'https://local.test/engines/worker.js';
    await tick();
    h.dispatch('fetch', { request: { method: 'GET', url: next, cache: 'default', mode: 'cors' } });
    await Promise.all(filling.lifetimes);
    assert.deepEqual(fetchedBeyondManifest(h), [url, next, ...PARTS.core, ...PARTS.app]);
  });
  await check('an update ends the automatic preparation, so that it holds nothing back', async () => {
    const h = swHarness({ capabilities: PARTS });
    h.held.set('/editor/assets/index-1.js', new Promise(() => {}));
    const filling = fill(h);
    await tick();
    h.updateFound();
    // Settles only because the file on its way was given up: its answer never comes.
    await Promise.all(filling.lifetimes);
    assert.deepEqual(pathsHeld(h), ['/engines/core.js']);
  });
  await check(
    'a page that deletes the cache is answered once the automatic preparation has ended',
    async () => {
      const h = swHarness({ capabilities: PARTS });
      h.held.set('/editor/assets/index-1.js', new Promise(() => {}));
      const filling = fill(h);
      await tick();
      assert.equal((await askWorker(h, { type: 'STOP_COPIES' })).type, 'COPIES_STOPPED');
      h.cached.clear();
      h.held.clear();
      await Promise.all(filling.lifetimes);
      await tick();
      assert.equal(h.cached.size, 0);
      // The next start is not taken for the one that was ended, and none running is answered too.
      await Promise.all(fill(h).lifetimes);
      assert.deepEqual(pathsHeld(h), [...PARTS.app, ...PARTS.core].sort());
      assert.equal((await askWorker(h, { type: 'STOP_COPIES' })).type, 'COPIES_STOPPED');
    },
  );
  await check('a page that deletes the cache ends a preparation the user asked for too', async () => {
    const h = swHarness({ capabilities: PARTS });
    h.held.set('/editor/assets/pdf-1.js', new Promise(() => {}));
    const answers = [];
    const preparing = h.dispatch('message', {
      data: { type: 'PREPARE_PACKAGE' },
      ports: [{ postMessage: (message) => answers.push(message.type) }],
    });
    await tick();
    assert.equal((await askWorker(h, { type: 'STOP_COPIES' })).type, 'COPIES_STOPPED');
    h.cached.clear();
    await Promise.all(preparing.lifetimes);
    // Neither "prepared" nor "failed": what followed the file on its way was not asked for.
    assert.deepEqual(answers, ['PREPARE_STOPPED']);
    assert.equal(h.requests.includes('/editor/assets/office-1.js'), false);
    assert.equal(h.cached.size, 0);
  });
  await check("a page of the next release is not stored over this release's own", async () => {
    const h = swHarness();
    const url = 'https://local.test/editor/';
    h.cached.set(url, new Response('this release'));
    for (const cache of ['default', 'reload']) {
      const event = h.dispatch('fetch', { request: { method: 'GET', url, cache, mode: 'navigate' } });
      assert.equal(await (await event.response()).text(), 'network');
      await Promise.all(event.lifetimes);
      assert.equal(await h.cached.get(url).clone().text(), 'this release', cache);
    }
  });
  await check('Prepare keeps the chunks of every capability and drops those of no capability', async () => {
    const h = swHarness({ capabilities: PARTS });
    await askWorker(h, { type: 'PREPARE_PACKAGE' });
    h.cached.set('/editor/assets/gone-1.js', new Response('of another build'));
    await askWorker(h, { type: 'PREPARE_PACKAGE', capabilities: ['app'] });
    assert.deepEqual(pathsHeld(h), Object.values(PARTS).flat().sort());
  });
  await check(
    'readiness requires every chunk of the editor build until preparation has cached it',
    async () => {
      const h = swHarness();
      const before = await askWorker(h, { type: 'CHECK_READINESS' });
      // A first visit holds the shell and the engines it was handed, not the tool chunks it never
      // opened: saying "ready" there is the failure this capability exists to prevent.
      // The reply was built inside the worker's own realm: compare it as data.
      const plain = (value) => JSON.parse(JSON.stringify(value));
      assert.deepEqual(plain(before.capabilities.app), {
        ready: false,
        missing: ['/editor/assets/index-1.js', '/editor/assets/pdf-1.js'],
      });
      await askWorker(h, { type: 'PREPARE_PACKAGE', capabilities: ['app'] });
      const after = await askWorker(h, { type: 'CHECK_READINESS' });
      assert.deepEqual(plain(after.capabilities.app), { ready: true, missing: [] });
      assert.equal(after.capabilities.core.ready, false);
    },
  );
  await check(
    'readiness counts a cached engine of another version as missing, and nothing for another release',
    async () => {
      const plain = (value) => JSON.parse(JSON.stringify(value));
      const h = swHarness();
      // The same file under another version's directory is another URL: it is not this build's copy.
      h.cached.set('https://local.test/engines/vold/core.js', new Response('old'));
      const stale = await askWorker(h, { type: 'CHECK_READINESS' });
      assert.equal(stale.matchesBuild, true);
      assert.deepEqual(plain(stale.capabilities.core), { ready: false, missing: ['/engines/core.js'] });
      h.cached.set('https://local.test/engines/core.js', new Response('current'));
      assert.equal((await askWorker(h, { type: 'CHECK_READINESS' })).capabilities.core.ready, true);
      // The manifest on the network names another release than the one this worker was stamped with
      // (an update is waiting): the cache is complete for a build the list no longer describes.
      swManifestVersion = 'v2';
      try {
        const other = await askWorker(h, { type: 'CHECK_READINESS' });
        assert.equal(other.matchesBuild, false);
        assert.deepEqual(plain(other.capabilities.core), { ready: false, missing: ['/engines/core.js'] });
        assert.equal(other.capabilities.app.ready, false);
        const before = fetchedBeyondManifest(h).length;
        const prepared = await askWorker(h, { type: 'PREPARE_PACKAGE', capabilities: ['app'] });
        assert.equal(prepared.type, 'PREPARE_FAILED');
        assert.equal(fetchedBeyondManifest(h).length, before);
      } finally {
        swManifestVersion = 'v1';
      }
    },
  );
  await check(
    'offline readiness names what is missing from the manifest this release was installed with',
    async () => {
      const plain = (value) => JSON.parse(JSON.stringify(value));
      const h = swHarness();
      await Promise.all(h.dispatch('install').lifetimes);
      h.goOffline();
      const offline = plain(await askWorker(h, { type: 'CHECK_READINESS' }));
      assert.equal(offline.version, 'v1');
      assert.equal(offline.matchesBuild, true);
      assert.deepEqual(offline.capabilities.app, {
        ready: false,
        missing: ['/editor/assets/index-1.js', '/editor/assets/pdf-1.js'],
      });
      assert.deepEqual(offline.capabilities.core, { ready: true, missing: [] });
      // A list that describes another release is not kept: this cache was not filled from it.
      const waiting = swHarness();
      swManifestVersion = 'v2';
      try {
        await askWorker(waiting, { type: 'CHECK_READINESS' });
      } finally {
        swManifestVersion = 'v1';
      }
      waiting.goOffline();
      const unknown = plain(await askWorker(waiting, { type: 'CHECK_READINESS' }));
      assert.deepEqual(unknown, {
        type: 'READINESS_STATUS',
        version: null,
        matchesBuild: false,
        capabilities: {},
      });
    },
  );
  await check(
    'a module retry is served from the cached engine and stored without the retry parameter',
    async () => {
      const engine = 'https://local.test/engines/mupdf/vabc/mupdf.js';
      const offline = swHarness({ online: false });
      offline.cached.set(engine, new Response('engine'));
      const retry = offline.dispatch('fetch', {
        request: { method: 'GET', url: `${engine}?retry=2`, cache: 'default', mode: 'cors' },
      });
      assert.equal(await (await retry.response()).text(), 'engine');
      // Any other parameter still names another file.
      const other = offline.dispatch('fetch', {
        request: { method: 'GET', url: `${engine}?x=1`, cache: 'default', mode: 'cors' },
      });
      assert.equal((await other.response()).status, 503);
      const online = swHarness();
      const first = online.dispatch('fetch', {
        request: { method: 'GET', url: `${engine}?retry=1`, cache: 'default', mode: 'cors' },
      });
      await first.response();
      await Promise.all(first.lifetimes);
      assert.deepEqual([...online.cached.keys()], [engine]);
    },
  );
  await check(
    'a code-only deploy changes the release version although the pins and stamp do not',
    async () => {
      const { pathToFileURL } = require('node:url');
      const { releaseVersion } = await import(
        pathToFileURL(path.join(ROOT, 'tools/release-version.mjs')).href
      );
      const pins = [
        { path: 'engines/a/x.js', sha256: 'aa' },
        { path: 'fonts/f.woff2', sha256: 'bb' },
      ];
      const base = {
        stamp: '0.0.0',
        pins,
        editorHtml: '<script src="/editor/assets/index-A1.js">',
        manifest: {
          capabilities: { app: ['/editor/assets/index-A1.js'] },
          shell: ['/editor/assets/en-1.js'],
        },
      };
      const version = releaseVersion(base);
      assert.match(version, /^0\.0\.0-[0-9a-f]{12}$/);
      assert.equal(releaseVersion({ ...base, pins: [...pins].reverse() }), version);
      const html = '<script src="/editor/assets/index-B2.js">';
      const manifest = { ...base.manifest, capabilities: { app: ['/editor/assets/index-B2.js'] } };
      assert.notEqual(releaseVersion({ ...base, editorHtml: html, manifest }), version);
      assert.notEqual(releaseVersion({ ...base, editorHtml: html }), version);
      assert.notEqual(releaseVersion({ ...base, manifest }), version);
      assert.notEqual(releaseVersion({ ...base, pins: [{ ...pins[0], sha256: 'cc' }, pins[1]] }), version);
    },
  );
  await check('verify-assets refuses a file under public/engines or fonts that no pin names', async () => {
    const { pathToFileURL } = require('node:url');
    const { verifyAssets } = await import(pathToFileURL(path.join(ROOT, 'tools/fetch-engines.mjs')).href);
    const dir = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'pins-'));
    try {
      const bytes = Buffer.from('engine');
      fs.mkdirSync(path.join(dir, 'public/engines/demo'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'public/engines/demo/a.js'), bytes);
      const sha256 = require('node:crypto').createHash('sha256').update(bytes).digest('hex');
      const pinsPath = path.join(dir, 'pins.json');
      const files = [{ path: 'engines/demo/a.js', bytes: bytes.length, sha256 }];
      fs.writeFileSync(pinsPath, JSON.stringify({ engines: { demo: { packages: [], files } } }));
      const options = { pinsPath, publicDir: path.join(dir, 'public'), versionsPath: null };
      assert.deepEqual(verifyAssets(options).problems, []);
      fs.writeFileSync(path.join(dir, 'public/engines/demo/stray.js'), 'x');
      assert.deepEqual(
        verifyAssets(options).problems.map(({ engine, path: file, kind }) => ({ engine, file, kind })),
        [{ engine: 'demo', file: 'engines/demo/stray.js', kind: 'unpinned' }],
      );
      fs.rmSync(path.join(dir, 'public/engines/demo/stray.js'));
      fs.mkdirSync(path.join(dir, 'public/fonts/demo'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'public/fonts/demo/stray.woff2'), 'x');
      assert.deepEqual(
        verifyAssets(options).problems.map(({ engine, path: file, kind }) => ({ engine, file, kind })),
        [{ engine: 'demo', file: 'fonts/demo/stray.woff2', kind: 'unpinned' }],
      );
      fs.rmSync(path.join(dir, 'public/fonts/demo/stray.woff2'));
      // The URL versions must be the ones the pins give.
      const versionsPath = path.join(dir, 'versions.json');
      fs.writeFileSync(versionsPath, JSON.stringify({ versions: { demo: 'v000000000000' } }));
      const stale = verifyAssets({ ...options, versionsPath }).problems;
      assert.deepEqual(
        stale.map((problem) => problem.kind),
        ['version'],
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
  await check(
    'public/_headers: hashed editor assets and engines are immutable, and only pages refuse compression',
    async () => {
      const { pathToFileURL } = require('node:url');
      const { headersFor, parseHeadersFile } = await import(
        pathToFileURL(path.join(ROOT, 'tools/vite/hosting.mjs')).href
      );
      const sections = parseHeadersFile(fs.readFileSync(path.join(ROOT, 'public/_headers'), 'utf8'));
      const cache = (pathname) => headersFor(sections, pathname)['Cache-Control'];
      // One policy, not two joined: `! Cache-Control` removes what `/editor/*` set.
      assert.equal(cache('/editor/assets/index-abc.js'), 'public, max-age=31536000, immutable');
      assert.equal(
        headersFor(sections, '/editor/assets/index-abc.js')['Cross-Origin-Embedder-Policy'],
        'require-corp',
      );
      assert.equal(cache('/editor/index.html'), 'no-transform, public, max-age=0, must-revalidate');
      assert.equal(cache('/engines/mupdf/v0123456789ab/mupdf.js'), 'public, max-age=31536000, immutable');
      assert.equal(cache('/fonts/noto/NotoSans-Regular.ttf'), 'public, max-age=0, must-revalidate');
      assert.equal(cache('/offline-manifest.json'), 'no-cache, no-store, must-revalidate');
      // A host reads `no-transform` as "do not compress" too, so it stays off everything but the
      // pages, where it is what keeps the host from adding its own scripts.
      for (const file of ['/sw.js', '/theme-boot.js']) {
        assert.doesNotMatch(cache(file), /no-transform/, file);
      }
      for (const page of ['/', '/en/', '/editor', '/editor/', '/404.html']) {
        assert.match(cache(page), /no-transform/, page);
      }
    },
  );
  await check('service-worker install caches the shell and its catalogues, only from the build', async () => {
    const h = swHarness();
    const event = h.dispatch('install');
    await Promise.all(event.lifetimes);
    // A language is a run-time chunk the HTML crawl never names: without it an offline
    // reload paints raw message keys. Only the manifest's `/editor/assets/` paths are taken.
    assert.ok(h.cached.has('/editor/index.html'));
    assert.ok(h.cached.has('/editor/assets/en-1.js'));
    assert.equal(h.requests.includes('https://remote.test/x.js'), false);
    assert.equal(h.requests.includes('/elsewhere/tr.js'), false);
  });
  await check('service-worker install stores nothing when the origin moves to another release', async () => {
    const install = async (h, whileArriving) => {
      const lifetime = Promise.all(h.dispatch('install').lifetimes);
      const outcome = lifetime.then(
        () => 'installed',
        (error) => error.message,
      );
      await tick();
      whileArriving();
      return outcome;
    };
    const deploy = () => {
      swManifestVersion = 'v2';
    };
    const refused = 'the origin serves release v2, not v1';
    const stored = (h) => [...h.cached.keys()];
    try {
      // Between the shell's first file and its last.
      const during = swHarness();
      const last = Promise.withResolvers();
      during.held.set('/theme-boot.js', last.promise);
      const outcome = await install(during, () => {
        deploy();
        last.resolve();
      });
      assert.equal(outcome, refused);
      assert.deepEqual(stored(during), []);
      // Between `sw.js` and the shell.
      const before = swHarness();
      assert.equal(await install(before, () => {}), refused);
      assert.deepEqual(stored(before), []);
    } finally {
      swManifestVersion = 'v1';
    }
  });
  await check('a page that deletes the cache ends an install, which then fails', async () => {
    // A page of the shell, before anything is stored, and a catalogue, after the pages are.
    for (const path of ['/theme-boot.js', '/editor/assets/en-1.js']) {
      const h = swHarness();
      h.held.set(path, new Promise(() => {}));
      let outcome = 'under way';
      Promise.all(h.dispatch('install').lifetimes).then(
        () => {
          outcome = 'installed';
        },
        () => {
          outcome = 'failed';
        },
      );
      await tick();
      assert.equal((await askWorker(h, { type: 'STOP_COPIES' })).type, 'COPIES_STOPPED', path);
      h.cached.clear();
      await tick();
      assert.equal(outcome, 'failed', path);
      assert.equal(h.cached.size, 0, path);
    }
  });
  await check(
    'service-worker install goes through without a font or a list, not without a page',
    async () => {
      const lose = (path) => {
        const h = swHarness();
        const lost = Promise.reject(new TypeError('network error'));
        lost.catch(() => {});
        h.held.set(path, lost);
        return { h, done: Promise.all(h.dispatch('install').lifetimes) };
      };
      for (const path of ['/engines/core.js', '/offline-manifest.json']) {
        const { h, done } = lose(path);
        await done;
        assert.ok(h.cached.has('/editor/index.html'), path);
        assert.equal(h.cached.has('/engines/core.js'), false, path);
      }
      const { h, done } = lose('/editor/');
      await assert.rejects(done, /the shell is incomplete: \/editor\//);
      assert.equal(h.cached.has('/editor/index.html'), false);
    },
  );
  await check('message work extends the service-worker lifetime', async () => {
    const h = swHarness();
    const event = h.dispatch('message', { data: { type: 'CHECK_READINESS' }, ports: [] });
    assert.ok(event.lifetimes.length > 0);
    await Promise.all(event.lifetimes);
  });

  async function draftHarness({
    sensitive = false,
    failWrite = false,
    queue = Promise.resolve(),
    gate = null,
    onPutSource = null,
  } = {}) {
    const store = new model.SessionStore();
    const tab = store.openDocument(documentInput());
    store.setOverlays(tab.id, { annotations: ['pending'] }, 'ann.engineEdit');
    if (sensitive) store.setSensitive(tab.id, true);
    const drafts = new Map();
    const sources = new Map();
    const notices = [];
    const writeStarts = [];
    const storage = {
      async putSource(key, bytes) {
        sources.set(key, bytes);
        onPutSource?.(store);
      },
      async deleteSource(key) {
        sources.delete(key);
      },
      async writeDraft(draft) {
        writeStarts.push(draft.id);
        if (gate) await gate;
        if (failWrite) throw new Error('quota');
        drafts.set(draft.id, JSON.parse(JSON.stringify(draft)));
      },
      async deleteDraft(id) {
        drafts.delete(id);
      },
    };
    // The autosave runs the persistence callback on the vault's write queue: the harness builds
    // that callback over the real `features/persistence` functions (the vault's removal is the
    // one double) and queues it the way the autosave does.
    const modules = persistenceModules({
      '../core/core-store': {},
      './draft-vault': {
        ...persistenceModules()('draft-vault.ts'),
        forgetDraft: async (_session, id) => {
          drafts.delete(id);
          for (const key of [...sources.keys()]) sources.delete(key);
          return [];
        },
      },
      '../core/handles': { handleFor: (id) => new Map([[tab.id, { raw: {} }]]).get(id) },
    });
    recordToasts(modules, notices);
    const persistence = modules('persistence-store.ts');
    persistence.persistenceStore.set({ draftStorage: storage });
    persistence.draftWrites.current = queue;
    const persistTabDraft = bindPersistTabDraft({
      store,
      tier: 'desktop',
      persistDraft: modules('draft-persist.ts').persistDraft,
    });
    return {
      run: () => persistence.queueVaultWrite(() => persistTabDraft(tab.id)),
      persist: persistTabDraft,
      persisted: persistence,
      writeStarts,
      queue: persistence.draftWrites,
      sources,
      drafts,
      notices,
      store,
      tab,
    };
  }
  await check('a queued draft write persists the exact source key referenced by the draft', async () => {
    const h = await draftHarness();
    await h.run();
    const draft = h.drafts.get(h.tab.id);
    assert.ok(draft);
    assert.ok(h.sources.has(draft.sourceKey), `missing source ${draft.sourceKey}`);
    assert.deepEqual([...h.sources.get(draft.sourceKey)], [1, 2, 3]);
  });
  await check('a queued draft write respects sensitive-session persistence opt-out', async () => {
    const h = await draftHarness({ sensitive: true });
    await h.run();
    assert.equal(h.drafts.size, 0);
    assert.equal(h.sources.size, 0);
  });
  await check('a queued draft write rejects with the storage failure for its caller to report', async () => {
    const h = await draftHarness({ failWrite: true });
    await assert.rejects(h.run(), /quota/);
  });
  await check('a queued draft write waits for the shared draft-write queue', async () => {
    let release;
    const queue = new Promise((resolve) => {
      release = resolve;
    });
    const h = await draftHarness({ queue });
    const pending = h.run();
    await tick();
    const wroteEarly = h.drafts.size > 0;
    release();
    await pending;
    assert.equal(wroteEarly, false);
    assert.equal(h.drafts.size, 1);
  });

  // The checks above drive the persistence callback through the write queue; the outcomes it
  // returns are driven here.
  await check(
    'persistence refuses a sensitive document and removes what an earlier session stored',
    async () => {
      const h = await draftHarness({ sensitive: true });
      h.drafts.set(h.tab.id, { stale: true });
      h.sources.set('src-earlier', new Uint8Array([1]));
      assert.equal(await h.persist(h.tab.id), 'sensitive');
      assert.equal(h.drafts.size, 0);
      assert.equal(h.sources.size, 0);
      assert.deepEqual(h.writeStarts, [], 'a sensitive document must never reach the vault, even briefly');
    },
  );
  await check(
    'persistence removes the manifest of a document marked sensitive while it was written',
    async () => {
      const h = await draftHarness({ onPutSource: (store) => store.setSensitive(store.active.id, true) });
      assert.equal(await h.persist(h.tab.id), 'sensitive');
      assert.equal(h.drafts.size, 0);
    },
  );
  await check('persistence drops the snapshot blobs the new manifest no longer references', async () => {
    const h = await draftHarness();
    h.sources.set('snapshot-old', new Uint8Array([9]));
    h.persisted.persistedKeysRecorded(h.tab.id, ['snapshot-old']);
    assert.equal(await h.persist(h.tab.id), 'written');
    assert.equal(h.sources.has('snapshot-old'), false);
    assert.ok(h.sources.has(h.drafts.get(h.tab.id).sourceKey));
  });
  await check('draft writes queue behind each other, including after one has failed', async () => {
    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const h = await draftHarness({ gate });
    const first = h.run();
    await tick();
    const second = h.run();
    await tick();
    assert.equal(h.writeStarts.length, 1, 'the second save started before the first finished');
    release();
    await Promise.all([first, second]);
    assert.equal(h.writeStarts.length, 2);
    const failing = await draftHarness({ failWrite: true });
    await assert.rejects(failing.run(), /quota/);
    // The queue's own copy swallowed the failure: the next link must still run.
    await assert.doesNotReject(failing.queue.current);
  });
  await check('a single unreadable OPFS draft does not stop other draft recovery', async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const directory = {
      async getDirectoryHandle() {
        return this;
      },
      async *entries() {
        yield ['bad.json'];
        yield ['good.json'];
      },
      async getFileHandle(name) {
        return {
          async getFile() {
            if (name === 'bad.json') throw new Error('unreadable');
            return new Blob([JSON.stringify(validDraft())]);
          },
        };
      },
    };
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { storage: { getDirectory: async () => directory } },
    });
    try {
      const storage = load(path.join(ROOT, 'apps/web/src/drafts.ts')).createOpfsDraftStorage();
      const inventory = await storage.readDraftInventory();
      assert.equal(inventory.drafts.length, 1);
      assert.deepEqual(inventory.unreadable, ['bad.json']);
    } finally {
      if (original) Object.defineProperty(globalThis, 'navigator', original);
      else delete globalThis.navigator;
    }
  });
  await check('an OPFS write failure aborts its writable stream', async () => {
    const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    let aborted = false;
    const directory = {
      async getDirectoryHandle() {
        return this;
      },
      async getFileHandle() {
        return {
          async createWritable() {
            return {
              async write() {
                throw new Error('quota');
              },
              async close() {},
              async abort() {
                aborted = true;
              },
            };
          },
        };
      },
    };
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { storage: { getDirectory: async () => directory } },
    });
    try {
      const storage = load(path.join(ROOT, 'apps/web/src/drafts.ts')).createOpfsDraftStorage();
      await assert.rejects(storage.writeDraft(validDraft()), /quota/);
      assert.equal(aborted, true);
    } finally {
      if (original) Object.defineProperty(globalThis, 'navigator', original);
      else delete globalThis.navigator;
    }
  });

  function pdfjsHarness(reason) {
    let opens = 0;
    let destroyed = 0;
    let copied;
    const module = {
      GlobalWorkerOptions: {},
      VerbosityLevel: { WARNINGS: 1 },
      getDocument(options) {
        opens += 1;
        copied = options.data;
        let reject;
        const task = {
          promise: new Promise((resolve, fail) => {
            reject = fail;
            if (reason === undefined) resolve({ numPages: 1, fingerprints: ['fp'] });
          }),
          async destroy() {
            destroyed += 1;
          },
        };
        if (reason !== undefined)
          queueMicrotask(() => {
            const error = Object.assign(new Error('engine error'), {
              name: reason === 'corrupt' ? 'InvalidPDFException' : 'PasswordException',
              code: reason === 'wrong' ? 2 : 1,
            });
            if (reason === 'corrupt') {
              reject(error);
              return;
            }
            // pdf.js settles the loading task through the callback it hands to `onPassword`
            // (`PasswordRequest`): a string is another attempt, an `Error` rejects the load.
            // A double that accepts the value and never settles the task would model the
            // engine wrong and make every password path look like a hang.
            task.onPassword((value) => {
              reject(
                value instanceof Error
                  ? value
                  : Object.assign(new Error('the supplied password was refused'), {
                      name: 'PasswordException',
                      code: 2,
                    }),
              );
            }, error.code);
          });
        return task;
      },
    };
    const fresh = loader({ 'pdfjs-dist': module });
    return {
      open: fresh(path.join(ROOT, 'packages/pdf-core/src/engines/pdfjs-handle.ts')).openWithPdfjs,
      opens: () => opens,
      destroyed: () => destroyed,
      copied: () => copied,
    };
  }
  for (const [reason, code] of [
    ['needed', 'password-required'],
    ['wrong', 'wrong-password'],
  ]) {
    await check(`PDF loading settles ${code} rather than waiting forever`, async () => {
      const h = pdfjsHarness(reason);
      let timer;
      const result = await Promise.race([
        h.open(new Uint8Array([1]), reason === 'wrong' ? { password: 'incorrect' } : {}).then(
          () => 'opened',
          (error) => error.code,
        ),
        new Promise((resolve) => {
          timer = setTimeout(() => resolve('hung'), 80);
        }),
      ]);
      clearTimeout(timer);
      assert.equal(result, code);
      assert.equal(h.destroyed(), 1);
    });
  }
  await check('failed PDF loading destroys the task and preserves its mapped error', async () => {
    const h = pdfjsHarness('corrupt');
    await assert.rejects(h.open(new Uint8Array([1])), (error) => error.code === 'corrupt-document');
    assert.equal(h.destroyed(), 1);
  });
  await check('aborting during lazy engine loading prevents document creation', async () => {
    const h = pdfjsHarness();
    const controller = new AbortController();
    const pending = h.open(new Uint8Array([1]), { signal: controller.signal });
    controller.abort();
    await assert.rejects(pending, (error) => error.code === 'aborted');
    assert.equal(h.opens(), 0);
  });
  await check('successful PDF loading still receives a disposable copy of source bytes', async () => {
    const h = pdfjsHarness();
    const bytes = new Uint8Array([1, 2, 3]);
    const handle = await h.open(bytes);
    assert.equal(handle.pageCount, 1);
    assert.notEqual(h.copied(), bytes);
    assert.deepEqual(h.copied(), bytes);
    await handle.destroy();
  });
  await check('OCR cleanup waits for worker termination to complete', async () => {
    let finish;
    const worker = {
      recognize: async () => ({ data: { blocks: [], confidence: 100 } }),
      terminate: () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    };
    const fresh = loader({
      [load('pdf-core/assets').TESSERACT_ASSETS.module]: {
        __esModule: true,
        default: { createWorker: async () => worker },
      },
    });
    const engine = fresh(path.join(ROOT, 'packages/pdf-core/src/engines/tesseract.ts'));
    const claim = engine.claimOcrWorkers([{ languages: ['eng'], quality: 'fast' }]);
    await engine.recognizePage({
      image: new Blob(['test']),
      scale: 1,
      languages: ['eng'],
      quality: 'fast',
      signal: new AbortController().signal,
    });
    let done = false;
    const pending = claim.release().then(() => {
      done = true;
    });
    await tick();
    const returnedEarly = done;
    finish();
    await pending;
    assert.equal(returnedEarly, false);
  });
  await check('service-worker cache-write failures do not discard a network response', async () => {
    const h = swHarness({ cacheFailure: true });
    const event = h.dispatch('fetch', {
      request: { method: 'GET', url: 'https://local.test/editor/main.js', cache: 'default', mode: 'cors' },
    });
    assert.equal(await (await event.response()).text(), 'network');
    await Promise.all(event.lifetimes);
  });
  await check(
    'service-worker network-first answers a 404 or 503 for a file the cache holds from the cache',
    async () => {
      for (const status of [404, 503]) {
        const h = swHarness({ networkStatus: status });
        const url = 'https://local.test/editor/assets/PrintDialog-abc123.js';
        h.cached.set(url, new Response('cached chunk'));
        const event = h.dispatch('fetch', {
          request: { method: 'GET', url, cache: 'default', mode: 'cors' },
        });
        const response = await event.response();
        assert.equal(response.status, 200, `status ${status}`);
        assert.equal(await response.text(), 'cached chunk', `status ${status}`);
        assert.equal(response.headers.get('Cross-Origin-Resource-Policy'), 'same-origin');
        await Promise.all(event.lifetimes);
        // A failing answer is never written over the copy that rescued it.
        assert.equal(await h.cached.get(url).text(), 'cached chunk', `status ${status}`);
      }
    },
  );
  await check('service-worker network-first passes a 404 on when the cache holds nothing', async () => {
    const h = swHarness({ networkStatus: 404 });
    const event = h.dispatch('fetch', {
      request: {
        method: 'GET',
        url: 'https://local.test/editor/assets/gone-abc123.js',
        cache: 'default',
        mode: 'cors',
      },
    });
    const response = await event.response();
    assert.equal(response.status, 404);
    assert.equal(await response.text(), 'network');
    await Promise.all(event.lifetimes);
    assert.equal(h.cached.size, 0);
  });
  await check(
    'service-worker network-first still prefers a good network answer and refreshes the copy',
    async () => {
      const h = swHarness();
      const url = 'https://local.test/editor/assets/PrintDialog-abc123.js';
      h.cached.set(url, new Response('stale copy'));
      const event = h.dispatch('fetch', { request: { method: 'GET', url, cache: 'default', mode: 'cors' } });
      assert.equal(await (await event.response()).text(), 'network');
      await Promise.all(event.lifetimes);
      assert.equal(await h.cached.get(url).text(), 'network');
    },
  );

  function preparationHarness(pending = true, options = {}) {
    const {
      output = new Uint8Array([1, 2, 3]),
      signed = false,
      confirm = async () => true,
      facts = 'current',
      forms = [],
    } = options;
    const store = new model.SessionStore();
    const tab = store.openDocument(documentInput());
    store.setOverlays(
      tab.id,
      {
        annotations: [],
        measures: [],
        redactions: pending ? [{ id: 'mark', mark: { pageIndex: 0, x: 0, y: 0, width: 1, height: 1 } }] : [],
      },
      'panel.redaction',
    );
    const handle = { getOutline: async () => [], raw: { getPageLabels: async () => null } };
    let materialized = 0;
    const notices = [];
    const asked = [];
    const confirmations = [];
    const verifyCalls = [];
    // `prepareOutput` is the shell's binding over the real `features/save/prepare-output`; the
    // document's facts and forms, the engine's byte operations and the prompt are the doubles.
    const savePlan = load(path.join(ROOT, 'apps/web/src/save-plan.ts'));
    const modules = saveModules({
      '../core/core-store': {},
      '../core/document': { documentContext: (_session, _t, tab, handle) => ({ tab, handle }) },
      '../core/handles': { handleFor: (id) => new Map([[tab.id, handle]]).get(id) },
      '../facts/facts-store': {
        currentFacts: () =>
          facts === 'current' ? { tabId: tab.id, version: store.active.working.id } : null,
        currentFactsError: () => null,
      },
      '../forms/forms-store': {
        currentForms: () =>
          forms === null ? null : { tabId: tab.id, version: store.active.working.id, fields: forms },
      },
      '../marks/overlays': { editableOverlays: (tab) => tab.working.overlays },
      '../facts/trust-store': { trustStore: { get: () => ({ rootBytes: [] }) } },
      '../facts/signature-prompt': {
        confirmSignature: async (signatures, appended) => {
          confirmations.push({ signatures, appended });
          return confirm(store);
        },
      },
      '../../operations': {
        pendingOverlays: (tab) => tab.working.overlays,
        materializeBase: async (_context, _options, steps) => {
          materialized += 1;
          steps.push({ id: 'pdfjs.saveDocument', engine: 'pdfjs', note: 'engine save' });
          return output;
        },
        hasEngineEdits: () => false,
        verifyForWrite: async (_bytes, verifyOptions) => {
          verifyCalls.push(verifyOptions);
          return { state: 'verified', checks: [], declared: [] };
        },
      },
      '../../lazy-ops': {
        inspectProtection: async () => ({ encrypted: false }),
        verifySignatures: async (bytes) => {
          asked.push(bytes);
          return signed ? ['sig'] : [];
        },
      },
      // The real decision (`save-plan.ts`): with no signatures it asks for no confirmation, which
      // is the path this regression drives; only the execution plan is stubbed.
      '../../save-plan': {
        ...savePlan,
        planSaveExecution: () => ({ plan: { incremental: false }, steps: [], appliedSteps: [] }),
      },
    });
    recordToasts(modules, notices);
    const bindings = {
      store,
      t: (key) => key,
      prepareDocumentOutput: modules('prepare-output.ts').prepareOutput,
    };
    return {
      run: bindPrepareOutput(bindings),
      tab,
      store,
      materialized: () => materialized,
      notices,
      asked,
      confirmations,
      verifyCalls,
    };
  }
  await check('Save/Export preparation rejects unapplied redaction marks', async () => {
    const h = preparationHarness();
    // The guard is the whole point: the output path must refuse before it materializes
    // bytes, and it must tell the user why (a silent `null` would hide the refusal).
    assert.equal(await h.run(h.tab.id, new AbortController()), null);
    assert.equal(h.materialized(), 0);
    assert.ok(h.notices.some((notice) => String(notice).includes('redact.blocked')));
  });
  await check('Save/Export preparation still accepts a document without pending redactions', async () => {
    const h = preparationHarness(false);
    assert.ok(await h.run(h.tab.id, new AbortController()));
    assert.equal(h.materialized(), 1);
  });
  await check('Save/Export preparation waits for the document facts instead of materializing', async () => {
    const h = preparationHarness(false, { facts: 'stale' });
    assert.equal(await h.run(h.tab.id, new AbortController()), null);
    assert.equal(h.materialized(), 0);
    assert.ok(h.notices.some((notice) => String(notice).includes('inspection')));
    // Facts for this version but no form inventory yet: the same refusal.
    const noForms = preparationHarness(false, { forms: null });
    assert.equal(await noForms.run(noForms.tab.id, new AbortController()), null);
    assert.equal(noForms.materialized(), 0);
  });
  await check('Save/Export preparation verifies the output against the steps this run executed', async () => {
    const h = preparationHarness(false);
    assert.ok(await h.run(h.tab.id, new AbortController()));
    assert.deepEqual(h.verifyCalls[0].steps, ['pdfjs.saveDocument']);
    assert.equal(h.verifyCalls[0].expectedPageCount, 1);
  });
  await check('Save/Export preparation confirms before rewriting a signed opened file', async () => {
    const declined = preparationHarness(false, {
      signed: true,
      output: new Uint8Array([9, 9, 9]),
      confirm: async () => false,
    });
    assert.equal(await declined.run(declined.tab.id, new AbortController()), null);
    assert.deepEqual(declined.confirmations, [{ signatures: ['sig'], appended: false }]);
    // The signatures were read from the bytes the session opened, not from the output.
    assert.deepEqual([...declined.asked[0]], [1, 2, 3]);
    const accepted = preparationHarness(false, { signed: true, output: new Uint8Array([9, 9, 9]) });
    assert.ok(await accepted.run(accepted.tab.id, new AbortController()));
  });
  await check(
    'Save/Export preparation tells an appended revision from a rewrite, and stays quiet otherwise',
    async () => {
      const appended = preparationHarness(false, { signed: true, output: new Uint8Array([1, 2, 3, 4]) });
      assert.ok(await appended.run(appended.tab.id, new AbortController()));
      assert.deepEqual(appended.confirmations, [{ signatures: ['sig'], appended: true }]);
      const unchanged = preparationHarness(false, { signed: true });
      assert.ok(await unchanged.run(unchanged.tab.id, new AbortController()));
      assert.deepEqual(unchanged.confirmations, []);
      const unsigned = preparationHarness(false, { output: new Uint8Array([9, 9, 9]) });
      assert.ok(await unsigned.run(unsigned.tab.id, new AbortController()));
      assert.deepEqual(unsigned.confirmations, []);
    },
  );
  await check(
    'Save/Export preparation drops a result the document outgrew while the user was asked',
    async () => {
      const h = preparationHarness(false, {
        signed: true,
        output: new Uint8Array([9, 9, 9]),
        confirm: async (store) => {
          store.setOverlays(
            store.active.id,
            { annotations: ['newer'], measures: [], redactions: [] },
            'ann.engineEdit',
          );
          return true;
        },
      });
      assert.equal(await h.run(h.tab.id, new AbortController()), null);
    },
  );
  function discardHarness({ unreadable = false, enumerationFailed = false, shared = false } = {}) {
    const store = new model.SessionStore();
    const tab = store.openDocument(documentInput());
    const sourceKey = model.sourceKeyFor(tab.id, tab.source.sha256);
    const deleted = [];
    const notices = [];
    const inventory = {
      drafts: [
        { ...validDraft(), id: tab.id, sourceKey },
        ...(shared ? [{ ...validDraft(), id: 'other', sourceKey }] : []),
      ],
      unreadable: unreadable ? ['damaged.json'] : [],
      enumerationFailed,
    };
    // `forgetTabDraft` is the shell's cleanup binding over the real vault removal, so a discard
    // that stopped consulting the whole inventory would show up here as a delete it must not have made.
    const modules = persistenceModules();
    modules('persistence-store.ts').persistenceStore.set({
      channel: { async forgetClosedWindows() {}, peerReferences: () => [] },
      draftStorage: {
        readDraftInventory: async () => inventory,
        async deleteDraft() {},
        async deleteSource(key) {
          deleted.push(key);
        },
      },
    });
    const forgetTabDraft = bindForgetTabDraft({
      store,
      forgetDraft: modules('draft-vault.ts').forgetDraft,
    });
    // The engine values a restored draft waits to hand its viewer (`features/annotations`).
    const pendingEngineValues = new Map([[tab.id, { entries: [], dropped: 0 }]]);
    // The redaction needles a document accumulated (`features/marks/redaction-store.ts`).
    const erasedWords = new Map();
    // `discardTab` is the shell's binding over the real `features/save/close-actions`; the
    // engine handle, the staged values, the needles and the notice line are the doubles.
    const draftWrites = { current: Promise.resolve() };
    // The running operation's controller, which the core's `cancelOperation` aborts.
    const operation = { current: null };
    const closing = saveModules({
      '../core/core-store': {
        isBusy: () => false,
        cancelOperation: () => operation.current?.abort(),
      },
      '../core/handles': { dropHandle: () => undefined, handleFor: () => undefined },
      '../annotations/annotations-store': { releaseEngineValues: (id) => pendingEngineValues.delete(id) },
      // Closing a document releases the needles it accumulated.
      '../marks/redaction-store': { redactedWordsForgotten: (id) => erasedWords.delete(id) },
      '../persistence/persistence-store': { draftWrites },
      '../dialogs/dialogs-store': { dialogsStore: { get: () => ({ dialogSpec: null }) } },
      '../../operations': { hasEngineEdits: () => false },
    });
    recordToasts(closing, notices);
    const bindings = {
      store,
      cancelRef: operation,
      draftWrites,
      forgetTabDraft,
      tRef: { current: (key) => key },
      discardDocument: closing('close-actions.ts').discardDocument,
    };
    return {
      run: bindDiscardTab(bindings),
      tab,
      bindings,
      pendingEngineValues,
      erasedWords,
      deleted,
      sourceKey,
      notices,
    };
  }
  for (const scenario of ['unreadable', 'enumerationFailed']) {
    await check(
      `discard does not garbage-collect source bytes when draft inventory is ${scenario}`,
      async () => {
        const h = discardHarness({ [scenario]: true });
        h.run(h.tab.id);
        await h.bindings.draftWrites.current;
        assert.equal(h.deleted.length, 0);
        assert.deepEqual(h.notices, ['vault.copyUnchecked']);
      },
    );
  }
  await check('discard retains a source referenced by another valid draft', async () => {
    const h = discardHarness({ shared: true });
    h.run(h.tab.id);
    await h.bindings.draftWrites.current;
    assert.equal(h.deleted.includes(h.sourceKey), false);
    assert.deepEqual(h.notices, []);
  });
  await check('discard deletes an unreferenced source and clears pending engine values', async () => {
    const h = discardHarness();
    h.run(h.tab.id);
    await h.bindings.draftWrites.current;
    assert.ok(h.deleted.includes(h.sourceKey));
    assert.equal(h.pendingEngineValues.has(h.tab.id), false);
  });
  await check('a failed PDF file write is aborted and leaves the tab dirty', async () => {
    const target = fakeFile();
    target.file.createWritable = async () => ({
      async write() {
        throw new Error('disk full');
      },
      async close() {},
      async abort() {
        target.calls.aborted += 1;
      },
    });
    const h = await saveHarness({ target });
    assert.equal(await h.run(), false);
    assert.equal(target.calls.aborted, 1);
    assert.equal(h.store.active.dirty, true);
    assert.equal(h.store.active.outputs.length, 0);
  });
  await check('edits made after preparation remain dirty after file commit', async () => {
    const target = fakeFile();
    const createWritable = target.file.createWritable;
    const h = await saveHarness({ target });
    target.file.createWritable = async () => {
      const stream = await createWritable();
      const close = stream.close;
      stream.close = async () => {
        h.store.setOverlays(h.tab.id, { annotations: ['newer'] }, 'ann.engineEdit');
        await close();
      };
      return stream;
    };
    assert.equal(await h.run(), true);
    assert.equal(h.store.active.dirty, true);
    assert.notEqual(h.store.active.outputs[0].fromState, h.store.active.working.stateId);
  });
  await check('a failed Save As write does not attach the destination as the document file', async () => {
    const target = fakeFile([]);
    target.file.createWritable = async () => ({
      async write() {
        throw new Error('disk full');
      },
      async close() {},
      async abort() {
        target.calls.aborted += 1;
      },
    });
    const h = await saveHarness({ picker: async () => target.file, saveAs: true });
    assert.equal(await h.run(), false);
    assert.equal(target.calls.aborted, 1);
    assert.equal(h.store.active.source.handle, undefined);
  });
  await check('a save reports what it verified and keeps the fact table with the output', async () => {
    const verification = {
      state: 'verified',
      checks: [{ fact: 'pageOrder', verdict: 'verified' }],
      declared: [],
    };
    const target = fakeFile();
    const h = await saveHarness({
      target,
      prepare: async (store) => ({
        tab: store.active,
        bytes: new Uint8Array([4, 5, 6]),
        outputProtection: { encrypted: false },
        outputHash: await model.sha256Hex(new Uint8Array([4, 5, 6])),
        execution: { steps: [], appliedSteps: [], plan: { incremental: false } },
        verification,
      }),
    });
    assert.equal(await h.run(), true);
    assert.deepEqual(h.store.active.outputs[0].verification, verification);
    const notice = String(h.notices.at(-1));
    assert.ok(notice.includes('save.done'), notice);
    assert.ok(notice.includes('verify.verified'), notice);
  });
  await check(
    'a second save compares the file with what the first save wrote, and still catches outside edits',
    async () => {
      const target = fakeFile();
      const h = await saveHarness({ target });
      assert.equal(await h.run(), true);
      assert.deepEqual([...target.bytes()], [4, 5, 6]);
      assert.equal(await h.run(), true, 'the file this save wrote is not an external change');
      target.replace([7]);
      assert.equal(await h.run(), false);
      assert.deepEqual([...target.bytes()], [7]);
    },
  );
  await check('without a file handle or picker, a save downloads the prepared bytes', async () => {
    const h = await saveHarness({ saveAs: true });
    assert.equal(await h.run(), true);
    assert.equal(h.downloads.length, 1);
    assert.equal(h.downloads[0].name, 'sample.pdf');
    assert.deepEqual([...h.downloads[0].bytes], [4, 5, 6]);
    assert.equal(h.store.active.outputs.length, 1);
  });
  await check('closing the active tab cancels its running save and forgets its redaction terms', async () => {
    const h = discardHarness();
    let aborted = false;
    h.bindings.cancelRef.current = {
      abort: () => {
        aborted = true;
      },
    };
    h.erasedWords.set(h.tab.id, ['secret']);
    h.run(h.tab.id);
    await h.bindings.draftWrites.current;
    assert.equal(aborted, true);
    assert.equal(h.erasedWords.has(h.tab.id), false);
  });
  await check('strict draft validation accepts journal entries generated by real operations and undo', () => {
    const store = new model.SessionStore();
    const tab = store.openDocument(documentInput());
    const produced = store.applyOperation({
      tabId: tab.id,
      bytes: new Uint8Array([4]),
      pageCount: 1,
      labelKey: 'ann.engineEdit',
      engine: 'mupdf',
      steps: ['rotate'],
      overlays: null,
    });
    store.setOverlays(tab.id, { annotations: ['a'] }, 'ann.engineEdit');
    store.undo(tab.id);
    const journal = store.active.journal.toJSON();
    const draft = model.draftFor({
      ...validDraft(),
      id: tab.id,
      journal: journal.entries,
      journalCursor: journal.cursor,
      stateId: store.active.working.stateId,
      workingId: produced.id,
      // A `workingId` must name a snapshot the draft actually carries, so the restore path
      // never has to guess which version the tab was left on.
      snapshots: [
        { id: produced.id, key: 'snapshot-real', labelKey: 'ann.engineEdit', pageCount: 1, inputBytes: 1 },
      ],
    });
    const parsed = model.parseDraft(JSON.parse(JSON.stringify(draft)));
    assert.ok(parsed);
    assert.equal(parsed.journal.length, 2);
    assert.equal(parsed.journalCursor, 1);
  });
  function previewResolver() {
    const file = path.join(ROOT, 'tools/preview-dist.mjs');
    const source = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
    const declaration = source.statements.find(
      (node) => ts.isFunctionDeclaration(node) && node.name.text === 'resolveFile',
    );
    assert.ok(declaration);
    return Function(
      'normalize',
      'join',
      'existsSync',
      'statSync',
      'distRoot',
      `${declaration.getText(source)}; return resolveFile;`,
    )(path.normalize, path.join, fs.existsSync, fs.statSync, ROOT);
  }
  await check('preview rejects malformed URL encoding without throwing', () => {
    const resolve = previewResolver();
    assert.equal(resolve('/%E0%A4%A'), null);
    assert.equal(resolve('/%'), null);
  });
  await check('preview still resolves an existing local file', () => {
    assert.equal(previewResolver()('/README.md'), path.join(ROOT, 'README.md'));
  });

  await tick();
  await check('tested asynchronous paths leave no unhandled rejections', () => {
    assert.deepEqual(unhandled, []);
  });
  process.removeListener('unhandledRejection', recordUnhandled);

  const failures = results.filter((result) => !result.ok);
  console.log(
    `\n${results.length - failures.length}/${results.length} checks passed (Node ${process.version}, TypeScript ${ts.version}).`,
  );
  if (process.env.AUDIT_RESULTS)
    fs.writeFileSync(
      process.env.AUDIT_RESULTS,
      JSON.stringify({ root: ROOT, node: process.version, typescript: ts.version, results }, null, 2),
    );
  process.exitCode = failures.length > 0 ? 1 : 0;
}
// Until every check has settled: Node ends without a word when nothing is left to wait for.
process.exitCode = 1;
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
