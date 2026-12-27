# OCR engine evaluation

Tesseract (`tesseract.js` 6.0.1, `tesseract.js-core` 6.1.2) is the only OCR engine. On the Turkish test
pages no other tested engine is more accurate, and each of them is larger to download.

## Results

Character error rate (CER) on 24 generated Turkish pages, in Chromium with WebAssembly and 4 threads.

| Configuration | CER | Download, gzip |
|---|---|---|
| **Tesseract `tur+eng`, best models** | 0.03 % | 7.7 MB |
| Tesseract `tur+eng`, fast models | 0.03 % | 21.6 MB |
| Tesseract `tur`, best models | 0.04 % | 4.7 MB |
| PP-OCRv5 mobile, Latin | 0.18 % | 15.6 MB |
| PP-OCRv6 tiny detection, small recognition | 0.72 % | 23.8 MB |
| PP-OCRv6 small | 0.74 % | 29.7 MB |
| PP-OCRv6 tiny | 2.80 % | 9.4 MB |
| OnnxTR DBNet and PARSeq multilingual | 14.55 % | 74.2 MB |

The dictionary of PP-OCRv5 server has no `İ` or `Ğ`, and that of OnnxTR PARSeq has no `ğ ı İ ş Ğ Ş`, so neither
can write Turkish. PP-OCRv6 has every letter but is weakest on text in capitals (6.46 % CER for the small
model, against 0.00 % for Tesseract).

## Decisions

- **Quality.** The Word export and the *High quality* setting use the best models. *Fast* uses the fast models,
  which exist only for Turkish and English.
- **Uncertain words.** The Word export marks words below 0.90 confidence. The value is a trade-off: a higher one
  flags many correct words, a lower one misses wrong ones. `score.mjs` prints the share of flagged words, precision
  and recall for each threshold.
- **No layout model.** The tested ones add 11 to 118 MB. The export finds pictures from the page's own pixels
  once the recognised words are erased.

## Limits of the test

The pages are clean, computer-drawn text, some with added noise, blur or a dark background. Photographs, curled
paper and handwriting are not covered. Before adding an engine for those, test it on such pages.

To repeat the measurement or change the engine or the threshold, use
[`tools/measure/ocr/`](../tools/measure/ocr/README.md) and update this page in the same commit.
