import { logger } from '@rsbuild/core';
import { expect, onTestFinished, rs, test } from '@rstest/core';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, normalize } from 'node:path';
import type { FileWatcherCallback } from 'typescript6-api';
import { emitDtsWithOldApi } from '../src/apiOld';
import { loadTypescript } from '../src/utils';

async function startBuildWatch() {
  const cwd = await mkdtemp(join(tmpdir(), 'rslib-build-watch-'));
  const typescriptPath = createRequire(import.meta.url).resolve(
    'typescript6-api',
  );
  const ts = loadTypescript(cwd, typescriptPath);
  // Deliver source edits directly to the solution builder's file watchers.
  const watchers = new Set<{ file: string; callback: FileWatcherCallback }>();
  rs.spyOn(ts.sys, 'watchFile').mockImplementation((file, callback) => {
    const watcher = { file, callback };
    watchers.add(watcher);
    return { close: () => watchers.delete(watcher) };
  });
  rs.spyOn(ts.sys, 'watchDirectory').mockImplementation(() => ({ close() {} }));
  onTestFinished(() => rm(cwd, { recursive: true, force: true }));
  async function edit(file: string, contents: string) {
    await writeFile(file, contents);
    const matching = [...watchers].filter(
      (watcher) => normalize(watcher.file) === file,
    );
    expect(matching.length).toBeGreaterThan(0);
    for (const watcher of matching) {
      watcher.callback(watcher.file, ts.FileWatcherEventKind.Changed);
    }
  }

  const main = join(cwd, 'index.ts');
  const reference = join(cwd, 'lib/index.ts');
  const configPath = join(cwd, 'tsconfig.json');
  const config = {
    compilerOptions: {
      composite: true,
      outDir: 'dist',
      types: [],
      skipLibCheck: true,
    },
    files: ['index.ts'],
  };
  await mkdir(join(cwd, 'lib'));
  await writeFile(reference, 'export const value = 1;');
  await writeFile(main, 'export { value } from "./lib";');
  await writeFile(join(cwd, 'lib/tsconfig.json'), JSON.stringify(config));
  const rootConfig = { ...config, references: [{ path: './lib' }] };
  await writeFile(configPath, JSON.stringify(rootConfig));
  const tsConfigResult = ts.parseJsonConfigFileContent(
    rootConfig,
    ts.sys,
    cwd,
    {},
    configPath,
  );

  const summaries: string[] = [];
  for (const level of ['info', 'error'] as const) {
    rs.spyOn(logger, level).mockImplementation((...args) => {
      const match = /Found (\d+) errors?\./.exec(args.join(' '));
      if (match) summaries.push(`${level} ${match[1]}`);
    });
  }
  const onComplete = rs.fn();
  await emitDtsWithOldApi(
    {
      cwd,
      name: 'test',
      configPath,
      tsConfigResult,
      declarationDir: join(cwd, 'dist'),
      rootDir: cwd,
      dtsExtension: '.d.ts',
      paths: {},
      redirect: { path: false, extension: false },
      typescriptPath,
    },
    onComplete,
    false,
    true,
    true,
  );

  async function expectSummary(errors: number) {
    await expect.poll(() => summaries.length, { timeout: 10_000 }).toBe(1);
    expect(summaries.pop()).toBe(`${errors ? 'error' : 'info'} ${errors}`);
    expect(onComplete.mock.calls).toEqual(errors ? [] : [[true]]);
    onComplete.mockClear();
  }
  await expectSummary(0);
  return { main, reference, edit, expectSummary };
}

const oneError = 'export const a: number = false;';
const twoErrors = oneError + '\nexport const b: string = false;';

test('build watch reports 0, 1, 2 and then 0 errors', async () => {
  const { main, edit, expectSummary } = await startBuildWatch();
  await edit(main, oneError);
  await expectSummary(1);
  await edit(main, twoErrors);
  await expectSummary(2);
  await edit(main, 'export const a = 1;');
  await expectSummary(0);
});

test('build watch keeps reporting errors in an unchanged referenced project', async () => {
  const { main, reference, edit, expectSummary } = await startBuildWatch();
  await edit(reference, 'export const value = 1;\n' + twoErrors);
  await expectSummary(2);
  await edit(main, 'export { value as renamed } from "./lib";');
  await expectSummary(2);
  await edit(reference, 'export const value = 2;');
  await expectSummary(0);
});
