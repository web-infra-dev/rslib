import { describe, expect, test } from '@rstest/core';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { emitDtsWithTs7Executable } from '../src/ts7Executable';

describe('emitDtsWithTs7Executable', () => {
  test('should reject when the native executable fails to spawn', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rslib-tsgo-'));

    try {
      const missingExecutable = path.join(tempDir, 'missing-tsgo');
      await fs.writeFile(
        path.join(tempDir, 'getExePath.js'),
        `module.exports = () => ${JSON.stringify(missingExecutable)};\n`,
      );

      await expect(
        emitDtsWithTs7Executable(
          {
            configPath: path.join(tempDir, 'tsconfig.json'),
            tsConfigResult: { options: {} },
            declarationDir: path.join(tempDir, 'dist'),
            name: 'esm',
            dtsExtension: '.d.ts',
            rootDir: tempDir,
            cwd: tempDir,
            typescriptPath: path.join(tempDir, 'typescript.js'),
          } as any,
          () => {},
        ),
      ).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });
});
