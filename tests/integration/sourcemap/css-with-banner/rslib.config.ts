import { defineConfig } from '@rslib/core';
import { generateBundleEsmConfig } from 'test-helper';

export default defineConfig({
  lib: [
    generateBundleEsmConfig({
      bundle: false,
      banner: { css: '/*! css banner\n * second line */' },
      footer: { css: '/*! css footer */' },
    }),
  ],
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
