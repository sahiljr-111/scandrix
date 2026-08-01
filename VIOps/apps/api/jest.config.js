/**
 * Phase 4 hardening: focused unit-test config. Tests are pure-Jest with
 * mocked dependencies (no DB, no Redis, no NestJS app bootstrap). They
 * exercise the critical-path logic — auth flow, repo-access scoping, and
 * approval workflow races — that a 1-2 DEVOPS + 25-dev team relies on.
 *
 * Run with: `pnpm --filter @scandrix/api test`
 */
module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  rootDir: 'src',
  testRegex: '.*\\.spec\\.ts$',
  moduleFileExtensions: ['ts', 'js', 'json'],
  transform: {
    '^.+\\.ts$': [
      'ts-jest',
      {
        // Skip strict type-check during tests — we're already running
        // `pnpm typecheck` separately. This keeps the test runner fast.
        isolatedModules: true,
      },
    ],
  },
  clearMocks: true,
};
