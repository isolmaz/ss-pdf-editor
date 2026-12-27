# OCR benchmark

Compares Tesseract, PaddleOCR, OnnxTR and layout models in Chromium. Conclusions: `docs/ocr-evaluation.md`.
Dependencies, models and results live in a temporary folder (`%TEMP%/ocrbench`, or `OCRBENCH_DIR`); nothing
here touches `package.json`.

```sh
node tools/measure/ocr/setup.mjs            # installs the packages, downloads and verifies the models
node tools/measure/ocr/build-testset.mjs    # draws the 24 test pages and their ground truth
node tools/measure/ocr/run.mjs --list       # lists the configurations
node tools/measure/ocr/run.mjs tess-tur+eng-best ppocrv5-mobile-latin
node tools/measure/ocr/run.mjs ppocrv6-medium --images s01,s02
node tools/measure/ocr/score.mjs            # writes results/summary.md: error rates, timings, thresholds
node tools/measure/ocr/diff-words.mjs ppocrv5-mobile-latin s01   # the words one engine got wrong
```

- `build-testset.mjs` needs Noto Sans, which `pnpm fetch:engines` provides, and eight more faces as `.ttf`
  files in `OCRBENCH_FONTS` or the `fonts` folder of the workspace. It names a missing one.
- The first page of a run is read three times: once cold, with the model load, and twice warm.
- The layout configurations (`layout-*`) write annotated pictures of the pages instead of text.
- `models.json` pins each model's address, size, SHA-256 and licence.
