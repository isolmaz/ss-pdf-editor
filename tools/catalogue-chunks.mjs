import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * The chunk of each interface language in a build's `assets` directory, in the order the languages
 * are registered (`packages/shared/src/i18n/locales.ts`). The names are hashed, so they are read
 * from the bundler's own record: the source map whose `sources` holds the language's `i18n/<id>.ts`.
 * A language with no chunk is a failure, not an omission.
 */
export function catalogueChunks(assetsDir) {
  const registry = readFileSync(new URL('../packages/shared/src/i18n/locales.ts', import.meta.url), 'utf8');
  const ids = [...registry.matchAll(/\bid: '([a-z-]+)'/g)].map((match) => match[1]);
  const found = new Map();
  for (const name of readdirSync(assetsDir)) {
    if (!name.endsWith('.js.map')) continue;
    for (const source of JSON.parse(readFileSync(join(assetsDir, name), 'utf8')).sources ?? []) {
      const id = /packages\/shared\/src\/i18n\/([a-z-]+)\.ts$/.exec(source)?.[1];
      if (id !== undefined && ids.includes(id)) found.set(id, name.slice(0, -'.map'.length));
    }
  }
  const missing = ids.filter((id) => !found.has(id));
  if (ids.length === 0 || missing.length > 0)
    throw new Error(`no catalogue chunk for ${missing.join(', ') || 'any language'}`);
  return ids.map((id) => found.get(id));
}
