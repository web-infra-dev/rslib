import { defineConfig } from '@rslib/core';
import { generateBundleCjsConfig } from 'test-helper';

export default defineConfig({
  lib: [
    generateBundleCjsConfig({
      bundle: false,
      output: {
        distPath: './dist/cjs',
      },
    }),
    generateBundleCjsConfig({
      bundle: false,
      output: {
        distPath: './dist/js',
        filename: {
          js: '[name].js',
        },
      },
    }),
    generateBundleCjsConfig({
      bundle: false,
      redirect: {
        js: {
          path: false,
        },
      },
      output: {
        distPath: './dist/preserve-path',
      },
    }),
    generateBundleCjsConfig({
      bundle: false,
      redirect: {
        js: {
          extension: false,
        },
      },
      output: {
        distPath: './dist/preserve-extension',
        filename: {
          js: '[name].js',
        },
      },
    }),
    generateBundleCjsConfig({
      bundle: false,
      output: { target: 'node', distPath: './dist/css-locals' },
      tools: {
        cssLoader: (options) => ({ ...options, esModule: false }),
      },
    }),
    generateBundleCjsConfig({
      bundle: false,
      output: { target: 'web', distPath: './dist/css-extract' },
      tools: { cssLoader: { esModule: false } },
    }),
  ],
});
