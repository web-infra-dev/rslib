import { defineConfig } from '@rslib/core';

export default defineConfig({
  lib: [
    {
      format: 'esm',
      dts: {
        build: true,
        tsgo: true,
      },
    },
  ],
});
