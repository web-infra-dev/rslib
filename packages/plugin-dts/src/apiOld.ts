import { logger } from '@rsbuild/core';
import type {
  CompilerHost,
  CompilerOptions,
  Diagnostic,
  FormatDiagnosticsHost,
  Program,
  System,
  WatchStatusReporter,
} from 'typescript6-api';
import type { EmitDtsOptions } from './dts';
import type { OldApiTsconfigResult } from './types/internal';
import {
  color,
  getTimeCost,
  loadTypescript,
  processDtsFiles,
  renameDtsFile,
  updateDeclarationMapContent,
} from './utils';

const logPrefixTsc = color.dim('[tsc]');
/*
 * TS builds this prefix in `formatDiagnosticsWithColorAndContext`:
 * `diagnosticCategoryName` + `getCategoryFormat` + `formatColorAndReset`.
 * Rslib already prints `logger.error`, so strip only the TS category word.
 * Use String.fromCharCode(27) for ESC to avoid no-control-regex.
 * See https://github.com/microsoft/TypeScript/blob/main/src/compiler/program.ts
 */
const ansiEscape = String.fromCharCode(27);
let diagnosticErrorPrefixRE: RegExp | undefined;
const diagnosticCodeReplacement = `${ansiEscape}[90m$1${ansiEscape}[0m`;

const getDiagnosticErrorPrefixRE = (): RegExp =>
  (diagnosticErrorPrefixRE ??= new RegExp(
    `${ansiEscape}\\[91merror${ansiEscape}\\[0m${ansiEscape}\\[90m (TS\\d+: )${ansiEscape}\\[0m`,
  ));

const createFormatHost = (
  ts: ReturnType<typeof loadTypescript>,
): FormatDiagnosticsHost => ({
  getCanonicalFileName: (path) => path,
  getCurrentDirectory: ts.sys.getCurrentDirectory.bind(ts.sys),
  getNewLine: () => ts.sys.newLine,
});

const formatDiagnosticWithoutErrorWord = (
  ts: ReturnType<typeof loadTypescript>,
  formatHost: FormatDiagnosticsHost,
  diagnostic: Diagnostic,
): string =>
  ts
    .formatDiagnosticsWithColorAndContext([diagnostic], formatHost)
    .replace(getDiagnosticErrorPrefixRE(), diagnosticCodeReplacement);

