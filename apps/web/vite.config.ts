/// <reference types="node" />
import { fileURLToPath } from 'node:url';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { hosting } from '../../tools/vite/hosting.mjs';
import { phosphorWeights } from '../../tools/vite/phosphor-weights.mjs';
import { reactCompiler } from './react-compiler.ts';

const repoRoot = fileURLToPath(new URL('../../', import.meta.url));

// `pnpm coverage` builds with `COVERAGE_BUILD=1` (see `build.minify`).
const coverageBuild = process.env.COVERAGE_BUILD === '1';

// The editor is served at /editor/; the landing owns /.
export default defineConfig({
  base: '/editor/',
  plugins: [
    phosphorWeights(),
    react(),
    ...reactCompiler(),
    tailwindcss(),
    ...hosting({ repoRoot, relaxDevCsp: true }),
  ],
  publicDir: false,
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    target: 'es2022',
    cssTarget: ['chrome123', 'firefox120', 'safari17.5'],
    sourcemap: true,
    // Which chunk loads which: `tools/assemble-dist.mjs` finds the offline capabilities of the
    // editor's own files in it.
    manifest: true,
    // `pnpm coverage` builds unminified, so the e2e run's coverage maps onto the same
    // statements and branches the unit suite counts (`tools/coverage/report.mjs`).
    minify: !coverageBuild,
  },
  // The Ghostscript worker imports its engine at runtime, which a classic (IIFE) worker
  // bundle cannot do everywhere; module workers can.
  worker: { format: 'es' },
  server: { port: 5173, strictPort: true },
  preview: { port: 4173, strictPort: true },
});
