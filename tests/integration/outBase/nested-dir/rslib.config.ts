import { defineConfig } from '@rslib/core';
import path from 'node:path';
import { generateBundleEsmConfig } from 'test-helper';

export default defineConfig({
  lib: [
    // default
    generateBundleEsmConfig({
      bundle: false,
      output: {
        distPath: './dist/esm0',
      },
    }),
    // configured with relative outBase
    generateBundleEsmConfig({
      bundle: false,
      outBase: './src',
      output: {
        distPath: './dist/esm1',
      },
    }),
    // configured with absolute outBase
    generateBundleEsmConfig({
      bundle: false,
      outBase: path.resolve(__dirname, 'src'),
      output: {
        distPath: './dist/esm2',
      },
    }),
    // configured with absolute outBase ending with a separator
    generateBundleEsmConfig({
      bundle: false,
      outBase: path.resolve(__dirname, 'src') + path.sep,
      output: {
        distPath: './dist/esm3',
      },
    }),
  ],
});
