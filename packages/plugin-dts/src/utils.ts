import { logger, type RsbuildConfig } from '@rsbuild/core';
import type { Expression, Node } from '@swc-next/parser';
import { getTsconfig, resolvePathAlias } from 'get-tsconfig';
import MagicString from 'magic-string';
import fs from 'node:fs';
import fsP from 'node:fs/promises';
import { createRequire } from 'node:module';
import { platform } from 'node:os';
import path, {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  normalize,
  relative,
  resolve,
} from 'node:path';
import { styleText } from 'node:util';
import { convertPathToPattern, glob } from 'tinyglobby';
import type { MatchPath } from 'tsconfig-paths';
import type { CompilerOptions } from 'typescript6-api';
import type {
  DtsEntry,
  OldApiTsconfigResult,
  TsconfigOptionsResult,
} from './types/internal';
import type { DtsRedirect } from './types/options';

const require = createRequire(import.meta.url);

const typescriptCache = new Map<string, typeof import('typescript6-api')>();

export const createRequireFromPackageJson = (cwd: string): NodeJS.Require =>
  createRequire(join(cwd, 'package.json'));

type SwcNext = [
  typeof import('@swc-next/parser'),
  typeof import('@swc-next/walker'),
];

let swcNext: Promise<SwcNext> | undefined;

const loadSwcNext = (): Promise<SwcNext> => {
  swcNext ??= Promise.all([
    import('@swc-next/parser'),
    import('@swc-next/walker'),
  ]).catch((err: unknown) => {
    // Do not cache a failed load, so the next call retries.
    swcNext = undefined;
    throw err;
  });
  return swcNext;
};

export const loadTypescript = (
  cwd?: string,
  typescriptPath?: string,
): typeof import('typescript6-api') => {
  const currentRequire = cwd ? createRequireFromPackageJson(cwd) : require;
  const typescriptRequest = typescriptPath ?? 'typescript';
  const resolvedTypescriptPath = currentRequire.resolve(typescriptRequest);
  const cachedTypescript = typescriptCache.get(resolvedTypescriptPath);

  if (cachedTypescript) {
    return cachedTypescript;
  }

  /**
   * Currently, typescript only provides a CJS bundle, so we use require to load it
   * for better startup performance. If we use `import ts from 'typescript'`,
   * Node.js will use `cjs-module-lexer` to parse it, which slows down startup time.
   */
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const typescript = currentRequire(
    typescriptRequest,
  ) as typeof import('typescript6-api');
  typescriptCache.set(resolvedTypescriptPath, typescript);

  return typescript;
};

type ColorFn = (text: string | number) => string;
type ColorMap = Record<
  'bold' | 'cyan' | 'dim' | 'reset' | 'underline' | 'yellow',
  ColorFn
>;
const createStyler =
  (style: Parameters<typeof styleText>[0]): ColorFn =>
  (text) =>
    styleText(style, String(text));

export const color: ColorMap = {
  bold: createStyler('bold'),
  cyan: createStyler('cyan'),
  dim: createStyler('dim'),
  reset: createStyler('reset'),
  underline: createStyler('underline'),
  yellow: createStyler('yellow'),
};

const JS_EXTENSIONS: string[] = [
  'js',
  'mjs',
  'jsx',
  '(?<!\\.d\\.)ts', // ignore d.ts,
  '(?<!\\.d\\.)mts', // ditto
  '(?<!\\.d\\.)cts', // ditto
  'tsx',
  'cjs',
  'cjsx',
  'mjsx',
  'mtsx',
  'ctsx',
] as const;

export const JS_EXTENSIONS_PATTERN: RegExp = new RegExp(
  `\\.(${JS_EXTENSIONS.join('|')})$`,
);

const resolveTsconfigPath = (
  tsconfigDir: string,
  value: string | undefined,
): string | undefined =>
  value && (isAbsolute(value) ? value : resolve(tsconfigDir, value));

