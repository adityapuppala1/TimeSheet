import { defineConfig } from "vitest/config";
import { deriveTestDbUrls } from "./tests/setup/derive-test-db-urls.js";

const { tenantUrl, controlUrl } = deriveTestDbUrls();

export default defineConfig({
  test: {
    include: ["tests/integration/**/*.test.ts"],
    environment: "node",
    globals: false,
    restoreMocks: true,
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // Both integration test files share ONE pair of throwaway databases (created once in
    // globalSetup) — running them concurrently would race on the same rows.
    fileParallelism: false,
    globalSetup: ["./tests/setup/global-setup.integration.ts"],
    env: {
      NODE_ENV: "test",
      DATABASE_URL: tenantUrl,
      CONTROL_DATABASE_URL: controlUrl,
      // Test-only HR key ring (utils/hr-crypto.ts), not a credential. Set here rather than inherited
      // from apps/api/.env so the integration tier always has one; it must differ from the
      // ENCRYPTION_KEY that .env supplies (env.ts refuses to boot when a ring key equals it).
      HR_DATA_KEYS: "v1:7e44dff877728ea858fee936c0471128ff0767cdfcbecf2603de1bc9a7443e46",
      // The same for Buddy Chat (utils/buddy-crypto.ts).
      BUDDY_DATA_KEYS: "v1:ee3d9c600126d30d466448dc2a168ba3be0e4042e437bb20ac75d619b8c0bab8"
      // JWT_*_SECRET / ENCRYPTION_KEY / ANTHROPIC_API_KEY are deliberately NOT overridden here —
      // they fall through from the developer's real apps/api/.env (dotenv.config() in env.ts
      // never clobbers an already-set process.env var), so encryptSecret/decryptSecret used by
      // global-setup's seeding and by the app code under test agree on the same key.
    }
  }
});
