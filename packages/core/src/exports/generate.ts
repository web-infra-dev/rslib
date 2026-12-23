import path from 'node:path';
import picomatch from 'picomatch';
import type {
  ExportsField,
  ExportsOptions,
  ExportsValue,
  RequireKey,
  RsbuildConfigWithLibInfo,
} from '../types';
import { normalizeSlash } from '../utils/helper';
import { logger } from '../utils/logger';
import type { DeclarationFile } from './dts';

/**
 * Paths are relative to the package root, or absolute for different Windows
 * drives, using forward slashes.
 */
export type CollectedOutput = {
  file: string;
  /** Path relative to the output directory, matched by `include` and `exclude`. */
  name: string;
};

export type CollectedEntry = {
  entryName: string;
  /**
   * The JavaScript output, absent for entries whose modules are all CSS files,
   * as their JavaScript output is empty.
   */
  js?: CollectedOutput;
  /** The CSS output, only collected in bundle mode. */
  css?: CollectedOutput;
  /** The declaration file of `js`, only collected for libs that emit declaration files. */
  declaration?: DeclarationFile;
  /** The modules of the entry. */
  sourceFiles: string[];
};

type LibInfo = RequireKey<RsbuildConfigWithLibInfo, 'id'>;

export type GenerateExportsOptions = {
  libInfos: LibInfo[];
  collected: Map<string, CollectedEntry[]>;
  options: Pick<ExportsOptions, 'include' | 'exclude' | 'source'>;
};

export type GeneratedExports = {
  exports: ExportsField;
  /** The exports of the build outputs when `source` is `true`. */
  publishExports?: ExportsField;
};

type Format = 'esm' | 'cjs';

type PreparedLib = {
  id: string;
  format: Format;
  dts: boolean;
  /** Whether declaration errors fail the build, see `dts.abortOnError`. */
  abortOnError: boolean;
  entries: CollectedEntry[];
};

type FormatSlot = {
  libId: string;
  target: string;
  declaration?: DeclarationFile;
  sourceFiles: string[];
};

type EntrySlots = Partial<Record<Format, FormatSlot>> & {
  css?: { format: Format; target: string; subpath: string };
};

// Extensions of the outputs that `include` and `exclude` match without them.
const OUTPUT_EXTENSION = /\.(?:js|jsx|mjs|cjs|css)$/;

/**
 * Match an output path relative to the output directory, either as it is or
 * without its extension.
 */
function createOutputMatcher(patterns: string[]): (name: string) => boolean {
  const isMatch = picomatch(patterns);
  return (name) => isMatch(name) || isMatch(name.replace(OUTPUT_EXTENSION, ''));
}

/** Normalize entry names such as `./foo` to `foo` before matching and naming. */
function normalizeEntryName(entryName: string): string {
  return normalizeSlash(entryName).replace(/^(\.\/)+/, '');
}

