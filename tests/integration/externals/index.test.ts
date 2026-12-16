import {
  beforeAll,
  describe,
  expect,
  onTestFinished,
  test,
} from '@rstest/core';
import { rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { stripVTControlCharacters as stripAnsi } from 'node:util';
import { buildAndGetResults, proxyConsole, queryContent } from 'test-helper';

test('should fail to build when `output.target` is not "node"', async () => {
  const fixturePath = join(__dirname, 'browser');
  const { restore } = proxyConsole();
  const build = buildAndGetResults({ fixturePath });
  await expect(build).rejects.toThrowError('Rspack build failed.');
  restore();
});

test('auto externalize Node.js built-in modules when `output.target` is "node"', async () => {
  const fixturePath = join(__dirname, 'node');
  const { restore } = proxyConsole();
  const { entries } = await buildAndGetResults({ fixturePath });
  restore();

  for (const external of [
    'import { createRequire as __rspack_createRequire } from "node:module";',
    'import node_assert from "node:assert";',
    'import fs from "fs";',
    'import react from "react";',
    'const __rspack_createRequire_require = __rspack_createRequire(import.meta.url);',
    '__rspack_createRequire_require("foo");',
    '__rspack_createRequire_require("bar");',
  ]) {
    expect(entries.esm).toContain(external);
  }

  for (const external of [
    'const external_fs_namespaceObject = require("fs");',
    'const external_node_assert_namespaceObject = require("node:assert");',
    'const external_react_namespaceObject = require("react");',
    'module.exports = require("bar");',
    'module.exports = require("foo");',
  ]) {
    expect(entries.cjs).toContain(external);
  }
});

test('should preserve CommonJS node built-in semantics in ESM output', async () => {
  const fixturePath = join(__dirname, 'esm-node-builtin');
  const { entries, entryFiles } = await buildAndGetResults({
    fixturePath,
    lib: ['esm-default'],
  });

  // Built-in modules required from bundled CommonJS should keep using createRequire.
  expect(entries.esm0).toContain(
    '__rspack_createRequire_require("node:util");',
  );
  // Another built-in on the CommonJS path should follow the same node-commonjs runtime semantics.
  expect(entries.esm0).toContain('__rspack_createRequire_require("stream");');
  // Lazy built-in imports should still be emitted in a runtime-safe form.
  expect(entries.esm0).toContain('import("node:os")');
  expect(entries.esm0).toContain('import("node:path")');

  const esmOutput = await import(pathToFileURL(entryFiles.esm0!).href);

  // The CommonJS helper should still run correctly after the built-in handling changes.
  expect(typeof esmOutput.SendStream).toBe('function');
  expect(esmOutput.sendStreamPrototypeIsInherited).toBe(true);
  // The lazy built-in import should stay callable at runtime.
  expect(typeof esmOutput.loadOsPlatform).toBe('function');
  // The remapped built-in stays lazy, so importing the bundle itself should remain safe.
  expect(typeof esmOutput.loadPathSep).toBe('function');
});

test('should report the node built-in error when user externals disables externalization', async () => {
  const fixturePath = join(__dirname, 'esm-node-builtin');

  const { logs, restore } = proxyConsole();
  const build = buildAndGetResults({
    fixturePath,
    lib: ['esm-external-false'],
  });

  await expect(build).rejects.toThrowError('Rspack build failed.');

  const errorLogs = logs.map((log) => stripAnsi(log)).join('\n');
  expect(errorLogs).toContain(
    'is a built-in Node.js module and cannot be imported in client-side code',
  );

  restore();
});

test('should remap node built-ins with user externals', async () => {
  const fixturePath = join(__dirname, 'esm-node-builtin');
  const { entries, entryFiles } = await buildAndGetResults({
    fixturePath,
    lib: ['esm-external-foo'],
  });

  // `node:path` should follow the user-configured external target instead of the default built-in external handling.
  expect(entries.esm2).toContain('import("foo")');
  expect(entries.esm2).not.toContain('node:path');

  // The remapped built-in stays lazy, so importing the bundle itself should remain safe.
  const esmOutput = await import(pathToFileURL(entryFiles.esm2!).href);
  expect(typeof esmOutput.loadPathSep).toBe('function');
});

test('modern-module externals should handle CommonJS requests by target', async () => {
  const fixturePath = join(__dirname, 'modern-module-auto-external');
  const { entries } = await buildAndGetResults({ fixturePath });
  const nodeOutput = entries.esm0!;
  const webOutput = entries.esm1!;

  expect(nodeOutput).toContain(
    'import { createRequire as __rspack_createRequire } from "node:module";',
  );
  expect(nodeOutput).toContain(
    'const __rspack_createRequire_require = __rspack_createRequire(import.meta.url);',
  );

  for (const request of ['react', 'e2', 'e3', 'e5', 'e6', 'e7', 'e9', 'e10']) {
    expect(nodeOutput).toContain(
      `__rspack_createRequire_require("${request}");`,
    );
  }

  for (const request of ['e1', 'e4']) {
    expect(nodeOutput).toMatch(new RegExp(`\\brequire\\("${request}"\\)`));
  }

  expect(nodeOutput).toContain('import * as __rspack_external_e8 from "e8";');
  expect(nodeOutput).toContain('module.exports = __rspack_external_e8;');
  expect(nodeOutput).toContain('const e8 = rspackRequire("e8");');
  expect(nodeOutput).toContain('"./src/local-false.ts"');
  expect(nodeOutput).toContain(
    'const localFalse = rspackRequire("./src/local-false.ts");',
  );
  expect(nodeOutput).not.toContain('require("./local-false")');

  expect(nodeOutput).toContain('const e11 = await import("e11");');

  expect(webOutput).not.toContain('node:module');
  expect(webOutput).not.toContain('__rspack_createRequire');

  for (const request of [
    'react',
    'e1',
    'e2',
    'e3',
    'e4',
    'e5',
    'e6',
    'e7',
    'e9',
    'e10',
  ]) {
    expect(webOutput).toMatch(new RegExp(`\\brequire\\("${request}"\\)`));
  }

  expect(webOutput).toContain('import * as __rspack_external_e8 from "e8";');
  expect(webOutput).toContain('module.exports = __rspack_external_e8;');
  expect(webOutput).toMatch(/const e8 = rspackRequire\("[^"]+"\);/);
  expect(webOutput).toContain('const e11 = await import("e11");');
});

test('require ESM from CJS', async () => {
  const fixturePath = join(__dirname, 'node');
  const { restore } = proxyConsole();
  const { entryFiles } = await buildAndGetResults({ fixturePath });
  restore();
  const baz = (await import(pathToFileURL(entryFiles.cjs).href)).baz;
  const bazValue = await baz();
  expect(bazValue).toBe('baz');
});

test('user externals', async () => {
  // Ensure the priority of user externals higher than others.
  // - "memfs": userExternalsConfig > targetExternalsConfig
  // - "lodash-es/zip": userExternalsConfig > Rsbuild autoExternal
  // - "./foo2": userExternalsConfig > bundlelessExternalConfig

  const fixturePath = join(__dirname, 'user-externals');
  const { entries, contents } = await buildAndGetResults({ fixturePath });
  expect(entries.esm0).toMatchInlineSnapshot(
    `
    "import node_fs from "node:fs";
    import lodash from "lodash";
    import zip from "lodash/zip";
    console.log(node_fs, lodash.add, zip, "foo");
    "
  `,
  );

  expect(queryContent(contents.esm1!, 'index.js', { basename: true }).content)
    .toMatchInlineSnapshot(`
    "import node_fs from "node:fs";
    import lodash from "lodash";
    import zip from "lodash/zip";
    import { foo } from "./foo2";
    console.log(node_fs, lodash.add, zip, foo);
    "
  `);
});

test('bundleless user externals false should bundle dependency internals in basic outputs', async () => {
  const fixturePath = join(__dirname, 'bundleless-user-external-false');
  const { contents } = await buildAndGetResults({ fixturePath });
  const { path: esmPath } = queryContent(contents.esm0!, 'index.js', {
    basename: true,
  });
  const { path: cjsPath } = queryContent(contents.cjs0!, 'index.cjs', {
    basename: true,
  });

  expect((await import(pathToFileURL(esmPath).href)).default).toBe('foo:inner');
  expect((await import(pathToFileURL(cjsPath).href)).default).toBe('foo:inner');
});

test('bundleless user externals false should preserve shared dependency behavior in esm and cjs', async () => {
  const fixturePath = join(__dirname, 'bundleless-user-external-false');
  const { contents, files } = await buildAndGetResults({ fixturePath });

  expect(files.esm1).toMatchInlineSnapshot(`
    [
      "<ROOT>/tests/integration/externals/bundleless-user-external-false/dist/esm-shared/a.js",
      "<ROOT>/tests/integration/externals/bundleless-user-external-false/dist/esm-shared/b.js",
      "<ROOT>/tests/integration/externals/bundleless-user-external-false/dist/esm-shared/rslib-runtime~2.js",
      "<ROOT>/tests/integration/externals/bundleless-user-external-false/dist/esm-shared/t~2.js",
    ]
  `);
  expect(files.cjs1).toMatchInlineSnapshot(`
    [
      "<ROOT>/tests/integration/externals/bundleless-user-external-false/dist/cjs-shared/a.cjs",
      "<ROOT>/tests/integration/externals/bundleless-user-external-false/dist/cjs-shared/b.cjs",
    ]
  `);

  // CSS currently does not support splitting shared chunks in bundleless mode,
  // so this case only verifies the shared behavior for JS dependency modules.
  expect(
    queryContent(contents.esm1!, 'a.js', { basename: true }).content,
  ).toContain('import "./t~2.js";');
  expect(
    queryContent(contents.esm1!, 'b.js', { basename: true }).content,
  ).toContain('import "./t~2.js";');
  expect(
    queryContent(contents.esm1!, 't~2.js', { basename: true }).content,
  ).toContain('./node_modules/foo/index.js');
  expect(
    queryContent(contents.cjs1!, 'a.cjs', { basename: true }).content,
  ).toContain('"./node_modules/foo/index.js"');
  expect(
    queryContent(contents.cjs1!, 'b.cjs', { basename: true }).content,
  ).toContain('"./node_modules/foo/index.js"');
});

describe('bundleless CommonJS interop', () => {
  const require = createRequire(import.meta.url);
  let contents: Awaited<ReturnType<typeof buildAndGetResults>>['contents'];

  beforeAll(async () => {
    const fixturePath = join(__dirname, 'bundleless-cjs-interop');
    contents = (await buildAndGetResults({ fixturePath })).contents;
  });

  // Load .js as CJS without leaving an extra workspace package behind.
  async function markCommonJsOutput(entry: string) {
    const manifest = join(dirname(entry), 'package.json');
    onTestFinished(() => rm(manifest, { force: true }));
    await writeFile(manifest, '{"type":"commonjs"}');
  }

  test('preserves local ESM defaults with .cjs and .js output', async () => {
    const cjsEntry = queryContent(contents.cjs0!, 'index.cjs', {
      basename: true,
    });
    const jsEntry = queryContent(contents.cjs1!, 'index.js', {
      basename: true,
    });
    await markCommonJsOutput(jsEntry.path);

    for (const entry of [cjsEntry, jsEntry]) {
      expect(require(entry.path).result).toEqual([
        'ESM!',
        'explicit ESM',
        'CommonJS',
        'nested CommonJS',
        expect.stringMatching(/^button-/),
      ]);
    }
  });

  test('imports CommonJS CSS Modules directly when only locals are exported', () => {
    const entry = queryContent(contents.cjs4!, 'index.cjs', { basename: true });
    const tsEntry = queryContent(contents.cjs4!, 'styles.cjs', {
      basename: true,
    });
    const button = require(entry.path).result.at(-1);
    expect(button).toMatch(/^button-/);
    expect(require(tsEntry.path).button).toBe(button);
  });

  test('reads the default export from extracted CSS Modules even with esModule disabled', () => {
    const entry = queryContent(contents.cjs5!, 'index.cjs', { basename: true });
    expect(entry.content).toContain(
      'external_commonjs_import_style_module_cjs_namespaceObject["default"].button',
    );
  });

  test('resolves the same specifier using separate import and require conditions', () => {
    const esmEntry = queryContent(contents.cjs0!, 'native.cjs', {
      basename: true,
    });
    const cjsEntry = queryContent(contents.cjs0!, 'require.cjs', {
      basename: true,
    });
    expect(require(esmEntry.path).legacy()).toBe('ESM');
    expect(require(cjsEntry.path).legacy.value).toBe('CommonJS');
  });

  test('uses the require condition when path redirects are disabled', () => {
    // #legacy.cjs resolves to ESM during the build and native CJS at runtime.
    const entry = queryContent(contents.cjs2!, 'native.cjs', {
      basename: true,
    });
    expect(require(entry.path).legacy.value).toBe('CommonJS');
  });

  test('preserves native require and dynamic import semantics', async () => {
    const cjsEntry = queryContent(contents.cjs0!, 'require.cjs', {
      basename: true,
    });
    const jsEntry = queryContent(contents.cjs0!, 'native.cjs', {
      basename: true,
    });
    const { required } = require(cjsEntry.path);
    const imported = await require(jsEntry.path).load();
    expect(imported.default).toBe(required);
    expect(required.default()).toBe('ESM');
  });

  test('preserves native CJS defaults when extension redirects are disabled', async () => {
    const entry = queryContent(contents.cjs3!, 'preserved.js', {
      basename: true,
    });
    const target = queryContent(contents.cjs3!, 'esm.js', { basename: true });
    await markCommonJsOutput(entry.path);
    // The preserved request can load a native CJS file at runtime.
    await writeFile(target.path, 'module.exports = () => "native";');
    expect(require(entry.path).default()).toBe('native');
  });
});
