import { describe, expect, test } from '@rstest/core';
import type { CommonOptions } from '../src/cli/commands';
import { applyCliOptions, parseEntryOption } from '../src/cli/init';
import type { RslibConfig } from '../src/types';

describe('parseEntryOption', () => {
  test('returns undefined when entries are missing or empty', () => {
    expect(parseEntryOption()).toBeUndefined();
    expect(parseEntryOption([])).toBeUndefined();
    expect(parseEntryOption(['', '   '])).toBeUndefined();
  });

  test('parses named entries with explicit keys', () => {
    const result = parseEntryOption([
      ' main = ./src/main.ts ',
      'entry=./src/entry.ts',
    ]);

    expect(result).toEqual({
      main: './src/main.ts',
      entry: './src/entry.ts',
    });
  });

  test('uses basename as key and handles conflicts with index suffix', () => {
    const result = parseEntryOption([
      './src/utils.ts', // unique basename
      './src/extra.js', // unique basename
      './components/Button.tsx', // unique basename
      './src/index.ts', // conflicts with other index files
      './pages/index.tsx', // conflicts with other index files
      './lib/index.js', // conflicts with other index files
      './src/home.ts', // conflicts with other home file
      'custom=./pages/custom.tsx', // explicit key (not affected by conflicts)
      './lib/home.js', // conflicts with other home file
    ]);

    expect(result).toEqual({
      utils: './src/utils.ts',
      extra: './src/extra.js',
      Button: './components/Button.tsx',
      index0: './src/index.ts',
      index1: './pages/index.tsx',
      index2: './lib/index.js',
      home0: './src/home.ts',
      custom: './pages/custom.tsx',
      home1: './lib/home.js',
    });
  });

  test('does not overwrite entries whose names match an automatic suffix', () => {
    const result = parseEntryOption([
      './reports/index.ts',
      'index1=./src/public.ts',
      './pages/index.ts',
      './src/index0.ts',
    ]);

    expect(result).toEqual({
      index0: './src/index0.ts',
      index1: './src/public.ts',
      index2: './reports/index.ts',
      index3: './pages/index.ts',
    });
  });

  test('assigns a suffix to an automatic name reserved by an explicit entry', () => {
    const result = parseEntryOption(['./src/main.ts', 'main=./lib/main.ts']);

    expect(result).toEqual({
      main0: './src/main.ts',
      main: './lib/main.ts',
    });
  });

  test('mixed named and unnamed entries with trimming', () => {
    const result = parseEntryOption([
      ' main = ./src/main.ts ',
      ' ./src/utils.ts ',
      'entry=./src/entry.ts',
      './src/extra.ts',
    ]);

    expect(result).toEqual({
      main: './src/main.ts',
      utils: './src/utils.ts',
      entry: './src/entry.ts',
      extra: './src/extra.ts',
    });
  });
});

describe('applyCliOptions', () => {
  test('applies CLI flags to the implicit default library', () => {
    const config = {
      source: {},
      output: {},
    } as RslibConfig;

    const options = {
      format: 'cjs',
      entry: ['index=src/index.ts'],
      dts: true,
    } as CommonOptions;

    applyCliOptions(config, options, '/abs/root');

    expect(config.lib).toEqual([
      {
        dts: true,
        format: 'cjs',
        output: {},
        source: {
          entry: {
            index: 'src/index.ts',
          },
        },
      },
    ]);
  });

  test('keeps CLI entry objects independent across libraries', () => {
    const config: RslibConfig = {
      lib: [{ format: 'esm' }, { format: 'cjs' }],
    };
    const options = { entry: ['index=src/index.ts'] } as CommonOptions;

    applyCliOptions(config, options, '/abs/root');

    const esmEntry = config.lib?.[0]?.source?.entry;
    const cjsEntry = config.lib?.[1]?.source?.entry;
    expect(esmEntry).toEqual({ index: 'src/index.ts' });
    expect(cjsEntry).toEqual(esmEntry);
    expect(cjsEntry).not.toBe(esmEntry);

    esmEntry!.index = 'src/changed.ts';
    expect(cjsEntry?.index).toBe('src/index.ts');
  });

  test('does not apply CLI flags to null lib field as implicit default library', () => {
    const config = {
      lib: null,
    } as unknown as RslibConfig;

    const options = {
      format: 'cjs',
    } as CommonOptions;

    expect(() => applyCliOptions(config, options, '/abs/root')).toThrow();
  });

  test('applies CLI flags to the config and its libraries', () => {
    const config = {
      root: '/initial',
      logLevel: 'info',
      lib: [
        {
          format: 'esm',
          bundle: true,
          autoExtension: true,
          autoExternal: true,
          dts: false,
          syntax: 'esnext',
          source: {
            existing: true,
            entry: {
              index: './src/old.ts',
            },
          },
          output: {
            target: 'web',
            minify: false,
            cleanDistPath: true,
            externals: ['lodash'],
            distPath: {
              keep: 'value',
            },
          },
        },
      ],
      source: {},
      output: {},
    } as unknown as RslibConfig;

    const options = {
      root: './custom',
      logLevel: 'error',
      format: 'cjs',
      bundle: false,
      tsconfig: './tsconfig.build.json',
      entry: [' main=src/main.ts ', ' src/utils.ts ', 'src/extra.ts'],
      syntax: ['node 18'],
      dts: true,
      autoExtension: false,
      autoExternal: false,
      target: 'node',
      minify: true,
      clean: false,
      externals: ['react', '', 'lodash'],
      distPath: 'dist/custom',
      exports: true,
    } as CommonOptions;

    const libBefore = config.lib![0]!;
    const outputBefore = libBefore.output;

    applyCliOptions(config, options, '/abs/custom');

    expect(config.root).toBe('/abs/custom');
    expect(config.logLevel).toBe('error');
    expect(config.exports).toBe(true);

    const lib = config.lib![0]!;
    expect(lib.format).toBe('cjs');
    expect(lib.bundle).toBe(false);
    expect(lib.dts).toBe(true);
    expect(lib.autoExtension).toBe(false);
    expect(lib.output?.autoExternal).toBe(false);
    expect(lib.syntax).toEqual(['node 18']);
    expect(lib.source?.tsconfigPath).toBe('./tsconfig.build.json');
    expect(lib.source?.entry).toEqual({
      main: 'src/main.ts',
      utils: 'src/utils.ts',
      extra: 'src/extra.ts',
    });

    expect(lib.output).toBe(outputBefore);
    expect(lib.output?.target).toBe('node');
    expect(lib.output?.minify).toBe(true);
    expect(lib.output?.cleanDistPath).toBe(false);
    expect(lib.output?.externals).toEqual(['react', 'lodash']);
    expect(lib.output?.distPath).toEqual({
      keep: 'value',
      root: 'dist/custom',
    });
  });
});