export function loadTsconfig(
  tsconfigPath: string,
  ts: typeof import('typescript6-api') = loadTypescript(),
): OldApiTsconfigResult {
  const configFile = ts.readConfigFile(
    tsconfigPath,
    ts.sys.readFile.bind(ts.sys),
  );
  const configFileContent = ts.parseJsonConfigFileContent(
    configFile.config,
    ts.sys,
    path.dirname(tsconfigPath),
  );

  return configFileContent;
}

export function loadResolvedTsconfig(
  cwd: string,
  configName: string,
  bundle = false,
): { path: string; config: TsconfigOptionsResult } | undefined {
  if (isAbsolute(configName) && !fs.existsSync(configName)) {
    return undefined;
  }

  const tsconfig = getTsconfig(isAbsolute(configName) ? configName : cwd, {
    configName: isAbsolute(configName) ? basename(configName) : configName,
    typescriptVersion: false,
  });

  if (!tsconfig) {
    return undefined;
  }

  const tsconfigDir = dirname(tsconfig.path);
  const compilerOptions = tsconfig.config.compilerOptions ?? {};
  // get-tsconfig keeps path-like options relative to the tsconfig file.
  // The dts post-processing code expects the TypeScript API shape.
  const options = {
    ...compilerOptions,
    declarationDir: resolveTsconfigPath(
      tsconfigDir,
      compilerOptions.declarationDir,
    ),
    outDir: resolveTsconfigPath(tsconfigDir, compilerOptions.outDir),
    rootDir: resolveTsconfigPath(tsconfigDir, compilerOptions.rootDir),
    tsBuildInfoFile: resolveTsconfigPath(
      tsconfigDir,
      compilerOptions.tsBuildInfoFile,
    ),
  } as TsconfigOptionsResult['options'];

  if (bundle && compilerOptions.paths && !compilerOptions.baseUrl) {
    // Resolve inherited paths relative to the config that declared them.
    // Isolate each pattern so overlapping aliases keep their own targets.
    options.paths = {};
    for (const [key, targets] of Object.entries(compilerOptions.paths)) {
      const alias = {
        path: tsconfig.path,
        config: {
          compilerOptions: { ...compilerOptions, paths: { [key]: targets } },
        },
      };
      try {
        options.paths[key] = resolvePathAlias(alias, key);
      } catch {
        // Let TypeScript diagnose invalid mappings so abortOnError still applies.
        options.paths[key] = targets;
      }
    }
  }

  return {
    path: tsconfig.path,
    config: {
      options,
      ...('contentMappers' in tsconfig.config &&
      Array.isArray(tsconfig.config.contentMappers)
        ? { contentMappers: tsconfig.config.contentMappers }
        : {}),
    },
  };
}

export function mergeAliasWithTsConfigPaths(
  paths: Record<string, string[]> | undefined,
  alias: Record<string, string> = {},
): Record<string, string[]> {
  const mergedPaths: Record<string, string[]> = {};

  if (alias && typeof alias === 'object' && Object.keys(alias).length > 0) {
    for (const [key, value] of Object.entries(alias)) {
      if (typeof value === 'string' && value.trim()) {
        mergedPaths[key] = [value];
      }
    }
  }

  if (paths) {
    for (const [key, value] of Object.entries(paths)) {
      if (Array.isArray(value) && value.length > 0) {
        if (!mergedPaths[key]) {
          mergedPaths[key] = [...value];
        }
      }
    }
  }

  return Object.keys(mergedPaths).length > 0 ? mergedPaths : {};
}

export const TEMP_DTS_DIR = '.rstack/declarations';

export function ensureTempDeclarationDir(cwd: string, name: string): string {
  const dirPath = path.join(cwd, TEMP_DTS_DIR, name);

  if (fs.existsSync(dirPath)) {
    return dirPath;
  }

  fs.mkdirSync(dirPath, { recursive: true });

  const gitIgnorePath = path.join(cwd, TEMP_DTS_DIR, '.gitignore');
  fs.writeFileSync(gitIgnorePath, '**/*\n');

  return dirPath;
}

