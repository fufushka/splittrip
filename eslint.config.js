// Лінт з правилами на основі типів (ADR-0005). Форматування — лише Prettier.
import js from '@eslint/js';
import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig(
  // `**/dist/` — і зібрані пакети `packages/*/dist` (ADR-0033).
  { ignores: ['**/dist/', 'coverage/', '.stryker-tmp/'] },
  js.configs.recommended,
  tseslint.configs.strictTypeChecked,
  tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
  },
  {
    // describe/it з node:test повертають проміси, які раннер обробляє сам.
    files: ['test/**/*.ts'],
    rules: {
      '@typescript-eslint/no-floating-promises': [
        'error',
        {
          allowForKnownSafeCalls: [
            { from: 'package', package: 'node:test', name: ['describe', 'it', 'test', 'suite'] },
          ],
        },
      ],
    },
  },
  {
    // Один глобальний обробник помилок замість try/catch у роутах і сервісах (ADR-0021).
    files: ['src/modules/http/**/*.ts', 'src/modules/trips/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'TryStatement',
          message: 'try заборонено в http і trips: помилки обробляє setErrorHandler (ADR-0021).',
        },
      ],
    },
  },
  {
    files: ['**/*.js', '**/*.cjs'],
    extends: [tseslint.configs.disableTypeChecked],
  },
  {
    files: ['**/*.cjs'],
    languageOptions: { sourceType: 'commonjs', globals: { module: 'writable' } },
  },
  {
    // Сценарії k6 (architecture.md лаби 5, розд. 5.2): глобальні змінні рантайму k6, не Node.
    files: ['scripts/perf/k6/**/*.js'],
    languageOptions: {
      globals: {
        __ENV: 'readonly',
        __VU: 'readonly',
        __ITER: 'readonly',
        open: 'readonly',
        console: 'readonly',
      },
    },
  },
);
