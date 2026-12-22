import { describe, expect, onTestFinished, test } from '@rstest/core';
import fse from 'fs-extra';
import path from 'node:path';
import { stripVTControlCharacters as stripAnsi } from 'node:util';
import {
  expectBuildEnd,
  expectFile,
  expectFileWithContent,
  expectPoll,
  runCli,
} from 'test-helper';

describe('build --watch command', async () => {
  test('should restart when config changes', async () => {
    const distPath = path.join(__dirname, 'dist');
    const dist1Path = path.join(__dirname, 'dist-1');
    fse.removeSync(distPath);
    fse.removeSync(dist1Path);
    const distEsmIndexFile = path.join(__dirname, 'dist/esm/index.js');
    const dist1EsmIndexFile = path.join(__dirname, 'dist-1/esm/index.js');

    const tempConfigFile = path.join(__dirname, 'test-temp-rslib.config.mjs');
    fse.outputFileSync(
      tempConfigFile,
      `import { defineConfig } from '@rslib/core';
import { generateBundleEsmConfig } from 'test-helper';

export default defineConfig({
  lib: [generateBundleEsmConfig()],
});
  `,
    );

    const cliProcess = runCli(`build --watch -c ${tempConfigFile}`, {
      cwd: __dirname,
    });

    onTestFinished(() => {
      cliProcess.child.kill();
      fse.removeSync(tempConfigFile);
      fse.removeSync(distPath);
      fse.removeSync(dist1Path);
    });

    await expectFile(distEsmIndexFile);
    await expectPoll(() =>
      stripAnsi(cliProcess.stdout()).includes(
        'build completed, watching for changes',
      ),
    ).toBeTruthy();

    fse.outputFileSync(
      tempConfigFile,
      `import { defineConfig } from '@rslib/core';
import { generateBundleEsmConfig } from 'test-helper';

export default defineConfig({
  lib: [generateBundleEsmConfig({
   output: {
      distPath: './dist-1/esm',
    },
  })],
});
  `,
    );

    await expectFile(dist1EsmIndexFile);

    expect(stripAnsi(cliProcess.stdout())).toContain(
      'restarting build as test-temp-rslib.config.mjs changed',
    );
  });
});

describe('build --watch should handle add / change / unlink', async () => {
  test('basic', async () => {
    const tempDir = path.join(__dirname, 'test-temp-entries');
    const tempSrcPath = path.join(tempDir, 'src/utils');
    const tempConfigFile = path.join(__dirname, 'test-temp-rslib.config.mjs');
    await fse.remove(tempDir);
    await fse.remove(path.join(__dirname, 'dist'));
    await fse.remove(tempConfigFile);

    await fse.copy(path.join(__dirname, 'src'), tempSrcPath);
    fse.outputFileSync(
      tempConfigFile,
      `import { defineConfig } from '@rslib/core';
import { generateBundleEsmConfig } from 'test-helper';

export default defineConfig({
  lib: [
    generateBundleEsmConfig({
      bundle: false,
    }),
  ],
  source: {
    entry: {
      index: ['./test-temp-entries/src/**', './test-temp-entries/generated/**'],
    },
  },
  performance: {
    printFileSize: false,
  },
});
`,
    );

    const srcIndexFile = path.join(tempSrcPath, 'index.ts');
    const srcFooFile = path.join(tempSrcPath, 'foo.ts');
    const srcFoo2File = path.join(tempSrcPath, 'foo2.ts');
    const distPath = path.join(__dirname, 'dist/esm');
    const distIndexFile = path.join(distPath, 'index.js');
    const distFooFile = path.join(distPath, 'foo.js');
    const distFoo2File = path.join(distPath, 'foo2.js');

    const { child } = runCli(`build --watch -c ${tempConfigFile}`, {
      cwd: __dirname,
    });
    onTestFinished(() => {
      child.kill();
    });
    await expectFileWithContent(distIndexFile, 'index');

    fse.outputFileSync(srcFooFile, `export const foo = 'foo';`);
    await expectBuildEnd(child);
    await expectFileWithContent(distFooFile, `'foo'`);

    fse.outputFileSync(srcFoo2File, `export const foo2 = 'foo2';`);
    await expectBuildEnd(child);
    await expectFileWithContent(distFoo2File, 'foo2');

    const content1 = await fse.readFile(distFooFile, 'utf-8');
    expect(content1!).toMatchInlineSnapshot(`
      "const foo = 'foo';
      export { foo };
      "
    `);
    const content2 = await fse.readFile(distFoo2File, 'utf-8');
    expect(content2!).toMatchInlineSnapshot(`
      "const foo2 = 'foo2';
      export { foo2 };
      "
    `);

    // unlink
    // Following "change" cases won't succeed if error is thrown in this step.
    fse.removeSync(srcIndexFile);

    // change
    fse.outputFileSync(srcFooFile, `export const foo1 = 'foo1';`);
    await expectBuildEnd(child);
    await expectFileWithContent(distFooFile, 'foo1');
    const content3 = await fse.readFile(distFooFile, 'utf-8');
    expect(content3!).toMatchInlineSnapshot(`
      "const foo1 = 'foo1';
      export { foo1 };
      "
    `);

    // New entries outside the initial outBase (src/utils).
    await fse.outputFile(
      path.join(tempDir, 'src/ui/button.ts'),
      'export const button = 1',
    );
    await expectFileWithContent(path.join(distPath, 'ui/button.js'), 'button');

    await fse.outputFile(
      path.join(tempDir, 'generated/client.ts'),
      'export const client = 1',
    );
    await expectFileWithContent(
      path.join(distPath, 'generated/client.js'),
      'client',
    );
  });
});
