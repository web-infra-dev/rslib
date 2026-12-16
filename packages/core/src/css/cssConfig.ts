import type {
  CSSLoaderOptions,
  EnvironmentConfig,
  RsbuildPlugin,
  Rspack,
} from '@rsbuild/core';
import { createRequire } from 'node:module';
import { basename } from 'node:path';
import { getAssetNames } from '../utils/compilation';
import { LibCssExtractPlugin } from './LibCssExtractPlugin';
import {
  type CssLoaderOptionsAuto,
  getExtractedCssPath,
  isCssFile,
  isCssModulesFile,
} from './utils';

const require = createRequire(import.meta.url);

export const RSLIB_CSS_ENTRY_FLAG = '__rslib_css__';

export function validateBundlelessCss(css: EnvironmentConfig['css']): void {
  // TODO: Remove this check once bundleless mode supports built-in CSS.
  if (css) {
    throw new Error(
      'Built-in CSS is not yet supported in bundleless mode. Leave "css" unset or set it to false.',
    );
  }
}

// Shared by the CSS rules and external handler for a single lib.
export type BundlelessCssModules = {
  auto: CssLoaderOptionsAuto;
  interop?: 'default' | 'esModule';
};

type ExternalCallback = (
  err?: undefined,
  result?: Rspack.ExternalItemValue,
) => void;

export async function cssExternalHandler({
  request,
  callback,
  jsExtension,
  auto,
  styleRedirectPath,
  styleRedirectExtension,
  redirectedPath,
  issuer,
  interop,
}: {
  request: string;
  callback: ExternalCallback;
  jsExtension: string;
  auto: CssLoaderOptionsAuto;
  styleRedirectPath: boolean;
  styleRedirectExtension: boolean;
  redirectedPath: string | undefined;
  issuer: string;
  interop?: BundlelessCssModules['interop'];
}): Promise<false | undefined> {
  // cssExtract: do not external @rsbuild/core/compiled/css-loader/noSourceMaps.js, sourceMaps.js, api.mjs etc.
  // cssExtract would execute the result handled by css-loader with importModule, so we cannot external the "helper import" from css-loader
  if (request.includes('compiled/css-loader/')) {
    callback();
    return;
  }

  // The extract loader imports its emitted CSS as `./${cssFilename}`.
  // Preserve that path instead of redirecting it to a CSS Modules JS file.
  if (
    isCssFile(issuer) &&
    request === `./${basename(getExtractedCssPath(issuer, auto))}`
  ) {
    callback(undefined, request);
    return;
  }

  let resolvedRequest = request;

  if (styleRedirectPath) {
    if (redirectedPath === undefined) {
      return false;
    }
    resolvedRequest = redirectedPath;
  }

  if (!isCssFile(resolvedRequest)) {
    // cssExtract: do not external assets module import
    if (isCssFile(issuer)) {
      callback();
      return;
    }
    return false;
  }

  // 1. css modules: import './CounterButton.module.scss' -> import './CounterButton.module.mjs'
  // 2. css global: import './CounterButton.scss' -> import './CounterButton.css'
  if (styleRedirectExtension) {
    const isCssModulesRequest = isCssModulesFile(resolvedRequest, auto);
    if (isCssModulesRequest) {
      const target = resolvedRequest.replace(/\.[^.]+$/, jsExtension);
      callback(
        undefined,
        interop ? { 'commonjs-import': target, interop } : target,
      );
      return;
    }
    callback(undefined, resolvedRequest.replace(/\.[^.]+$/, '.css'));
    return;
  }

  callback(undefined, resolvedRequest);
  return;
}

const PLUGIN_NAME = 'rsbuild:lib-css';

// When multiple sass / less plugins are registered, rsbuild appends an
// incrementing numeric suffix to the generated rule id, e.g. less-1, sass-2.
const isPreprocessorRule = (
  preprocessRuleId: string,
  toMatchRuleId: string,
) => {
  if (preprocessRuleId === toMatchRuleId) {
    return true;
  }

  if (new RegExp(`^${preprocessRuleId}-\\d+$`).test(toMatchRuleId)) {
    return true;
  }

  return false;
};

