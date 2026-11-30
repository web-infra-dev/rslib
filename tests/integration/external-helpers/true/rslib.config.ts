import { defineConfig } from '@rslib/core';
import { generateBundleEsmConfig } from 'test-helper';

export default defineConfig({
  lib: [
    generateBundleEsmConfig({
      syntax: 'es5',
      externalHelpers: true,
      output: {
        distPath: './dist/1',
      },
    }),
    generateBundleEsmConfig({
      syntax: 'es5',
      externalHelpers: true,
      output: {
        autoExternal: false,
        distPath: './dist/2',
      },
    }),
  ],
  source: {
    entry: {
      index: '../__fixtures__/src/index.ts',
    },
  },
});
