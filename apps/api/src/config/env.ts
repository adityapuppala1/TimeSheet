/**
 * WHAT: loads `.env`, validates every environment variable this API depends on against a Zod
 * schema, and exports the single typed `env` object everything else imports.
 * WHY: a missing/malformed env var should fail loudly at boot (a clear Zod error naming exactly
 * which variable and why), not surface later as a cryptic runtime error three services deep —
 * `schema.parse(process.env)` at the bottom of this file is what enforces that.
 * HOW: only six variables have no default (`DATABASE_URL`, `CONTROL_DATABASE_URL`,
 * `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `PLATFORM_ADMIN_JWT_SECRET`, `ENCRYPTION_KEY`) —
 * everything else degrades to a sane default so a fresh checkout boots without needing every
 * knob configured. `server.ts#assertProductionSafety` adds a second, stricter layer on top of
 * this (secret-strength entropy checks) that only runs when `NODE_ENV=production`.
 * WHO calls this: every file in the API imports `{ env }` from here — it's the one place
 * `process.env` is read directly.
 */
import { existsSync } from "node:fs";
import os from "node:os";
import { isAbsolute, resolve } from "node:path";

import dotenv from "dotenv";
import { z } from "zod";

import { fileStorageConfigProblem } from "./file-storage-config.js";
import { buddyKeyRingProblem } from "./buddy-key-ring.js";
import { privateTrialProblem } from "./buddy-private-trial.js";
import { pushContactProblem, pushKeyBootProblem } from "./push-key.js";
import { weatherKeyProblem, weatherPairProblem, weatherUrlProblem } from "./weather.js";
import { hrKeyRingProblem } from "./hr-key-ring.js";
import { zonedParts } from "../utils/recipient-time.js";

/**
 * Environment profiles. `APP_ENV` picks WHICH .env file configures this process:
 *
 *   (unset)              → .env                (local development — unchanged default)
 *   APP_ENV=uat          → .env.uat, then .env (uat wins on conflicts, .env fills gaps)
 *   APP_ENV=production   → .env.production, then .env
 *
 * Layering works because dotenv never overwrites a variable that's already set — the profile
 * file loads FIRST, so its values win; the base .env only fills whatever the profile left out.
 * Real shell environment variables beat both, unchanged.
 *
 * A NAMED profile whose file is missing is a hard, loud failure — an operator who asked for
 * "uat" and silently got local database credentials would be debugging the wrong universe.
 * Copy apps/api/.env.uat.example → .env.uat (same for production) and fill it in.
 */
const APP_ENV = process.env.APP_ENV?.trim();
if (APP_ENV) {
  const profilePath = `.env.${APP_ENV}`;
  const result = dotenv.config({ path: profilePath, quiet: true });
  if (result.error) {
    console.error(
      `[env] APP_ENV=${APP_ENV} but ${profilePath} could not be read (${(result.error as Error).message}).\n` +
        `[env] Copy .env.${APP_ENV}.example to ${profilePath} in apps/api/ and fill it in — refusing to boot with the wrong environment's config.`
    );
    process.exit(1);
  }
  console.log(`[env] profile: ${APP_ENV} (${profilePath}, with .env as fallback for unset keys)`);
}
// `quiet`: dotenv 17+ prints "injecting env (N) from .env" on every load, to stderr — noise in every
// log, and worse, in the error log a supervisor watches.
dotenv.config({ quiet: true });

/**
 * Force the Node.js process timezone before any Date is created elsewhere.
 *
 * Defaults to Asia/Kolkata (IST, UTC+5:30) so daily-reminder cron hours,
 * audit timestamps, and email "createdAt" formatting line up with India
 * business hours regardless of where the host runs.
 *
 * Override via `TZ=Europe/London` (or any IANA zone) in apps/api/.env.
 */
process.env.TZ = process.env.TZ || "Asia/Kolkata";

/**
 * An OPTIONAL directory variable that, when set at all, must be an absolute path with no `..`
 * segment. Empty string is the "not configured, use the built-in default" signal — see the
 * STORAGE_* block below for why absolute-only is the rule for these specifically, when
 * `UPLOAD_DIR` above is deliberately allowed to stay relative for backward compatibility.
 */
function absoluteDirectory(name: string) {
  return z
    .string()
    .default("")
    .transform((value) => value.trim())
    .refine(
      (value) => value === "" || (isAbsolute(value) && !value.split(/[\\/]+/).includes("..") && !value.includes("\0")),
      String.raw`${name} must be an ABSOLUTE filesystem path with no ".." segments (e.g. C:\TimeSphere_Uploads or /srv/timesphere/uploads). Leave it unset to keep the current default.`
    );
}

/** An optional free-text setting: trimmed, "" when unset. */
function optionalSetting() {
  return z
    .string()
    .default("")
    .transform((value) => value.trim());
}

/** Short names of workspaces, with commas. A yes or no is no name. */
export const workspaceNamesOf = (value: string): string[] =>
  value.split(",").map((slug) => slug.trim().toLowerCase()).filter((slug) => slug !== "" && !["true", "false", "0", "1"].includes(slug));

