/**
 * Jest Configuration for iReport Mobile App
 * Using simple node environment for unit tests (validation, security)
 */

module.exports = {
  testEnvironment: 'node',
  testMatch: [
    '**/src/__tests__/**/*.test.{ts,tsx}',
  ],
  // Component tests live in src/__tests__/components and run under the
  // jest-expo preset via jest.config.components.js — exclude them here so the
  // node-env unit runner doesn't try to execute them.
  testPathIgnorePatterns: ['/node_modules/', '/src/__tests__/components/'],
  moduleFileExtensions: ['ts', 'tsx', 'js', 'jsx', 'json', 'node'],
  transform: {
    '^.+\\.(ts|tsx)$': ['ts-jest', {
      tsconfig: {
        module: 'commonjs',
        esModuleInterop: true,
        allowSyntheticDefaultImports: true,
      },
    }],
  },
  collectCoverageFrom: [
    'app/**/*.{ts,tsx}',
    'components/**/*.{ts,tsx}',
    'lib/**/*.{ts,tsx}',
    'hooks/**/*.{ts,tsx}',
    '!**/*.d.ts',
    '!**/node_modules/**',
  ],
  coverageThreshold: {
    global: {
      branches: 50,
      functions: 50,
      lines: 50,
      statements: 50,
    },
  },
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/$1',
  },
};