export async function pathExists(path: string): Promise<boolean> {
  return fs.promises
    .access(path)
    .then(() => true)
    .catch(() => false);
}

export async function isDirectory(filePath: string): Promise<boolean> {
  try {
    const stat = await fsP.stat(filePath);
    return stat.isDirectory();
  } catch {
    return false;
  }
}

export async function emptyDir(dir: string): Promise<void> {
  if (!(await pathExists(dir))) {
    return;
  }

  try {
    for (const file of await fs.promises.readdir(dir)) {
      await fs.promises.rm(path.resolve(dir, file), {
        recursive: true,
        force: true,
      });
    }
  } catch (err) {
    logger.warn(`Failed to empty dir: ${dir}`);
    logger.warn(err);
  }
}

export async function clearTempDeclarationDir(cwd: string): Promise<void> {
  const dirPath = path.join(cwd, TEMP_DTS_DIR);

  await emptyDir(dirPath);
}

export const prettyTime = (seconds: number): string => {
  const format = (time: string) => color.bold(time);

  if (seconds < 10) {
    const digits = seconds >= 0.01 ? 2 : 3;
    return `${format(seconds.toFixed(digits))} s`;
  }

  if (seconds < 60) {
    return `${format(seconds.toFixed(1))} s`;
  }

  const minutes = Math.floor(seconds / 60);
  const minutesLabel = `${format(minutes.toFixed(0))} m`;
  const remainingSeconds = seconds % 60;

  if (remainingSeconds === 0) {
    return minutesLabel;
  }

  const secondsLabel = `${format(
    remainingSeconds.toFixed(remainingSeconds % 1 === 0 ? 0 : 1),
  )} s`;

  return `${minutesLabel} ${secondsLabel}`;
};

// tinyglobby only accepts posix path
// https://github.com/SuperchupuDev/tinyglobby?tab=readme-ov-file#api
const convertPath = (path: string) => {
  if (platform() === 'win32') {
    return convertPathToPattern(path);
  }
  return path;
};

export function getTimeCost(start: number): string {
  const second = (Date.now() - start) / 1000;
  return prettyTime(second);
}

export async function addBannerAndFooter(
  dtsFile: string,
  banner?: string,
  footer?: string,
): Promise<void> {
  const content = await fsP.readFile(dtsFile, 'utf-8');
  const updated = addBannerAndFooterToContent(content, banner, footer);
  if (updated !== content) {
    await fsP.writeFile(dtsFile, updated);
  }
}

function addBannerAndFooterToContent(
  content: string,
  banner?: string,
  footer?: string,
): string {
  const code = new MagicString(content);
  if (banner && !content.trimStart().startsWith(banner.trim())) {
    code.prepend(`${banner}\n`);
  }
  if (footer && !content.trimEnd().endsWith(footer.trim())) {
    code.append(`\n${footer}\n`);
  }
  return code.toString();
}

type DtsFileSystem = {
  readFile: (file: string) => Promise<string>;
  writeFile: (file: string, content: string) => Promise<void>;
  getFiles: (cwd: string, dir: string, extension: string) => Promise<string[]>;
  fileExists: typeof pathExists;
  isDirectory: typeof isDirectory;
};