// 1. replace CssExtractPlugin.loader with libCssExtractLoader
// 2. replace CssExtractPlugin with LibCssExtractPlugin
const pluginLibCss = (
  rootDir: string,
  cssModules: BundlelessCssModules,
  banner?: string,
  footer?: string,
): RsbuildPlugin => ({
  name: PLUGIN_NAME,
  setup(api) {
    // 1. mark and remove the "normal css asset" (contain RSLIB_CSS_ENTRY_FLAG)
    // 2. preserve CSS Modules asset
    api.processAssets(
      { stage: 'additional' }, // deleteAsset as soon as possible for small perf
      ({ compilation }) => {
        for (const key of getAssetNames(compilation)) {
          if (RegExp(RSLIB_CSS_ENTRY_FLAG).exec(key)) {
            compilation.deleteAsset(key);
          }
        }
      },
    );

    api.modifyBundlerChain((config, { CHAIN_ID, environment }) => {
      validateBundlelessCss(environment.config.css);

      let isUsingCssExtract = false;
      const ruleIds = Object.keys(config.module.rules.entries());

      for (const [ruleId, oneOfId] of [
        [CHAIN_ID.RULE.CSS, CHAIN_ID.ONE_OF.CSS_MAIN],
        [CHAIN_ID.RULE.SASS, 'sass'],
        [CHAIN_ID.RULE.LESS, 'less'],
        [CHAIN_ID.RULE.STYLUS, 'stylus'],
      ] as const) {
        const matchedRuleIds =
          ruleId === CHAIN_ID.RULE.CSS
            ? [ruleId]
            : ruleIds.filter((currentRuleId) =>
                isPreprocessorRule(ruleId, currentRuleId),
              );

        for (const matchedRuleId of matchedRuleIds) {
          if (!config.module.rules.has(matchedRuleId)) {
            continue;
          }

          const mainRule = config.module
            .rule(matchedRuleId)
            .oneOfs.get(oneOfId);

          if (!mainRule) continue;

          if (
            ruleId === CHAIN_ID.RULE.CSS &&
            mainRule.uses.has(CHAIN_ID.USE.CSS)
          ) {
            // Only css-loader's CommonJS locals are exported directly. The
            // extraction loader still generates a default export.
            const options = mainRule
              .use<CSSLoaderOptions>(CHAIN_ID.USE.CSS)
              .get('options');
            cssModules.interop =
              options?.esModule === false &&
              typeof options.modules === 'object' &&
              options.modules.exportOnlyLocals === true
                ? 'default'
                : 'esModule';
          }

          if (mainRule.uses.has(CHAIN_ID.USE.MINI_CSS_EXTRACT)) {
            isUsingCssExtract = true;
            mainRule
              .use(CHAIN_ID.USE.MINI_CSS_EXTRACT)
              .loader(require.resolve('./libCssExtractLoader.js'))
              .options({
                rootDir,
                auto: cssModules.auto,
                banner,
                footer,
              });
          }
        }
      }

      if (isUsingCssExtract) {
        const cssExtract = CHAIN_ID.PLUGIN.MINI_CSS_EXTRACT;
        config.plugins.delete(cssExtract);
        config.plugin(LibCssExtractPlugin.name).use(LibCssExtractPlugin);
      }
    });
  },
});

export function composeCssConfig(
  rootDir: string | null,
  cssModules: BundlelessCssModules,
  bundle = true,
  banner?: string,
  footer?: string,
): EnvironmentConfig {
  if (bundle || rootDir === null) {
    return {};
  }

  return {
    plugins: [pluginLibCss(rootDir, cssModules, banner, footer)],
    tools: {
      cssLoader: {
        // Otherwise, external variables will be executed by css-extract and cause an error.
        // e.g: `@import url('./a.css');`
        import: false,
      },
    },
  };
}
