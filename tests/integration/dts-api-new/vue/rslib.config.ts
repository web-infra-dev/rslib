import { pluginVue } from '@rsbuild/plugin-vue';
import { defineConfig } from '@rslib/core';
import { generateBundleEsmConfig } from 'test-helper';

export default defineConfig({
  plugins: [pluginVue()],
  output: { target: 'web' },
  lib: [
    generateBundleEsmConfig({
      bundle: false,
      dts: true,
      output: { distPath: './dist/bundleless' },
    }),
    generateBundleEsmConfig({
      dts: { bundle: true },
      output: { distPath: './dist/bundle' },
    }),
  ],
  banner: { dts: '// vue banner' },
  footer: { dts: '// vue footer' },
});
