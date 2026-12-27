import { posix } from 'node:path';

/**
 * Splits the editor's own files between the capability `app` and the ones that wait for a request.
 *
 * `graph` is the manifest Vite writes for the build (`build.manifest`), its keys relative to
 * `root`; `files` are the paths of every file of the build, as the graph names them; `onRequest`
 * gives each capability the modules it begins with, relative to the repository. A capability gets
 * what is reached through its modules and not from the start page around them. Everything else is
 * `app`, so a file the graph does not explain (a style sheet has no edge of its own there) is part
 * of the offline copy instead of missing from it.
 *
 * @param {{
 *   graph: Record<string, { file: string, css?: string[], assets?: string[], imports?: string[], dynamicImports?: string[], isEntry?: boolean, isDynamicEntry?: boolean }>,
 *   root: string,
 *   files: readonly string[],
 *   onRequest: Record<string, readonly string[]>,
 * }} input
 * @returns {Record<string, string[]>}
 */
export function splitChunks({ graph, root, files, onRequest }) {
  const keys = new Map(Object.keys(graph).map((key) => [posix.join(root, key), key]));
  const boundary = new Set();
  const starts = Object.entries(onRequest).map(([name, modules]) => [
    name,
    modules.map((module) => {
      const key = keys.get(module);
      if (key === undefined || graph[key].isDynamicEntry !== true)
        throw new Error(`offline capability "${name}": the build loads no chunk for ${module} on its own`);
      boundary.add(key);
      return key;
    }),
  ]);

  const reach = (from, stops) => {
    const seen = new Set();
    const found = new Set();
    const waiting = [...from];
    for (let key = waiting.pop(); key !== undefined; key = waiting.pop()) {
      if (seen.has(key) || stops.has(key)) continue;
      seen.add(key);
      const { file, css = [], assets = [], imports = [], dynamicImports = [] } = graph[key];
      for (const path of [file, ...css, ...assets]) found.add(path);
      waiting.push(...imports, ...dynamicImports);
    }
    return found;
  };

  const entries = Object.keys(graph).filter((key) => graph[key].isEntry === true);
  const always = reach(entries, boundary);
  const split = Object.fromEntries(
    starts.map(([name, modules]) => {
      const behind = reach(modules, new Set());
      return [name, files.filter((file) => behind.has(file) && !always.has(file))];
    }),
  );
  const requested = new Set(Object.values(split).flat());
  return { app: files.filter((file) => !requested.has(file)), ...split };
}
