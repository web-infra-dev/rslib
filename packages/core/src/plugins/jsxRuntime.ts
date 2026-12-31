import type { RsbuildInstance, Rspack } from '@rsbuild/core';
import { relative } from 'node:path';
import { logger } from '../utils/logger';
import { loadTsconfig } from '../utils/tsconfig';

function* getReactRuntimes(
  rules: Rspack.RuleSetRules,
): Generator<'classic' | 'automatic'> {
  for (const rule of rules) {
    // Rsbuild also uses SWC for JavaScript data URIs, which are not tsconfig inputs.
    if (!rule || rule === '...' || rule.mimetype) {
      continue;
    }

    const uses = rule.loader
      ? [rule]
      : Array.isArray(rule.use)
        ? rule.use
        : [rule.use];
    for (const use of uses) {
      if (
        !use ||
        typeof use !== 'object' ||
        use.loader !== 'builtin:swc-loader' ||
        !use.options ||
        typeof use.options !== 'object'
      ) {
        continue;
      }
      const options: Rspack.SwcLoaderOptions = use.options;
      const runtime = options.jsc?.transform?.react?.runtime;
      if (
        (runtime === 'classic' || runtime === 'automatic') &&
        !options.jsc?.experimental?.disableBuiltinTransformsForInternalTesting
      ) {
        yield runtime;
      }
    }

    yield* getReactRuntimes(rule.oneOf ?? []);
    yield* getReactRuntimes(rule.rules ?? []);
  }
}

export function registerJsxRuntimeCheck(rsbuild: RsbuildInstance): void {
  const warned = new Set<string>();

  // Read the loader options after plugins, tools.swc and tools.rspack are applied.
  rsbuild.onBeforeEnvironmentCompile(
    async ({ bundlerConfig, environment, isFirstCompile }) => {
      const { tsconfigPath } = environment;
      const rules = bundlerConfig?.module?.rules;
      if (!isFirstCompile || !tsconfigPath || !rules) {
        return;
      }

      const runtimes = new Set(getReactRuntimes(rules));
      if (runtimes.size !== 1) {
        return;
      }

      const { rootPath } = rsbuild.context;
      const { compilerOptions } = await loadTsconfig(rootPath, tsconfigPath);
      const jsx: unknown = compilerOptions?.jsx;
      let conflictingRuntime: 'classic' | 'automatic';
      switch (jsx) {
        case 'react':
          conflictingRuntime = 'automatic';
          break;
        case 'react-jsx':
        case 'react-jsxdev':
          conflictingRuntime = 'classic';
          break;
        default:
          return;
      }
      if (!runtimes.has(conflictingRuntime)) {
        return;
      }

      const message = `JSX runtime mismatch: compilerOptions.jsx is "${jsx}" in ${relative(rootPath, tsconfigPath)}, but SWC jsc.transform.react.runtime is "${conflictingRuntime}". Set both options to use the same JSX runtime.`;
      if (!warned.has(message)) {
        warned.add(message);
        logger.warn(message);
      }
    },
  );
}
