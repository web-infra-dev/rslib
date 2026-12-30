import { defineConfig, type Rsbuild } from '@rslib/core';
import { generateBundleIifeConfig } from 'test-helper';

const widgetSource = {
  entry: {
    widget: './src/widget.js',
  },
};

export default defineConfig({
  lib: [
    generateBundleIifeConfig({
      output: {
        distPath: './dist/iife/external',
        externals: ['globalHelper'],
        filename: {
          js: '[name].mjs',
        },
      },
    }),
    generateBundleIifeConfig({
      source: widgetSource,
      output: {
        target: 'node',
        minify: false,
        distPath: './dist/iife/node',
      },
    }),
    generateBundleIifeConfig({
      source: widgetSource,
      output: {
        target: 'web',
        minify: true,
        distPath: './dist/iife/web',
      },
    }),
    generateBundleIifeConfig({
      source: widgetSource,
      output: {
        target: 'node',
        minify: true,
        distPath: './dist/iife/var',
      },
      tools: {
        rspack: {
          output: {
            library: {
              type: 'var',
              name: 'Widget',
            },
          },
        },
      },
    }),
    generateBundleIifeConfig({
      source: widgetSource,
      output: {
        target: 'web',
        minify: true,
        distPath: './dist/iife/window',
      },
      tools: {
        rspack: {
          output: {
            library: {
              type: 'window',
              name: 'Widget',
            },
          },
        },
      },
    }),
    generateBundleIifeConfig({
      source: widgetSource,
      output: {
        target: 'node',
        distPath: './dist/iife/commonjs2',
      },
      plugins: [
        {
          name: 'test:commonjs2-export',
          setup(api) {
            // Set the export before Rslib removes Rsbuild's Node preset.
            api.modifyBundlerChain({
              order: 'pre',
              handler(chain: Rsbuild.RspackChain) {
                chain.output.set('library', {
                  type: 'commonjs2',
                  export: 'mount',
                });
              },
            });
          },
        },
      ],
    }),
  ],
});
