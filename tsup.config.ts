import { defineConfig } from 'tsup';

export default defineConfig([
  {
    // Library: CommonJS (dist/index.js) + ESM (dist/index.mjs), with matching
    // declaration files (index.d.ts for require, index.d.mts for import).
    // dist/ is emptied by the build script: both configs build in parallel.
    entry: { index: 'src/index.ts' },
    format: ['cjs', 'esm'],
    dts: true,
    target: 'node14',
    platform: 'node',
    sourcemap: true,
    clean: false,
    treeshake: true,
  },
  {
    // CLI: one self-contained CommonJS file; the shebang from the source is kept.
    entry: { 'cli/index': 'src/cli/index.ts' },
    format: ['cjs'],
    target: 'node14',
    platform: 'node',
    sourcemap: true,
    clean: false,
  },
]);
