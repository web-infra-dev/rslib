import { beforeAll, expect, rs, test } from '@rstest/core';
import vm from 'node:vm';
import { buildAndGetResults, type BuildResult } from 'test-helper';

declare global {
  var addPrefix: (str: string) => string;
}

let result: BuildResult;

beforeAll(async () => {
  using _env = rs.stubEnv('NODE_ENV', 'production');
  result = await buildAndGetResults({ fixturePath: __dirname });
});

test('iife', async () => {
  const { entryFiles, entries } = result;
  using _globals = rs
    .stubGlobal('globalHelper', { helperName: 'HELPER_NAME' })
    .stubGlobal('addPrefix', undefined);
  await import(entryFiles.iife0!);
  expect(globalThis.addPrefix('ok')).toMatchInlineSnapshot(
    `"<ROOT>/tests/integration/iife/dist/iife/external/index.mjs - production: HELPER_NAMEok"`,
  );

  expect(entries.iife0).toMatchInlineSnapshot(
    `
    "(()=>{
        "use strict";
        const external_globalHelper_namespaceObject = globalThis.globalHelper;
        const addPrefix = (prefix, str, env)=>\`\${import.meta.url} - \${env}: \${prefix}\${str}\`;
        globalThis.addPrefix = (str)=>addPrefix(external_globalHelper_namespaceObject.helperName, str, "production");
    })();
    "
  `,
  );
});

test('IIFE exposes entry exports only when a library is configured', () => {
  const { entries } = result;

  const run = (code: string) => {
    const context = vm.createContext({ count: 0, window: {} });
    vm.runInContext(code, context);
    expect(context.count).toBe(1);
    expect(vm.runInContext('typeof mount', context)).toBe('undefined');
    return context;
  };

  expect(entries.iife1).not.toContain('__rspack_exports');
  expect(run(entries.iife1!).Widget).toBeUndefined();
  expect(run(entries.iife2!).Widget).toBeUndefined();

  const varContext = run(entries.iife3!);
  varContext.Widget.mount();
  expect(varContext.count).toBe(2);

  const windowContext = run(entries.iife4!);
  windowContext.window.Widget.mount();
  expect(windowContext.count).toBe(2);
});

test('IIFE preserves an explicit commonjs2 export', () => {
  const context = vm.createContext({ count: 0, module: {} });
  vm.runInContext(result.entries.iife5!, context);
  expect(context.count).toBe(1);
  context.module.exports();
  expect(context.count).toBe(2);
});

test('throw error when using iife with `bundle: false`', async () => {
  using _env = rs.stubEnv('NODE_ENV', 'production');
  const fixturePath = __dirname;
  const build = buildAndGetResults({
    fixturePath,
    configPath: './rslibBundleFalse.config.ts',
  });

  await expect(build).rejects.toThrowErrorMatchingInlineSnapshot(
    `[Error: When using "iife" format, "bundle" must be set to "true". Since the default value for "bundle" is "true", so you can either explicitly set it to "true" or remove the field entirely.]`,
  );
});