const schema = z.object({
  NODE_ENV: z.string().default("development"),
  /** Which file of settings was read (above). Here for config/buddy-private-trial.ts. */
  APP_ENV: z.string().optional(),
  TZ: z.string().default("Asia/Kolkata"),
  DATABASE_URL: z.string().min(1),
  // The platform's own database (org registry, SSO config, plan tiers, platform-admin
  // accounts) — separate from every tenant's own database. See apps/api/prisma/control/schema.prisma
  // and apps/api/src/config/control-prisma.ts. Not yet consumed by the request path (that's
  // Phase B1's tenant-resolution middleware) — Phase B0 only needs it reachable for seeding.
  CONTROL_DATABASE_URL: z.string().min(1),
  // The Organization.slug used when a request's Host header doesn't carry a real subdomain
  // (localhost, a bare IP, an on-prem deployment's own domain with no subdomain routing set
  // up). A single-tenant on-prem deployment only ever has this one org and never needs real
  // subdomain routing at all — see prisma/control/seed.ts, which seeds an org with this slug.
  DEFAULT_ORG_SLUG: z.string().min(1).default("default"),
  /**
   * The domain workspace subdomains hang off — `timesphere.app`, so `acme.timesphere.app` is org
   * `acme`. Setting it turns this deployment into MULTI-ORG mode, which changes two things:
   * `resolveOrgSlug` derives the slug by stripping this suffix instead of counting DNS labels, and
   * a request to the bare domain serves the workspace finder instead of silently resolving to
   * DEFAULT_ORG_SLUG.
   *
   * WHY IT REPLACES LABEL COUNTING. The old rule was `labels.length < 3 → DEFAULT_ORG_SLUG`, which
   * is wrong in both directions: `timesphere.app` (the apex) fell through to one specific
   * customer's login page, and `timesphere.co.uk` read "timesphere" as a workspace slug. Neither
   * is guessable from label count; both are obvious once the real root is known.
   *
   * LEFT UNSET, NOTHING CHANGES. A single-org or on-prem install keeps the existing behaviour
   * exactly, including the DEFAULT_ORG_SLUG fallback, which is what every current deployment runs.
   */
  ROOT_DOMAIN: z.string().optional(),

  /**
   * Where clamd is listening, for upload malware scanning (services/virus-scan.service.ts).
   *
   * Only consulted when a workspace has `GlobalTicketSettings.virusScanEnabled` on, so a
   * deployment with no scanner needs neither of these set. The defaults describe the common
   * case: clamd on the same host, on its own default port.
   */
  CLAMAV_HOST: z.string().optional(),
  CLAMAV_PORT: z.coerce.number().int().positive().default(3310),
  // The MySQL server new tenant databases get physically created on when a platform admin
  // provisions an org through the console (Phase B8) — a DSN with credentials but no database
  // name, e.g. "mysql://root:@localhost:3306". Optional: a deployment that provisions tenant
  // databases some other way (a separate ops process, a different server per customer) simply
  // leaves this unset, and the provisioning endpoint returns a clear error instead of guessing.
  TENANT_DB_PROVISION_BASE_URL: z.string().optional(),
  JWT_ACCESS_SECRET: z.string().min(16),
  JWT_REFRESH_SECRET: z.string().min(16),
  // Deliberately separate from JWT_ACCESS_SECRET/JWT_REFRESH_SECRET (which every tenant
  // currently shares) — a platform-admin token must never verify successfully even if a
  // tenant secret ever leaked, since platform admins can see/administer every org.
  PLATFORM_ADMIN_JWT_SECRET: z.string().min(16),
  /**
   * Must an OWNER or OPERATOR have a second factor before the console admits them to anything but
   * enrolment? Those two roles can delete workspaces, restore over them and approve each other's
   * requests, so a password alone should not be enough to hold one.
   *
   * ON BY DEFAULT IN PRODUCTION, OFF ELSEWHERE — the API_TELEMETRY_ENABLED shape. A production
   * upgrade therefore sends every unenrolled owner/operator to enrolment at their next request,
   * which is the point; local development and CI keep signing in with a password alone, which is
   * what the dev scripts and the e2e suite do. Explicitly setting it always wins, either way.
   * Empty means unset (compose forwards `${PLATFORM_ADMIN_REQUIRE_MFA:-}`) — see the NATIVE_AI block
   * below for why that has to be said out loud.
   */
  PLATFORM_ADMIN_REQUIRE_MFA: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z
      .union([z.literal("true"), z.literal("false"), z.literal("1"), z.literal("0")])
      .default(process.env.NODE_ENV === "production" ? "true" : "false")
      .transform((value) => value === "true" || value === "1")
  ),
  // 32 raw bytes, hex-encoded (64 hex chars) — AES-256-GCM key for utils/encryption.ts.
  // Generate one with: openssl rand -hex 32
  ENCRYPTION_KEY: z.string().regex(/^[0-9a-f]{64}$/i, "ENCRYPTION_KEY must be a 64-character hex string (32 bytes) — generate one with: openssl rand -hex 32"),
  /**
   * The HR key ring: `v1:<64 hex>[,v2:<64 hex>...]`, AES-256-GCM keys for HR fields (spec C9; see
   * config/hr-key-ring.ts and utils/hr-crypto.ts). Deliberately separate from ENCRYPTION_KEY, and
   * refused at boot if any ring key equals it (the object-level check below).
   *
   * OPTIONAL, so an existing deployment upgrades without a new secret (decision D2). Without it,
   * anything that encrypts or decrypts HR data answers 503 HR_KEYS_MISSING; a MALFORMED ring
   * refuses to boot in every environment. Empty means unset (compose forwards `${HR_DATA_KEYS:-}`).
   */
  HR_DATA_KEYS: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.string().optional()
  ),
  /**
   * Pins the version new HR ciphertexts use (rolling deploys, D3). Unset: the highest in the ring.
   * The same strict spelling as a ring version (config/hr-key-ring.ts): "2", never "02", "2.0" or
   * "0x2", which a numeric coerce would have quietly read as 2.
   */
  HR_DATA_KEY_ACTIVE: z.preprocess(
    (value) => (typeof value === "string" ? value.trim() || undefined : value),
    z
      .string()
      .regex(/^[1-9]\d{0,3}$/, "HR_DATA_KEY_ACTIVE must be a key version number from HR_DATA_KEYS, such as 2.")
      .transform(Number)
      .optional()
  ),
  /** The Buddy Chat master keys, in the form of HR_DATA_KEYS (config/buddy-key-ring.ts). Optional: without them Buddy Chat can't be
   *  switched on. A malformed ring, or a key also used as ENCRYPTION_KEY or an HR key, refuses to boot. */
  BUDDY_DATA_KEYS: z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value), z.string().optional()),
  /** Pins the version that new workspace keys are wrapped with, during a rolling deploy. Unset: the highest. */
  BUDDY_DATA_KEY_ACTIVE: z.preprocess(
    (value) => (typeof value === "string" ? value.trim() || undefined : value),
    z
      .string()
      .regex(/^[1-9]\d{0,3}$/, "BUDDY_DATA_KEY_ACTIVE must be a key version number from BUDDY_DATA_KEYS, such as 2.")
      .transform(Number)
      .optional()
  ),
  /** A trial of Private chat before its outside review: `<workspace>:<last day, YYYY-MM-DD>`, at most 90 days ahead (config/buddy-private-trial.ts). Never on a
   *  live server: unless NODE_ENV is exactly "development" or "test", and with APP_ENV=production, it refuses to boot. Unset: no trial. */
  BUDDY_PRIVATE_TRIAL: z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value), z.string().optional()),
  /** The server's key for push notifications (config/push-key.ts), one for all workspaces. Optional: without it no push is sent, and the
   *  settings say so. The public half is worked out from it. A malformed one, or one that is also another key, refuses to boot. */
  WEB_PUSH_PRIVATE_KEY: z.preprocess((value) => (typeof value === "string" && value.trim() === "" ? undefined : value), z.string().optional()),
  /** Whom a push service writes to about this server: mailto: or https://. Empty: APP_BASE_URL, when that is https. */
  WEB_PUSH_CONTACT: z.string().default(""),
  /** For a trial with a push service of one's own, such as http://127.0.0.1:9999. Ignored in production. */
  WEB_PUSH_TEST_ORIGIN: z.string().default(""),
  /** Whom the weather service can write to about this server: an e-mail address or a website. Empty: APP_BASE_URL (config/weather.ts). */
  WEATHER_CONTACT: z.string().default(""),
  /** The key of a paid plan at Open-Meteo, which is asked then. Empty: the Norwegian Meteorological Institute, free for business use too. */
  WEATHER_API_KEY: z.string().default(""),
  /** Another address of the same forecast, such as a server of one's own. Empty: the service's. */
  WEATHER_API_URL: z.string().default(""),
  /** "false" or "0": no rough place from the internet address for people whose device gives no position. true, false, 1, 0 or empty. */
  WEATHER_IP_LOOKUP: z.string().default("true"),
  /** Another address of the same lookup, for a trial or a test. Empty: GeoJS. */
  WEATHER_IP_URL: z.string().default(""),
  /** "false" removes the service worker from every browser that comes by, and with it the offline page and pushes. Only for an emergency. */
  SERVICE_WORKER_ENABLED: z
    .string()
    .default("true")
    .transform((value) => value.trim().toLowerCase() !== "false" && value.trim() !== "0"),
  ACCESS_TOKEN_TTL: z.string().default("15m"),
  REFRESH_TOKEN_TTL_DAYS: z.coerce.number().default(14),
  /**
   * Minutes of inactivity after which a session can no longer be refreshed (security audit #14).
   * 0, the default, is off — exactly the behaviour every deployment has today.
   *
   * "Activity" is `Session.lastSeenAt`, which every authenticated request stamps at most once per
   * five minutes (middleware/auth.ts) — and an open tab's 15-second heartbeat is a request. So this
   * ends sessions whose browser has been CLOSED or asleep that long, not ones left open on a desk;
   * and values under about ten minutes are coarse, because of that five-minute stamp. The access
   * token already issued still lives out its own TTL (ACCESS_TOKEN_TTL above).
   */
  SESSION_IDLE_TIMEOUT_MINUTES: z.coerce.number().int().min(0).default(0),
  /**
   * The platform console's OWN session lifetime — it used to borrow REFRESH_TOKEN_TTL_DAYS above,
   * fourteen days, with no idle limit. Absolute hours from sign-in (a refresh never extends it), and
   * minutes since the session last carried a request. Defaults are OWASP ASVS 3.3.2's L2 figures.
   * See services/platform-session-policy.ts. Empty means unset, as for the NATIVE_AI port below.
   */
  PLATFORM_ADMIN_SESSION_TTL_HOURS: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.coerce.number().min(1).max(24 * 14).default(12)
  ),
  PLATFORM_ADMIN_IDLE_TIMEOUT_MINUTES: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.coerce.number().min(5).max(24 * 60).default(30)
  ),
  API_PORT: z.coerce.number().default(4000),
  WEB_ORIGIN: z.string().default("http://localhost:5173"),
  APP_BASE_URL: z.string().default("http://localhost:5173"),
  MAIL_FROM: z.string().default("Timesheet Portal <no-reply@timesheet.local>"),
  SMTP_HOST: z.string().default(""),
  SMTP_PORT: z.coerce.number().default(587),
  SMTP_USER: z.string().default(""),
  SMTP_PASS: z.string().default(""),
  SMTP_SECURE: z
    .union([z.literal("true"), z.literal("false"), z.literal("1"), z.literal("0")])
    .default("false")
    .transform((value) => value === "true" || value === "1"),
  UPLOAD_DIR: z.string().default("uploads"),

  /**
   * Number of reverse proxies in front of this process — see app.ts's `trust proxy` block for why
   * this is a hop COUNT rather than a boolean. 0 (the default) means "nothing in front of me",
   * which is both the safe default and the correct one for `npm run dev` and a directly-exposed
   * container. Set it to the real number of hops in any deployment that terminates TLS elsewhere,
   * or every per-IP rate limit in the app collapses into a single shared bucket.
   */
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),

  /**
   * May this server make HTTP requests to private, loopback or link-local addresses?
   *
   * Four features let an admin type a URL the API then fetches (outbound webhooks, the Google
   * Chat incoming webhook, the Bot Framework reply endpoint, the BYOK OpenAI-compatible
   * `baseUrl`). Because the API sits INSIDE the deployment's trusted network, an unrestricted
   * URL there is server-side request forgery: cloud instance metadata (169.254.169.254, which
   * hands out IAM credentials to anything that asks), a database on localhost, an internal admin
   * panel. See utils/egress.ts for the full argument and the DNS-resolution check.
   *
   * DEFAULT FALSE, and the default is the security control — same posture as TRUST_PROXY_HOPS
   * above. Set it true only for a self-hosted install whose webhook targets genuinely live on
   * the LAN, which is a normal on-prem setup and the whole reason this is a switch rather than a
   * hard block. Development ignores it and permits private targets regardless, because a local
   * receiver on localhost is how anyone tests these features at all.
   */
  ALLOW_PRIVATE_NETWORK_EGRESS: z
    .string()
    .default("false")
    .transform((value) => value === "true" || value === "1"),

  /**
   * Where SCORM course packages run: an address of its own, on ANOTHER registered domain than the app, that reaches this same API
   * (services/hr-learning/scorm-origin.ts says why). Empty, or not really separate: packages can't be imported and none is served.
   */
  LEARNING_SCORM_ORIGIN: z.string().default(""),

  /**
   * The workspaces (their short names, with commas) that are offered "Test connection (no real service)" under Outside services (job
   * boards, background checks, e-signature). It answers from this server and asks nobody anything, so no customer may get it by accident:
   * EMPTY in every environment, NODE_ENV included, because an install that faces people can still run as "development". There is no value
   * for "every workspace": `true` names none.
   */
  HR_TEST_CONNECTIONS: z
    .string()
    .default("")
    .transform((value) => workspaceNamesOf(value)),

  /**
   * The general request budget, requests per minute (900/min ≈ 15 req/s): for each signed-in
   * person, and for each address where nobody is signed in or the path is about signing in, signing
   * up or a public link. One address may send ten times this in all, and as much again for what open
   * Buddy Chats ask by themselves (middleware/request-limits.ts). An office behind one address
   * therefore fits; raise it only when even that many people get 429s. The strict per-surface
   * limiters (auth 20/min, public shares, webhooks) keep guarding the genuinely sensitive paths
   * regardless of what this is set to.
   */
  RATE_LIMIT_PER_MINUTE: z.coerce.number().int().min(60).max(1_000_000).default(900),

  /**
   * Relocatable, segregated file storage. See config/storage-paths.ts for how these four resolve
   * into the effective layout — this is only the validation.
   *
   * ALL FOUR DEFAULT TO EMPTY, and empty means "exactly what this deployment does today":
   * `UPLOAD_DIR` (default "uploads", relative to the API's cwd) stays the root, documents stay
   * flat in it, avatars in `avatars/`, face imagery in `face/`. Nothing on disk moves and no
   * stored URL changes unless an operator sets one of these on purpose.
   *
   * WHY ABSOLUTE-ONLY: a relative path is resolved against `process.cwd()`, which differs
   * between `npm run dev` (apps/api), `node dist/src/server.js`, a systemd unit, and a Docker
   * image — the whole point of moving storage off the repo working tree is that a
   * `git checkout` or redeploy can't touch it, and a relative path cannot promise that.
   * `..` is rejected outright rather than normalised: the only reason to write one here is to
   * climb out of somewhere, and a path that has to climb is a path that was written wrong.
   */
  STORAGE_ROOT: absoluteDirectory("STORAGE_ROOT"),
  STORAGE_DOCUMENTS_DIR: absoluteDirectory("STORAGE_DOCUMENTS_DIR"),
  STORAGE_AVATARS_DIR: absoluteDirectory("STORAGE_AVATARS_DIR"),
  STORAGE_FACE_DIR: absoluteDirectory("STORAGE_FACE_DIR"),
  /**
   * HRMS phase 3a (spec C8): the private HR documents tree, a fifth tree that NO static mount
   * serves. Files there are encrypted with per-file keys wrapped by HR_DATA_KEYS, so the tree is
   * useless without the key ring and the database rows that hold the wrapped keys.
   * Empty = `<dirname(storage root)>/hr-private`, a SIBLING of the root (outside it). It must NOT
   * be inside STORAGE_ROOT, a documents dir or avatars, nor equal the face/staging/branding trees:
   * config/storage-paths.ts refuses to boot when it is.
   */
  STORAGE_HR_DIR: absoluteDirectory("STORAGE_HR_DIR"),
  /** Files sent in Buddy Chat, encrypted, as private as the HR tree and with the same rules. Empty = `<dirname(storage root)>/buddy-private`. */
  STORAGE_BUDDY_DIR: absoluteDirectory("STORAGE_BUDDY_DIR"),
  /**
   * Storage phase C (config/file-storage-config.ts): where live uploaded files go. Unset, blank or
   * "local" = this server's disk, exactly as before. "s3" or "azure" = one shared bucket/container,
   * each workspace under its own `<orgId>/` prefix; reads still fall back to disk for older files.
   * Face imagery and the upload staging area stay on disk whatever this says. Platform-level and
   * env-only: no tenant can see or change it. Missing settings for the chosen driver refuse boot.
   */
  STORAGE_DRIVER: z.preprocess(
    (value) => (typeof value === "string" ? value.trim().toLowerCase() || undefined : value),
    z.enum(["local", "s3", "azure"]).default("local")
  ),
  STORAGE_S3_BUCKET: optionalSetting(),
  /** Blank = us-east-1 (also what most S3-compatible stores accept). */
  STORAGE_S3_REGION: optionalSetting(),
  /** Only for S3-compatible stores (MinIO, Cloudflare R2, Backblaze B2, Wasabi); blank = Amazon. */
  STORAGE_S3_ENDPOINT: optionalSetting(),
  /** MinIO and some self-hosted gateways need path-style URLs. */
  STORAGE_S3_FORCE_PATH_STYLE: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z
      .union([z.literal("true"), z.literal("false"), z.literal("1"), z.literal("0")])
      .default("false")
      .transform((value) => value === "true" || value === "1")
  ),
  /** Both or neither. Neither = the SDK's own chain (an EC2/ECS/EKS role). Keep them in a secret store. */
  STORAGE_S3_ACCESS_KEY_ID: optionalSetting(),
  STORAGE_S3_SECRET_ACCESS_KEY: optionalSetting(),
  STORAGE_AZURE_CONTAINER: optionalSetting(),
  /** Preferred; when set the account name and key are ignored. A secret. */
  STORAGE_AZURE_CONNECTION_STRING: optionalSetting(),
  STORAGE_AZURE_ACCOUNT_NAME: optionalSetting(),
  STORAGE_AZURE_ACCOUNT_KEY: optionalSetting(),
  /** Blob service URL for a sovereign cloud or the Azurite emulator; blank = https://<account>.blob.core.windows.net. */
  STORAGE_AZURE_ENDPOINT: optionalSetting(),
  /**
   * The only directory the trial-retention snapshots may live in: the console's "Snapshot
   * directory" must be this or somewhere beneath it, checked by realpath (services/snapshot-root.ts).
   * Empty = /var/backups/timesphere-retention, the location the console has always suggested. It is
   * an environment variable on purpose — where the API may read and serve whole files from is a
   * decision for whoever runs the host, not for a console user with a text box.
   */
  SNAPSHOT_ROOT: absoluteDirectory("SNAPSHOT_ROOT"),
  /**
   * Storage phase A: a managed backup also writes `<dump>.files.tar.gz` beside each database dump,
   * holding that workspace's uploads, HR documents (still encrypted), avatars and logo; never face
   * imagery (services/backup-files.service.ts). On by default, because a dump whose rows point at
   * files that no longer exist is not a restorable backup. Off = dump only, as before.
   */
  BACKUP_INCLUDE_FILES: z.preprocess(
    // Blank (a compose `${VAR:-}` or an emptied .env line) means "not set", so the default applies.
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z
      .union([z.literal("true"), z.literal("false"), z.literal("1"), z.literal("0")])
      .default("true")
      .transform((value) => value === "true" || value === "1")
  ),
  /** Largest files archive one workspace's backup may write, in MB. Over it, the run still succeeds
   *  (the dump is stored) and records the files as TOO_LARGE, and the failure alert says so. */
  BACKUP_FILES_MAX_MB: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.coerce.number().int().min(1).max(1_048_576).default(5120)
  ),

  /**
   * Rotating file logs (config/logger.ts). Empty LOG_DIR = OFF, which is today's behaviour
   * exactly: console only, no files written anywhere near the working tree. Set it to a real
   * absolute directory (e.g. C:\TimeSphere_Logs, /var/log/timesphere) to turn file logging on.
   * Console output is NEVER taken away — Docker, `npm run dev` and systemd journals all read it.
   */
  LOG_DIR: absoluteDirectory("LOG_DIR"),
  /** Hours per log file within a day. 4 → six files a day (00-04 … 20-24). 24 → one file a day. */
  LOG_ROTATE_HOURS: z.coerce.number().int().min(1).max(24).default(4),
  /** Whole day-directories older than this are deleted. Counted in days, not files, because the
   *  unit an operator reasons about ("keep a month") is days. */
  LOG_RETENTION_DAYS: z.coerce.number().int().min(1).max(3650).default(30),
  /** Gzip a day's files once the date rolls over. Off only if something else already ships them. */
  LOG_COMPRESS_ON_ROLLOVER: z
    .union([z.literal("true"), z.literal("false"), z.literal("1"), z.literal("0")])
    .default("true")
    .transform((value) => value === "true" || value === "1"),

  SLA_DEFAULT_APPROVAL_HOURS: z.coerce.number().default(48),
  SLA_CRON_SCHEDULE: z.string().default("*/15 * * * *"),
  SLA_ENABLED: z
    .union([z.literal("true"), z.literal("false"), z.literal("1"), z.literal("0")])
    .default("true")
    .transform((value) => value === "true" || value === "1"),

  TICKET_SLA_ENABLED: z
    .union([z.literal("true"), z.literal("false"), z.literal("1"), z.literal("0")])
    .default("true")
    .transform((value) => value === "true" || value === "1"),
  TICKET_SLA_CRON_SCHEDULE: z.string().default("*/15 * * * *"),
  TICKET_SLA_LOW_HOURS: z.coerce.number().default(168),
  TICKET_SLA_MEDIUM_HOURS: z.coerce.number().default(72),
  TICKET_SLA_HIGH_HOURS: z.coerce.number().default(24),
  TICKET_SLA_CRITICAL_HOURS: z.coerce.number().default(4),

  // Optional — AI features stay disabled (GlobalAISettings.aiEnabled defaults false) until this is set.
  ANTHROPIC_API_KEY: z.string().default(""),

  /**
   * TYPESAFE / JEV. A different KIND of model from ANTHROPIC_API_KEY above, which is why it is a
   * separate block rather than another provider row: Anthropic generates text, Jev returns a typed
   * judgment and a probability for a question code already knows how to ask. It is for the places
   * where this codebase currently needs semantic understanding and has to fake it — routing an
   * intake message, ranking candidates, deciding whether an extracted field really is what it
   * claims. Nothing reads these yet; they are declared so a key can be pasted in and used.
   *
   * THESE FOUR NAMES ARE NOT OURS TO CHOOSE. `@typesafe-ai/sdk`'s client reads exactly these from
   * the environment when its constructor options are omitted, so renaming one here would silently
   * stop working the moment somebody constructs the client the documented way
   * (docs.typesafe.ai/sdk/javascript/api/interfaces/TypeSafeClientConfig).
   *
   * Empty is the off switch, like ANTHROPIC_API_KEY: with no key the client cannot be built, and
   * anything that wants a judgment has to fall back to whatever it does today.
   */
  TYPESAFE_API_KEY: z.string().default(""),
  /** Blank means the SDK's own default (https://api.typesafe.ai). Set it only to point at a proxy
   *  or a regional endpoint — an empty string must never be passed to the client as a baseURL. */
  TYPESAFE_BASE_URL: z.string().default(""),
  /** `jev-latest` tracks the newest model. Pin a version (e.g. `jev-1.13.0`) when a judgment's
   *  behaviour has been measured against it and a silent upgrade would change decisions. */
  TYPESAFE_DEFAULT_MODEL: z.string().default("jev-latest"),
  /** The SDK's own logger threshold. `warn` is its default; `debug` prints request/response shapes,
   *  so keep it off anything that handles a real workspace's data. */
  TYPESAFE_LOG_LEVEL: z.enum(["debug", "info", "warn", "error", "silent"]).default("warn"),

  /**
   * THE MANAGED llama.cpp RUNTIME. All five are optional and the defaults add up to "this
   * deployment does nothing native", which is what every existing installation runs — see
   * config/native-ai.ts for how they resolve and services/native-runtime.service.ts for who reads
   * them. Nothing here is reachable from a tenant: a workspace admin picks a model, an OPERATOR
   * decides whether this box may run one at all.
   *
   * `NATIVE_AI_RUNTIME_MODE` — "auto" (the default) asks the hardware probe where it is running and
   * answers `external` under Docker/Kubernetes, `embedded` otherwise. "auto" is safe as a default
   * because the mode is only ever ACTED on when a workspace has an enabled `LLAMA_CPP` provider row
   * naming a model this machine has already downloaded; until then the supervisor resolves a mode,
   * reports it, and starts nothing. `off` is the operator's hard veto — it makes every route in
   * this subsystem answer "off" without touching the disk, the PATH or a child process.
   *
   * `NATIVE_AI_SERVER_BIN` — absolute path to `llama-server`. Left empty, three places are searched
   * in order: this variable, the directory the "Install the engine" button writes to, then PATH.
   * NOTHING IS EVER FETCHED AT BOOT to satisfy this — an install is an explicit admin action on the
   * settings screen, because downloading and then executing a binary from the internet is a decision
   * an operator makes knowingly. config/version.ts declines to spawn `git` at boot for the same
   * family of reason.
   *
   * `NATIVE_AI_HOST`/`NATIVE_AI_PORT` — where the runtime listens. The host default is loopback and
   * an EMBEDDED runtime must never be given anything else; the override exists for `external`,
   * where a Docker Compose sidecar is a different container with its own name. Changing either
   * re-derives every `LLAMA_CPP` provider row's stored URL on its next write.
   *
   * `NATIVE_AI_MODEL_DIR` — where GGUF files live. Defaults beside the uploads tree so a
   * deployment that has already moved storage onto a volume gets this on the volume too, which is
   * the whole point: a downloaded model inside a container's writable layer dies with the
   * container, and it is measured in gigabytes.
   */
  /*
   * AN EMPTY VALUE MEANS "UNSET" FOR BOTH OF THE TYPED ONES BELOW, and that is not fussiness — it is
   * the difference between a deployment booting and not. Zod's `.default()` only fires for
   * `undefined`, while dotenv turns `NATIVE_AI_RUNTIME_MODE=` in a `.env` file into the empty
   * STRING. Without the preprocess, an operator who blanked a line (or `scripts/bootstrap-dev.mjs`
   * syncing a blank one across from `.env.example`) would fail the enum, and `env.ts` refuses to
   * boot on a parse error. The same trap catches the port through `z.coerce`, where `Number("")` is
   * 0 and 0 fails `.min(1)`. `TRUST_PROXY_HOPS` and the STORAGE_* variables both took the trouble to
   * avoid this in their own way; these two do it explicitly.
   */
  NATIVE_AI_RUNTIME_MODE: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.enum(["auto", "embedded", "external", "off"]).default("auto")
  ),
  NATIVE_AI_SERVER_BIN: z.string().default(""),
  NATIVE_AI_HOST: z.string().default("127.0.0.1"),
  NATIVE_AI_PORT: z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? undefined : value),
    z.coerce.number().int().min(1).max(65535).default(8080)
  ),
  NATIVE_AI_MODEL_DIR: absoluteDirectory("NATIVE_AI_MODEL_DIR"),
  /**
   * `NATIVE_AI_ENGINE_RELEASE` — which llama.cpp release the "Install the engine" button fetches.
   *
   * ONLY EVER ANOTHER PIN. Empty means this build's reviewed constant
   * (`nativeEnginePinnedReleaseTag`, packages/shared/src/native-engine.ts). There is deliberately no
   * value meaning "newest": a build that resolves at request time changes underneath a deployment,
   * which makes one operator's bug report unreproducible on another's machine and hands whoever can
   * publish a release the ability to change what an existing install executes. The escape hatch
   * exists for an air-gapped mirror, or to move ahead of our pin without waiting for a release of
   * ours, and the shape is checked HERE so a stray value cannot reach URL construction at all.
   */
  NATIVE_AI_ENGINE_RELEASE: z
    .string()
    .default("")
    .transform((value) => value.trim())
    .refine(
      (value) => value === "" || /^b\d{3,7}$/.test(value),
      'NATIVE_AI_ENGINE_RELEASE must be a llama.cpp release tag such as "b6099" — a "b" followed by the build number. Leave it empty to use the release this build pins.'
    ),

  /**
   * Per-request API telemetry (middleware/request-telemetry.ts → ApiRequestSample).
   *
   * OFF BY DEFAULT **IN PRODUCTION**, and that is the important part: this middleware sits in the
   * hot path of every single request and writes a row per sampled one. An operator has to ASK for
   * that cost; a production deployment that never touches these variables pays one boolean check
   * per request and nothing else. On a busy instance turn the rate down rather than the feature
   * off — percentiles from a 10% sample are still percentiles, whereas no data answers nothing.
   *
   * ON BY DEFAULT IN DEVELOPMENT, because the opposite default made the feature look broken: a
   * developer runs `npm run dev`, opens Maintenance → API performance, and finds an empty panel
   * explaining that recording is off — for a panel they have just built or just upgraded into.
   * The cost that justifies the production default (a row per request, forever, per tenant) is
   * not a cost a dev database is under any pressure from, and a local server that records nothing
   * cannot be used to answer "is this endpoint slow?" while you are the one making it slow.
   *
   * Explicitly setting the variable always wins, in either direction — this only changes what
   * happens when nobody has said anything.
   */
  API_TELEMETRY_ENABLED: z
    .union([z.literal("true"), z.literal("false"), z.literal("1"), z.literal("0")])
    .default(process.env.NODE_ENV === "production" ? "false" : "true")
    .transform((value) => value === "true" || value === "1"),
  /** Fraction of requests recorded, 0..1. 1 = every request. */
  API_TELEMETRY_SAMPLE_RATE: z.coerce.number().min(0).max(1).default(1),
  /** How often the in-memory buffer is drained to the database. */
  API_TELEMETRY_FLUSH_MS: z.coerce.number().min(250).default(5_000),
  /** Hard ceiling on buffered rows. Past it, new samples are DROPPED (and counted) rather than
   *  allowed to grow into a memory leak — losing telemetry beats losing the process. */
  API_TELEMETRY_MAX_BUFFER: z.coerce.number().min(100).default(5_000),
  /** Rows older than this are pruned nightly. These accumulate per request, not per hour. */
  API_TELEMETRY_RETENTION_DAYS: z.coerce.number().min(1).default(14),

  /**
   * Host identity for the telemetry rows. Named for the Kubernetes downward API so a Deployment
   * can map them straight through (`fieldRef: metadata.name` / `metadata.namespace`); off-cluster
   * they stay empty and the columns are written NULL rather than filled with a guess.
   */
  POD_NAME: z.string().default(""),
  POD_NAMESPACE: z.string().default(""),
  CLUSTER_NAME: z.string().default(""),
  /** Container runtimes set this to the pod/container name. Only consulted if os.hostname()
   *  somehow yields nothing — os.hostname() already returns the pod name inside a pod. */
  HOSTNAME: z.string().default("")
}).superRefine((value, ctx) => {
  // The HR key ring's cross-checks (D2): a malformed ring, or one reusing ENCRYPTION_KEY, refuses
  // to boot. The message names versions and positions only, never key material.
  const problem = hrKeyRingProblem(value.HR_DATA_KEYS, value.HR_DATA_KEY_ACTIVE, value.ENCRYPTION_KEY);
  if (problem) ctx.addIssue({ code: "custom", path: ["HR_DATA_KEYS"], message: problem });
  const buddyProblem = buddyKeyRingProblem(value.BUDDY_DATA_KEYS, value.BUDDY_DATA_KEY_ACTIVE, { encryptionKey: value.ENCRYPTION_KEY, hrKeys: value.HR_DATA_KEYS });
  if (buddyProblem) ctx.addIssue({ code: "custom", path: ["BUDDY_DATA_KEYS"], message: buddyProblem });
  const trialProblem = privateTrialProblem(value.BUDDY_PRIVATE_TRIAL, zonedParts(new Date(), value.TZ).dateKey);
  if (trialProblem) ctx.addIssue({ code: "custom", path: ["BUDDY_PRIVATE_TRIAL"], message: trialProblem });
  const pushProblem = pushKeyBootProblem(value.WEB_PUSH_PRIVATE_KEY, [
    ["ENCRYPTION_KEY", value.ENCRYPTION_KEY],
    ["HR_DATA_KEYS", value.HR_DATA_KEYS],
    ["BUDDY_DATA_KEYS", value.BUDDY_DATA_KEYS]
  ]);
  if (pushProblem) ctx.addIssue({ code: "custom", path: ["WEB_PUSH_PRIVATE_KEY"], message: pushProblem });
  const contactProblem = pushContactProblem(value.WEB_PUSH_CONTACT);
  if (contactProblem) ctx.addIssue({ code: "custom", path: ["WEB_PUSH_CONTACT"], message: contactProblem });
  const weatherProblems = {
    WEATHER_API_KEY: weatherKeyProblem(value.WEATHER_API_KEY),
    WEATHER_API_URL: weatherUrlProblem(value.WEATHER_API_URL) ?? weatherPairProblem(value.WEATHER_API_URL, value.WEATHER_API_KEY),
    WEATHER_IP_URL: weatherUrlProblem(value.WEATHER_IP_URL, "WEATHER_IP_URL")
  };
  if (!["", "true", "false", "1", "0"].includes(value.WEATHER_IP_LOOKUP.trim().toLowerCase())) ctx.addIssue({ code: "custom", path: ["WEATHER_IP_LOOKUP"], message: "WEATHER_IP_LOOKUP is true, false, 1 or 0." });
  for (const [name, message] of Object.entries(weatherProblems)) if (message) ctx.addIssue({ code: "custom", path: [name], message });
  // Storage phase C: a remote driver without its bucket/container or credentials refuses to boot
  // rather than failing on the first upload. The message names variables, never values.
  const storageProblem = fileStorageConfigProblem(value);
  if (storageProblem) ctx.addIssue({ code: "custom", path: ["STORAGE_DRIVER"], message: storageProblem });
});

