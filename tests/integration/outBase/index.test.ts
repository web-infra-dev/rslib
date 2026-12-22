import { createRslib, type Rspack } from '@rslib/core';
import { describe, expect, onTestFinished, test } from '@rstest/core';
import { join, normalize } from 'node:path';
import { buildAndGetResults, queryContent } from 'test-helper';

describe('outBase', async () => {
  test('base', async () => {
    const fixturePath = join(__dirname, 'nested-dir');
    const { files, contents } = await buildAndGetResults({
      fixturePath,
    });

    expect(files.esm0!.sort()).toMatchInlineSnapshot(`
      [
        "<ROOT>/tests/integration/outBase/nested-dir/dist/esm0/bar/index.js",
        "<ROOT>/tests/integration/outBase/nested-dir/dist/esm0/foo/index.js",
        "<ROOT>/tests/integration/outBase/nested-dir/dist/esm0/index.js",
      ]
    `);

    expect(files.esm1!.sort()).toMatchInlineSnapshot(`
      [
        "<ROOT>/tests/integration/outBase/nested-dir/dist/esm1/utils/bar/index.js",
        "<ROOT>/tests/integration/outBase/nested-dir/dist/esm1/utils/foo/index.js",
        "<ROOT>/tests/integration/outBase/nested-dir/dist/esm1/utils/index.js",
      ]
    `);

    expect(files.esm2!.sort()).toMatchInlineSnapshot(`
      [
        "<ROOT>/tests/integration/outBase/nested-dir/dist/esm2/utils/bar/index.js",
        "<ROOT>/tests/integration/outBase/nested-dir/dist/esm2/utils/foo/index.js",
        "<ROOT>/tests/integration/outBase/nested-dir/dist/esm2/utils/index.js",
      ]
    `);

    // A trailing separator on an absolute outBase must not prevent redirects.
    for (const output of [contents.esm2!, contents.esm3!]) {
      const { content } = queryContent(output, /utils\/index\.js$/);
      expect(content).toContain('export { bar } from "./bar/index.js";');
      expect(content).toContain('export { foo } from "./foo/index.js";');
    }
  });

  test('with custom entry', async () => {
    const fixturePath = join(__dirname, 'custom-entry');
    const { files } = await buildAndGetResults({
      fixturePath,
    });

    expect(files.esm0!.sort()).toMatchInlineSnapshot(`
      [
        "<ROOT>/tests/integration/outBase/custom-entry/dist/esm0/index.js",
      ]
    `);

    expect(files.esm1!.sort()).toMatchInlineSnapshot(`
      [
        "<ROOT>/tests/integration/outBase/custom-entry/dist/esm1/foo/index.js",
      ]
    `);

    expect(files.esm2!.sort()).toMatchInlineSnapshot(`
      [
        "<ROOT>/tests/integration/outBase/custom-entry/dist/esm2/foo/index.js",
      ]
    `);
  });

  test.each([
    { root: 'dist', outBase: 'src/utils', watchSrc: false },
    { root: 'dist', watchSrc: true },
    { root: 'src/build', watchSrc: false },
    { root: '.', js: 'dist', watchSrc: true },
    { root: '.', js: 'src/build', watchSrc: false },
    {
      root: 'dist',
      filename: () => '../src/build/[name].js',
      watchSrc: false,
    },
  ])(
    'watch src=$watchSrc with outBase=$outBase, root=$root, js=$js',
    async ({ outBase, root, js, filename, watchSrc }) => {
      const cwd = join(__dirname, 'nested-dir');
      let watched: string[] = [];
      const capture = (compiler: Rspack.Compiler) => {
        // Inspect watch dependencies without writing into the fixture.
        compiler.hooks.shouldEmit.tap('test:watch', (compilation) => {
          watched = [
            ...compilation.contextDependencies,
            ...compilation.missingDependencies,
          ].map(normalize);
          return false;
        });
      };
      const rslib = await createRslib({
        cwd,
        config: {
          lib: [{ bundle: false, outBase }],
          source: { entry: { index: ['src/**', 'dist/generated/**/*.js'] } },
          output: {
            cleanDistPath: false,
            distPath: { root, js },
            filename: { js: filename },
          },
          tools: { rspack: { plugins: [capture] } },
          logLevel: 'silent',
        },
      });
      const result = await rslib.build({ watch: true });
      onTestFinished(() => result.close());
      await expect.poll(() => watched).toContain(join(cwd, 'src/utils'));
      expect(watched.includes(join(cwd, 'src'))).toBe(watchSrc);
      expect(watched.includes(join(cwd, 'dist/generated'))).toBe(
        root !== 'dist',
      );
    },
  );
});
