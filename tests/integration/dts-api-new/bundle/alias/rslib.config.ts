import { defineConfig } from '@rslib/core';
import { generateBundleEsmConfig } from 'test-helper';

export default defineConfig({
  lib: [
    generateBundleEsmConfig({ dts: { bundle: true, tsgo: true } }),
    generateBundleEsmConfig({
      dts: { bundle: true, tsgo: true, abortOnError: false },
      source: { tsconfigPath: './tsconfig.invalid.json' },
      output: { distPath: './dist/invalid' },
    }),
  ],
});
