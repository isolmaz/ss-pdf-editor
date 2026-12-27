# Contributing

Issues and pull requests are welcome. For anything larger than a small fix, open an issue first.
Report security problems as [SECURITY.md](SECURITY.md) describes, not in a public issue. Everyone
taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

Set up the project as in the [README](README.md#setup). Read
[docs/architecture.md](docs/architecture.md) before changing how documents are written, saved or
stored.

## Checks

While you work, run what your change touches:

```sh
pnpm exec vitest run <file>        # one unit test file
pnpm unit:changed                  # unit tests that import a file changed since origin/main
pnpm e2e e2e/<name>.spec.ts        # one browser spec; needs a current dist/
pnpm e2e:changed                   # browser specs changed since origin/main
```

`unit:changed` follows imports only. After changing a config, a `package.json` or a file that tests
read from disk, run `pnpm unit`.

Before you push:

```sh
pnpm ci:verify                     # every check of the verify job; leaves a current dist/
pnpm e2e
pnpm ci:behavior                   # editing, text and signing round trips
```

- `pnpm e2e` and `pnpm ci:behavior` need `openssl` for the signing tests.
- `E2E_WORKERS` and `VITEST_MAX_WORKERS` cap the parallel workers. `E2E_PORT` moves the test server off
  port 4178 when two checkouts run at once.
- `pnpm coverage --min=100` measures unit and browser tests together, as CI does. It runs both suites,
  so it takes long. `--skip-e2e` measures the unit tests alone.
- `pnpm check:docs` fails when the docs name a path, a `pnpm` script or a heading that does not exist.

## Continuous integration

`.github/workflows/ci.yml` runs on every pull request, on every push to `main` and by hand:

- `verify` runs the checks and builds `dist/`. Later jobs use that build, so what is tested is what is
  published.
- `e2e`, `e2e-service-worker` and `behavior` test the build in Chromium.
- `coverage` requires 100 % of lines, statements, branches and functions.
- **`deploy` runs on a push to `main`, after every other job has passed, and publishes the build to
  <https://pdf.isolmaz.com>.** It then runs `tools/deploy/smoke.mjs` against the live site and rolls
  back if that fails. Merging a pull request therefore deploys it.

The deploy job is the only automatic deploy. Keep automatic builds for the `pdf-editor` Worker switched
off in the Cloudflare dashboard, or each push is published a second time, untested.

`tools/audit/workflows.test.ts` pins the shape of the workflows.

Two more workflows run only while they are enabled in the repository's Actions settings:

- `nightly.yml` runs every night. It repeats the browser suite without retries to find flaky tests, and measures coverage.
- `revert-proof.yml` runs by hand or on the `revert-proof` label. For each fix commit listed in
  `tools/review/revert-proof.json` it shows that the fix's test fails without the fix. The list is empty
  unless a pull request wants the proof.

## Pull requests

- One pull request per change, one fix per commit, each with its test.
- `main` is protected. The CI checks must pass on an up-to-date branch, and review conversations must be
  resolved. Pull requests are merged with a merge commit, not squashed.
- Update the affected documentation in the same commit.

## Tests

- A bug fix comes with a test that fails without it. Test what the user or the caller sees.
- Browser specs import `test` and `expect` from `e2e/test.ts`. Its fixture fails a test on any console
  error or uncaught exception. A test that provokes one names it with
  `test.use({ allowedErrors: [/…/] })`.
- Tests that install, update or reload through the service worker carry the `@service-worker` tag and run
  after the others. Tests that wait for closed windows carry `@two-window` and run last: a busy machine
  keeps the locks of a closed window for up to a minute. Use `--no-deps` to run one alone.
- Guards against a failing engine or a hostile file are tested by injecting the fault:
  `*.faults.test.ts` beside the operation, `e2e/engine-faults.ts` in the browser.
- Delete code that nothing can reach. Coverage-ignore comments are not used.
- Use generated documents only. Never commit personal ones.
- Do not install or run LibreOffice for this repository (see [AGENTS.md](AGENTS.md)).

## Interface text

Every string is a key in both languages under `packages/shared/src/i18n/`.
`packages/shared/src/i18n/copy.test.ts` checks these rules:

- A tool has one name everywhere it appears.
- Labels are in sentence case. In Turkish the suffix after `PDF` follows its sound: `PDF’ye`, `PDF’yi`,
  `PDF’de`, `PDF’den`, `PDF’nin`.
- An ellipsis ends only a command that asks for more input, never a title, heading or field label.
- A dialog's opening line or hint has at most 160 characters, any other message at most 200.
- Text about a feature does not name libraries or storage internals.

To add a language, add a dictionary under `packages/shared/src/i18n/` and an entry to `LOCALES` in
`packages/shared/src/i18n/locales.ts`. Missing keys fall back to the language named in `fallback`. Sizes,
shares and angles are placeholders (`{name:bytes}`, `{name:percent}`, `{name:degrees}`) that follow the
language's own notation.

For right-to-left languages, use logical classes (`ms-`, `pe-`, `start-`, `text-end`). Physical `left` and
`right` are only for positions that come from the page or the pointer.

## Dependencies and binaries

- A new dependency needs a free licence; `pnpm check:licenses` checks it. If it ships with the editor, add
  its text to `tools/licence-texts.mjs`.
- Engines and fonts are never committed. `pnpm fetch:engines` copies them out of the installed packages, and
  `tools/asset-pins.json` pins their hashes.
- `pnpm install` sets up the git hooks. They refuse engine builds, fonts, keys and env files; the commit hook
  also runs Biome on staged files, and the push hook refuses files over 5 MiB.
- A new OCR font is an `@expo-google-fonts/<family>` package at an exact version, a row in
  `tools/fetch-engines.mjs`, its licence texts, and an entry in
  `packages/pdf-core/src/ops/ocr-font-catalog.ts`. It must cover `ğĞıİşŞçÇöÖüÜ`.
- MuPDF carries one patch, `patches/mupdf@1.28.1.patch`: characters above U+FFFF are otherwise cut to 16 bits.
  When you update MuPDF, check whether the defect is still there. If it is, redo the patch with `pnpm patch`
  and `pnpm patch-commit`. Then run `pnpm fetch:engines --update`.

## Licence

By contributing you agree that your contribution is licensed under AGPL-3.0-or-later, the licence of this
repository (see [LICENSE](LICENSE)).
