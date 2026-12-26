import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

export default [
    { ignores: ['dist/**'] },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        rules: {
            curly: ['error', 'all'],
            eqeqeq: ['error', 'always'],
        },
    },
    {
        files: ['src/**/*.ts'],
        languageOptions: {
            globals: globals.browser,
        },
    },
    {
        files: ['tests/**/*.ts', 'scripts/**/*.ts', 'vite.config.ts'],
        languageOptions: {
            globals: globals.node,
        },
    },
];