async function addExtension(
  redirect: DtsRedirect,
  dtsFile: string,
  path: string,
  jsExtension: string,
  dtsExtension: string,
  fileSystem: DtsFileSystem,
): Promise<string> {
  if (!redirect.extension) {
    return path;
  }

  // Only add extension if path is an absolute or relative path
  if (!isAbsolute(path) && !path.startsWith('.')) {
    return path;
  }

  const candidatePaths: string[] = [];

  // If the import path refers to a directory, it most likely actually refers to a `index.*` file due to Node's module resolution
  if (await fileSystem.isDirectory(join(dirname(dtsFile), path))) {
    // This uses `/` instead of `path.join` here because `join` removes potential "./" prefixes
    candidatePaths.push(`${path.replace(/\/+$/, '')}/index`);
  }

  candidatePaths.push(path);

  // make sure the candidatePath exists, otherwise we may break the import, e.g. import 'foo.svg', import '../foo/index'
  const dtsCandidates =
    dtsExtension === '.d.mts' || dtsExtension === '.d.cts'
      ? [
          {
            dtsExtension,
            jsExtension,
          },
          {
            dtsExtension: '.d.ts',
            jsExtension: '.js',
          },
        ]
      : [
          {
            dtsExtension,
            jsExtension,
          },
        ];

  for (const candidatePath of candidatePaths) {
    for (const candidate of dtsCandidates) {
      if (
        await fileSystem.fileExists(
          join(dirname(dtsFile), `${candidatePath}${candidate.dtsExtension}`),
        )
      ) {
        return `${candidatePath}${candidate.jsExtension}`;
      }
    }
  }

  return path;
}

/**
 * Escape a string so it can be placed between the given quote characters
 * of a JavaScript string literal.
 */
function escapeStringLiteralContent(value: string, quote: string): string {
  // JSON string escapes are valid in JavaScript string literals.
  const escaped = JSON.stringify(value).slice(1, -1);
  return quote === "'"
    ? escaped.replace(/\\"/g, '"').replace(/'/g, "\\'")
    : escaped;
}

