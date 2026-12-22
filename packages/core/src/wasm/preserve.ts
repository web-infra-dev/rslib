import { type Rspack, rspack } from '@rsbuild/core';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { RspackResolver } from '../types';
import { isPathInDirectory } from '../utils/helper';
import { isWasmInlineRequest } from './inline';
import {
  computeBundlelessJsEmitPath,
  computeWasmEmitPath,
  computeWasmRequest,
} from './path_utils';

const PLUGIN_NAME = 'RslibWasmPreservePlugin';

type WasmPreserveOptions = {
  jsDistPath: string;
  jsFilename: Rspack.Filename;
  outBase: string;
};

/**
 * Whether an external request is a `.wasm` module imported through ESM syntax.
 *
 * `.wasm` files referenced in other ways, such as `new URL('./add.wasm',
 * import.meta.url)`, are left to the asset pipeline.
 */
const isWasmEsmRequest = (
  data: Rspack.ExternalItemFunctionData,
): data is Rspack.ExternalItemFunctionData & { request: string } =>
  Boolean(data.request?.endsWith('.wasm')) && data.dependencyType === 'esm';

/**
 * Whether an external request is a `.wasm` module imported through ESM syntax,
 * with or without the `?inline` query.
 */
const isUntouchedWasmRequest = (
  data: Rspack.ExternalItemFunctionData,
): data is Rspack.ExternalItemFunctionData & { request: string } =>
  isWasmEsmRequest(data) ||
  (Boolean(data.request && isWasmInlineRequest(data.request)) &&
    data.dependencyType === 'esm');

/**
 * An external that keeps `.wasm` imports exactly as written in the source,
 * without rewriting the request or emitting the `.wasm` file.
 */
export const wasmUntouchedExternal = ((
  data: Rspack.ExternalItemFunctionData,
  callback: (err?: Error, result?: Rspack.ExternalItemValue) => void,
): void => {
  if (!isUntouchedWasmRequest(data)) {
    callback();
    return;
  }

  callback(undefined, data.request);
}) as Rspack.ExternalItem;

export const createWasmPreserveExternal = (
  options: WasmPreserveOptions,
): Rspack.ExternalItem => {
  let resolver: RspackResolver | undefined;

  const external = async (
    data: Rspack.ExternalItemFunctionData,
    callback: (
      err?: Error,
      result?: Rspack.ExternalItemValue,
      type?: Rspack.ExternalsType,
    ) => void,
  ): Promise<void> => {
    if (!isWasmEsmRequest(data)) {
      callback();
      return;
    }

    const { request, getResolve, context, contextInfo } = data;

    if (!getResolve || !context || !contextInfo) {
      callback();
      return;
    }

    resolver ??= getResolve();

    let sourcePath: string | undefined;
    try {
      sourcePath = await resolver(context, request);
      if (sourcePath === undefined) {
        throw new Error(`Failed to resolve ${request}`);
      }
    } catch (err) {
      if (!request.startsWith('.') && !path.isAbsolute(request)) {
        callback(undefined, request);
        return;
      }
      callback(err as Error);
      return;
    }

    if (!isPathInDirectory(sourcePath, options.outBase)) {
      callback(undefined, request);
      return;
    }

    const emitPath = computeWasmEmitPath({
      outBase: options.outBase,
      sourcePath,
    });

    if (typeof options.jsFilename !== 'string') {
      callback(
        new Error(
          'Wasm preserve does not support a function for "output.filename.js".',
        ),
      );
      return;
    }

    const jsEmitPath = computeBundlelessJsEmitPath({
      outBase: options.outBase,
      issuer: contextInfo.issuer,
      jsDistPath: options.jsDistPath,
      jsFilename: options.jsFilename,
    });

    const externalRequest = computeWasmRequest({
      jsEmitPath,
      wasmEmitPath: emitPath,
    });

    callback(undefined, externalRequest);
  };

  return external as Rspack.ExternalItem;
};

export class WasmPreservePlugin {
  constructor(private readonly outBase: string) {}

  apply(compiler: Rspack.Compiler): void {
    const { sources, Compilation } = rspack;
    compiler.hooks.thisCompilation.tap(PLUGIN_NAME, (compilation) => {
      compilation.hooks.processAssets.tapPromise(
        {
          name: PLUGIN_NAME,
          stage: Compilation.PROCESS_ASSETS_STAGE_ADDITIONAL,
        },
        async () => {
          const toEmit = this.collectExternalWasmSources(compiler, compilation);

          await Promise.all(
            Array.from(toEmit, async ([sourcePath, emitPath]) => {
              let bytes: Buffer;

              try {
                bytes = await fs.readFile(sourcePath);
              } catch (err) {
                throw new Error(
                  `[rslib:wasm] Failed to read .wasm source ${sourcePath}: ${
                    (err as Error).message
                  }`,
                );
              }

              compilation.emitAsset(emitPath, new sources.RawSource(bytes));
            }),
          );
        },
      );
    });
  }

  private collectExternalWasmSources(
    compiler: Rspack.Compiler,
    compilation: Rspack.Compilation,
  ): Map<string, string> {
    const found = new Map<string, string>();
    const { moduleGraph } = compilation;
    const resolver = compiler.resolverFactory.get('normal', {
      dependencyType: 'esm',
    });

    for (const module of compilation.modules) {
      if (!(module instanceof rspack.ExternalModule)) continue;
      const { userRequest } = module;
      if (!userRequest?.endsWith('.wasm')) continue;

      const issuerContext = moduleGraph.getIssuer(module)?.context;
      if (!issuerContext) continue;

      let sourcePath: string | false;
      try {
        sourcePath = resolver.resolveSync({}, issuerContext, userRequest);
      } catch {
        continue;
      }
      if (!sourcePath) continue;
      if (!isPathInDirectory(sourcePath, this.outBase)) {
        continue;
      }

      found.set(
        sourcePath,
        computeWasmEmitPath({
          outBase: this.outBase,
          sourcePath,
        }),
      );
    }

    return found;
  }
}
