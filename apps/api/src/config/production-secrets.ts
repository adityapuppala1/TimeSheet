/**
 * Which secrets the production boot check in server.ts#assertProductionSafety looks at, and the one
 * relationship between them it refuses. Lives here rather than inline in server.ts so a test can
 * pin it — server.ts cannot be imported without starting a server.
 *
 * PLATFORM_ADMIN_JWT_SECRET WAS NOT ON THE LIST, and it is the most powerful of the four: it signs
 * the tokens of a console that can drop any customer's database. A placeholder or a hand-typed value
 * booted fine in production while the same value in JWT_ACCESS_SECRET refused to.
 */
import { createHash } from "node:crypto";

import { parseBuddyKeyRing } from "./buddy-key-ring.js";
import { mayTryPrivateChat, type TrialServer } from "./buddy-private-trial.js";
import { parseHrKeyRing } from "./hr-key-ring.js";
import { parsePushKey } from "./push-key.js";

interface SecretEnv {
  JWT_ACCESS_SECRET: string;
  JWT_REFRESH_SECRET: string;
  PLATFORM_ADMIN_JWT_SECRET: string;
  ENCRYPTION_KEY: string;
  /** The HR key ring (config/hr-key-ring.ts). Optional: unset means HR encryption is off. */
  HR_DATA_KEYS?: string;
  /** The Buddy Chat master keys (config/buddy-key-ring.ts). Optional: unset means Buddy Chat can't be switched on. */
  BUDDY_DATA_KEYS?: string;
  /** The key for push notifications (config/push-key.ts). Optional: unset means no push is sent. */
  WEB_PUSH_PRIVATE_KEY?: string;
}

/**
 * Every secret the entropy check in server.ts runs over, by name. Each HR and Buddy Chat ring key is checked on its
 * own, named by version ("HR_DATA_KEYS v2"), so the boot error says which one to replace without
 * printing it. env.ts has already refused a malformed ring by the time server.ts calls this.
 */
export function productionSecretsToCheck(env: SecretEnv): ReadonlyArray<readonly [string, string]> {
  const secrets: Array<readonly [string, string]> = [
    ["JWT_ACCESS_SECRET", env.JWT_ACCESS_SECRET],
    ["JWT_REFRESH_SECRET", env.JWT_REFRESH_SECRET],
    ["PLATFORM_ADMIN_JWT_SECRET", env.PLATFORM_ADMIN_JWT_SECRET],
    ["ENCRYPTION_KEY", env.ENCRYPTION_KEY]
  ];
  for (const [name, ring] of [["HR_DATA_KEYS", parseHrKeyRing(env.HR_DATA_KEYS)], ["BUDDY_DATA_KEYS", parseBuddyKeyRing(env.BUDDY_DATA_KEYS)]] as const) {
    for (const version of ring?.versions() ?? []) secrets.push([`${name} v${version}`, ring?.keyFor(version)?.toString("hex") ?? ""]);
  }
  const push = parsePushKey(env.WEB_PUSH_PRIVATE_KEY);
  if (push) secrets.push(["WEB_PUSH_PRIVATE_KEY", push.toString("hex")]);
  return secrets;
}

/**
 * SHA-256 of (lower-cased) keys this repository itself commits for CI and tests: the HR and Buddy Chat
 * ring keys and ENCRYPTION_KEYs in scripts/ci-docker.mjs, .github/workflows/ci.yml and apps/api/vitest*.config.ts.
 * Stored as fingerprints so no key literal sits here; production-secrets.test.ts re-reads those
 * files and fails when one is added there and not here.
 */
const REPO_TEST_KEY_SHA256 = new Set([
  "a8ae6e6ee929abea3afcfc5258c8ccd6f85273e0d4626d26c7279f3250f77c8e",
  "7b9d07f2404b102b3c62fede026097c5ab81668f18414abd8ea560cecb008006",
  "3c4c47e34a43b86db072af6c53b921127c58bd79c0922e222ad1322561709512",
  "0a54c0def4dfa6dc07f9697696e380b10fdafbb388d474ead55adab7cb337155",
  "2a8abfa8cb9906290437854193ca6bca41d4d4e26d1d454bd66a35158095e737",
  "5928beb87fd43dcaafcaade42a12ce19affd538f6980a642a16d115821da8408"
]);

/** The shortest p such that value[i] === value[i - p] throughout (value.length when none). */
function smallestPeriod(value: string): number {
  for (let period = 1; period <= value.length / 2; period += 1) {
    let repeats = true;
    for (let index = period; index < value.length && repeats; index += 1) {
      repeats = value[index] === value[index - period];
    }
    if (repeats) return period;
  }
  return value.length;
}

/**
 * What server.ts's entropy estimate cannot see: a key copied from this repo's CI or test config
 * (public, so not a secret at all), and a value that is one short block repeated
 * ("0123456789abcdef" x4 has 16 distinct characters and 4 bits/char, and still only 64 bits). null
 * when neither; otherwise a phrase for the boot error that never includes the value.
 */
export function knownWeakSecretProblem(secret: string): string | null {
  const fingerprint = createHash("sha256").update(secret.toLowerCase(), "utf8").digest("hex");
  if (REPO_TEST_KEY_SHA256.has(fingerprint)) return "is a CI/test value committed to this repository";
  const period = smallestPeriod(secret.toLowerCase());
  if (period < secret.length) return `is a ${period}-character pattern repeated`;
  return null;
}

/** Private chat is not reviewed by an outside team yet, so a live server never runs a trial of it (services/buddy/private/mode.ts asks once more at every request). */
export function privateTrialInProduction(env: TrialServer & { BUDDY_PRIVATE_TRIAL?: string }): string | null {
  if (env.BUDDY_PRIVATE_TRIAL === undefined || mayTryPrivateChat(env)) return null;
  const profile = env.APP_ENV ? ` and APP_ENV=${env.APP_ENV}` : "";
  return `BUDDY_PRIVATE_TRIAL is set together with NODE_ENV=${env.NODE_ENV}${profile}. A trial of Private chat needs a server of its own with NODE_ENV=development, never a live one.`;
}

/**
 * The console secret must not BE a tenant secret.
 *
 * The issuer/audience pair already stops a tenant token verifying as a console token, so sharing a
 * value is not an instant exploit. It does mean the separation the console was designed around is
 * one leak deep instead of two: whoever reads the tenant secret off any tenant-side host or log has
 * the console's too, and the console's is the one that mints owners.
 */
export function reusedSecretProblem(env: SecretEnv): string | null {
  for (const name of ["JWT_ACCESS_SECRET", "JWT_REFRESH_SECRET"] as const) {
    if (env.PLATFORM_ADMIN_JWT_SECRET === env[name]) {
      return `PLATFORM_ADMIN_JWT_SECRET is the same value as ${name} — the console's signing secret must be its own.`;
    }
  }
  return null;
}