export async function redirectDtsImports(
  dtsFile: string,
  dtsExtension: string,
  redirect: DtsRedirect,
  matchPath: MatchPath,
  outDir: string,
  rootDir: string,
  content: string,
  fileSystem: DtsFileSystem,
): Promise<string> {
  const code = new MagicString(content);
  const [{ parseSync }, { walk }] = await loadSwcNext();
  const { program, diagnostics } = parseSync(content, {
    lang: 'dts',
    // Return diagnostics instead of throwing. Some diagnostics still come with
    // a complete program, so only an empty program means parsing failed.
    errorRecovery: true,
  });
  if (diagnostics.length && !program.body.length) {
    const diagnostic = diagnostics[0]!;
    const before = content.slice(0, diagnostic.start);
    const line = before.split('\n').length;
    const column = diagnostic.start - before.lastIndexOf('\n');
    logger.warn(
      `Failed to parse ${color.cyan(`${dtsFile}:${line}:${column}`)}, imports in this file will not be redirected: ${diagnostic.message}`,
    );
  }
  const matchModule: { n: string; s: number; e: number; q: string }[] = [];
  const addModule = (node: Expression | null | undefined): void => {
    if (node?.type !== 'Literal' || typeof node.value !== 'string') {
      return;
    }
    // A string literal's span includes its quotes. `value` is the decoded
    // specifier, and the offsets cover the raw text inside the quotes.
    matchModule.push({
      n: node.value,
      s: node.start + 1,
      e: node.end - 1,
      q: node.raw[0]!,
    });
  };
  walk<typeof program, unknown, Node>(program, {
    // import foo from 'bar'
    ImportDeclaration(node) {
      addModule(node.source);
    },
    // export { foo } from 'bar'
    ExportNamedDeclaration(node) {
      addModule(node.source);
    },
    // export * from 'bar'
    ExportAllDeclaration(node) {
      addModule(node.source);
    },
    // import foo = require('bar')
    TSExternalModuleReference(node) {
      addModule(node.expression);
    },
    // type Foo = import('bar').Foo
    TSImportType(node) {
      addModule(node.source);
    },
    // import('foo')
    ImportExpression(node) {
      addModule(node.source);
    },
    // require('foo')
    CallExpression(node) {
      if (node.callee.type === 'Identifier' && node.callee.name === 'require') {
        const [argument] = node.arguments;
        if (argument && argument.type !== 'SpreadElement') {
          addModule(argument);
        }
      }
    },
  });
  const jsExtension = dtsExtension
    .replace(/\.d\.ts$/, '.js')
    .replace(/\.d\.cts$/, '.cjs')
    .replace(/\.d\.mts$/, '.mjs');

  for (const imp of matchModule) {
    const { n: importPath, s: start, e: end, q: quote } = imp;

    if (!importPath) continue;

    try {
      let absoluteImportPath = matchPath(importPath, undefined, undefined, [
        '.jsx',
        '.tsx',
        '.js',
        '.ts',
        '.mjs',
        '.mts',
        '.cjs',
        '.cts',
        '.d.ts',
      ]);

      let redirectImportPath = importPath;

      // `tsconfig-paths` strips only the last extension segment from `.d.ts`
      // probes, so a match like `.../types.d.ts` comes back as `../types.d`.
      if (absoluteImportPath?.endsWith('.d')) {
        absoluteImportPath = absoluteImportPath.slice(0, -2);
      }

      if (
        absoluteImportPath &&
        !absoluteImportPath.includes('node_modules') &&
        redirect.path
      ) {
        const relativeRootDir = path.relative(
          normalize(rootDir),
          normalize(absoluteImportPath),
        );
        const isOutsideRootdir =
          relativeRootDir.startsWith('..') || path.isAbsolute(relativeRootDir);

        if (isOutsideRootdir) {
          const relativePath = relative(dirname(dtsFile), absoluteImportPath);
          redirectImportPath = relativePath.startsWith('..')
            ? relativePath
            : `./${relativePath}`;
        } else {
          const originalFilePath = resolve(rootDir, relative(outDir, dtsFile));
          const originalSourceDir = dirname(originalFilePath);
          const relativePath = relative(originalSourceDir, absoluteImportPath);
          redirectImportPath = relativePath.startsWith('..')
            ? relativePath
            : `./${relativePath}`;
        }
      }

      // Add `/index`, or add/replace a JS extension for:
      // 1. original relative imports like `./foo`
      // 2. original absolute imports like `/root/project/foo`
      // 3. imports rewritten by `redirect.path`, e.g.
      //    `prebundle-pkg` -> `../../../compile/prebundle-pkg`
      // Do not touch untouched bare package specifiers like `react`.
      const shouldRedirectExtension =
        redirectImportPath !== importPath ||
        importPath.startsWith('.') ||
        isAbsolute(importPath);

      if (shouldRedirectExtension) {
        const ext = extname(redirectImportPath);
        if (ext && JS_EXTENSIONS_PATTERN.test(redirectImportPath)) {
          if (redirect.extension) {
            let redirectJsExtension = jsExtension;
            const pathWithoutExtension = redirectImportPath.replace(
              /\.[^.]+$/,
              '',
            );
            let importDtsExtension: '.d.mts' | '.d.cts' | undefined;

            // A source may explicitly import './foo.mjs' while foo is emitted
            // as foo.d.mts. In that case, keep the module-kind extension instead
            // of blindly using the current declaration file's JS extension.
            if (['.mjs', '.mjsx', '.mts', '.mtsx'].includes(ext)) {
              importDtsExtension = '.d.mts';
            } else if (['.cjs', '.cjsx', '.cts', '.ctsx'].includes(ext)) {
              importDtsExtension = '.d.cts';
            }

            if (
              importDtsExtension &&
              (await fileSystem.fileExists(
                join(
                  dirname(dtsFile),
                  `${pathWithoutExtension}${importDtsExtension}`,
                ),
              ))
            ) {
              redirectJsExtension =
                importDtsExtension === '.d.mts' ? '.mjs' : '.cjs';
            }

            redirectImportPath = redirectImportPath.replace(
              /\.[^.]+$/,
              redirectJsExtension,
            );
          }
        } else {
          // For paths without extensions or with non-JS suffixes, check for a
          // matching declaration file before adding an extension or resolving '/index'.
          redirectImportPath = await addExtension(
            redirect,
            dtsFile,
            redirectImportPath,
            jsExtension,
            dtsExtension,
            fileSystem,
          );
        }
      }

      const normalizedRedirectImportPath = redirectImportPath
        .split(path.sep)
        .join('/');

      // Leave the raw specifier untouched, including any escape sequences.
      if (normalizedRedirectImportPath === importPath) continue;

      code.overwrite(
        start,
        end,
        escapeStringLiteralContent(normalizedRedirectImportPath, quote),
      );
    } catch (err) {
      logger.warn(err);
    }
  }

  return code.toString();
}

