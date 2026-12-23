// @ts-check
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import globals from 'globals';

export default tseslint.config(
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/dist-web/**',
      '**/build/**',
      '**/coverage/**',
      '**/src-tauri/target/**',
      '**/src-tauri/gen/**',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['**/*.{ts,tsx,mjs}'],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser, ...globals.es2022 },
    },
    rules: {
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
      '@typescript-eslint/consistent-type-imports': ['error', { prefer: 'type-imports' }],
      'no-console': ['warn', { allow: ['warn', 'error', 'info'] }],
    },
  },
  {
    files: ['apps/likapcs-admin/src/**/*.{ts,tsx}', 'apps/likapcs-client/src/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: { ...reactHooks.configs.recommended.rules },
  },
  {
    files: ['**/*.test.ts', '**/*.test.tsx', 'apps/likapcs-server/src/cli.ts', 'scripts/**'],
    rules: { 'no-console': 'off' },
  },
  // The phone's offline worker runs in the browser service-worker scope.
  {
    files: ['apps/likapcs-phone/public/sw.js'],
    languageOptions: { globals: { ...globals.serviceworker } },
  },
  // likalivepcs (Android): the screens are one plain browser script inside the APK, and the
  // checks are command-line scripts that report on the console.
  {
    files: ['apps/likapcs-live/android/app/src/main/assets/www/**/*.js'],
    languageOptions: { sourceType: 'script', globals: { ...globals.browser } },
  },
  {
    files: ['apps/likapcs-live/e2e/**'],
    rules: { 'no-console': 'off' },
  },
);
