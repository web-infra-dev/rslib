import { pluginReact } from '@rsbuild/plugin-react';
import { createRslib } from '@rslib/core';
import { expect, test } from '@rstest/core';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { proxyConsole } from 'test-helper';

test.each([
  ['react', undefined, 1],
  ['react', 'classic', 0],
  ['react-jsx', undefined, 0],
  ['react-jsxdev', 'classic', 1],
  ['preserve', 'classic', 0],
  [undefined, 'classic', 0],
  ['react-jsx', 'no React plugin', 0],
  ['react', 'no SWC rule', 0],
] as const)(
  'jsx: %s, override: %s, runtime warnings: %i',
  async (jsx, override, count) => {
    const cwd = await mkdtemp(join(tmpdir(), 'rslib-jsx-'));
    const { logs, restore } = proxyConsole('warn');
    try {
      const entry = override === 'no SWC rule' ? './index.js' : './index.tsx';
      await writeFile(join(cwd, 'package.json'), '{}');
      await writeFile(
        join(cwd, entry),
        override === 'no SWC rule'
          ? 'export const value = 1;'
          : 'export const element = <div />;',
      );
      await writeFile(
        join(cwd, 'tsconfig.json'),
        JSON.stringify({ compilerOptions: { jsx } }),
      );
      const rslib = await createRslib({
        cwd,
        config: {
          lib: [{ format: 'esm' }, { format: 'cjs' }],
          plugins: override === 'no React plugin' ? [] : [pluginReact()],
          performance: { printFileSize: false },
          source: { entry: { index: entry } },
          output: { externals: ['react/jsx-runtime'] },
          tools: {
            bundlerChain: (chain, { CHAIN_ID }) => {
              if (override === 'no SWC rule') {
                chain.module.rules.delete(CHAIN_ID.RULE.JS);
              }
            },
            swc: (config) => {
              if (override === 'classic' && config.jsc?.transform?.react) {
                config.jsc.transform.react.runtime = override;
              }
            },
          },
        },
      });
      await (await rslib.build()).close();
      const warnings = logs.filter((log) =>
        log.includes('compilerOptions.jsx'),
      );
      const runtimeWarning = expect.stringContaining(
        `jsc.transform.react.runtime is "${override ?? 'automatic'}"`,
      );
      expect(warnings).toEqual(count ? [runtimeWarning] : []);
    } finally {
      restore();
      await rm(cwd, { recursive: true, force: true });
    }
  },
);

test('does not warn about an unused classic oneOf fallback', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'rslib-jsx-'));
  const { logs, restore } = proxyConsole('warn');
  try {
    await writeFile(join(cwd, 'package.json'), '{}');
    await writeFile(join(cwd, 'index.tsx'), 'export const element = <div />;');
    await writeFile(
      join(cwd, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { jsx: 'react-jsx' } }),
    );
    const rslib = await createRslib({
      cwd,
      config: {
        lib: [{ format: 'esm' }],
        performance: { printFileSize: false },
        source: { entry: { index: './index.tsx' } },
        output: { externals: ['react/jsx-runtime'] },
        tools: {
          bundlerChain: (chain, { CHAIN_ID }) => {
            chain.module.rules.delete(CHAIN_ID.RULE.JS);
          },
          rspack: (config) => {
            config.module?.rules?.push({
              test: /\.tsx$/,
              oneOf: (['automatic', 'classic'] as const).map((runtime) => ({
                test: runtime === 'automatic' ? /index\.tsx$/ : undefined,
                loader: 'builtin:swc-loader',
                options: {
                  jsc: {
                    parser: { syntax: 'typescript', tsx: true },
                    transform: { react: { runtime } },
                  },
                },
              })),
            });
          },
        },
      },
    });
    await (await rslib.build()).close();

    const output = await readFile(join(cwd, 'dist/index.mjs'), 'utf8');
    expect(output).toContain('react/jsx-runtime');
    const warnings = logs.filter((log) => log.includes('compilerOptions.jsx'));
    expect(warnings).toEqual([]);
  } finally {
    restore();
    await rm(cwd, { recursive: true, force: true });
  }
});