const parsed = schema.parse(process.env);

/**
 * APP_BASE_URL="auto" (or any URL containing the "{lan-ip}" token) resolves to the machine's
 * OWN address at boot instead of an IP frozen into .env — a laptop that hops networks gets a
 * new DHCP address, and every emailed link built on the old one dies quietly.
 *
 * Resolution rules, stated because each is a choice:
 *  - Primary non-internal IPv4, preferring private ranges (192.168./10.) over anything exotic —
 *    the audience for "auto" is a LAN deployment, and the LAN address is the one colleagues
 *    can actually open.
 *  - "auto" assumes the dev web port (5173) and picks https exactly when the dev certificate
 *    pair exists (the same signal vite.config.ts switches on) — the two ends of the link derive
 *    the scheme from one artefact and cannot disagree. Other ports/schemes: use "{lan-ip}"
 *    inside a full URL, e.g. "https://{lan-ip}:8443".
 *  - Detected once at BOOT. An IP change needs an API restart — a link's base flipping between
 *    two addresses mid-session would be far harder to debug than a stale one.
 *  - Production should pin a real domain; "auto" there gets a loud warning, not a refusal —
 *    an on-prem LAN pilot IS production to the people using it.
 */
function resolveAppBaseUrl(configured: string): string {
  const wantsAuto = configured === "auto";
  const wantsToken = configured.includes("{lan-ip}");
  if (!wantsAuto && !wantsToken) return configured;

  const candidates: string[] = [];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const iface of list ?? []) {
      if (iface.family === "IPv4" && !iface.internal && !iface.address.startsWith("169.254.")) {
        candidates.push(iface.address);
      }
    }
  }
  const ip = candidates.find((a) => a.startsWith("192.168.") || a.startsWith("10.")) ?? candidates[0] ?? "localhost";

  let resolved: string;
  if (wantsToken) {
    resolved = configured.replaceAll("{lan-ip}", ip);
  } else {
    const certsExist = [resolve(process.cwd(), "../web/certs/dev-cert.pem"), resolve(process.cwd(), "apps/web/certs/dev-cert.pem")]
      .some((p) => existsSync(p));
    resolved = `${certsExist ? "https" : "http"}://${ip}:5173`;
  }
  console.log(`[env] APP_BASE_URL ${configured} → ${resolved} (emailed links use this base; restart after an IP change)`);
  if (process.env.NODE_ENV === "production") {
    console.warn("[env] APP_BASE_URL is auto-detected in production — pin a real domain so emailed links survive address changes.");
  }
  return resolved;
}

export const env = { ...parsed, APP_BASE_URL: resolveAppBaseUrl(parsed.APP_BASE_URL) };

/** Effective IANA timezone the Node process is honouring. */
export const serverTimezone =
  Intl.DateTimeFormat().resolvedOptions().timeZone || env.TZ;
