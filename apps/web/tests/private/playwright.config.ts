/** Private chat's own tests, in three browsers. Not part of `npm test` or `npm run test:e2e`: start them with `npm run test:private -w apps/web`. */
import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  workers: 1,
  retries: 0,
  timeout: 240_000,
  expect: { timeout: 20_000 },
  reporter: [["list"]],
  outputDir: `test-results/${process.env.PRIVATE_RUN ?? "one"}`,
  projects: (["chromium", "firefox", "webkit"] as const).map((browserName) => ({ name: browserName, use: { browserName } }))
});
