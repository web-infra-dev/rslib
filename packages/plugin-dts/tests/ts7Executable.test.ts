import { describe, expect, onTestFinished, rs, test } from '@rstest/core';
import * as childProcess from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { emitDtsWithTs7Executable } from '../src/ts7Executable';
import * as utils from '../src/utils';

rs.mock('node:child_process', { spy: true });

// The rejection reports 'error'. Wait for 'close' before checking post-processing.
function waitForChildClose(): Promise<void> {
  const { spawn } = rs.requireActual<typeof childProcess>('node:child_process');
  return new Promise((resolve) => {
    rs.mocked(childProcess.spawn).mockImplementationOnce((...args) => {
      const child = spawn(...args);
      child.once('close', () => resolve());
      return child;
    });
  });
}

describe('emitDtsWithTs7Executable', () => {
  test('rejects with ENOENT and preserves existing declarations when tsgo is missing', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rslib-tsgo-'));

    onTestFinished(() => fs.rm(tempDir, { recursive: true, force: true }));
    const declarationDir = path.join(tempDir, 'dist');
    await fs.mkdir(declarationDir);
    await fs.writeFile(
      path.join(declarationDir, 'existing.d.ts'),
      'export {};',
    );
    const missingExecutable = path.join(tempDir, 'missing-tsgo');
    await fs.writeFile(
      path.join(tempDir, 'getExePath.js'),
      `module.exports = () => ${JSON.stringify(missingExecutable)};\n`,
    );

    const rewrite = rs.spyOn(utils, 'rewriteDtsExtensions');
    const closed = waitForChildClose();

    await expect(
      emitDtsWithTs7Executable(
        {
          configPath: path.join(tempDir, 'tsconfig.json'),
          tsConfigResult: { options: {} },
          declarationDir,
          name: 'esm',
          dtsExtension: '.d.cts',
          paths: {},
          redirect: { path: false, extension: false },
          rootDir: tempDir,
          cwd: tempDir,
          typescriptPath: path.join(tempDir, 'typescript.js'),
        },
        () => {},
      ),
    ).rejects.toMatchObject({ code: 'ENOENT' });
    await closed;
    expect(rewrite).not.toHaveBeenCalled();
    expect(await fs.readdir(declarationDir)).toEqual(['existing.d.ts']);
  });
});
