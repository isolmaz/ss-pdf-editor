/**
 * `check-build-budgets.mjs` gates what a first visit downloads before anything renders: the entry,
 * its modulepreloads and the catalogue of the visitor's language. Each case measures a small built
 * site written to a temporary directory.
 */

import { randomBytes } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, describe, expect, it } from 'vitest';
import { measureFirstPaint, verdictFor } from '../check-build-budgets.mjs';

const directory = mkdtempSync(join(tmpdir(), 'build-budgets-'));
let sites = 0;

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

/** A script of about `size` bytes that gzip cannot shrink much. */
const script = (size: number): string => `export default '${randomBytes(size / 2).toString('hex')}';\n`;

/** Write a built site: its entry, one modulepreload and a chunk for each catalogue. */
function site(catalogues: Readonly<Record<string, string>>) {
  sites += 1;
  const dist = join(directory, `site-${sites}`);
  const assets = join(dist, 'assets');
  mkdirSync(assets, { recursive: true });
  const files: Record<string, string> = { 'index-a1.js': script(4000), 'shared-b2.js': script(1000) };
  for (const [id, code] of Object.entries(catalogues)) {
    files[`${id}-c3.js`] = code;
    files[`${id}-c3.js.map`] = JSON.stringify({ sources: [`../../../../packages/shared/src/i18n/${id}.ts`] });
  }
  for (const [name, content] of Object.entries(files)) writeFileSync(join(assets, name), content);
  const index = join(dist, 'index.html');
  writeFileSync(
    index,
    '<script type="module" crossorigin src="/editor/assets/index-a1.js"></script>' +
      '<link rel="modulepreload" crossorigin href="/editor/assets/shared-b2.js">',
  );
  return { index, gzip: (name: string) => gzipSync(files[name] ?? '').length };
}

describe('check-build-budgets', () => {
  it('counts the largest language catalogue with the entry and its modulepreloads', () => {
    const { index, gzip } = site({ tr: script(3000), en: script(2000) });
    const { scripts, total } = measureFirstPaint(index);
    expect(scripts.map(({ role, url }) => [role, url])).toEqual([
      ['entry', '/editor/assets/index-a1.js'],
      ['modulepreload', '/editor/assets/shared-b2.js'],
      ['catalogue', '/editor/assets/tr-c3.js'],
    ]);
    expect(total).toBe(gzip('index-a1.js') + gzip('shared-b2.js') + gzip('tr-c3.js'));
  });

  it('refuses a build that lacks the catalogue of a registered language', () => {
    const { index } = site({ tr: script(3000) });
    expect(() => measureFirstPaint(index)).toThrow('no catalogue chunk for en');
  });

  it('passes a total at the budget and fails one byte over it', () => {
    expect(verdictFor(1000, 1000)).toEqual({ ok: true, over: 0 });
    expect(verdictFor(1001, 1000)).toEqual({ ok: false, over: 1 });
  });
});
