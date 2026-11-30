import js from '@eslint/js';
import globals from 'globals';

const ignores = [
  'legacy/',
  'capturas/',
  '.perfil/',
  'node_modules/',
  'reports/',
  '.stryker-tmp/',
  '.superpowers/',
];

export default [
  { ignores },
  js.configs.recommended,
  {
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: globals.node,
    },
  },
  {
    files: ['src/domain/**/*.js'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^(?!\\.{1,2}/)',
              message: 'Domain may only import relative modules inside the domain.',
            },
            {
              regex: '^(\\.\\./)+(application|infrastructure|cli)(/|$)',
              message: 'Domain must not depend on outer layers.',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression',
          message: 'Dynamic imports are not allowed in the domain.',
        },
      ],
    },
  },
  {
    files: ['src/application/**/*.js'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: '^(?!\\.{1,2}/)',
              message: 'Application may only import relative modules.',
            },
            {
              regex: '^(\\.\\./)+(infrastructure|cli)(/|$)',
              message: 'Application must not depend on infrastructure or cli.',
            },
          ],
        },
      ],
      'no-restricted-syntax': [
        'error',
        {
          selector: 'ImportExpression',
          message: 'Dynamic imports are not allowed in the application layer.',
        },
      ],
    },
  },
];