export async function processDtsFiles(
  bundle: boolean,
  cwd: string,
  dir: string,
  dtsExtension: string,
  redirect: DtsRedirect,
  tsconfigPath: string,
  rootDir: string,
  paths: Record<string, string[]>,
  banner?: string,
  footer?: string,
  fileSystem: DtsFileSystem = {
    readFile: (file) => fsP.readFile(file, 'utf8'),
    writeFile: (file, content) => fsP.writeFile(file, content),
    getFiles: (cwd, dir, extension) =>
      globDtsFiles(cwd, dir, [`/**/*${extension}`, '/**/*.d.*.ts']),
    fileExists: pathExists,
    isDirectory,
  },
): Promise<void> {
  if (bundle) {
    return;
  }

  let matchPath: MatchPath | undefined;

  if (redirect.path || redirect.extension) {
    const { createMatchPath, loadConfig } = await import('tsconfig-paths');
    const result = loadConfig(tsconfigPath);

    if (result.resultType === 'failed') {
      logger.error(result.message);
      return;
    }

    const { absoluteBaseUrl, addMatchAll } = result;
    const mainFields: string[] = [];
    /**
     * resolve paths priorities:
     * see https://github.com/jonaskello/tsconfig-paths/blob/098e066632f5b9f35c956803fe60d17ffc60b688/src/try-path.ts#L11-L17
     */
    matchPath = createMatchPath(
      absoluteBaseUrl,
      paths,
      mainFields,
      addMatchAll,
    );
  }

  if (!banner && !footer && !matchPath) {
    return;
  }

  const dtsFiles = await fileSystem.getFiles(cwd, dir, dtsExtension);

  await Promise.all(
    dtsFiles.map(async (file) => {
      try {
        const original = await fileSystem.readFile(file);
        let content = addBannerAndFooterToContent(original, banner, footer);
        if (matchPath) {
          try {
            content = await redirectDtsImports(
              file,
              dtsExtension,
              redirect,
              matchPath,
              dir,
              rootDir,
              content,
              fileSystem,
            );
          } catch (error) {
            // Preserve banner/footer even when redirect fails.
            logger.error(`Failed to rename declaration file ${file}: ${error}`);
          }
        }

        if (content !== original) {
          await fileSystem.writeFile(file, content);
        }
      } catch (error) {
        logger.error(`Failed to rename declaration file ${file}: ${error}`);
      }
    }),
  );
}

export function processSourceEntry(
  bundle: boolean,
  entryConfig: NonNullable<RsbuildConfig['source']>['entry'],
): DtsEntry[] {
  if (!bundle) {
    return [];
  }

  if (
    entryConfig &&
    Object.values(entryConfig).every((val) => typeof val === 'string')
  ) {
    const entries = Object.entries(entryConfig as Record<string, string>).map(
      ([name, path]) => ({
        name,
        path,
      }),
    );

    if (entries.length === 0) {
      const noValidEntryError = new Error(
        `Can not find a valid entry for ${color.cyan('dts.bundle')} option, please check your entry config.`,
      );
      // do not log the stack trace, it is not helpful for users
      noValidEntryError.stack = '';
      throw noValidEntryError;
    }

    return entries;
  }

  const error = new Error(
    '@microsoft/api-extractor only support entry of Record<string, string> type to bundle declaration files, please check your entry config.',
  );
  // do not log the stack trace, it is not helpful for users
  error.stack = '';
  throw error;
}

