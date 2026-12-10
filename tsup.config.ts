import { defineConfig } from 'tsup';

export default defineConfig({
  // `index` is the programmatic API, `cli` is the `mockhttpkit` binary.
  entry: ['src/index.ts', 'src/cli.ts'],
  format: ['cjs', 'esm'],
  dts: { entry: 'src/index.ts' },
  // Provides `import.meta.url` in the CJS build and `__dirname` in the ESM build.
  shims: true,
  clean: true,
  // No sourcemaps in the published package: they would embed the TypeScript sources.
  sourcemap: false,
  target: 'node18',
  splitting: false,
});
