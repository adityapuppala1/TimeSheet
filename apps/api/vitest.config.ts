import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["tests/unit/**/*.test.ts"],
    environment: "node",
    globals: false,
    restoreMocks: true,
    testTimeout: 10_000,
    // Off unless asked for (`--coverage`), so the normal run stays as fast as it is. `lcov` is
    // what sonar-project.properties reads; `text` is for a human running it locally.
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      reportsDirectory: "coverage",
      // The measurement target is the code under test, not the fixtures that exercise it.
      include: ["src/**/*.ts"],
      exclude: ["src/generated/**", "src/**/*.d.ts"]
    },
    env: {
      NODE_ENV: "test",
      // Deliberately unreachable — if a "unit" test forgets to mock something and code tries a
      // real connection, it should fail fast and loudly, never silently touch a real database.
      // `pool_timeout=1`: Prisma 7's driver pool retries a failed connection until its acquire
      // timeout (10s by default) instead of failing at once as Prisma 6's engine did.
      DATABASE_URL: "mysql://127.0.0.1:3306/no_db_should_ever_be_touched_by_unit_tests?connect_timeout=1&pool_timeout=1",
      CONTROL_DATABASE_URL: "mysql://127.0.0.1:3306/no_db_should_ever_be_touched_by_unit_tests?connect_timeout=1&pool_timeout=1",
      JWT_ACCESS_SECRET: "unit-test-access-secret-not-for-real-use-0123456789",
      JWT_REFRESH_SECRET: "unit-test-refresh-secret-not-for-real-use-0123456789",
      PLATFORM_ADMIN_JWT_SECRET: "unit-test-platform-admin-secret-not-for-real-use-0123456789",
      ENCRYPTION_KEY: "6e74a4d4d87c469904ac4d9f7cd499934a54566bf7b8ee322364b36e60f84458",
      // Test-only HR key ring (utils/hr-crypto.ts), not a credential. Must differ from ENCRYPTION_KEY above:
      // env.ts refuses to boot when a ring key equals it.
      HR_DATA_KEYS: "v1:7e44dff877728ea858fee936c0471128ff0767cdfcbecf2603de1bc9a7443e46",
      // Test-only Buddy Chat master key (utils/buddy-crypto.ts), different from both.
      BUDDY_DATA_KEYS: "v1:ee3d9c600126d30d466448dc2a168ba3be0e4042e437bb20ac75d619b8c0bab8",
      WEB_ORIGIN: "http://localhost:5173",
      APP_BASE_URL: "http://localhost:5173",
      DEFAULT_ORG_SLUG: "default",
      // Non-empty so ai.service.ts#resolveApiKey's fallback doesn't 503 before ever reaching
      // the mocked SDK — the Anthropic client itself is mocked in AI unit tests, so this value
      // is never actually sent anywhere.
      ANTHROPIC_API_KEY: "test-anthropic-key-not-a-real-credential"
    }
  }
});
