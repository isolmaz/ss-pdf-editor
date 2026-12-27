/**
 * `docs-sync.mjs` is the gate behind `pnpm check:docs`: what is tested here is that it gates links
 * to headings. Each case runs a copy of the script in a small repository of its own.
 */

import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';

const script = fileURLToPath(new URL('./docs-sync.mjs', import.meta.url));
const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

/** Runs the gate on a repository that holds these documents. */
function check(docs: Readonly<Record<string, string>>): { status: number | null; output: string } {
  const root = mkdtempSync(join(tmpdir(), 'docs-sync-'));
  roots.push(root);
  mkdirSync(join(root, 'tools/audit'), { recursive: true });
  mkdirSync(join(root, 'docs'));
  copyFileSync(script, join(root, 'tools/audit/docs-sync.mjs'));
  writeFileSync(join(root, 'package.json'), '{}');
  writeFileSync(join(root, 'pnpm-workspace.yaml'), 'packages: []\n');
  for (const [name, text] of Object.entries(docs)) writeFileSync(join(root, name), text);
  const result = spawnSync(process.execPath, [join(root, 'tools/audit/docs-sync.mjs')], { encoding: 'utf8' });
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

describe('docs-sync, links to headings', () => {
  it('passes links to headings of the same and of another document', () => {
    const result = check({
      'README.md':
        '[here](#set-up--run) [there](docs/guide.md#pdfa) [second](docs/guide.md#notes-1)\n\n## Set up & run\n',
      'docs/guide.md': '# Guide\n\n## PDF/A\n\n## Notes\n\n## Notes\n',
    });
    expect(result.output).toContain('3 anchors');
    expect(result.status).toBe(0);
  });

  it.each([
    ['the same document', '[a](#missing)\n\n## Present\n', '#missing'],
    ['another document', '[a](docs/guide.md#missing)\n', 'docs/guide.md#missing'],
    ['a line inside a code block', '[a](docs/guide.md#comment)\n', 'docs/guide.md#comment'],
  ])('fails a link to a heading that is not in %s', (_where, readme, target) => {
    const result = check({
      'README.md': readme,
      'docs/guide.md': '# Guide\n\n```sh\n# comment\n```\n',
    });
    expect(result.output).toContain(`README.md:1: link target ${target}: no heading makes that anchor`);
    expect(result.status).toBe(1);
  });
});
