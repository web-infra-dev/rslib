import { createRslib, mergeRslibConfig, type RslibConfig } from '@rslib/core';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, test } from '@rstest/core';
import {
  buildAndGetResults,
  expectBuildToFail,
  proxyConsole,
  rslibBuild,
} from 'test-helper';

const fixtures = [
  'dual-format',
  'esm-only',
  'multiple-entries',
  'bundleless',
  'umd',
  'build-error',
  'dts/matched',
  'dts/shared',
  'dts/dist-path',
  'dts/declaration-dir',
  'dts/module',
  'dts/bundleless',
  'include',
  'css',
  'source',
];

// The "exports" field is written back to the fixture package.json after
// building, keep a backup and restore it once the tests are done.
const packageJsonContents = new Map(
  fixtures.map((fixture) => [
    fixture,
    readFileSync(join(__dirname, fixture, 'package.json'), 'utf8'),
  ]),
);

afterAll(() => {
  for (const [fixture, content] of packageJsonContents) {
    writeFileSync(join(__dirname, fixture, 'package.json'), content);
  }
});

const readFixtureExports = (fixture: string) =>
  JSON.parse(readFileSync(join(__dirname, fixture, 'package.json'), 'utf8'))
    .exports;

describe('exports', () => {
  test('should generate import and require conditions when building esm and cjs formats', async () => {
    const fixturePath = join(__dirname, 'dual-format');
    await buildAndGetResults({ fixturePath });

    expect(readFixtureExports('dual-format')).toEqual({
      '.': {
        import: './dist/esm/index.js',
        require: './dist/cjs/index.cjs',
      },
    });
  });

  test('should generate a string value when building a single format', async () => {
    const fixturePath = join(__dirname, 'esm-only');
    await buildAndGetResults({ fixturePath });

    expect(readFixtureExports('esm-only')).toEqual({
      '.': './dist/esm/index.js',
    });
  });

  test('should not generate exports in watch mode', async () => {
    const fixture = 'esm-only';
    const fixturePath = join(__dirname, fixture);
    const packageJsonPath = join(fixturePath, 'package.json');
    const original = packageJsonContents.get(fixture)!;
    writeFileSync(packageJsonPath, original);

    let onFirstBuild!: () => void;
    const firstBuild = new Promise<void>((resolve) => {
      onFirstBuild = resolve;
    });
    const rslib = await createRslib({
      cwd: fixturePath,
      config: {
        lib: [{ format: 'esm', output: { distPath: 'dist/esm' } }],
        source: { entry: { index: '../__fixtures__/src/index.ts' } },
        exports: true,
        logLevel: 'silent',
        plugins: [
          {
            name: 'test:first-build',
            setup(api) {
              // Run after the exports plugin to observe its writes.
              api.onAfterBuild({ order: 'post', handler: onFirstBuild });
            },
          },
        ],
      },
    });
    const buildResult = await rslib.build({ watch: true });

    try {
      await firstBuild;
      expect(readFileSync(packageJsonPath, 'utf8')).toBe(original);
    } finally {
      await buildResult.close();
    }
  });

  test('should not generate exports when building some libs', async () => {
    const fixture = 'esm-only';
    const fixturePath = join(__dirname, fixture);
    const packageJsonPath = join(fixturePath, 'package.json');
    const original = packageJsonContents.get(fixture)!;
    writeFileSync(packageJsonPath, original);

    const rslib = await createRslib({
      cwd: fixturePath,
      config: {
        lib: [
          { id: 'esm', format: 'esm', output: { distPath: 'dist/esm' } },
          { id: 'cjs', format: 'cjs', output: { distPath: 'dist/cjs' } },
        ],
        source: { entry: { index: '../__fixtures__/src/index.ts' } },
        exports: true,
        logLevel: 'silent',
      },
    });
    const buildResult = await rslib.build({ lib: ['esm'] });
    await buildResult.close();

    expect(readFileSync(packageJsonPath, 'utf8')).toBe(original);
  });

  test('should not generate exports when it is disabled', async () => {
    const fixture = 'esm-only';
    const fixturePath = join(__dirname, fixture);
    writeFileSync(
      join(fixturePath, 'package.json'),
      packageJsonContents.get(fixture)!,
    );

    await rslibBuild({
      cwd: fixturePath,
      modifyConfig: (config) => {
        config.exports = false;
      },
    });

    expect(readFixtureExports(fixture)).toBeUndefined();
  });

  test('should overwrite existing exports and preserve the formatting', async () => {
    const fixture = 'esm-only';
    const fixturePath = join(__dirname, fixture);
    const packageJsonPath = join(fixturePath, 'package.json');
    writeFileSync(
      packageJsonPath,
      [
        '{',
        '\t"name": "exports-esm-only-test",',
        '\t"type": "module",',
        '\t"exports": {',
        '\t\t"./package.json": "./package.json",',
        '\t\t".": {',
        '\t\t\t"@acme/source": "./src/index.ts",',
        '\t\t\t"default": "./dist/esm/old.mjs"',
        '\t\t}',
        '\t}',
        '}',
        '',
      ].join('\n'),
    );

    await buildAndGetResults({ fixturePath });

    expect(readFileSync(packageJsonPath, 'utf8')).toBe(
      [
        '{',
        '\t"name": "exports-esm-only-test",',
        '\t"type": "module",',
        '\t"exports": {',
        '\t\t".": "./dist/esm/index.js"',
        '\t}',
        '}',
        '',
      ].join('\n'),
    );
  });

  test('should overwrite existing exports in any form', async () => {
    const fixture = 'esm-only';
    const fixturePath = join(__dirname, fixture);
    writeFileSync(
      join(fixturePath, 'package.json'),
      JSON.stringify({
        name: 'exports-esm-only-test',
        type: 'module',
        exports: './index.js',
      }),
    );

    await buildAndGetResults({ fixturePath });

    expect(readFixtureExports(fixture)).toEqual({
      '.': './dist/esm/index.js',
    });
  });

  test.each([false, true])(
    'should validate export targets after applying custom (source: %s)',
    async (source) => {
      const cwd = join(__dirname, 'dts/dist-path');
      const custom = {
        '.': './dist/index.js',
        './package.json': './package.json',
      };
      await rslibBuild({
        cwd,
        modifyConfig(config) {
          // Both the shared sources and the declarations are outside the package.
          config.lib = [{ dts: { distPath: '../dist-types' } }];
          config.exports = { source, custom };
        },
      });
      const pkg = JSON.parse(readFileSync(join(cwd, 'package.json'), 'utf8'));
      expect(pkg.exports).toEqual(custom);
      expect(pkg.publishConfig?.exports).toEqual(source ? custom : undefined);
    },
  );

  test.each(['exports', 'publishConfig.exports'])(
    'should leave package.json unchanged for invalid targets in %s',
    async (field) => {
      const cwd = join(__dirname, 'source');
      const pkg = join(cwd, 'package.json');
      const original = readFileSync(pkg, 'utf8');
      const error = await expectBuildToFail(
        rslibBuild({
          cwd,
          modifyConfig(config) {
            const dev = { '.': './src/index.ts' };
            config.exports = {
              source: true,
              custom(exports, { isPublishConfig }) {
                if (!isPublishConfig) return dev;
                // The second call can still mutate the first result.
                const target = field === 'exports' ? dev : exports;
                target['.'] = './../dist-js/index.js';
                return exports;
              },
            };
          },
        }),
      );
      expect(error.message).toContain('the target "./../dist-js/index.js"');
      expect(readFileSync(pkg, 'utf8')).toBe(original);
    },
  );

  test('should apply merged custom items in order', async () => {
    const fixture = 'esm-only';
    const fixturePath = join(__dirname, fixture);
    writeFileSync(
      join(fixturePath, 'package.json'),
      packageJsonContents.get(fixture)!,
    );

    await rslibBuild({
      cwd: fixturePath,
      modifyConfig: (config) => {
        config.exports = mergeRslibConfig(
          { exports: { custom: { './package.json': './package.json' } } },
          {
            exports: {
              custom: (exports) => ({
                ...exports,
                './pkg': exports['./package.json']!,
              }),
            },
          },
        ).exports;
      },
    });

    expect(readFixtureExports(fixture)).toEqual({
      '.': './dist/esm/index.js',
      './package.json': './package.json',
      './pkg': './package.json',
    });
  });

  test('should apply an async function custom to the generated exports', async () => {
    const fixture = 'esm-only';
    const fixturePath = join(__dirname, fixture);
    writeFileSync(
      join(fixturePath, 'package.json'),
      packageJsonContents.get(fixture)!,
    );

    const contexts: unknown[] = [];
    await rslibBuild({
      cwd: fixturePath,
      modifyConfig: (config) => {
        config.exports = {
          custom: async (exports, context) => {
            contexts.push(context);
            return {
              ...exports,
              '.': { browser: './dist/browser.js', default: exports['.']! },
              './worker': './dist/esm/worker.mjs',
            };
          },
        };
      },
    });

    expect(readFixtureExports(fixture)).toEqual({
      '.': {
        browser: './dist/browser.js',
        default: './dist/esm/index.js',
      },
      './worker': './dist/esm/worker.mjs',
    });
    expect(contexts).toEqual([
      {
        pkg: JSON.parse(packageJsonContents.get(fixture)!),
        isPublishConfig: false,
      },
    ]);
  });

  test('should expose each entry as a subpath', async () => {
    const fixturePath = join(__dirname, 'multiple-entries');
    await buildAndGetResults({ fixturePath });

    expect(readFixtureExports('multiple-entries')).toEqual({
      '.': './dist/esm/index.js',
      './utils/numbers': './dist/esm/utils/numbers.js',
    });
  });

  test('should only expose the main entry in bundleless mode', async () => {
    const fixturePath = join(__dirname, 'bundleless');
    await buildAndGetResults({ fixturePath });

    expect(readFixtureExports('bundleless')).toEqual({
      '.': './dist/esm/index.js',
    });
  });

  test('should fail when building only the umd format', async () => {
    const fixture = 'umd';
    const fixturePath = join(__dirname, fixture);
    const error = await expectBuildToFail(buildAndGetResults({ fixturePath }));

    expect(error.message).toContain('no entries can be exported');
    expect(readFileSync(join(fixturePath, 'package.json'), 'utf8')).toBe(
      packageJsonContents.get(fixture),
    );
  });

  test('should not generate exports when the build fails', async () => {
    const fixturePath = join(__dirname, 'build-error');
    await expectBuildToFail(
      buildAndGetResults({ fixturePath, logLevel: 'silent' }),
    );

    expect(readFixtureExports('build-error')).toBeUndefined();
  });

  test('should generate exports when declaration files match the outputs', async () => {
    const fixturePath = join(__dirname, 'dts/matched');
    await buildAndGetResults({ fixturePath });

    expect(readFixtureExports('dts/matched')).toEqual({
      '.': {
        import: './dist/esm/index.js',
        require: './dist/cjs/index.cjs',
      },
    });
  });

  test.each([
    {
      esmDistPath: './dist/types/esm',
      expectedImport: {
        types: './dist/types/esm/index.d.ts',
        default: './dist/esm/index.js',
      },
    },
    {
      esmDistPath: undefined,
      expectedImport: './dist/esm/index.js',
    },
  ])(
    'should keep separate declarations when the CJS declarations are relocated ($esmDistPath)',
    async ({ esmDistPath, expectedImport }) => {
      const fixture = 'dts/matched';
      await rslibBuild({
        cwd: join(__dirname, fixture),
        modifyConfig: (config) => {
          config.lib = config.lib!.map((lib) => ({
            ...lib,
            dts: {
              autoExtension: true,
              distPath: lib.format === 'cjs' ? './dist/types/cjs' : esmDistPath,
            },
          }));
        },
      });

      expect(readFixtureExports(fixture)).toEqual({
        '.': {
          import: expectedImport,
          require: {
            types: './dist/types/cjs/index.d.cts',
            default: './dist/cjs/index.cjs',
          },
        },
      });
    },
  );

  test('should add import.types when only the ESM declarations are relocated', async () => {
    const fixture = 'dts/matched';
    await rslibBuild({
      cwd: join(__dirname, fixture),
      modifyConfig(config) {
        const esm = config.lib!.find(({ format = 'esm' }) => format === 'esm')!;
        esm.dts = { autoExtension: true, distPath: './dist/types/esm' };
      },
    });

    const exports = readFixtureExports(fixture);
    expect(Object.keys(exports['.'].import)).toEqual(['types', 'default']);
    expect(exports).toEqual({
      '.': {
        import: {
          types: './dist/types/esm/index.d.ts',
          default: './dist/esm/index.js',
        },
        require: './dist/cjs/index.cjs',
      },
    });
  });

  test('should not add types conditions when the declaration file matches a single format output', async () => {
    const fixturePath = join(__dirname, 'dts/module');
    await buildAndGetResults({ fixturePath });

    expect(readFixtureExports('dts/module')).toEqual({
      '.': './dist/esm/index.js',
    });
  });

  test('should use the CJS .d.ts file for the .cjs output', async () => {
    const fixturePath = join(__dirname, 'dts/shared');
    await buildAndGetResults({ fixturePath });

    const exports = readFixtureExports('dts/shared');
    expect(Object.keys(exports['.'].require)).toEqual(['types', 'default']);
    expect(exports).toEqual({
      '.': {
        import: './dist/esm/index.js',
        require: {
          types: './dist/cjs/index.d.ts',
          default: './dist/cjs/index.cjs',
        },
      },
    });
  });

  test('should keep separate declarations for the main entry in bundleless mode', async () => {
    const fixturePath = join(__dirname, 'dts/bundleless');
    await buildAndGetResults({ fixturePath });

    expect(readFixtureExports('dts/bundleless')).toEqual({
      '.': {
        import: './dist/esm/index.js',
        require: {
          types: './dist/cjs/index.d.ts',
          default: './dist/cjs/index.cjs',
        },
      },
    });
  });

  describe('dts.autoExtension warning', () => {
    const fixture = 'dts/shared';
    const cwd = join(__dirname, fixture);
    const pkg = join(cwd, 'package.json');
    const original = packageJsonContents.get(fixture)!;

    const buildAndGetWarnings = async (
      modifyConfig: (config: RslibConfig) => void,
      type = 'module',
    ) => {
      const { logs, restore } = proxyConsole('warn');
      try {
        if (type !== 'module') {
          writeFileSync(pkg, JSON.stringify({ ...JSON.parse(original), type }));
        }
        await rslibBuild({ cwd, modifyConfig });
        return logs.filter((log) => log.includes('dts.autoExtension'));
      } finally {
        restore();
        writeFileSync(pkg, original);
      }
    };

    test.each([
      { type: 'module', format: 'cjs', condition: 'default' },
      { type: 'commonjs', format: 'esm', condition: 'default' },
      { type: 'module', format: 'cjs', condition: 'require' },
      { type: 'commonjs', format: 'esm', condition: 'import' },
    ])(
      'should warn once for mismatched $format declarations under "$condition"',
      async ({ type, format, condition }) => {
        const warnings = await buildAndGetWarnings((config) => {
          if (condition === 'default') {
            config.lib = config.lib!.filter(
              (lib) => (lib.format ?? 'esm') === format,
            );
          }
          config.source!.entry = {
            index: '../../__fixtures__/src/index.ts',
            'utils/numbers': '../../__fixtures__/src/utils/numbers.ts',
          };
        }, type);
        const base = `./dist/${format}/index`;
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain(`"${condition}"`);
        expect(warnings[0]).toContain(`${base}.d.ts`);
        expect(warnings[0]).toContain(
          `${base}.${format === 'esm' ? 'mjs' : 'cjs'}`,
        );
      },
    );

    test('should check shared declarations in publishConfig.exports', async () => {
      const warnings = await buildAndGetWarnings((config) => {
        config.exports = {
          source: true,
          // The fixture's shared source lives outside the package.
          custom: (field, { isPublishConfig }) =>
            isPublishConfig ? field : { '.': './src/index.ts' },
        };
        const [esm, cjs] = config.lib!;
        esm!.dts = { autoExtension: true };
        cjs!.dts = false;
      });
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('"require"');
      expect(warnings[0]).toContain('./dist/esm/index.d.ts');
    });

    test('should allow .d.ts for .mjs in a module package', async () => {
      const warnings = await buildAndGetWarnings((config) => {
        const [esm, cjs] = config.lib!;
        esm!.autoExtension = false;
        esm!.output!.filename = { js: '[name].mjs' };
        cjs!.dts = { autoExtension: true };
      });
      expect(warnings).toEqual([]);
    });

    test('should respect a nested package.json for .d.ts files', async () => {
      const warnings = await buildAndGetWarnings((config) => {
        const [, cjs] = config.lib!;
        cjs!.output!.copy = [
          {
            from: 'package.json',
            to: 'package.json',
            transform: () => '{"type":"commonjs"}',
          },
        ];
      });
      expect(warnings).toEqual([]);
    });

    test('should skip declarations supplied by exports.custom', async () => {
      const warnings = await buildAndGetWarnings((config) => {
        config.exports = {
          custom: {
            '.': {
              types: './types/index.d.ts',
              default: './dist/cjs/index.cjs',
            },
          },
        };
      });
      expect(warnings).toEqual([]);
    });
  });

  test('should reject a require.types target outside the package', async () => {
    const error = await expectBuildToFail(
      rslibBuild({
        cwd: join(__dirname, 'dts/shared'),
        modifyConfig(config) {
          const cjs = config.lib!.find((lib) => lib.format === 'cjs')!;
          cjs.dts = { distPath: '../dist-types' };
        },
      }),
    );
    expect(error.message).toContain('the target "./../dist-types/index.d.ts"');
  });

  test('should add a types condition for declaration files in dts.distPath', async () => {
    const fixturePath = join(__dirname, 'dts/dist-path');
    await buildAndGetResults({ fixturePath });

    expect(readFixtureExports('dts/dist-path')).toEqual({
      '.': {
        types: './dist/types/index.d.ts',
        default: './dist/esm/index.js',
      },
    });
  });

  test('should add a types condition for declaration files in declarationDir', async () => {
    const fixturePath = join(__dirname, 'dts/declaration-dir');
    await buildAndGetResults({ fixturePath });

    expect(readFixtureExports('dts/declaration-dir')).toEqual({
      '.': {
        types: './dist/types/index.d.ts',
        default: './dist/esm/index.js',
      },
    });
  });

  test('should select bundleless entries with include', async () => {
    const fixturePath = join(__dirname, 'include');
    await buildAndGetResults({ fixturePath });

    expect(readFixtureExports('include')).toEqual({
      '.': './dist/esm/index.js',
      './utils/numbers': './dist/esm/utils/numbers.js',
    });
  });

  test('should export the CSS of entries in bundle mode', async () => {
    const fixturePath = join(__dirname, 'css');
    await buildAndGetResults({ fixturePath });

    expect(readFixtureExports('css')).toEqual({
      '.': {
        import: './dist/esm/index.js',
        require: './dist/cjs/index.cjs',
      },
      './index.css': './dist/esm/index.css',
      './theme.css': './dist/esm/theme.css',
    });
  });

  test('should select the JavaScript and CSS outputs separately', async () => {
    const fixture = 'css';
    const fixturePath = join(__dirname, fixture);
    writeFileSync(
      join(fixturePath, 'package.json'),
      packageJsonContents.get(fixture)!,
    );

    await rslibBuild({
      cwd: fixturePath,
      modifyConfig: (config) => {
        config.exports = { include: ['index.{js,cjs}', 'theme'] };
      },
    });

    expect(readFixtureExports(fixture)).toEqual({
      '.': {
        import: './dist/esm/index.js',
        require: './dist/cjs/index.cjs',
      },
      './theme.css': './dist/esm/theme.css',
    });
  });

  test('should point exports to source files and publish the outputs', async () => {
    const fixture = 'source';
    const fixturePath = join(__dirname, fixture);
    writeFileSync(
      join(fixturePath, 'package.json'),
      packageJsonContents.get(fixture)!,
    );

    const contexts: unknown[] = [];
    await rslibBuild({
      cwd: fixturePath,
      modifyConfig: (config) => {
        config.exports = {
          source: true,
          custom: (exports, { isPublishConfig }) => {
            contexts.push(isPublishConfig);
            return exports;
          },
        };
      },
    });

    const pkg = JSON.parse(
      readFileSync(join(fixturePath, 'package.json'), 'utf8'),
    );
    expect(pkg.exports).toEqual({ '.': './src/index.ts' });
    expect(pkg.publishConfig).toEqual({
      access: 'public',
      exports: {
        '.': {
          import: './dist/esm/index.js',
          require: './dist/cjs/index.cjs',
        },
      },
    });
    expect(contexts).toEqual([false, true]);
  });

  test('should remove publishConfig.exports outside of source mode', async () => {
    const fixture = 'source';
    const fixturePath = join(__dirname, fixture);
    const packageJsonPath = join(fixturePath, 'package.json');
    writeFileSync(packageJsonPath, packageJsonContents.get(fixture)!);

    await rslibBuild({
      cwd: fixturePath,
      modifyConfig: (config) => {
        config.exports = { source: true };
      },
    });
    expect(
      JSON.parse(readFileSync(packageJsonPath, 'utf8')).publishConfig.exports,
    ).toBeDefined();

    await rslibBuild({ cwd: fixturePath });

    const pkg = JSON.parse(readFileSync(packageJsonPath, 'utf8'));
    expect(pkg.exports).toEqual({
      '.': {
        import: './dist/esm/index.js',
        require: './dist/cjs/index.cjs',
      },
    });
    expect(pkg.publishConfig).toEqual({ access: 'public' });
  });

  test('should remove publishConfig when it only contains exports', async () => {
    const fixture = 'esm-only';
    const fixturePath = join(__dirname, fixture);
    const packageJsonPath = join(fixturePath, 'package.json');
    writeFileSync(
      packageJsonPath,
      JSON.stringify({
        ...JSON.parse(packageJsonContents.get(fixture)!),
        publishConfig: { exports: './dist/stale.js' },
      }),
    );

    await rslibBuild({ cwd: fixturePath });

    expect(
      JSON.parse(readFileSync(packageJsonPath, 'utf8')).publishConfig,
    ).toBeUndefined();
  });

  test('should add a source condition', async () => {
    const fixture = 'source';
    const fixturePath = join(__dirname, fixture);
    writeFileSync(
      join(fixturePath, 'package.json'),
      packageJsonContents.get(fixture)!,
    );

    await rslibBuild({
      cwd: fixturePath,
      modifyConfig: (config) => {
        config.exports = { source: '@acme/source' };
      },
    });

    const exports = readFixtureExports(fixture);
    expect(Object.keys(exports['.'])).toEqual([
      '@acme/source',
      'import',
      'require',
    ]);
    expect(exports).toEqual({
      '.': {
        '@acme/source': './src/index.ts',
        import: './dist/esm/index.js',
        require: './dist/cjs/index.cjs',
      },
    });
  });
});