// same as @rslib/core, we should extract into a single published package to share
export async function calcLongestCommonPath(
  absPaths: string[],
): Promise<string | null> {
  if (absPaths.length === 0) {
    return null;
  }

  // we support two cases
  // 1. /packages-a/src/index.ts
  // 2. D:/packages-a/src/index.ts
  const sep = path.posix.sep as '/';

  const splitPaths = absPaths.map((p) => p.split(sep));
  let lcaFragments = splitPaths[0]!;
  for (let i = 1; i < splitPaths.length; i++) {
    const currentPath = splitPaths[i]!;
    const minLength = Math.min(lcaFragments.length, currentPath.length);

    let j = 0;
    while (j < minLength && lcaFragments[j] === currentPath[j]) {
      j++;
    }

    lcaFragments = lcaFragments.slice(0, j);
  }

  // A shared root splits to an empty string on POSIX or a drive letter on
  // Windows. Keep the separator so that the result stays absolute.
  if (lcaFragments.length === 1) {
    return `${lcaFragments[0]}${sep}`;
  }

  let lca = lcaFragments.length > 0 ? lcaFragments.join(sep) : sep;

  const stats = await fsP.stat(lca);
  if (stats?.isFile()) {
    lca = path.dirname(lca);
  }

  return lca;
}

export const globDtsFiles = async (
  cwd: string,
  dir: string,
  patterns: string[],
): Promise<string[]> => {
  const dtsFiles = await Promise.all(
    patterns.map(async (pattern) =>
      glob(convertPath(join(dir, pattern)), {
        cwd,
        absolute: true,
        dot: true,
      }),
    ),
  );

  return dtsFiles.flat();
};

export async function cleanDtsFiles(cwd: string, dir: string): Promise<void> {
  const patterns = [
    '/**/*.d.ts',
    '/**/*.d.*.ts',
    '/**/*.d.cts',
    '/**/*.d.mts',
    '/**/*.d.ts.map',
    '/**/*.d.*.ts.map',
    '/**/*.d.cts.map',
    '/**/*.d.mts.map',
  ];
  const allFiles = await globDtsFiles(cwd, dir, patterns);

  await Promise.all(
    allFiles.map(async (file) => fsP.rm(file, { force: true })),
  );
}

export async function rewriteDtsExtensions(
  cwd: string,
  dir: string,
  dtsExtension: string,
  bundle: boolean,
  hasDeclarationMap = false,
): Promise<void> {
  if (bundle || dtsExtension === '.d.ts') {
    return;
  }

  const dtsFiles = await globDtsFiles(cwd, dir, [
    '/**/*.d.ts',
    '/**/*.d.ts.map',
  ]);

  await Promise.all(
    dtsFiles.map(async (file) => {
      const contents = await fsP.readFile(file, 'utf8');
      const newFileName = renameDtsFile(file, dtsExtension, bundle);
      const newContents = updateDeclarationMapContent(
        file,
        contents,
        dtsExtension,
        bundle,
        hasDeclarationMap,
      );

      if (file === newFileName && contents === newContents) {
        return;
      }

      await fsP.writeFile(newFileName, newContents);

      if (file !== newFileName) {
        await fsP.unlink(file);
      }
    }),
  );
}

export async function cleanTsBuildInfoFile(
  tsconfigPath: string,
  compilerOptions: CompilerOptions,
): Promise<void> {
  const tsconfigDir = dirname(tsconfigPath);
  const { outDir, rootDir, tsBuildInfoFile } = compilerOptions;
  let tsbuildInfoFilePath: string;

  if (tsBuildInfoFile && isAbsolute(tsBuildInfoFile)) {
    tsbuildInfoFilePath = tsBuildInfoFile;
  } else {
    const defaultFileName = `${basename(
      tsconfigPath,
      '.json',
    )}${tsBuildInfoFile ?? '.tsbuildinfo'}`;
    if (outDir) {
      if (rootDir) {
        tsbuildInfoFilePath = join(
          outDir,
          relative(resolve(tsconfigDir, rootDir), tsconfigDir),
          defaultFileName,
        );
      } else {
        tsbuildInfoFilePath = join(outDir, defaultFileName);
      }
    } else {
      tsbuildInfoFilePath = join(tsconfigDir, defaultFileName);
    }
  }

  if (await pathExists(tsbuildInfoFilePath)) {
    await fsP.rm(tsbuildInfoFilePath, { force: true });
  }
}

