import { defineConfig } from '@rslib/core';

export default defineConfig({
  source: { entry: { index: './src/index.ts' } },
  lib: [
    {
      id: 'api',
      format: 'esm',
      bundle: false,
      dts: { distPath: './dist/api' },
      output: { distPath: './dist/api' },
    },
    {
      id: 'bundle',
      format: 'esm',
      bundle: false,
      dts: { distPath: './dist/bundle', bundle: true },
      output: { distPath: './dist/bundle' },
    },
    {
      id: 'executable',
      format: 'esm',
      bundle: false,
      dts: { distPath: './dist/executable', build: true },
      output: { distPath: './dist/executable' },
    },
  ],
  banner: { dts: '// mapper banner' },
  footer: { dts: '// mapper footer' },
});