/** Check the final targets, including nested conditions and fallback arrays. */
export function validateExportTarget(
  subpath: string,
  value: ExportsValue,
): void {
  if (typeof value === 'string') {
    const file = normalizeSlash(value).replace(/^\.\//, '');
    // path.win32.isAbsolute recognizes both /foo and D:/foo on every platform.
    // Check before POSIX normalization can discard a drive prefix in D:/../foo.
    if (
      path.win32.isAbsolute(file) ||
      /^\.\.(?:\/|$)/.test(path.posix.normalize(file))
    ) {
      throw new Error(
        `Failed to generate the "exports" field because the target "${value}" of the "${subpath}" subpath is outside the package root.`,
      );
    }
  } else if (value) {
    for (const target of Object.values(value)) {
      validateExportTarget(subpath, target);
    }
  }
}

function getJsSubpath(entryName: string): string {
  if (entryName === 'index') return '.';
  return `./${entryName.replace(/\/index$/, '')}`;
}

function getFormatSlots(slots: EntrySlots): FormatSlot[] {
  return [slots.esm, slots.cjs].filter(
    (slot): slot is FormatSlot => slot !== undefined,
  );
}

function withTypes(target: string, declaration: DeclarationFile) {
  // TypeScript checks conditions in order, so `types` must precede `default`.
  return { types: `./${declaration.file}`, default: target };
}

/**
 * For separate declarations, omit `types` only when TypeScript can resolve
 * both from their JavaScript outputs.
 */
function buildJsValue({
  esm,
  cjs,
}: EntrySlots): string | Record<string, ExportsValue> {
  if (!esm || !cjs) {
    const { target, declaration } = (esm ?? cjs)!;
    return declaration && !declaration.matched
      ? withTypes(target, declaration)
      : target;
  }

  const targets = { import: esm.target, require: cjs.target };
  const esmTypes = esm.declaration;
  const cjsTypes = cjs.declaration;
  if (esmTypes?.matched && cjsTypes?.matched) return targets;

  if (esmTypes && cjsTypes && esmTypes.file !== cjsTypes.file) {
    return {
      import: withTypes(esm.target, esmTypes),
      require: withTypes(cjs.target, cjsTypes),
    };
  }

  // A top-level `types` condition takes precedence over both formats.
  const sharedTypes = esmTypes ?? cjsTypes;
  return sharedTypes ? { types: `./${sharedTypes.file}`, ...targets } : targets;
}

function getSourceFile(subpath: string, slots: EntrySlots): string {
  const sourceFiles = new Set<string>();
  for (const slot of getFormatSlots(slots)) {
    if (slot.sourceFiles.length !== 1) {
      throw new Error(
        `Failed to generate the "exports" field because the "${subpath}" subpath of the "${slot.libId}" lib is built from ${slot.sourceFiles.length} modules, while "exports.source" requires an entry with a single module.`,
      );
    }
    sourceFiles.add(`./${slot.sourceFiles[0]}`);
  }
  if (sourceFiles.size > 1) {
    throw new Error(
      `Failed to generate the "exports" field because the "${subpath}" subpath has different source files in different formats: ${[
        ...sourceFiles,
      ]
        .map((file) => `"${file}"`)
        .join(', ')}.`,
    );
  }
  return [...sourceFiles][0]!;
}

// A source condition can also shadow nested conditions such as `import.types`.
function hasCondition(value: ExportsValue, condition: string): boolean {
  if (value === null || typeof value === 'string') return false;
  return Object.entries(value).some(
    ([key, target]) => key === condition || hasCondition(target, condition),
  );
}

function addSourceCondition(
  value: string | Record<string, ExportsValue>,
  condition: string,
  sourceFile: string,
): Record<string, ExportsValue> {
  if (condition === 'default' || hasCondition(value, condition)) {
    throw new Error(
      `Failed to generate the "exports" field because the "exports.source" condition "${condition}" conflicts with the build output conditions. Use a different condition, such as "source".`,
    );
  }
  return typeof value === 'string'
    ? { [condition]: sourceFile, default: value }
    : { [condition]: sourceFile, ...value };
}

function sortSubpaths(
  entries: [string, ExportsValue][],
): [string, ExportsValue][] {
  // Keep the main subpath first, then sort the rest by code units, as
  // locale-aware comparison may differ between machines.
  return entries.sort(([a], [b]) => {
    if (a === '.') return -1;
    if (b === '.') return 1;
    return a < b ? -1 : a > b ? 1 : 0;
  });
}

export function generateExports({
  libInfos,
  collected,
  options,
}: GenerateExportsOptions): GeneratedExports {
  const exclude = createOutputMatcher(options.exclude ?? []);

  const preparedLibs = libInfos.flatMap(
    ({ id, format, dts, bundle }): PreparedLib[] => {
      // Other formats, such as UMD, are not referenced by the `exports` field.
      if (format !== 'esm' && format !== 'cjs') return [];
      const include = options.include && createOutputMatcher(options.include);
      // Outputs are selected one by one, so an entry can export its JavaScript
      // without its CSS. In bundleless mode, every source file is an entry, so
      // only the main entry is treated as public API by default.
      const isSelected = (entryName: string, name: string) =>
        (include ? include(name) : bundle || entryName === 'index') &&
        !exclude(name);
      const entries = collected.get(id)!.flatMap((collectedEntry) => {
        const entryName = normalizeEntryName(collectedEntry.entryName);
        const { js, css } = collectedEntry;
        const hasJs = js !== undefined && isSelected(entryName, js.name);
        const hasCss = css !== undefined && isSelected(entryName, css.name);
        if (!hasJs && !hasCss) return [];
        return [
          {
            ...collectedEntry,
            entryName,
            js: hasJs ? js : undefined,
            declaration: hasJs ? collectedEntry.declaration : undefined,
            css: hasCss ? css : undefined,
          },
        ];
      });
      return [
        {
          id,
          format,
          dts: Boolean(dts),
          abortOnError: typeof dts !== 'object' || dts.abortOnError !== false,
          entries,
        },
      ];
    },
  );

  // Individual entries such as assets may have no declaration even when the
  // lib emits declarations for its TypeScript entries.
  const libsWithoutDeclarations = preparedLibs.filter((lib) => {
    const jsEntries = lib.entries.filter((entry) => entry.js);
    return (
      lib.dts &&
      jsEntries.length > 0 &&
      jsEntries.every((entry) => !entry.declaration)
    );
  });
  // With `abortOnError: false`, declaration generation may fail without failing
  // the build, so the exports are generated without `types` instead.
  const skippedLibs = libsWithoutDeclarations
    .filter((lib) => !lib.abortOnError)
    .map((lib) => `"${lib.id}"`);
  if (skippedLibs.length > 0) {
    logger.warn(
      `No declaration files were found for the outputs of the following libs, so no "types" condition is generated for them: ${skippedLibs.join(', ')}.`,
    );
  }
  const failedLibs = libsWithoutDeclarations
    .filter((lib) => lib.abortOnError)
    .map((lib) => `"${lib.id}"`);
  if (failedLibs.length > 0) {
    throw new Error(
      [
        `Failed to generate the "exports" field because no declaration files were found for the outputs of the following libs that emit declaration files: ${failedLibs.join(', ')}.`,
        'Declaration files are looked up at the same relative paths as the JavaScript outputs in the declaration output directory, so check the "rootDir" option in tsconfig.',
      ].join('\n'),
    );
  }

  const entrySlotsByName = new Map<string, EntrySlots>();
  for (const lib of preparedLibs) {
    for (const entry of lib.entries) {
      const { entryName } = entry;
      const slots = entrySlotsByName.get(entryName) ?? {};
      if (entry.js) {
        const target = `./${entry.js.file}`;
        const existingTarget = slots[lib.format]?.target;
        if (existingTarget && existingTarget !== target) {
          throw new Error(
            `Failed to generate the "exports" field because the "${entryName}" entry has multiple "${lib.format}" outputs: "${existingTarget}" and "${target}".`,
          );
        }
        slots[lib.format] = {
          libId: lib.id,
          target,
          declaration: entry.declaration,
          sourceFiles: entry.sourceFiles,
        };
      }
      if (entry.css) {
        const target = `./${entry.css.file}`;
        // ESM and CJS outputs share the same styles, prefer the ESM one.
        if (
          !slots.css ||
          (slots.css.format === 'cjs' && lib.format === 'esm')
        ) {
          slots.css = {
            format: lib.format,
            target,
            subpath: `./${entry.css.name}`,
          };
        } else if (
          slots.css.format === lib.format &&
          slots.css.target !== target
        ) {
          throw new Error(
            `Failed to generate the "exports" field because the "${entryName}" entry has multiple "${lib.format}" CSS outputs: "${slots.css.target}" and "${target}".`,
          );
        }
      }
      entrySlotsByName.set(entryName, slots);
    }
  }

  const jsSubpaths: [string, EntrySlots][] = [];
  const cssSubpaths: [string, string][] = [];
  const entryNameBySubpath = new Map<string, string>();
  const addSubpath = (subpath: string, entryName: string) => {
    const existing = entryNameBySubpath.get(subpath);
    if (existing !== undefined) {
      throw new Error(
        `Failed to generate the "exports" field because the "${existing}" and "${entryName}" entries are both exported as the "${subpath}" subpath.`,
      );
    }
    entryNameBySubpath.set(subpath, entryName);
  };
  for (const [entryName, slots] of entrySlotsByName) {
    if (getFormatSlots(slots).length > 0) {
      const subpath = getJsSubpath(entryName);
      addSubpath(subpath, entryName);
      jsSubpaths.push([subpath, slots]);
    }
    if (slots.css) {
      addSubpath(slots.css.subpath, entryName);
      cssSubpaths.push([slots.css.subpath, slots.css.target]);
    }
  }
  if (entryNameBySubpath.size === 0) {
    throw new Error(
      'Failed to generate the "exports" field because no entries can be exported. Only outputs of the "esm" and "cjs" formats that match "exports.include" and do not match "exports.exclude" are exported, and only the "index" entry is included by default in bundleless mode.',
    );
  }

  const buildExports = (
    jsValue: (subpath: string, slots: EntrySlots) => ExportsValue,
    withCss: boolean,
  ): ExportsField =>
    Object.fromEntries(
      sortSubpaths([
        ...jsSubpaths.map(([subpath, slots]): [string, ExportsValue] => [
          subpath,
          jsValue(subpath, slots),
        ]),
        ...(withCss ? cssSubpaths : []),
      ]),
    );

  const { source } = options;
  if (typeof source === 'string' && jsSubpaths.length > 0) {
    // Match the Node.js package exports resolver's numeric key check.
    const numericKey = Number(source);
    if (
      String(numericKey) === source &&
      numericKey >= 0 &&
      numericKey < 0xffff_ffff
    ) {
      throw new Error(
        `Failed to generate the "exports" field: "exports.source" cannot be a numeric condition ("${source}"). Use a named condition instead, such as "source".`,
      );
    }
    return {
      exports: buildExports(
        (subpath, slots) =>
          addSourceCondition(
            buildJsValue(slots),
            source,
            getSourceFile(subpath, slots),
          ),
        true,
      ),
    };
  }

  const outputExports = buildExports((_, slots) => buildJsValue(slots), true);
  if (source === true) {
    // Source files import their own styles, so only JavaScript subpaths point
    // to source files, and the outputs are published instead.
    return {
      exports: buildExports(getSourceFile, false),
      publishExports: outputExports,
    };
  }
  return { exports: outputExports };
}
