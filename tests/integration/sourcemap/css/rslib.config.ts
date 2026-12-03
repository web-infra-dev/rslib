import { defineConfig } from '@rslib/core';
import { generateBundleEsmConfig } from 'test-helper';

export default defineConfig({
  lib: [
    generateBundleEsmConfig({
      bundle: false,
      banner: { css: '/*! css banner */' },
      footer: { css: '/*! css footer */' },
    }),
  ],
  performance: { buildCache: false },
  source: {
    entry: {
      index: ['./src/index.css'],
    },
  },
  output: {
    target: 'web',
    sourceMap: {
      css: true,
    },
  },
});
