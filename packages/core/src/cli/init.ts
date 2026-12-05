import type { RestartFn, RsbuildEntry } from '@rsbuild/core';
import path from 'node:path';
import { createRslib } from '../createRslib';
import { loadConfig as baseLoadConfig } from '../loadConfig';
import type {
  LibConfig,
  RsbuildConfigOutputTarget,
  RslibConfig,
  RslibInstance,
} from '../types';
import { ensureAbsolutePath } from '../utils/helper';
import { logger } from '../utils/logger';
import type { BuildOptions, CommonOptions } from './commands';

export type CommandName = 'build' | 'inspect' | 'mf-dev';

const cliState: {
  command?: CommandName;
  options: CommonOptions;
} = {
  options: {} as CommonOptions,
};

export const initCliAction = (
  command: CommandName,
  options: CommonOptions,
): void => {
  if (!process.env.NODE_ENV) {
    process.env.NODE_ENV = command === 'mf-dev' ? 'development' : 'production';
  }

  cliState.command = command;
  cliState.options = options;
};

const getEnvDir = (cwd: string, envDir?: string) => {
  if (envDir) {
    return path.isAbsolute(envDir) ? envDir : path.resolve(cwd, envDir);
  }
  return cwd;
};

export const parseEntryOption = (
  entries?: string[],
): Record<string, string> | undefined => {
  if (!entries?.length) return undefined;

  const entryList: { key: string; value: string; explicit: boolean }[] = [];

  for (const rawEntry of entries) {
    const value = rawEntry?.trim();
    if (!value) continue;

    const equalIndex = value.indexOf('=');
    if (equalIndex > -1) {
      const name = value.slice(0, equalIndex).trim();
      const entryPath = value.slice(equalIndex + 1).trim();
      if (name && entryPath) {
        entryList.push({ key: name, value: entryPath, explicit: true });
        continue;
      }
    }

    const basename = path.basename(value, path.extname(value));
    entryList.push({ key: basename, value, explicit: false });
  }

  const automaticCounts = new Map<string, number>();
  const explicitKeys = new Set<string>();
  for (const { key, explicit } of entryList) {
    if (explicit) {
      explicitKeys.add(key);
    } else {
      automaticCounts.set(key, (automaticCounts.get(key) ?? 0) + 1);
    }
  }

  // Keep names that can be used as-is available for their original entries.
  const usedKeys = new Set(explicitKeys);
  for (const [key, count] of automaticCounts) {
    if (count === 1) usedKeys.add(key);
  }

  const nextIndex = new Map<string, number>();
  const parsed: Record<string, string> = {};

  for (const { key, value, explicit } of entryList) {
    let finalKey = key;
    const needsIndex =
      !explicit &&
      ((automaticCounts.get(key) ?? 0) > 1 || explicitKeys.has(key));
    if (needsIndex) {
      let index = nextIndex.get(key) ?? 0;
      do {
        finalKey = `${key}${index++}`;
      } while (usedKeys.has(finalKey));
      nextIndex.set(key, index);
      usedKeys.add(finalKey);
    }
    parsed[finalKey] = value;
  }

  return Object.keys(parsed).length ? parsed : undefined;
};

export const applyCliOptions = (
  config: RslibConfig,
  options: BuildOptions,
  root: string,
): void => {
  if (config.lib === undefined) {
    config.lib = [{} satisfies LibConfig];
  }

  if (options.root) {
    config.root = root;
  }

  if (options.logLevel) {
    config.logLevel = options.logLevel;
  }

  if (options.exports !== undefined) config.exports = options.exports;

  for (const lib of config.lib) {
    if (options.format !== undefined) lib.format = options.format;
    if (options.bundle !== undefined) lib.bundle = options.bundle;
    if (options.tsconfig !== undefined) {
      lib.source ||= {};
      lib.source.tsconfigPath = options.tsconfig;
    }
    const entry = parseEntryOption(options.entry);
    if (entry !== undefined) {
      lib.source ||= {};
      lib.source.entry = entry as RsbuildEntry;
    }
    const syntax = options.syntax;
    if (syntax !== undefined) lib.syntax = syntax;
    if (options.dts !== undefined) lib.dts = options.dts;
    if (options.autoExtension !== undefined)
      lib.autoExtension = options.autoExtension;
    lib.output ??= {};
    if (options.autoExternal !== undefined)
      lib.output.autoExternal = options.autoExternal;
    if (options.target !== undefined)
      lib.output.target = options.target as RsbuildConfigOutputTarget;
    if (options.minify !== undefined) lib.output.minify = options.minify;
    if (options.clean !== undefined) lib.output.cleanDistPath = options.clean;
    const externals = options.externals?.filter(Boolean) ?? [];
    if (externals.length > 0) lib.output.externals = externals;
    if (options.distPath) {
      lib.output.distPath = {
        ...(typeof lib.output.distPath === 'object' ? lib.output.distPath : {}),
        root: options.distPath,
      };
    }
  }
};

const loadConfig = async (
  options: CommonOptions,
  root: string,
  command?: CommandName,
) => {
  const result = await baseLoadConfig({
    cwd: root,
    path: options.config,
    envMode: options.envMode,
    loader: options.configLoader,
    command,
  });
  const { content: config, filePath: configFilePath } = result;

  if (configFilePath === null) {
    config.lib = [{} satisfies LibConfig];
    logger.debug('Falling back to CLI options for the default library.');
  }

  applyCliOptions(config, options, root);

  return result;
};

const restart: RestartFn = async ({ action }) => {
  const rslib = await init({ isRestart: true });
  if (!rslib) {
    return false;
  }

  if (action === 'build') {
    await rslib.build({
      lib: cliState.options.lib,
      watch: true,
    });
  } else {
    await rslib.startMFDevServer({
      lib: cliState.options.lib,
    });
  }

  return true;
};

export function init(): Promise<RslibInstance>;
export function init(options: {
  isRestart: true;
}): Promise<RslibInstance | undefined>;
export async function init({
  isRestart = false,
}: {
  isRestart?: boolean;
} = {}): Promise<RslibInstance | undefined> {
  const { options, command } = cliState;
  const cwd = process.cwd();
  const root = options.root ? ensureAbsolutePath(cwd, options.root) : cwd;

  try {
    return await createRslib({
      cwd: root,
      config: () => loadConfig(options, root, command),
      loadEnv:
        options.env === false
          ? false
          : {
              cwd: getEnvDir(root, options.envDir),
              mode: options.envMode,
            },
      restart,
    });
  } catch (error) {
    if (isRestart) {
      logger.error(error);
    } else {
      throw error;
    }
  }

  return undefined;
}
