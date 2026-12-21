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
    format: 'esm' | 'cjs',
    dts: LibInfo['dts'],
  ): LibInfo => ({
    id: format,
    format,
    dts,
    bundle: true,
    config: {} as unknown as LibInfo['config'],
  });

  const entry = (
    jsFile: string,
    declaration?: DeclarationFile,
  ): CollectedEntry => ({
    entryName: 'index',
    js: { file: jsFile, name: path.basename(jsFile) },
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

  const generateDual = (esm: CollectedEntry, cjs: CollectedEntry) =>
    generate(
      [
        createLibInfo('esm', Boolean(esm.declaration)),
        createLibInfo('cjs', Boolean(cjs.declaration)),
      ],
      { esm: [esm], cjs: [cjs] },
    )['.']!;

  it('should keep separate declarations when .mjs has a .d.ts file', () => {
    const result = generateDual(
      entry('dist/index.mjs', { file: 'types/index.d.ts', matched: false }),
      entry('dist/index.cjs', { file: 'types/index.d.cts', matched: false }),
    );

    expect(result).toEqual({
      import: { types: './types/index.d.ts', default: './dist/index.mjs' },
      require: { types: './types/index.d.cts', default: './dist/index.cjs' },
    });
  });

  const matched = { file: 'dist/index.d.ts', matched: true };
  const unmatched = { file: 'dist/index.d.ts', matched: false };

  it.each([
    { source: 'ESM only', esm: unmatched, cjs: undefined },
    { source: 'CJS only', esm: undefined, cjs: matched },
    { source: 'both formats', esm: unmatched, cjs: matched },
  ])('should share a single declaration from $source', ({ esm, cjs }) => {
    const result = generateDual(
      entry('dist/index.mjs', esm),
      entry('dist/index.js', cjs),
    );

    expect(Object.keys(result)).toEqual(['types', 'import', 'require']);
    expect(result).toEqual({
      types: './dist/index.d.ts',
      import: './dist/index.mjs',
      require: './dist/index.js',
    });
  });

  it('should throw when a lib has no declaration file for any output', () => {
    expect(() =>
      generate([createLibInfo('esm', true)], {
        esm: [entry('dist/index.js')],
      }),
    ).toThrow(
      'no declaration files were found for the outputs of the following libs that emit declaration files: "esm"',
    );
  });

  it.each([{ dts: false }, { dts: { abortOnError: false } }])(
    'should allow missing declarations with dts set to $dts',
    ({ dts }) => {
      expect(
        generate([createLibInfo('esm', dts)], {
          esm: [entry('dist/index.js')],
        }),
      ).toEqual({ '.': './dist/index.js' });
    },
  );

  it('should not add a types condition to subpaths without declaration files', () => {
    expect(
      generate([createLibInfo('esm', true)], {
        esm: [
          entry('dist/index.js', matched),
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
});
