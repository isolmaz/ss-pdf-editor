/**
 * How the editor's own files are split between the offline copy that is made by itself and the
 * capability that waits for a request. A file on the wrong side is a tool that fails offline.
 */

import { describe, expect, it } from 'vitest';
import { splitChunks } from '../offline-chunks.mjs';

const ROOT = 'apps/web';
const OFFICE = 'packages/ui/office.ts';

/** The start page loads the viewer and, on request, the office dialog; both use `shared`. */
const graph = {
  'index.html': {
    file: 'index.js',
    isEntry: true,
    css: ['index.css'],
    dynamicImports: ['src/viewer.ts', '../../packages/ui/office.ts'],
  },
  'src/viewer.ts': { file: 'viewer.js', isDynamicEntry: true, imports: ['_shared.js', 'index.html'] },
  '../../packages/ui/office.ts': {
    file: 'office.js',
    isDynamicEntry: true,
    css: ['office.css'],
    imports: ['_shared.js', '_sheets.js', 'index.html'],
    dynamicImports: ['node_modules/words.js'],
  },
  'node_modules/words.js': { file: 'words.js', isDynamicEntry: true },
  '_shared.js': { file: 'shared.js' },
  '_sheets.js': { file: 'sheets.js', assets: ['sheet.svg'] },
};
const files = [
  'index.js',
  'index.css',
  'office.css',
  'office.js',
  'shared.js',
  'sheet.svg',
  'sheets.js',
  'viewer.css',
  'viewer.js',
  'words.js',
];

describe('splitChunks', () => {
  it('holds back what only the named module reaches, and nothing the editor reaches without it', () => {
    const split = splitChunks({ graph, root: ROOT, files, onRequest: { convert: [OFFICE] } });
    expect(split.convert).toEqual(['office.css', 'office.js', 'sheet.svg', 'sheets.js', 'words.js']);
    // `viewer.css` has no edge in the graph: a file nobody explains is kept, not lost.
    expect(split.app).toEqual(['index.js', 'index.css', 'shared.js', 'viewer.css', 'viewer.js']);
  });

  it.each([
    ['is not in the build', 'packages/ui/moved.ts'],
    ['is loaded with the start page', 'apps/web/index.html'],
  ])('refuses a module that %s', (_, module) => {
    expect(() => splitChunks({ graph, root: ROOT, files, onRequest: { convert: [module] } })).toThrow(module);
  });
});
