import { type EnvironmentConfig, type Rspack, rspack } from '@rsbuild/core';
import { statSync } from 'node:fs';
import path from 'node:path';
import { JS_EXTENSIONS_PATTERN } from '../constant';
import type { DeepRequired, Format, RsbuildConfigEntry, Shims } from '../types';
import { getAssetNames } from '../utils/compilation';
import { isPathInDirectory } from '../utils/helper';

const PLUGIN_NAME = 'rsbuild:lib-chunk-asset';
const IMPORT_META_URL_SHIM = `const __rslib_import_meta_url__ = /*#__PURE__*/ (function () {
  return typeof document === 'undefined'
    ? require('url'.replace('', '')).pathToFileURL(__filename).href
    : (document.currentScript && document.currentScript.src) ||
      new URL('main.js', document.baseURI).href;
})();
`;

const REQUIRE_SHIM = `// Rslib ESM shims
import __rslib_shim_module__ from "node:module";
const require = /*#__PURE__*/ __rslib_shim_module__.createRequire(/*#__PURE__*/ (() => import.meta.url)());
`;

type ShimType = 'import.meta.url' | 'require';

const SHIMS: Record<ShimType, string> = {
  'import.meta.url': IMPORT_META_URL_SHIM,
  require: REQUIRE_SHIM,
};

// Matches a leading shebang and directives like `"use strict";` and
// `"use client"`, which must stay above the shim to take effect.
const PROLOGUE_REGEX = /^(?:#!.*\n)?(?:(["'])use [^"'\n]+\1(?:;\n?|\n))*/;

type WatchContext = {
  root: string;
  outBase: string;
  entries?: RsbuildConfigEntry;
};

// The initial matches may all be nested below the glob's base directory.
async function getExtraWatchDirs(
  { root, outBase, entries }: WatchContext,
  outputPath: string,
) {
  const dirs = new Set<string>();
  if (!entries) return dirs;

  // When outputPath contains the project, check the actual assets instead.
  const outputContainsRoot = isPathInDirectory(root, outputPath);
  const { default: picomatch } = await import('picomatch');
  for (const pattern of Object.values(entries).flat()) {
    if (typeof pattern !== 'string') continue;

    const { base, negated } = picomatch.scan(pattern, { unescape: true });
    if (!base || negated) continue;

    const dir = path.resolve(root, base);
    if (
      dir === root ||
      !isPathInDirectory(dir, root) ||
      isPathInDirectory(dir, outBase) ||
      isPathInDirectory(outputPath, dir) ||
      (!outputContainsRoot && isPathInDirectory(dir, outputPath))
    ) {
      continue;
    }

    dirs.add(dir);
  }
  return dirs;
}

// Custom filenames and plugins can emit outside outputPath.
function excludeAssetPaths(
  dirs: Set<string>,
  compilation: Rspack.Compilation,
  root: string,
) {
  const { outputPath } = compilation.compiler;
  const outputContainsRoot = isPathInDirectory(root, outputPath);
  for (const name of getAssetNames(compilation)) {
    // Directories overlapping outputPath were already excluded above.
    if (!outputContainsRoot && !name.includes('..')) continue;

    let current = path.join(outputPath, name);
    while (current !== root) {
      dirs.delete(current);
      if (!dirs.size) return;
      const parent = path.dirname(current);
      if (parent === current) break;
      current = parent;
    }
  }
}

class ChunkAssetPlugin {
  private readonly shims: ShimType | undefined;
  private readonly contextToWatch: WatchContext | null;

  constructor({
    shims,
    contextToWatch,
  }: {
    shims?: ShimType;
    contextToWatch: WatchContext | null;
  }) {
    this.shims = shims;
    this.contextToWatch = contextToWatch;
  }

  apply(compiler: Rspack.Compiler) {
    const context = this.contextToWatch;
    let extraDirs: Set<string> | undefined;
    compiler.hooks.afterCompile.tapPromise(PLUGIN_NAME, async (compilation) => {
      if (!context) return;
      // Watching a parent may not follow a symlinked outBase.
      compilation.contextDependencies.add(context.outBase);
      if (!compiler.watchMode) return;

      extraDirs ??= await getExtraWatchDirs(context, compiler.outputPath);
      if (!extraDirs.size) return;

      // Asset paths can change between builds.
      const dirs = new Set(extraDirs);
      excludeAssetPaths(dirs, compilation, context.root);
      for (const dir of dirs) {
        let stat;
        try {
          stat = statSync(dir, { throwIfNoEntry: false });
        } catch {
          // Skip inaccessible paths just like the entry glob scan.
          continue;
        }
        // A missing glob base can become a directory on the next build.
        if (!stat) compilation.missingDependencies.add(dir);
        else if (stat.isDirectory()) compilation.contextDependencies.add(dir);
      }
    });

    if (!this.shims) return;
    const shimCode = SHIMS[this.shims];

    compiler.hooks.make.tap(PLUGIN_NAME, (compilation) => {
      const jsChunkAssetNames = new Set<string>();

      compilation.hooks.chunkAsset.tap(PLUGIN_NAME, (_chunk, filename) => {
        const isJs = JS_EXTENSIONS_PATTERN.test(filename);
        if (!isJs) return;

        jsChunkAssetNames.add(filename);
      });

      // The default stage runs before minification, which can remove unused shims.
      compilation.hooks.processAssets.tap(PLUGIN_NAME, () => {
        const chunkAsset = getAssetNames(compilation).filter((name) => {
          return (
            JS_EXTENSIONS_PATTERN.test(name) && jsChunkAssetNames.has(name)
          );
        });

        for (const name of chunkAsset) {
          compilation.updateAsset(name, (old) => {
            const oldSource = old.source().toString();
            const replaceSource = new rspack.sources.ReplaceSource(old);
            const prologue = PROLOGUE_REGEX.exec(oldSource)![0];

            replaceSource.insert(prologue.length, shimCode);

            return replaceSource;
          });
        }
      });
    });
  }
}

export const composeChunkAssetConfig = ({
  format,
  enabledShims,
  contextToWatch,
}: {
  format: Format;
  enabledShims: DeepRequired<Shims>;
  contextToWatch: WatchContext | null;
}): EnvironmentConfig => {
  let shims: ShimType | undefined;
  if (format === 'cjs' && enabledShims.cjs['import.meta.url']) {
    shims = 'import.meta.url';
  } else if (format === 'esm' && enabledShims.esm.require) {
    shims = 'require';
  }

  return {
    tools: {
      rspack: {
        plugins: [
          new ChunkAssetPlugin({
            shims,
            contextToWatch,
          }),
        ],
      },
    },
  };
};
