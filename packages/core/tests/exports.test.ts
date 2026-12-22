import { describe, expect, it, rs } from '@rstest/core';
import type {
  CollectedEntry,
  GenerateExportsOptions,
} from '../src/exports/generate';
import { generateExports, validateExportTarget } from '../src/exports/generate';
import type { RequireKey, RsbuildConfigWithLibInfo } from '../src/types';

rs.mock('rslog');

type LibInfo = RequireKey<RsbuildConfigWithLibInfo, 'id'>;

const createLibInfo = (
  id: string,
  format: LibInfo['format'],
  info: Partial<LibInfo> = {},
): LibInfo => ({
  id,
  format,
  dts: false,
  bundle: true,
  config: {} as unknown as LibInfo['config'],
  ...info,
});

/** The path of an output relative to an output directory under `dist`. */
const outputName = (file: string) => file.replace(/^dist\/(esm\/|cjs\/)?/, '');

const entry = (
  entryName: string,
  jsFile?: string,
  info: Partial<CollectedEntry> = {},
): CollectedEntry => ({
  entryName,
  js: jsFile ? { file: jsFile, name: outputName(jsFile) } : undefined,
  sourceFiles: [],
  ...info,
});

const css = (file: string, name = outputName(file)) => ({ file, name });

const generate = (
  libInfos: LibInfo[],
  collected: Record<string, CollectedEntry[]>,
  options: GenerateExportsOptions['options'] = {},
) =>
  generateExports({
    libInfos,
    collected: new Map(Object.entries(collected)),
    options,
  });

describe('generateExports', () => {
  it('should normalize leading "./" in entry names', () => {
    expect(
      generate([createLibInfo('esm', 'esm'), createLibInfo('cjs', 'cjs')], {
        esm: [
          entry('./index', 'dist/esm/index.mjs'),
          entry('./foo/index', 'dist/esm/foo/index.mjs'),
        ],
        cjs: [
          entry('index', 'dist/cjs/index.js'),
          entry('foo/index', 'dist/cjs/foo/index.js'),
        ],
      }).exports,
    ).toEqual({
      '.': {
        import: './dist/esm/index.mjs',
        require: './dist/cjs/index.js',
      },
      './foo': {
        import: './dist/esm/foo/index.mjs',
        require: './dist/cjs/foo/index.js',
      },
    });
  });

  it('should throw when entries are exported as the same subpath', () => {
    expect(() =>
      generate([createLibInfo('esm', 'esm')], {
        esm: [
          entry('foo', 'dist/foo.mjs'),
          entry('foo/index', 'dist/foo/index.mjs'),
        ],
      }),
    ).toThrow(
      'the "foo" and "foo/index" entries are both exported as the "./foo" subpath',
    );
  });

  it('should keep the main subpath first and sort others by code units', () => {
    const { exports } = generate([createLibInfo('esm', 'esm')], {
      esm: [
        entry('foo', 'dist/foo.mjs'),
        entry('Bar', 'dist/Bar.mjs'),
        entry('index', 'dist/index.mjs'),
        entry('bar', 'dist/bar.mjs'),
      ],
    });

    expect(Object.keys(exports)).toEqual(['.', './Bar', './bar', './foo']);
  });

  it('should skip unsupported formats and keep supported ones', () => {
    expect(
      generate(
        [
          createLibInfo('esm', 'esm'),
          createLibInfo('umd', 'umd'),
          createLibInfo('mf', 'mf'),
        ],
        {
          esm: [entry('index', 'dist/esm/index.mjs')],
          umd: [entry('index', 'dist/umd/index.js')],
          mf: [entry('index', 'dist/mf/index.js')],
        },
      ).exports,
    ).toEqual({ '.': './dist/esm/index.mjs' });
  });

  it('should throw when no entries can be exported', () => {
    expect(() =>
      generate([createLibInfo('umd', 'umd')], {
        umd: [entry('index', 'dist/umd/index.js')],
      }),
    ).toThrow('no entries can be exported');

    expect(() => generate([createLibInfo('esm', 'esm')], { esm: [] })).toThrow(
      'no entries can be exported',
    );
  });

  it('should throw when an entry has multiple outputs of the same format', () => {
    expect(() =>
      generate([createLibInfo('esm', 'esm'), createLibInfo('esm2', 'esm')], {
        esm: [entry('index', 'dist/esm/index.mjs')],
        esm2: [entry('index', 'dist/esm2/index.mjs')],
      }),
    ).toThrow('the "index" entry has multiple "esm" outputs');
  });

  it('should allow duplicate identical outputs of the same format', () => {
    expect(
      generate([createLibInfo('esm', 'esm'), createLibInfo('esm2', 'esm')], {
        esm: [entry('index', 'dist/esm/index.mjs')],
        esm2: [entry('index', 'dist/esm/index.mjs')],
      }).exports,
    ).toEqual({ '.': './dist/esm/index.mjs' });
  });
});

