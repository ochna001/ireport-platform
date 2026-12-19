/**
 * Component-test config (React Native Testing Library + jest-expo).
 * Kept separate from jest.config.js (which runs pure node-env unit tests)
 * so the two environments never clash.
 *
 * Run:  npm run test:components
 */
module.exports = {
  preset: 'jest-expo',
  testMatch: ['**/src/__tests__/components/**/*.test.{ts,tsx}'],
  setupFilesAfterEnv: ['<rootDir>/src/__tests__/setup.components.ts'],
  // RNTL v13 auto-extends expect with the native matchers (no extend-expect file).
  moduleNameMapper: {
    '^@/(.*)$': '<rootDir>/$1',
  },
};
