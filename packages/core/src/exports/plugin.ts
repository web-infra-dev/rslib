import fs from 'node:fs';
import path from 'node:path';
import type { RsbuildPlugin, Rspack } from '@rsbuild/core';
import { isCssFile } from '../css/utils';
import { isJavaScriptOutputFile } from '../exe/utils';
import type {
  ExportsField,
  ExportsOptions,
  ExportsCustomContext,
  PkgJson,
  RequireKey,
  RsbuildConfigWithLibInfo,
} from '../types';
import { logger } from '../utils/logger';
import { normalizeSlash } from '../utils/helper';
import { findDeclarationFile, resolveDtsDistPath } from './dts';
import {
  type CollectedEntry,
  generateExports,
  validateExportTarget,
} from './generate';
import { stringifyPackageJson } from './packageJson';

export type ExportsPluginOptions = {
  root: string;
  libInfos: RequireKey<RsbuildConfigWithLibInfo, 'id'>[];
  options: ExportsOptions;
};

async function customizeExports(
  exports: ExportsField,
  { custom = [] }: ExportsOptions,
  context: ExportsCustomContext,
): Promise<ExportsField> {
  let result = exports;
  for (const item of Array.isArray(custom) ? custom : [custom]) {
    result =
      typeof item === 'function'
        ? await item(result, context)
        : { ...result, ...item };
  }
  return result;
}

export const ExportsPlugin = ({
  root,
  libInfos,
  options,
}: ExportsPluginOptions): RsbuildPlugin => {
  const toRelative = (file: string) =>
    normalizeSlash(path.relative(root, file));

  const collect = (
    compilation: Rspack.Compilation,
    tsconfigPath: string | undefined,
  ): CollectedEntry[] => {
    const libInfo = libInfos.find(({ id }) => id === compilation.name)!;
    const outputPath = compilation.outputOptions.path!;
    const { dts } = libInfo;
    const dtsDistPath =
      dts &&
      resolveDtsDistPath({
        root,
        distPath: typeof dts === 'object' ? dts.distPath : undefined,
        tsconfigPath,
        outputPath,
      });

    const entries: CollectedEntry[] = [];
    for (const [entryName, entrypoint] of compilation.entrypoints) {
      const sourceFiles = compilation.entries
        .get(entryName)!
        .dependencies.flatMap((dependency) => {
          // The module of a dependency may be a concatenated module without a
          // resource, while the resolved module is the original one.
          const resource = (
            compilation.moduleGraph.getResolvedModule(dependency) as {
              resource?: string;
            } | null
          )?.resource;
          return resource ? [toRelative(resource.split('?')[0]!)] : [];
        });
      // The JavaScript output of an entry built only from CSS files is empty.
      const cssOnly = sourceFiles.length > 0 && sourceFiles.every(isCssFile);
      // An entry chunk emits at most one JavaScript file and one CSS file.
      // Reading them from the entry chunk skips the separate runtime chunk.
      const files = [...entrypoint.getEntrypointChunk().files];
      const jsOutput = cssOnly ? undefined : files.find(isJavaScriptOutputFile);
      // Bundleless outputs import their own styles, so CSS is only exported in
      // bundle mode.
      const cssOutput = libInfo.bundle ? files.find(isCssFile) : undefined;

      const js = jsOutput
        ? {
            file: toRelative(path.join(outputPath, jsOutput)),
            name: normalizeSlash(jsOutput),
          }
        : undefined;
      entries.push({
        entryName,
        js,
        css: cssOutput
          ? {
              file: toRelative(path.join(outputPath, cssOutput)),
              name: normalizeSlash(cssOutput),
            }
          : undefined,
        declaration:
          js && dtsDistPath
            ? findDeclarationFile({
                jsFile: js.file,
                root,
                outputPath,
                dtsDistPath,
              })
            : undefined,
        sourceFiles,
      });
    }
    return entries;
  };

  const writeExports = async (
    stats: Rspack.Stats | Rspack.MultiStats,
    getTsconfigPath: (environment: string) => string | undefined,
  ) => {
    const statsList = 'stats' in stats ? stats.stats : [stats];
    const collected = new Map<string, CollectedEntry[]>();
    for (const { compilation } of statsList) {
      // Rsbuild names each compiler after its environment, which is the lib ID.
      const name = compilation.name!;
      collected.set(name, collect(compilation, getTsconfigPath(name)));
    }

    const generated = generateExports({
      libInfos,
      collected,
      options,
    });

    const pkgJsonPath = path.join(root, 'package.json');
    if (!fs.existsSync(pkgJsonPath)) {
      throw new Error(
        `Failed to generate the "exports" field because "${pkgJsonPath}" does not exist.`,
      );
    }
    const originalText = fs.readFileSync(pkgJsonPath, 'utf8');
    // An invalid package.json already fails the build before this hook, as
    // Rsbuild parses it when loading the PostCSS config.
    const pkg: PkgJson = JSON.parse(originalText);

    const exports = await customizeExports(generated.exports, options, {
      pkg,
      isPublishConfig: false,
    });
    const publishExports =
      generated.publishExports &&
      (await customizeExports(generated.publishExports, options, {
        pkg,
        isPublishConfig: true,
      }));
    const content: PkgJson = { ...pkg, exports };
    if (publishExports) {
      content.publishConfig = { ...pkg.publishConfig, exports: publishExports };
    } else if (pkg.publishConfig && 'exports' in pkg.publishConfig) {
      // `publishConfig.exports` overrides the generated `exports` when
      // publishing, and may be left over from a previous build in source mode.
      const { exports: _, ...publishConfig } = pkg.publishConfig;
      if (Object.keys(publishConfig).length) {
        content.publishConfig = publishConfig;
      } else {
        delete content.publishConfig;
      }
    }

    // Both customizations may share references. Validate the final values.
    for (const field of [exports, publishExports]) {
      if (!field) continue;
      for (const [subpath, value] of Object.entries(field)) {
        validateExportTarget(subpath, value);
      }
    }

    const text = stringifyPackageJson(content, originalText);
    if (text === originalText) return;

    fs.writeFileSync(pkgJsonPath, text);
    logger.info('generated "exports" field in package.json.');
  };

  return {
    name: 'rslib:exports',
    setup(api) {
      api.onAfterBuild(async ({ stats }) => {
        // Failed builds already report errors, so there is nothing to export.
        if (!stats || stats.hasErrors()) return;
        await writeExports(
          stats,
          (environment) =>
            api.getNormalizedConfig({ environment }).source.tsconfigPath,
        );
      });
    },
  };
};