// the priority of dtsEmitPath is dts.distPath > declarationDir > output.distPath > output.distPath.root
// outDir is not considered since in multiple formats, the dts files may not in the same directory as the js files
export function getDtsEmitPath(
  pathFromPlugin: string | undefined,
  declarationDir: string | undefined,
  distPathRoot: string,
): string {
  return pathFromPlugin ?? declarationDir ?? distPathRoot;
}

export function warnIfOutside(
  cwd: string,
  dir: string | undefined,
  label: string,
): void {
  if (dir) {
    const normalizedCwd = normalize(cwd);
    const normalizedDir = normalize(dir);
    const relDir = relative(normalizedCwd, normalizedDir);

    if (relDir.startsWith('..')) {
      logger.warn(
        `The resolved ${label} ${color.cyan(normalizedDir)} is outside the project root ${color.cyan(normalizedCwd)}, please check your tsconfig file.`,
      );
    }
  }
}

/**
 * Rename .d.ts and .d.ts.map files with corresponding extension
 */
export function renameDtsFile(
  fileName: string,
  dtsExtension: string,
  bundle: boolean,
): string {
  if (bundle) {
    return fileName;
  }

  if (fileName.endsWith('.d.ts.map')) {
    return fileName.replace(/\.d\.ts\.map$/, `${dtsExtension}.map`);
  }

  return fileName.replace(/\.d\.ts$/, dtsExtension);
}

/**
 * Update source map content for declaration files
 */
export function updateDeclarationMapContent(
  fileName: string,
  content: string,
  dtsExtension: string,
  bundle: boolean,
  hasDeclarationMap = false,
): string {
  if (bundle || !hasDeclarationMap) {
    return content;
  }

  if (fileName.endsWith('.d.ts')) {
    return content.replace(
      /(\/\/# sourceMappingURL=.+)\.d\.ts\.map/g,
      `$1${dtsExtension}.map`,
    );
  }

  if (fileName.endsWith('.d.ts.map')) {
    return content.replace(/("file":"[^"]*)\.d\.ts"/g, `$1${dtsExtension}"`);
  }

  return content;
}

const MAX_CONCURRENT_WRITES = 16;

export async function writeOutputFiles(
  files: ReadonlyMap<string, string>,
): Promise<void> {
  const entries = files.entries();
  const directories = new Map<string, Promise<string | undefined>>();
  const concurrency = Math.min(files.size, MAX_CONCURRENT_WRITES);
  let stopped = false;

  const workers = Array.from(
    { length: concurrency },
    () =>
      new Promise<void>((resolve, reject) => {
        function next(error?: NodeJS.ErrnoException | null): void {
          if (error) {
            stopped = true;
            reject(error);
            return;
          }
          if (stopped) return resolve();

          const entry = entries.next();
          if (entry.done) return resolve();

          const [file, contents] = entry.value;
          const dir = dirname(file);
          let ready = directories.get(dir);
          if (!ready) {
            ready = fsP.mkdir(dir, { recursive: true });
            directories.set(dir, ready);
          }

          ready
            .then(() => {
              if (stopped) return resolve();
              fs.writeFile(file, contents, next);
            })
            .catch(next);
        }

        next();
      }),
  );

  try {
    await Promise.all(workers);
  } catch (error) {
    stopped = true;
    // Finish active writes before the next watch build can start.
    await Promise.allSettled(workers);
    throw error;
  }
}