describe('generateExports with include and exclude', () => {
  const bundleless = createLibInfo('esm', 'esm', { bundle: false });
  const entries = [
    entry('index', 'dist/index.js'),
    entry('button/index', 'dist/button/index.js'),
    entry('button/utils', 'dist/button/utils.js'),
    entry('internal/index', 'dist/internal/index.js'),
  ];

  it('should match outputs with or without their extensions', () => {
    const libs = [createLibInfo('esm', 'esm'), createLibInfo('cjs', 'cjs')];
    const collected = {
      esm: [entry('index', 'dist/esm/index.js')],
      cjs: [entry('index', 'dist/cjs/index.cjs')],
    };
    expect(generate(libs, collected, { include: ['index'] }).exports).toEqual({
      '.': { import: './dist/esm/index.js', require: './dist/cjs/index.cjs' },
    });
    expect(
      generate(libs, collected, { include: ['index.js', 'index.cjs'] }).exports,
    ).toEqual({
      '.': { import: './dist/esm/index.js', require: './dist/cjs/index.cjs' },
    });
    expect(
      generate(libs, collected, { include: ['index.js'] }).exports,
    ).toEqual({ '.': './dist/esm/index.js' });
    expect(
      generate(libs, collected, { exclude: ['index.cjs'] }).exports,
    ).toEqual({ '.': './dist/esm/index.js' });
  });

  it('should match JSX outputs without their extensions', () => {
    const collected = {
      esm: [
        entry('index', 'dist/index.jsx'),
        entry('internal/index', 'dist/internal/index.jsx'),
      ],
    };
    expect(
      generate([bundleless], collected, {
        include: ['**/index'],
        exclude: ['internal/index'],
      }).exports,
    ).toEqual({ '.': './dist/index.jsx' });
  });

  it('should select the JavaScript and CSS of an entry separately', () => {
    const libs = [createLibInfo('esm', 'esm')];
    const collected = {
      esm: [entry('index', 'dist/index.js', { css: css('dist/index.css') })],
    };
    expect(generate(libs, collected).exports).toEqual({
      '.': './dist/index.js',
      './index.css': './dist/index.css',
    });
    expect(
      generate(libs, collected, { include: ['index.js'] }).exports,
    ).toEqual({ '.': './dist/index.js' });
    expect(
      generate(libs, collected, { include: ['index.css'] }).exports,
    ).toEqual({ './index.css': './dist/index.css' });
    expect(generate(libs, collected, { exclude: ['*.css'] }).exports).toEqual({
      '.': './dist/index.js',
    });
  });

  it('should match hashed outputs and keep the default of bundleless mode', () => {
    expect(
      generate(
        [createLibInfo('esm', 'esm')],
        { esm: [entry('index', 'dist/index.cfdc9c6e75.js')] },
        { include: ['index.*'] },
      ).exports,
    ).toEqual({ '.': './dist/index.cfdc9c6e75.js' });
    expect(
      generate([bundleless], {
        esm: [
          entry('index', 'dist/index.cfdc9c6e75.js'),
          entry('button/index', 'dist/button/index.acf131b86e.js'),
        ],
      }).exports,
    ).toEqual({ '.': './dist/index.cfdc9c6e75.js' });
  });

  it('should throw when no entries match', () => {
    expect(() =>
      generate([bundleless], { esm: entries }, { include: ['missing'] }),
    ).toThrow('no entries can be exported');
  });
});

describe('generateExports with CSS', () => {
  it('should name CSS subpaths after the output files', () => {
    expect(
      generate([createLibInfo('cjs', 'cjs'), createLibInfo('esm', 'esm')], {
        cjs: [
          entry('index', 'dist/cjs/index.cjs', {
            css: css('dist/cjs/static/index.css', 'static/index.css'),
          }),
        ],
        esm: [
          entry('index', 'dist/esm/index.js', {
            css: css(
              'dist/esm/css/style.a1b2c3d4.css',
              'css/style.a1b2c3d4.css',
            ),
          }),
        ],
      }).exports,
    ).toEqual({
      '.': {
        import: './dist/esm/index.js',
        require: './dist/cjs/index.cjs',
      },
      './css/style.a1b2c3d4.css': './dist/esm/css/style.a1b2c3d4.css',
    });
  });

  it('should only export the CSS of CSS-only entries', () => {
    expect(
      generate([createLibInfo('esm', 'esm')], {
        esm: [
          entry('index', 'dist/index.js'),
          entry('theme', undefined, { css: css('dist/theme.css') }),
        ],
      }).exports,
    ).toEqual({
      '.': './dist/index.js',
      './theme.css': './dist/theme.css',
    });
  });

  it('should throw when a CSS subpath is taken by another entry', () => {
    expect(() =>
      generate([createLibInfo('esm', 'esm')], {
        esm: [
          entry('theme', 'dist/theme.js', { css: css('dist/theme.css') }),
          entry('theme.css', 'dist/theme.css.js'),
        ],
      }),
    ).toThrow('are both exported as the "./theme.css" subpath');
  });
});

