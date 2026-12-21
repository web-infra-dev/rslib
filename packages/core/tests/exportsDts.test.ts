import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it, rs } from '@rstest/core';
import {
  type DeclarationFile,
  findDeclarationFile,
  resolveDtsDistPath,
} from '../src/exports/dts';
import { type CollectedEntry, generateExports } from '../src/exports/generate';
import type { RequireKey, RsbuildConfigWithLibInfo } from '../src/types';

rs.mock('rslog');

type LibInfo = RequireKey<RsbuildConfigWithLibInfo, 'id'>;

const findWithFiles = async (
  jsFile: string,
  files: string[],
  dtsDistPath = 'dist',
) => {
  const root = await mkdtemp(path.join(tmpdir(), 'rslib-exports-dts-'));
  try {
    for (const file of files) {
      await mkdir(path.dirname(path.join(root, file)), { recursive: true });
      await writeFile(path.join(root, file), '');
    }
    return findDeclarationFile({
      jsFile,
      root,
      outputPath: path.join(root, 'dist'),
      dtsDistPath: path.join(root, dtsDistPath),
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
};

describe('findDeclarationFile', () => {
  it.each([
    ['dist/index.js', 'dist/index.d.ts'],
    ['dist/index.jsx', 'dist/index.d.ts'],
    ['dist/index.mjs', 'dist/index.d.mts'],
    ['dist/index.cjs', 'dist/index.d.cts'],
  ])('should find the matched declaration file of %s', async (jsFile, file) => {
    expect(await findWithFiles(jsFile, [file])).toEqual({
      file,
      matched: true,
    });
  });

  it('should prefer the matched declaration file', async () => {
    expect(
      await findWithFiles('dist/index.mjs', [
        'dist/index.d.ts',
        'dist/index.d.mts',
      ]),
    ).toEqual({ file: 'dist/index.d.mts', matched: true });
  });

  it('should fall back to a declaration file with another extension', async () => {
    expect(await findWithFiles('dist/index.cjs', ['dist/index.d.ts'])).toEqual({
      file: 'dist/index.d.ts',
      matched: false,
    });
  });

  it('should return undefined when no declaration file exists', async () => {
    expect(await findWithFiles('dist/index.js', [])).toBeUndefined();
  });

  it('should find the declaration file in another directory as unmatched', async () => {
    expect(
      await findWithFiles(
        'dist/utils/numbers.js',
        ['dist/types/utils/numbers.d.ts'],
        'dist/types',
      ),
    ).toEqual({ file: 'dist/types/utils/numbers.d.ts', matched: false });
  });

  it('should look up next to the output when declaration files are emitted to the output directory', async () => {
    expect(
      await findWithFiles('dist/index.js', ['dist/index.d.ts'], 'dist'),
    ).toEqual({ file: 'dist/index.d.ts', matched: true });
  });
});

describe('resolveDtsDistPath', () => {
  const resolveWithFiles = async (
    files: Record<string, unknown>,
    options: { cwd?: string; distPath?: string; tsconfigPath?: string } = {},
  ) => {
    const root = await mkdtemp(path.join(tmpdir(), 'rslib-exports-dts-'));
    try {
      for (const [file, content] of Object.entries(files)) {
        await mkdir(path.dirname(path.join(root, file)), { recursive: true });
        await writeFile(path.join(root, file), JSON.stringify(content));
      }
      const cwd = path.join(root, options.cwd ?? '');
      const tsconfigPath =
        options.tsconfigPath && path.isAbsolute(options.tsconfigPath)
          ? path.join(root, options.tsconfigPath)
          : options.tsconfigPath;
      const dtsDistPath = resolveDtsDistPath({
        root: cwd,
        distPath: options.distPath,
        tsconfigPath,
        outputPath: path.join(cwd, 'dist'),
      });
      return path.relative(root, dtsDistPath).replaceAll(path.sep, '/');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  };

  it('should prefer dts.distPath', async () => {
    expect(
      await resolveWithFiles(
        { 'tsconfig.json': { compilerOptions: { declarationDir: 'types' } } },
        { distPath: './dist/types' },
      ),
    ).toBe('dist/types');
  });

  it('should use declarationDir relative to the tsconfig that sets it', async () => {
    expect(
      await resolveWithFiles({
        'tsconfig.json': { extends: './configs/tsconfig.base.json' },
        'configs/tsconfig.base.json': {
          compilerOptions: { declarationDir: '../dist/types' },
        },
      }),
    ).toBe('dist/types');
  });

  it('should read the tsconfig from source.tsconfigPath', async () => {
    expect(
      await resolveWithFiles(
        {
          'tsconfig.json': { compilerOptions: { declarationDir: 'types' } },
          'tsconfig.build.json': {
            compilerOptions: { declarationDir: 'dist/types' },
          },
        },
        { tsconfigPath: 'tsconfig.build.json' },
      ),
    ).toBe('dist/types');
  });

  it('should read the tsconfig from an absolute source.tsconfigPath', async () => {
    expect(
      await resolveWithFiles(
        {
          'configs/tsconfig.json': {
            compilerOptions: { declarationDir: '../dist/types' },
          },
        },
        { tsconfigPath: '/configs/tsconfig.json' },
      ),
    ).toBe('dist/types');
  });

  it('should search for the tsconfig in parent directories', async () => {
    expect(
      await resolveWithFiles(
        { 'tsconfig.json': { compilerOptions: { declarationDir: 'types' } } },
        { cwd: 'packages/foo' },
      ),
    ).toBe('types');
  });

  it('should fall back to the output directory', async () => {
    expect(
      await resolveWithFiles({ 'tsconfig.json': { compilerOptions: {} } }),
    ).toBe('dist');
  });
});

describe('generateExports with declaration files', () => {
  const createLibInfo = (
    id: string,
    format: LibInfo['format'],
    dts?: LibInfo['dts'],
  ): LibInfo => ({
    id,
    format,
    dts: dts ?? false,
    bundle: true,
    config: {} as unknown as LibInfo['config'],
  });

  const entry = (
    jsFile: string,
    declaration?: DeclarationFile,
  ): CollectedEntry => ({
    entryName: 'index',
    js: { file: jsFile, name: jsFile.replace(/^dist\/(esm\/|cjs\/)?/, '') },
    declaration,
    sourceFiles: [],
  });

  const generate = (
    libInfos: LibInfo[],
    collected: Record<string, CollectedEntry[]>,
  ) =>
    generateExports({
      libInfos,
      collected: new Map(Object.entries(collected)),
      options: {},
    }).exports;

  it.each([
    { dir: 'dist', matched: true },
    { dir: 'types', matched: false },
  ])(
    'should emit types for both formats when .mjs has a .d.ts file in $dir',
    ({ dir, matched }) => {
      const exportsField = generate(
        [createLibInfo('esm', 'esm', true), createLibInfo('cjs', 'cjs', true)],
        {
          esm: [
            entry('dist/index.mjs', {
              file: `${dir}/index.d.ts`,
              matched: false,
            }),
          ],
          cjs: [
            entry('dist/index.cjs', { file: `${dir}/index.d.cts`, matched }),
          ],
        },
      );

      expect(exportsField).toEqual({
        '.': {
          import: { types: `./${dir}/index.d.ts`, default: './dist/index.mjs' },
          require: {
            types: `./${dir}/index.d.cts`,
            default: './dist/index.cjs',
          },
        },
      });
    },
  );

  it('should share a declaration when both formats use the same file', () => {
    const exportsField = generate(
      [createLibInfo('esm', 'esm', true), createLibInfo('cjs', 'cjs', true)],
      {
        esm: [
          entry('dist/esm/index.js', {
            file: 'dist/esm/index.d.ts',
            matched: true,
          }),
        ],
        cjs: [
          entry('dist/cjs/index.cjs', {
            file: 'dist/esm/index.d.ts',
            matched: false,
          }),
        ],
      },
    );

    expect(Object.keys(exportsField['.']!)).toEqual([
      'types',
      'import',
      'require',
    ]);
    expect(exportsField).toEqual({
      '.': {
        types: './dist/esm/index.d.ts',
        import: './dist/esm/index.js',
        require: './dist/cjs/index.cjs',
      },
    });
  });

  it('should share the declaration file of the only lib that emits declaration files', () => {
    expect(
      generate(
        [createLibInfo('esm', 'esm', true), createLibInfo('cjs', 'cjs')],
        {
          esm: [
            entry('dist/index.mjs', {
              file: 'dist/index.d.ts',
              matched: false,
            }),
          ],
          cjs: [entry('dist/index.js')],
        },
      ),
    ).toEqual({
      '.': {
        types: './dist/index.d.ts',
        import: './dist/index.mjs',
        require: './dist/index.js',
      },
    });
  });

  it('should share a matching CJS declaration when ESM emits none', () => {
    const exportsField = generate(
      [createLibInfo('esm', 'esm'), createLibInfo('cjs', 'cjs', true)],
      {
        esm: [entry('dist/index.mjs')],
        cjs: [
          entry('dist/index.js', { file: 'dist/index.d.ts', matched: true }),
        ],
      },
    );

    expect(exportsField['.']).toEqual({
      types: './dist/index.d.ts',
      import: './dist/index.mjs',
      require: './dist/index.js',
    });
  });

  it('should throw when a lib has no declaration file for any output', () => {
    expect(() =>
      generate([createLibInfo('esm', 'esm', true)], {
        esm: [entry('dist/index.js')],
      }),
    ).toThrow(
      'no declaration files were found for the outputs of the following libs that emit declaration files: "esm"',
    );
  });

  it('should skip the types condition without declaration files when abortOnError is disabled', () => {
    expect(
      generate([createLibInfo('esm', 'esm', { abortOnError: false })], {
        esm: [entry('dist/index.js')],
      }),
    ).toEqual({ '.': './dist/index.js' });
  });

  it('should not add a types condition to subpaths without declaration files', () => {
    expect(
      generate([createLibInfo('esm', 'esm', true)], {
        esm: [
          entry('dist/index.js', {
            file: 'dist/index.d.ts',
            matched: true,
          }),
          {
            entryName: 'assets/logo',
            js: { file: 'dist/assets/logo.js', name: 'assets/logo.js' },
            sourceFiles: [],
          },
        ],
      }),
    ).toEqual({
      '.': './dist/index.js',
      './assets/logo': './dist/assets/logo.js',
    });
  });

  it('should not check libs without declaration files', () => {
    expect(
      generate([createLibInfo('esm', 'esm')], {
        esm: [entry('dist/index.js')],
      }),
    ).toEqual({ '.': './dist/index.js' });
  });
});
