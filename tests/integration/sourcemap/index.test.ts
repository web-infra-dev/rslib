import { expect, test } from '@rstest/core';
import { SourceMap } from 'node:module';
import { join } from 'node:path';
import { buildAndGetResults, getFileBySuffix } from 'test-helper';

test('should not generate js sourcemap by default', async () => {
  const fixturePath = join(__dirname, 'default');
  const { contents } = await buildAndGetResults({ fixturePath });
  const files = Object.keys(contents.esm);

  expect(files).toMatchInlineSnapshot(`
    [
      "<ROOT>/tests/integration/sourcemap/default/dist/esm/index.js",
    ]
  `);
});

test('should generate js external sourcemap: cheap-module-source-map', async () => {
  const fixturePath = join(__dirname, 'external');
  const { contents } = await buildAndGetResults({ fixturePath });
  const files = Object.keys(contents.esm);

  expect(files).toMatchInlineSnapshot(`
    [
      "<ROOT>/tests/integration/sourcemap/external/dist/esm/index.js",
      "<ROOT>/tests/integration/sourcemap/external/dist/esm/index.js.map",
    ]
  `);
});

test('should generate js inline sourcemap: inline-cheap-module-source-map', async () => {
  const fixturePath = join(__dirname, 'inline');
  const { contents } = await buildAndGetResults({ fixturePath });
  const files = Object.keys(contents.esm);
  const code = Object.values(contents.esm);

  expect(files).toMatchInlineSnapshot(`
    [
      "<ROOT>/tests/integration/sourcemap/inline/dist/esm/index.js",
    ]
  `);

  expect(code[0]).toContain('//# sourceMappingURL=data:application/json');
});

test('should generate a css sourcemap', async () => {
  const fixturePath = join(__dirname, 'css');
  const { contents } = await buildAndGetResults({ fixturePath, type: 'css' });

  expect(Object.keys(contents.esm)).toMatchInlineSnapshot(`
    [
      "<ROOT>/tests/integration/sourcemap/css/dist/esm/index.css",
      "<ROOT>/tests/integration/sourcemap/css/dist/esm/index.css.map",
    ]
  `);

  const css = getFileBySuffix(contents.esm, '/index.css');
  expect(css).toContain('/*# sourceMappingURL=index.css.map */');

  const map = JSON.parse(getFileBySuffix(contents.esm, '/index.css.map'));
  expect(map.version).toBe(3);
});

test('should preserve the css sourcemap with a multiline banner and a footer', async () => {
  const fixturePath = join(__dirname, 'css-with-banner');
  const { contents } = await buildAndGetResults({ fixturePath, type: 'css' });

  const css = getFileBySuffix(contents.esm, '/index.css');
  expect(css).toContain('/*# sourceMappingURL=index.css.map */');
  expect(css).toContain('/*! css banner\n * second line */');
  expect(css).toContain('/*! css footer */');

  const map = JSON.parse(getFileBySuffix(contents.esm, '/index.css.map'));
  expect(map.version).toBe(3);

  const selectorLine = css
    .split('\n')
    .findIndex((line) => line.startsWith('.hello-world'));
  expect(selectorLine).toBe(2);
  expect(new SourceMap(map).findEntry(selectorLine, 0)).toMatchObject({
    generatedLine: selectorLine,
    generatedColumn: 0,
    originalSource: expect.stringMatching(/\/src\/index\.css$/),
    originalLine: 0,
    originalColumn: 0,
  });
});
