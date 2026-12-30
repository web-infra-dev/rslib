import type * as ApiExtractor from '@microsoft/api-extractor';
import { logger } from '@rsbuild/core';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { PreparedDtsContext } from './dts';
import type { DtsEntry, DtsGenOptions } from './types/internal';
import { addBannerAndFooter, color, getTimeCost } from './utils';

const logPrefixApiExtractor = color.dim('[api-extractor]');

export type BundleOptions = {
  name: string;
  cwd: string;
  distPath: string;
  dtsExtension: string;
  banner?: string;
  footer?: string;
  dtsEntry: DtsEntry[];
  compiler: ApiExtractor.IConfigCompiler;
  bundledPackages?: string[];
};

/**
 * TypeScript preserves aliases in declarations, so API Extractor may follow
 * them back to source files. Prefer emitted declarations for aliases under
 * `rootDir` unless `dts.bundle.tsconfigPath` or non-empty `rootDirs` is set.
 */
export function getBundleCompiler(
  { cwd, tsconfigPath, bundleTsconfigPath, tsConfigResult }: DtsGenOptions,
  { rootDir, declarationDir, paths }: PreparedDtsContext,
): ApiExtractor.IConfigCompiler {
  const tsconfigFilePath = resolve(cwd, bundleTsconfigPath ?? tsconfigPath);
  const { baseUrl, pathsBasePath, rootDirs } = tsConfigResult.options;
  const entries = Object.entries(paths);
  if (bundleTsconfigPath !== undefined || rootDirs?.length || !entries.length) {
    return { tsconfigFilePath };
  }

  const base = resolve(
    dirname(tsconfigFilePath),
    baseUrl ?? (typeof pathsBasePath === 'string' ? pathsBasePath : '.'),
  );
  const bundlePaths: Record<string, string[]> = {};
  for (const [key, targets] of entries) {
    bundlePaths[key] = targets.flatMap((target) => {
      const source = resolve(base, target);
      if (/\.d\.[cm]?ts$/.test(source)) return [source];

      const file = relative(rootDir, source);
      if (file === '..' || file.startsWith(`..${sep}`) || isAbsolute(file)) {
        return [source];
      }

      return [resolve(declarationDir, file), source];
    });
  }

  return {
    overrideTsconfig: {
      extends: tsconfigFilePath,
      compilerOptions: { paths: bundlePaths },
    },
  };
}

export async function bundleDts(options: BundleOptions): Promise<void> {
  let apiExtractor: typeof ApiExtractor | undefined;
  try {
    apiExtractor = await import('@microsoft/api-extractor');
  } catch {
    const error = new Error(
      `${color.cyan('@microsoft/api-extractor')} is required when ${color.cyan('dts.bundle')} is set to ${color.cyan('true')}, please make sure it is installed. You could check https://rslib.rs/guide/advanced/dts#how-to-generate-declaration-files-in-rslib for more details.`,
    );
    // do not log the stack trace, it is not helpful for users
    error.stack = '';
    throw error;
  }

  const { Extractor, ExtractorConfig, ExtractorLogLevel } = apiExtractor;
  const {
    name,
    cwd,
    distPath,
    dtsExtension,
    banner,
    footer,
    dtsEntry,
    compiler,
    bundledPackages = [],
  } = options;

  try {
    await Promise.all(
      dtsEntry.map(async (entry) => {
        const start = Date.now();
        const untrimmedFilePath = join(
          cwd,
          relative(cwd, distPath),
          `${entry.name}${dtsExtension}`,
        );

        const mainEntryPointFilePath = entry.path;

        const internalConfig = {
          mainEntryPointFilePath,
          bundledPackages,
          dtsRollup: {
            enabled: true,
            untrimmedFilePath,
          },
          compiler,
          projectFolder: cwd,
        };

        const extractorConfig = ExtractorConfig.prepare({
          configObject: internalConfig,
          configObjectFullPath: undefined,
          packageJsonFullPath: join(cwd, 'package.json'),
        });

        const extractorResult: ApiExtractor.ExtractorResult = Extractor.invoke(
          extractorConfig,
          {
            localBuild: true,
            messageCallback(message) {
              /**
               * message.text is readonly, we can not add prefix
               * do not log below two cases
               * 1. Analysis will use the bundled TypeScript version 5.7.3
               * 2. The target project appears to use TypeScript 5.8.2 which is newer than the bundled compiler engine; consider upgrading API Extractor.
               */
              if (
                message.messageId === 'console-compiler-version-notice' ||
                message.messageId === 'console-preamble'
              ) {
                message.logLevel = ExtractorLogLevel.None;
              }
            },
          },
        );

        if (!extractorResult.succeeded) {
          throw new Error(`API Extractor error. ${color.dim(`(${name})`)}`);
        }

        await addBannerAndFooter(untrimmedFilePath, banner, footer);

        logger.ready(
          `declaration files bundled successfully: ${color.cyan(relative(cwd, untrimmedFilePath))} in ${getTimeCost(start)} ${color.dim(`(${name})`)}`,
        );
      }),
    );
  } catch (e) {
    const message = e instanceof Error ? e.message : e;
    const error = new Error(
      `${logPrefixApiExtractor} ${message} ${color.dim(`(${name})`)}`,
    );
    // do not log the stack trace, it is not helpful for users
    error.stack = '';
    throw error;
  }
}
