/**
 * `licence-texts.mjs` holds the notices the distribution ships and is what both licence gates ask:
 * a notice that is listed and absent, and code that is bundled and not listed, must each be named.
 */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { bundledPackages, LICENCE_SOURCES, licenceTexts, unlistedPackages } from '../licence-texts.mjs';

const directory = mkdtempSync(join(tmpdir(), 'licence-texts-'));

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

describe('licence texts', () => {
  it('finds the text of every listed component in the installed packages', () => {
    const { texts, missing } = licenceTexts();
    expect(missing).toEqual([]);
    expect(texts).toHaveLength(LICENCE_SOURCES.length);
    for (const { source } of texts) expect(existsSync(source), source).toBe(true);
    // Two components never share a file name: the second would overwrite the first.
    expect(new Set(texts.map(({ target }) => target)).size).toBe(texts.length);
  });

  it('covers the code other packages carry inside them, and the language models', () => {
    const { texts } = licenceTexts();
    const textOf = (component: string) =>
      readFileSync(texts.find((entry) => entry.component === component)?.source ?? '', 'utf8');
    expect(textOf('@base-ui/react')).toContain('MIT');
    expect(textOf('@floating-ui/dom')).toContain('MIT');
    expect(textOf('tesseract.js (worker)')).toContain('ieee754. BSD-3-Clause');
    expect(textOf('Tesseract language models')).toContain('Apache License');
  });

  it('covers every licence text beside the pdf.js files the distribution copies', () => {
    const listed = licenceTexts().texts.map(({ source }) => source);
    const home = dirname(listed.find((source) => /pdfjs-dist.LICENSE$/.test(source)) ?? '');
    const shipped = ['cmaps', 'standard_fonts', 'wasm'].flatMap((folder) =>
      readdirSync(join(home, folder))
        .filter((name) => name.startsWith('LICENSE'))
        .map((name) => join(home, folder, name)),
    );
    expect(shipped).toContain(join(home, 'standard_fonts', 'LICENSE_FOXIT'));
    expect(shipped).toContain(join(home, 'standard_fonts', 'LICENSE_LIBERATION'));
    expect(shipped.filter((source) => !listed.includes(source))).toEqual([]);
  });

  it('names a listed component whose package or text is not there', () => {
    const { texts, missing } = licenceTexts([
      { component: 'not-a-package-of-ours', file: 'LICENSE' },
      { component: 'react', file: 'NOTICE.absent' },
      { component: 'react', file: 'LICENSE' },
    ]);
    expect(texts).toHaveLength(1);
    expect(missing).toEqual([
      'not-a-package-of-ours: package not installed',
      'react: NOTICE.absent not found in the package',
    ]);
  });
});

describe('bundled packages', () => {
  it('reads them from the source maps, those built into another package included', () => {
    mkdirSync(join(directory, 'assets'));
    writeFileSync(
      join(directory, 'assets/index.js.map'),
      JSON.stringify({
        sources: [
          '../../src/main.tsx',
          '../../../node_modules/.pnpm/@scope+kit@1.0.0/node_modules/@scope/kit/dist/chunk.js',
        ],
        sourcesContent: [
          'export {};',
          '//#region ../../node_modules/.pnpm/@inner+part@2.0.0/node_modules/@inner/part/index.mjs\nconst a = 1;\n//#endregion',
        ],
      }),
    );
    const { names, maps } = bundledPackages(directory);
    expect(maps).toBe(1);
    expect([...names].sort()).toEqual(['@inner/part', '@scope/kit']);
    expect(unlistedPackages(names)).toEqual(['@inner/part', '@scope/kit']);
    expect(unlistedPackages(new Set(['react', '@base-ui/react']))).toEqual([]);
  });
});