export async function emitDtsWithOldApi(
  options: EmitDtsOptions<OldApiTsconfigResult>,
  onComplete: (isSuccess: boolean) => void,
  bundle = false,
  isWatch = false,
  build = false,
): Promise<void> {
  const start = Date.now();
  const {
    configPath,
    tsConfigResult,
    declarationDir,
    name,
    dtsExtension,
    rootDir,
    cwd,
    banner,
    footer,
    paths,
    redirect,
    typescriptPath,
  } = options;
  const ts = loadTypescript(cwd, typescriptPath);
  const formatHost = createFormatHost(ts);
  const {
    options: rawCompilerOptions,
    fileNames,
    projectReferences,
  } = tsConfigResult;

  const compilerOptions = {
    ...rawCompilerOptions,
    configFilePath: configPath,
    noEmit: false,
    declaration: true,
    declarationDir,
    emitDeclarationOnly: true,
  };

  const createProgram = ts.createSemanticDiagnosticsBuilderProgram;

  let buildWatchHasErrors = false;
  const reportDiagnostic = (diagnostic: Diagnostic) => {
    // In --build --watch, TypeScript omits errorCount from its status callback.
    // Track errors for this cycle so the summary can distinguish zero from multiple errors.
    if (
      build &&
      isWatch &&
      diagnostic.category === ts.DiagnosticCategory.Error
    ) {
      buildWatchHasErrors = true;
    }
    logger.error(
      logPrefixTsc,
      formatDiagnosticWithoutErrorWord(ts, formatHost, diagnostic),
    );
  };

  const processFiles = () =>
    processDtsFiles(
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

  const reportWatchStatusChanged: WatchStatusReporter = async (
    diagnostic: Diagnostic,
    _newLine: string,
    _options: CompilerOptions,
    errorCount?: number,
  ) => {
    const message = `${ts.flattenDiagnosticMessageText(
      diagnostic.messageText,
      formatHost.getNewLine(),
    )} ${color.dim(`(${name})`)}`;

    // 6031: Starting compilation in watch mode...
    // 6032: File change detected. Starting incremental compilation...
    if (diagnostic.code === 6031 || diagnostic.code === 6032) {
      buildWatchHasErrors = false;
      logger.info(logPrefixTsc, message);
    }

    // 6194: 0 errors or 2+ errors!
    if (diagnostic.code === 6194) {
      const hasErrors =
        errorCount === undefined ? buildWatchHasErrors : errorCount > 0;
      if (!hasErrors) {
        logger.info(logPrefixTsc, message);
        onComplete(true);
      } else {
        logger.error(logPrefixTsc, message);
      }
      await processFiles();
    }

    // 6193: 1 error
    if (diagnostic.code === 6193) {
      logger.error(logPrefixTsc, message);
      await processFiles();
    }
  };

  const getOutputFileName = (fileName: string) =>
    renameDtsFile(fileName, dtsExtension, bundle);
  const getOutputContents = (fileName: string, contents: string) =>
    updateDeclarationMapContent(
      fileName,
      contents,
      dtsExtension,
      bundle,
      compilerOptions.declarationMap,
    );

  const system: System = {
    ...ts.sys,
    writeFile: (fileName, contents, writeByteOrderMark) => {
      ts.sys.writeFile(
        getOutputFileName(fileName),
        getOutputContents(fileName, contents),
        writeByteOrderMark,
      );
    },
  };

  // build mode
  if (!isWatch) {
    const withDtsWriteFile = (originHost: CompilerHost): CompilerHost => ({
      ...originHost,
      writeFile: (
        fileName,
        contents,
        writeByteOrderMark,
        onError,
        sourceFiles,
      ) => {
        originHost.writeFile(
          getOutputFileName(fileName),
          getOutputContents(fileName, contents),
          writeByteOrderMark,
          onError,
          sourceFiles,
        );
      },
    });

    async function handleDiagnosticsAndProcessFiles(
      diagnostics: readonly Diagnostic[],
    ) {
      const messages = diagnostics.map((diagnostic) =>
        formatDiagnosticWithoutErrorWord(ts, formatHost, diagnostic),
      );

      await processFiles();

      if (messages.length) {
        for (const message of messages) {
          logger.error(logPrefixTsc, message);
        }

        const error = new Error(
          `Failed to generate declaration files. ${color.dim(`(${name})`)}`,
        );
        // do not log the stack trace, diagnostic messages are enough
        error.stack = '';
        throw error;
      }
    }

    // normal build - npx tsc
    if (!build && !compilerOptions.composite) {
      const host = withDtsWriteFile(ts.createCompilerHost(compilerOptions));

      const program: Program = ts.createProgram({
        rootNames: fileNames,
        options: compilerOptions,
        projectReferences,
        host,
        configFileParsingDiagnostics:
          ts.getConfigFileParsingDiagnostics(tsConfigResult),
      });

      const preEmitDiagnostics = ts.getPreEmitDiagnostics(program);
      const emitResult = program.emit();
      const allDiagnostics = preEmitDiagnostics.concat(emitResult.diagnostics);
      await handleDiagnosticsAndProcessFiles(
        ts.sortAndDeduplicateDiagnostics(allDiagnostics),
      );
    } else if (!build && compilerOptions.composite) {
      // incremental build with composite true - npx tsc
      const host = withDtsWriteFile(
        ts.createIncrementalCompilerHost(compilerOptions),
      );

      const program = ts.createIncrementalProgram({
        rootNames: fileNames,
        options: compilerOptions,
        configFileParsingDiagnostics:
          ts.getConfigFileParsingDiagnostics(tsConfigResult),
        projectReferences,
        host,
        createProgram,
      });

      const allDiagnostics: Diagnostic[] = [];
      allDiagnostics.push(
        ...program.getConfigFileParsingDiagnostics(),
        ...program.getSyntacticDiagnostics(),
        ...program.getOptionsDiagnostics(),
        ...program.getGlobalDiagnostics(),
        ...program.getSemanticDiagnostics(),
        ...program.getDeclarationDiagnostics(),
      );

      const emitResult = program.emit();
      allDiagnostics.push(...emitResult.diagnostics);

      await handleDiagnosticsAndProcessFiles(
        ts.sortAndDeduplicateDiagnostics(allDiagnostics),
      );
    } else {
      // incremental build with build project references
      // The equivalent of the `--build` flag for the tsc command.
      let errorNumber = 0;
      const reportErrorSummary = (errorCount: number) => {
        errorNumber = errorCount;
      };

      const host = ts.createSolutionBuilderHost(
        system,
        createProgram,
        reportDiagnostic,
        undefined,
        reportErrorSummary,
      );

      const solutionBuilder = ts.createSolutionBuilder(
        host,
        [configPath],
        compilerOptions,
      );

      solutionBuilder.build();

      await processFiles();

      if (errorNumber > 0) {
        const error = new Error(
          `Failed to generate declaration files. ${color.dim(`(${name})`)}`,
        );
        // do not log the stack trace, diagnostic messages are enough
        error.stack = '';
        throw error;
      }
    }

    if (bundle) {
      logger.info(
        `declaration files prepared in ${getTimeCost(start)} ${color.dim(`(${name})`)}`,
      );
    } else {
      logger.ready(
        `declaration files generated in ${getTimeCost(start)} ${color.dim(`(${name})`)}`,
      );
    }
  } else {
    // watch mode, can also deal with incremental build
    if (!build) {
      const host = ts.createWatchCompilerHost(
        configPath,
        compilerOptions,
        system,
        createProgram,
        reportDiagnostic,
        reportWatchStatusChanged,
      );

      ts.createWatchProgram(host);
    } else {
      // incremental build watcher with build project references
      const host = ts.createSolutionBuilderWithWatchHost(
        system,
        createProgram,
        reportDiagnostic,
        undefined,
        reportWatchStatusChanged,
      );

      const solutionBuilder = ts.createSolutionBuilderWithWatch(
        host,
        [configPath],
        compilerOptions,
        { watch: true },
      );

      solutionBuilder.build();
    }
  }
}
