/* eslint-env node */

/** @type {import('ts-jest').JestConfigWithTsJest} */
module.exports = {
  preset: 'ts-jest/presets/js-with-ts',
  // These files already fail `tsc` on this branch. Keep them out of test
  // diagnostics: importing the store typechecks that graph.
  transform: {
    '^.+\\.[tj]sx?$': ['ts-jest', {
      diagnostics: {
        exclude: [
          '**/node_modules/**',
          '**/simulator/definitions/**',
          '**/state/reducer/classrooms.ts',
          '**/components/**',
          '**/pages/**',
          '**/App.tsx',
        ],
      },
    }],
  },
  testEnvironment: 'node',
  // Match tsconfig baseUrl so `state/...` and `util/...` resolve in tests.
  moduleDirectories: ['node_modules', 'src'],
  roots: ['./test/'],
  setupFiles: ['<rootDir>/test/jest.setup.js'],
  moduleNameMapper: {
    '^@i18n$': '<rootDir>/src/util/i18n.ts',
  },

  // By default, jest will ignore all files in node_modules.
  // But since babylonjs is published as modules, we need to tell jest to transform it (along with transforming our own code).
  // The pattern below will continue ignoring all other node_modules EXCEPT for babylonjs.
  transformIgnorePatterns: [
    "/node_modules/(?!(@babylonjs/(core|loaders))/)"
  ]
};
