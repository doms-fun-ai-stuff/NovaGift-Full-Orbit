import js from '@eslint/js';
import globals from 'globals';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: [
      'dist',
      'dist/**',
      'build',
      'coverage',
      'public',
      'node_modules',
      '*.config.js',
      '*.config.ts',
      'vite.config.d.ts',
      // Local rig state and test output (generated, gitignored)
      '.rig/**',
      'test-results/**',
      // Archive directories
      'archive/**',
      'api/**',
      // Server build artifacts
      'server/dist/**',
      'server/lib/**/*.js',
      'server/templates/**/*.js',
      // Lint logs
      'lint-output*.txt',
    ],
  },
  {
    extends: [js.configs.recommended, ...tseslint.configs.recommended],
    files: ['**/*.{ts,tsx}'],
    languageOptions: {
      ecmaVersion: 2020,
      globals: globals.browser,
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      '@typescript-eslint/no-unused-vars': ['warn', { argsIgnorePattern: '^_' }],
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },
  // Override for backend/test artifacts - relax rules for Node.js code and test files
  {
    files: [
      'server/**/*',
      'scripts/**/*',
      'tests/**/*',
      '**/__tests__/**',
      '**/*.test.ts',
      '**/*.test.tsx',
      '**/*.spec.ts',
      '**/*.spec.tsx',
    ],
    rules: {
      // Backend files aren't loaded by Vite, so react-refresh doesn't apply
      'react-refresh/only-export-components': 'off',
      // Allow intentional any in test mocks and Node.js integration code
      '@typescript-eslint/no-explicit-any': 'off',
    },
  }
);
