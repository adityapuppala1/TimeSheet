/**
 * The production boot check's list of secrets (config/production-secrets.ts). The HR key ring's
 * keys are each checked for strength under their own version name, so a hand-typed or placeholder
 * HR key refuses to boot in production like any other secret. Keys are throwaway, generated here.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { knownWeakSecretProblem, productionSecretsToCheck } from "../../src/config/production-secrets.js";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../../../../${rel}`, import.meta.url)), "utf8");

const base = {
  JWT_ACCESS_SECRET: randomBytes(32).toString("base64"),
  JWT_REFRESH_SECRET: randomBytes(32).toString("base64"),
  PLATFORM_ADMIN_JWT_SECRET: randomBytes(32).toString("base64"),
  ENCRYPTION_KEY: randomBytes(32).toString("hex")
};

describe("productionSecretsToCheck", () => {
  it("checks each HR ring key's entropy by version when HR_DATA_KEYS is set, and adds nothing when unset", () => {
    const names = ["JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET", "PLATFORM_ADMIN_JWT_SECRET", "ENCRYPTION_KEY"];
    expect(productionSecretsToCheck(base).map(([name]) => name)).toEqual(names);
    expect(productionSecretsToCheck({ ...base, HR_DATA_KEYS: undefined }).map(([name]) => name)).toEqual(names);
    expect(productionSecretsToCheck({ ...base, HR_DATA_KEYS: "  " }).map(([name]) => name)).toEqual(names);

    const k1 = randomBytes(32).toString("hex");
    const k3 = randomBytes(32).toString("hex");
    const checked = productionSecretsToCheck({ ...base, HR_DATA_KEYS: `v3:${k3}, v1:${k1}` });
    expect(checked.map(([name]) => name)).toEqual([...names, "HR_DATA_KEYS v1", "HR_DATA_KEYS v3"]);
    expect(checked.find(([name]) => name === "HR_DATA_KEYS v1")?.[1].toLowerCase()).toBe(k1);
    expect(checked.find(([name]) => name === "HR_DATA_KEYS v3")?.[1].toLowerCase()).toBe(k3);
  });
});

describe("knownWeakSecretProblem (production boot refuses repo test keys and repeating patterns)", () => {
  /** Every 64-hex HR ring key and ENCRYPTION_KEY committed to the repo's CI and test configs. */
  function repoTestKeys(): string[] {
    const files = ["scripts/ci-docker.mjs", ".github/workflows/ci.yml", "apps/api/vitest.config.ts", "apps/api/vitest.integration.config.ts"];
    const found = new Set<string>();
    for (const file of files) {
      for (const match of read(file).matchAll(/(?:HR_DATA_KEYS|ENCRYPTION_KEY)\s*[:=]\s*"?(?:v\d+:)?([0-9a-fA-F]{64})/g)) found.add(match[1]);
    }
    return [...found];
  }

  it("refuses every HR ring key and ENCRYPTION_KEY committed in CI/test configs, in either case, without echoing it", () => {
    const keys = repoTestKeys();
    // ci.yml/ci-docker share one ENCRYPTION_KEY and one ring; the vitest configs add one of each.
    expect(keys.length).toBeGreaterThanOrEqual(4);
    for (const key of keys) {
      for (const spelling of [key.toLowerCase(), key.toUpperCase()]) {
        const problem = knownWeakSecretProblem(spelling);
        expect(problem).toBeTruthy();
        expect(problem).not.toMatch(/[0-9a-f]{16}/i);
      }
    }
  });

  it("refuses a value that is a short pattern repeated, and accepts real random secrets", () => {
    const block8 = randomBytes(8).toString("hex");
    const block16 = randomBytes(16).toString("hex");
    for (const weak of ["ab".repeat(32), block8.repeat(4), block16.repeat(2), `${block8.repeat(4)}`.toUpperCase(), "abcdefghij".repeat(7).slice(0, 64)]) {
      const problem = knownWeakSecretProblem(weak);
      expect(problem, weak.length.toString()).toMatch(/repeat/);
      expect(problem).not.toContain(weak.slice(0, 16));
    }
    for (let i = 0; i < 20; i += 1) {
      expect(knownWeakSecretProblem(randomBytes(32).toString("hex"))).toBeNull();
      expect(knownWeakSecretProblem(randomBytes(48).toString("base64"))).toBeNull();
    }
  });

  it("server.ts runs it over every production secret, next to looksLikeWeakSecret", () => {
    const server = read("apps/api/src/server.ts");
    expect(server).toMatch(/import \{[^}]*knownWeakSecretProblem[^}]*\} from "\.\/config\/production-secrets\.js"/);
    expect(server).toMatch(/for \(const \[name, value\] of productionSecretsToCheck\(env\)\) \{\s*const weakness = looksLikeWeakSecret\(value\) \?\? knownWeakSecretProblem\(value\);/);
  });
});

describe("env.ts boot check on HR_DATA_KEYS (D2)", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function boot(): Promise<unknown> {
    vi.resetModules();
    try {
      await import("../../src/config/env.js");
      return null;
    } catch (error) {
      return error;
    }
  }

  it("boots without a ring, with a good one, and with a blank one", async () => {
    vi.stubEnv("HR_DATA_KEYS", "");
    expect(await boot()).toBeNull();
    vi.stubEnv("HR_DATA_KEYS", `v1:${randomBytes(32).toString("hex")},v2:${randomBytes(32).toString("hex")}`);
    vi.stubEnv("HR_DATA_KEY_ACTIVE", "1");
    expect(await boot()).toBeNull();
    const { env } = await import("../../src/config/env.js");
    expect(env.HR_DATA_KEY_ACTIVE).toBe(1);
  });

  it("HR_DATA_KEY_ACTIVE accepts only a plain version number, like the ring parser (no 0x2, 2.0 or 02)", async () => {
    vi.stubEnv("HR_DATA_KEYS", `v1:${randomBytes(32).toString("hex")},v2:${randomBytes(32).toString("hex")}`);
    for (const bad of ["0x2", "2.0", "02", "2e0", "+2", "0", "-1", "10000"]) {
      vi.stubEnv("HR_DATA_KEY_ACTIVE", bad);
      const error = await boot();
      expect(error, bad).toBeTruthy();
      expect(`${(error as Error).message}`, bad).toMatch(/HR_DATA_KEY_ACTIVE/);
    }
    vi.stubEnv("HR_DATA_KEY_ACTIVE", " 2 ");
    expect(await boot()).toBeNull();
    const { env } = await import("../../src/config/env.js");
    expect(env.HR_DATA_KEY_ACTIVE).toBe(2);
  });

  it("refuses a malformed ring and a ring key equal to ENCRYPTION_KEY, without echoing the key", async () => {
    const encryptionKey = process.env.ENCRYPTION_KEY ?? "";
    const good = randomBytes(32).toString("hex");
    for (const [raw, pattern] of [
      [`v1:${encryptionKey}`, /ENCRYPTION_KEY/],
      [`v1:${good},v1:${randomBytes(32).toString("hex")}`, /v1 twice/],
      [`v1:${good.slice(1)}`, /entry 1/]
    ] as const) {
      vi.stubEnv("HR_DATA_KEYS", raw);
      const error = await boot();
      expect(error).toBeTruthy();
      const text = `${(error as Error).message} ${JSON.stringify(error)}`;
      expect(text).toMatch(pattern);
      expect(text).not.toMatch(/[0-9a-f]{63}/i);
    }
  });
});