describe('generateExports with source', () => {
  const libInfos = [createLibInfo('esm', 'esm'), createLibInfo('cjs', 'cjs')];

  it('should wrap a single output with a source condition', () => {
    expect(
      generate(
        [createLibInfo('esm', 'esm')],
        {
          esm: [
            entry('index', 'dist/index.js', { sourceFiles: ['src/index.ts'] }),
          ],
        },
        { source: '@acme/source' },
      ).exports,
    ).toEqual({
      '.': { '@acme/source': './src/index.ts', default: './dist/index.js' },
    });
  });

  it('should reject the default source condition for a single output', () => {
    expect(() =>
      generate(
        [createLibInfo('esm', 'esm')],
        {
          esm: [
            entry('index', 'dist/index.js', { sourceFiles: ['src/index.ts'] }),
          ],
        },
        { source: 'default' },
      ),
    ).toThrow('"exports.source" condition "default"');
  });

  it('should reject a source condition conflicting with generated types', () => {
    expect(() =>
      generate(
        [createLibInfo('esm', 'esm', { dts: true })],
        {
          esm: [
            entry('index', 'dist/index.js', {
              sourceFiles: ['src/index.ts'],
              declaration: { file: 'dist/types/index.d.ts', matched: false },
            }),
          ],
        },
        { source: 'types' },
      ),
    ).toThrow('"exports.source" condition "types"');
  });

  it.each(['0', '1.5', '4294967294'])(
    'should reject a numeric source condition (%s)',
    (source) => {
      expect(() =>
        generate(
          [createLibInfo('esm', 'esm')],
          {
            esm: [
              entry('index', 'dist/index.js', {
                sourceFiles: ['src/index.ts'],
              }),
            ],
          },
          { source },
        ),
      ).toThrow('"exports.source" cannot be a numeric condition');
    },
  );

  it.each(['01', '4294967295'])(
    'should allow a condition accepted by the Node.js resolver (%s)',
    (source) => {
      expect(
        generate(
          [createLibInfo('esm', 'esm')],
          {
            esm: [
              entry('index', 'dist/index.js', {
                sourceFiles: ['src/index.ts'],
              }),
            ],
          },
          { source },
        ).exports,
      ).toEqual({
        '.': { [source]: './src/index.ts', default: './dist/index.js' },
      });
    },
  );

  it('should allow a numeric source condition when only CSS is exported', () => {
    expect(
      generate(
        [createLibInfo('esm', 'esm')],
        {
          esm: [entry('theme', undefined, { css: css('dist/theme.css') })],
        },
        { source: '0' },
      ).exports,
    ).toEqual({ './theme.css': './dist/theme.css' });
  });

  it('should throw when an entry is built from multiple modules', () => {
    expect(() =>
      generate(
        [createLibInfo('esm', 'esm')],
        {
          esm: [
            entry('index', 'dist/index.js', {
              sourceFiles: ['src/index.ts', 'src/polyfill.ts'],
            }),
          ],
        },
        { source: true },
      ),
    ).toThrow('is built from 2 modules');
  });

  it('should throw when formats have different source files', () => {
    expect(() =>
      generate(
        libInfos,
        {
          esm: [
            entry('index', 'dist/esm/index.js', {
              sourceFiles: ['src/index.ts'],
            }),
          ],
          cjs: [
            entry('index', 'dist/cjs/index.cjs', {
              sourceFiles: ['src/index.cjs.ts'],
            }),
          ],
        },
        { source: true },
      ),
    ).toThrow('has different source files in different formats');
  });
});

describe('validateExportTarget', () => {
  it.each([
    '../index.js',
    './../style.css',
    './dist/../../index.js',
    './/types/index.d.ts',
    './D:/index.js',
    'D:/../index.js',
  ])('should reject invalid paths (%s)', (target) => {
    expect(() => validateExportTarget('.', target)).toThrow(
      `the target "${target}" of the "." subpath is outside the package root`,
    );
  });

  it('should check nested conditions and fallbacks but allow null', () => {
    const value = { import: [null, { types: './types/index.d.ts' }] };
    expect(() => validateExportTarget('.', value)).not.toThrow();
    expect(() =>
      validateExportTarget('.', { import: [null, { types: '../index.d.ts' }] }),
    ).toThrow();
  });
});
