import { define } from 'rstack';

define.lint(({ globalIgnores, globals, js, rstestPlugin, ts }) => [
  globalIgnores([
    // TypeScript does not support source phase imports syntax
    'tests/integration/wasm/static-source/src/utils.js',
    'tests/integration/wasm-inline/basic/src/source.js',
  ]),
  js.configs.recommended,
  ts.configs.recommended,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
      },
    },
    rules: {
      '@typescript-eslint/ban-ts-comment': 'off',
      '@typescript-eslint/no-explicit-any': 'off',
      'preserve-caught-error': 'off',
    },
  },
  {
    files: ['**/*.{js,jsx,mjs,cjs}'],
    languageOptions: {
      globals: {
        ...globals.node,
        ...globals.browser,
      },
    },
  },
  {
    files: ['**/*.cjs'],
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  },
  {
    files: ['**/*.test.{ts,tsx}'],
    ...rstestPlugin.configs.recommended,
    rules: {
      ...rstestPlugin.configs.recommended.rules,
      'rstest/expect-expect': [
        'warn',
        {
          assertFunctionNames: ['expect*', 'assert', 'createAndValidate'],
        },
      ],
    },
  },
  {
    // Templates lack installed dependencies, and test fixtures can expect type errors.
    files: [
      'packages/create-rslib/template-*/**',
      'tests/integration/**/{__fixtures__,src}/**',
      'tests/e2e/**/src/**',
    ],
    languageOptions: {
      parserOptions: {
        projectService: false,
      },
    },
  },
  {
    files: ['tests/integration/minify/__fixtures__/src/index.ts'],
    rules: {
      // The minify tests check whether the deliberately unused baz is emitted.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { varsIgnorePattern: '^(?:_|baz$)', argsIgnorePattern: '^_' },
      ],
    },
  },
]);

define.fmt({
  ignorePatterns: [
    // The formatter does not yet parse TypeScript 7.1 ambient import attributes.
    'tests/integration/dts-api-new/text-imports/src/env.d.ts',
  ],
  plugins: ['heading-case'],
  singleQuote: true,
  sortPackageJson: true,
});

define.staged({
  '*.{md,mdx,css,less,scss,json,jsonc,json5}': 'rs fmt',
  '*.{js,jsx,ts,tsx,mjs,mjsx,cjs,cjsx,mts,mtsx,cts,ctsx}': [
    'rs lint --type-check',
    'rs fmt',
  ],
});
