import { defineConfig } from 'tsup';

const shared = {
  // Keep the syntax level of the 1.x builds.
  target: 'node14',
  platform: 'node',
  // Class names stay as written (e.g. PortTerminatorError.name).
  keepNames: true,
  sourcemap: true,
  // dist/ is emptied by the build script: the configs build in parallel.
  clean: false,
} as const;

export default defineConfig([
  {
    ...shared,
    // Library: ESM (dist/index.js) + CommonJS (dist/index.cjs), with matching
    // declaration files (index.d.ts for import, index.d.cts for require).
    entry: { index: 'src/index.ts' },
    format: ['esm', 'cjs'],
    dts: true,
    treeshake: true,
  },
  {
    ...shared,
    // CLI: one self-contained ESM file at the 1.x bin path; the shebang is kept.
    entry: { 'cli/index': 'src/cli/bin.ts' },
    format: ['esm'],
  },
]);
