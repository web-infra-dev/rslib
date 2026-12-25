import { defineConfig } from '@rslib/core';

export default defineConfig({
  lib: [
    {
      id: 'esm',
      format: 'esm',
      bundle: false,
      dts: true,
      output: { distPath: './dist/esm' },
    },
    {
      id: 'cjs',
      format: 'cjs',
      bundle: false,
      dts: true,
      output: { distPath: './dist/cjs' },
    },
  ],
});
