import { logger } from '@rsbuild/core';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import module from 'node:module';
import path from 'node:path';
import url from 'node:url';
import { readTypescriptVersion } from './backend';
import type { EmitDtsOptions } from './dts';
import type { TsconfigOptionsResult } from './types/internal';
import {
  color,
  getTimeCost,
  processDtsFiles,
  rewriteDtsExtensions,
} from './utils';

const logPrefixTsgo = color.dim('[tsgo]');
type EmitDtsExecutableOptions = EmitDtsOptions<TsconfigOptionsResult>;

type DtsExecutableCommand = {
  command: string;
  args: string[];
  displayCommand: string;
};

const getDtsExecutablePath = async (
  typescriptPath: string,
): Promise<string> => {
  try {
    const libPath = path.resolve(
      path.dirname(typescriptPath),
      './getExePath.js',
    );

    // handle Windows paths
    // On Windows, absolute paths must be valid file:// URLs
    const fileUrl =
      process.platform === 'win32' ? url.pathToFileURL(libPath).href : libPath;

    const mod = await import(fileUrl);
    // Newer TypeScript versions require Node modules; older versions ignore them.
    // https://github.com/microsoft/TypeScript/pull/64174
    return mod.default({ fs, module, path, url });
  } catch {
    throw new Error(
      'Failed to resolve the native TypeScript executable. `dts.tsgo` requires `typescript` >= 7.0.0.',
    );
  }
};

const resolveDtsExecutableCommand = async (
  args: string[],
  typescriptPath: string,
): Promise<DtsExecutableCommand> => {
  const dtsExecutableFile = await getDtsExecutablePath(typescriptPath);

  return {
    command: dtsExecutableFile,
    args,
    displayCommand: `${dtsExecutableFile} ${args.join(' ')}`,
  };
};

// TypeScript 7.1+ uses the API by default. For 7.0 and build mode, Rslib
// reruns the CLI on each Rspack rebuild. Omitting --watch lets us use the exit
// code to start declaration post-processing without parsing watch status messages.
const generateTsgoArgs = (
  configPath: string,
  declarationDir: string,
  build: boolean,
): string[] => {
  const args: string[] = [];

  if (build) {
    args.push('--build', configPath);
  } else {
    args.push('--project', configPath);
    args.push('--declarationDir', declarationDir);
  }

  args.push('--noEmit', 'false');
  args.push('--declaration');
  args.push('--emitDeclarationOnly');

  return args;
};

async function handleDiagnosticsAndProcessFiles(
  isWatch: boolean,
  hasErrors: boolean,
  tsConfigResult: TsconfigOptionsResult,
  configPath: string,
  bundle: boolean,
  cwd: string,
  declarationDir: string,
  dtsExtension: string,
  redirect: EmitDtsOptions<TsconfigOptionsResult>['redirect'],
  rootDir: string,
  paths: EmitDtsOptions<TsconfigOptionsResult>['paths'],
  banner?: string,
  footer?: string,
  name?: string,
): Promise<void> {
  await rewriteDtsExtensions(
    cwd,
    declarationDir,
    dtsExtension,
    bundle,
    tsConfigResult.options.declarationMap,
  );

  await processDtsFiles(
    bundle,
    cwd,
    declarationDir,
    dtsExtension,
    redirect,
    configPath,
    rootDir,
    paths,
    banner,
    footer,
  );

  if (hasErrors && !isWatch) {
    const error = new Error(
      `Failed to generate declaration files. ${color.dim(`(${name})`)}`,
    );
    // do not log the stack trace, diagnostic messages are enough
    error.stack = '';
    throw error;
  }
}

export async function emitDtsWithTs7Executable(
  options: EmitDtsExecutableOptions,
  _onComplete: (isSuccess: boolean) => void,
  bundle = false,
  isWatch = false,
  build = false,
): Promise<boolean> {
  const start = Date.now();
  const {
    configPath,
    tsConfigResult,
    declarationDir,
    name,
    dtsExtension,
    rootDir,
    banner,
    footer,
    paths,
    redirect,
    cwd,
    typescriptPath,
  } = options;

  const args = generateTsgoArgs(configPath, declarationDir, build);
  const [major = 0, minor = 0] = (readTypescriptVersion(typescriptPath) ?? '')
    .split('.')
    .map(Number);
  if (
    tsConfigResult.contentMappers?.length &&
    (major > 7 || (major === 7 && minor >= 1))
  ) {
    args.push('--runExternalCode');
  }
  const dtsExecutableCommand = await resolveDtsExecutableCommand(
    args,
    typescriptPath!,
  );

  logger.debug(
    logPrefixTsgo,
    `Running: ${dtsExecutableCommand.displayCommand}`,
  );

  return new Promise((resolve, reject) => {
    const childProcess = spawn(
      dtsExecutableCommand.command,
      [
        ...dtsExecutableCommand.args,
        // Required parameter to enable colored stdout
        '--pretty',
      ],
      {
        cwd,
        stdio: ['inherit', 'pipe', 'pipe'],
      },
    );

    let hasErrors = false;

    // Without a listener, a failed spawn (e.g. ENOENT/EACCES) emits an
    // unhandled 'error' event that crashes the process instead of rejecting.
    childProcess.on('error', (error) => {
      reject(error);
    });

    childProcess.stdout?.on('data', (data) => {
      const output = data.toString();
      const lines = output.split('\n');
      for (const line of lines) {
        if (line.trim()) {
          // Reset color for each line to avoid color bleed
          logger.log(color.reset(`${logPrefixTsgo} ${line}`));
        }
      }
    });

    childProcess.stderr?.on('data', (data) => {
      const output = data.toString();
      const lines = output.split('\n').filter((line: string) => line.trim());
      for (const line of lines) {
        logger.error(logPrefixTsgo, line);
      }
    });

    childProcess.on('close', async (code) => {
      // A failed spawn also emits 'close', but produced no declarations.
      if (childProcess.pid === undefined) return;

      try {
        if (code !== 0) {
          hasErrors = true;
        }

        await handleDiagnosticsAndProcessFiles(
          isWatch,
          hasErrors,
          tsConfigResult,
          configPath,
          bundle,
          cwd,
          declarationDir,
          dtsExtension,
          redirect,
          rootDir,
          paths,
          banner,
          footer,
          name,
        );

        if (!hasErrors) {
          if (bundle) {
            logger.info(
              `declaration files prepared with tsgo in ${getTimeCost(start)} ${color.dim(`(${name})`)}`,
            );
          } else {
            logger.ready(
              `declaration files generated with tsgo in ${getTimeCost(start)} ${color.dim(`(${name})`)}`,
            );
          }
        }

        resolve(hasErrors);
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  });
}
