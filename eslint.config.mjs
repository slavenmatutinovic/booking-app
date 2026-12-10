// eslint.config.mjs — ESLint 9/10 Flat Config za ceo monorepo
import js from '@eslint/js';
import tsParser from '@typescript-eslint/parser';
import tsPlugin from '@typescript-eslint/eslint-plugin';
import reactPlugin from 'eslint-plugin-react';
import reactHooksPlugin from 'eslint-plugin-react-hooks';
import eslintPluginPrettierRecommended from 'eslint-plugin-prettier/recommended';
import globals from 'globals';

export default [
  // 1. Globalno ignorisani direktorijumi i stari config fajlovi
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/coverage/**',
      'backend/booking_app_secure_backups/**',
      'backend/prisma/migrations/**',
      'frontend/eslint.config.js', // [IZMENA] Ignorišemo stari Vite ESLint config da se ne sudara sa root flat config-om
    ],
  },

  // 2. Osnovna JS pravila
  js.configs.recommended,

  // 3. TypeScript konfiguracija za ceo projekat
  {
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      parser: tsParser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
      },
    },
    plugins: {
      '@typescript-eslint': tsPlugin,
    },
    rules: {
      ...tsPlugin.configs.recommended.rules,
      'no-undef': 'off',
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'warn',
      'no-console': ['warn', { allow: ['warn', 'error', 'log', 'info', 'assert'] }],
    },
  },

  // 4. Backend & Shared okruženje — [IZMENA] Prošireno na .js fajlove (jest.config.js, concurrency-test.js)
  {
    files: ['backend/**/*.{ts,js}', 'shared/**/*.{ts,js}'],
    languageOptions: {
      globals: {
        ...globals.node,
      },
    },
  },

  // [NOVO] Dozvoljavamo Express global augmentation (declare global { namespace Express }) u authMiddleware.ts
  {
    files: ['backend/src/middleware/authMiddleware.ts'],
    rules: {
      '@typescript-eslint/no-namespace': 'off',
    },
  },

  // [NOVO] Prisma v7 generisani config fajl koristi @ts-nocheck
  {
    files: ['backend/prisma.config.ts'],
    rules: {
      '@typescript-eslint/ban-ts-comment': 'off',
    },
  },

  // 5. Frontend okruženje (Browser + React 19 + React Hooks)
  {
    files: ['frontend/**/*.{ts,tsx}'],
    plugins: {
      react: reactPlugin,
      'react-hooks': reactHooksPlugin,
    },
    languageOptions: {
      globals: {
        ...globals.browser,
      },
      parserOptions: {
        ecmaFeatures: { jsx: true },
      },
    },
    settings: {
      react: { version: 'detect' },
    },
    rules: {
      ...reactPlugin.configs.recommended.rules,
      ...reactHooksPlugin.configs.recommended.rules,
      'react/react-in-jsx-scope': 'off',
      'react/prop-types': 'off',
    },
  },

  // 6. Test fajlovi
  {
    files: ['**/*.test.{ts,tsx}', '**/tests/**/*.{ts,tsx}', 'e2e/**/*.ts'],
    rules: {
      '@typescript-eslint/no-explicit-any': 'off',
    },
  },

  // 7. Prettier integracija
  eslintPluginPrettierRecommended,
  {
    rules: {
      'prettier/prettier': ['error', { endOfLine: 'auto' }],
    },
  },
];
