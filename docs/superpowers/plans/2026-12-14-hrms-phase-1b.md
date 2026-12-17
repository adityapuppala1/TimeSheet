# HRMS Phase 1b (HR key ring, field cipher, maker-checker engine, approvals inbox) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add the HR key ring (`HR_DATA_KEYS`) and its AES-256-GCM field cipher with AAD binding, a re-key path for rotation, the `HrChangeRequest` maker-checker engine with a handler registry that later phases plug into, the `/api/hr/approvals` endpoints, and the real HR approvals inbox in place of the 1a placeholder.

**Architecture:** One pure key-ring parser (`config/hr-key-ring.ts`, no env import) feeds `env.ts` validation and `utils/hr-crypto.ts` (field cipher, data-key wrap, blind index). The engine lives in `services/hr-change/` (registry, pure eligibility rules, service). Every request stores an encrypted payload and a masked display copy, so lists never decrypt. A decision runs in one transaction: row locks, a conditional `PENDING` flip, the handler's apply and the audit row. Modules from phase 2 on register a handler and call `createHrChangeRequest` from their own routes; 1b ships no production handler (decision D1).

**Tech Stack:** Express + TypeScript + Prisma/MySQL (tenant DB), Node `crypto` (AES-256-GCM, HKDF, HMAC-SHA256), Vitest + supertest (unit) and the real-MySQL integration tier, React + React Query + Tailwind/shadcn, `@timesheet/shared`.

**Spec:** `docs/superpowers/specs/2026-12-14-hrms-design.md`. Section 6 overrides sections 3 and 4: read 3.1, 3.2, 3.10, 3.11 and all of section 6 (C9, C10, S1, S2, S3, S4, S7 bind this phase). Format and conventions: `docs/superpowers/plans/2026-12-14-hrms-phase-1a.md` (already built; do not re-plan it). Executors read both, plus `AGENTS.md`.

## Decisions this plan makes (the spec left them open)

- **D1. No production handler in 1b.** Every real kind belongs to a later phase (profile 2, documents 3, probation 5, exits 6, payroll 7). A real `dateOfBirth` handler would drag its three bypass routes (the celebrations self-edit, user PATCH, CSV import) out of phase 2. So: the registry, the engine and the inbox are real; unit and integration tests register a test-only handler; a kind with no registered handler can be listed, rejected and cancelled, and approving it answers 409 `HR_KIND_UNAVAILABLE`. There is no generic create route: modules call `createHrChangeRequest` from their own routes.
- **D2. Missing keys fail closed at USE, malformed keys fail at BOOT.** `HR_DATA_KEYS` is optional so every existing deployment upgrades without a new secret (compose forwards `${HR_DATA_KEYS:-}`, never `:?`). A malformed ring, or a ring key equal to `ENCRYPTION_KEY`, refuses to boot. Without a ring, anything that encrypts or decrypts answers 503 `HR_KEYS_MISSING` (never a 500, never a partial write), and switching People (HR) core on is refused with 409 `HR_KEYS_MISSING`.
- **D3. Ring format and rotation.** `HR_DATA_KEYS="v1:<64 hex>[,v2:<64 hex>...]"`. The active (encrypting) version is the highest, unless `HR_DATA_KEY_ACTIVE=<n>` pins one. The pin exists for rolling deploys: ship v2 pinned to 1 to every replica, then unpin. Rotation is: add the key, roll out, unpin, run `npm run hr:rekey -w apps/api -- --apply`, and only once the report shows zero rows on the old version, remove it.
- **D4. Sub-keys by HKDF.** Raw ring keys are never used directly. The field cipher uses HKDF-SHA256(key, info `"timesphere-hr-field-v1"`). The data-key wrap uses its own HKDF-SHA256(key, info `"timesphere-hr-wrap-v1"`), so a wrapped key never decrypts as a field value or the other way round. The blind index uses HKDF-SHA256(key, info `"timesphere-hr-index-v1:" + purpose + ":" + orgId`).
- **D5. `payloadHash` (S2) is a salted SHA-256** computed once at creation: `sha256(salt + "|" + canonicalJson(payload))`. The 32-byte random salt is stored only INSIDE the encrypted envelope, so the hash cannot be brute-forced (a bank number is a small space) and does not change on re-key.
- **D6. No foreign keys on `HrChangeRequest`.** Subject, maker and checker are plain ids, like `HrmsSettings.updatedById`: the request is an audit-grade record and must outlive the accounts. Names are resolved at read time.
- **D7. Creation refuses a request nobody could approve** (409 `HR_NO_CHECKER`), rather than leaving it to expire.
- **D8. The subject notice is unmuteable and never BCC'd.** It is in-app plus a transactional email to the subject's work address with `skipAuditBcc`, outside the category toggles and the role mutes (S1 fraud guard). It is sent at creation and again at apply, for `sensitive` handlers.
- **D9. On a plan downgrade or with core switched off:** list, reveal, reject and cancel still work (data stays readable and closable). Create and approve need the handler's module enabled (`assertHrmsModuleEnabled`).
- **D10. Lock order:** the subject's and the checker's `User` rows, in ascending id order, then the `HrChangeRequest` row. This cannot deadlock with `writeUnderActOnLock`, which locks a single `User` row.

## Global Constraints

- Branch `V30-hrms`. **Commit only when the user says so**: each task's commit step is staged and described, and it runs only on the user's go-ahead. Never push, merge or tag. No attribution lines in commit messages.
- After ANY change under `packages/shared/src`, run `npm run build -w packages/shared` before the API or web tests.
- Tenant migrations follow `apps/api/prisma/migrations/20261214110000_hrms_settings/migration.sql`: a `-- @rerunnable` header, DDL behind an `information_schema` check + `PREPARE/EXECUTE/DEALLOCATE PREPARE`, `CREATE TABLE IF NOT EXISTS`, no `ADD COLUMN IF NOT EXISTS`, and `) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`. `tests/unit/migration-portability.test.ts` stays green.
- `validate()` discards its parse: handlers get the raw body. Parse with zod inside the service. No `z.coerce` on bodies.
- Route gates are permission keys only, through 1a's `requireHrAccess(key)` (`controllers/hrms.controller.ts`). There is no role-name shortcut: SUPER_ADMIN passes through its seeded grants. The route gate is never the S2 checker rule; the service judges that.
- AES-256-GCM: 12-byte random IV, 16-byte tag, AAD = `orgId|entity|id|field` (C9). Ciphertext = `v<N>:<iv b64url>:<tag b64url>:<ct b64url>`. Nothing is ever decrypted without the AAD it was written with.
- Values never leave in mail, audit metadata, logs or error messages: masked (`XXXX` + last 4) at most. Every audit action is `hr.*` (hidden from callers without `hr:view` by 1a's `hrAuditWhere`).
- Every `hr.*` notification category is exempt from the super-admin BCC by prefix (`skipsAuditBcc`, C10 as built). Do not add the categories to `NO_AUDIT_BCC`.
- HR approvals never consult `ApprovalDelegation` (S2).
- React Query keys start with `["hr", ...]`. A revealed value is never put in the React Query cache.
- Do not start servers before Task 10. The dev box sends real mail (Gmail SMTP): Task 10 says how to avoid it.
- No ship surfaces in 1b (VERSION, CHANGELOG, help, landing, deck, API.md, DEPLOYMENT/INSTALLATION prose): phase 8. The env templates, compose, Helm and installers ARE in 1b (Task 2), because a variable missing from compose does not exist in the container.
- Implementer and reviewer per task are named in each task header: Opus for crypto, keys, auth, maker-checker, concurrency and migrations; Sonnet for the web UI.

## Review Focus

1. **The single-HR workspace.** The only HR_ADMIN makes a request. With `checkerFallbackToSuperAdmin` off, creation is refused with `HR_NO_CHECKER`, and the message names the setting. With it on, a super admin may approve. Once a second person HOLDS HR_ADMIN (even with EMPLOYEE as their active role), the super admin is refused with `HR_FALLBACK_NOT_NEEDED`. Pinned in Tasks 4 and 5.
2. **Two approvals at once** (a double click, or two checkers). The change applies once; the loser gets 409 and nothing is written. This is proved against real MySQL, not only a fake. Pinned in Task 5 (integration test).
3. **One person holding two roles** (SUPER_ADMIN plus HR_ADMIN) who made the request, or who is its subject, cannot approve or reject it, whatever role is active. Pinned in Task 4 (pure) and Task 5 (service).
4. **Rotation mid-flight.** A request made under v1 is still approvable after v2 is added and after `hr:rekey`. If v1 is removed without a re-key, approval answers 503 `HR_KEY_VERSION_UNKNOWN` naming `v1`, and nothing is applied. Pinned in Tasks 1, 5 and 8.
5. **An upgraded server with no `HR_DATA_KEYS`, where core was switched on in 1a.** The inbox still lists (the masked copies are stored in plain text). Reveal and approve answer 503 `HR_KEYS_MISSING`, never a 500, and the HR settings and approvals pages show a plain warning. Pinned in Tasks 2, 7 and 9.

---

## File map

| File | Responsibility | Task |
|---|---|---|
| `apps/api/src/config/hr-key-ring.ts` (new) | pure ring parser + cross-checks (no env import) | 1 |
| `apps/api/src/utils/hr-crypto.ts` (new) | field cipher, DEK wrap, blind index, `canonicalJson` | 1 |
| `apps/api/src/config/env.ts`, `config/production-secrets.ts`, `vitest.config.ts`, `vitest.integration.config.ts` | env vars, boot checks, test rings | 1 |
| `.env.example`, `apps/api/.env.production.example`, `apps/api/.env.uat.example`, `docker-compose.yml`, `docker-compose.external-db.yml`, `deploy/helm/timesphere/secrets.example.yaml`, `deploy/helm/timesphere/values.yaml`, `install.sh`, `install.ps1`, `.github/workflows/ci.yml`, `scripts/ci-docker.mjs` | deployment surfaces | 2 |
| `packages/shared/src/hrms.ts`, `apps/api/src/services/hrms-settings.service.ts` | `encryptionKeysConfigured`; core switch refused without keys | 2 |
| `apps/api/prisma/schema.prisma`, `prisma/migrations/20261214120000_hrms_change_requests/` | `HrChangeRequest` + two enums | 3 |
| `packages/shared/src/hrms.ts` | kinds, statuses, labels, view types | 3 |
| `apps/api/src/services/hr-change/registry.ts`, `eligibility.ts`, `envelope.ts`, `hr-change.service.ts` (new) | engine | 4, 5 |
| `apps/api/src/services/audit.service.ts` | `auditTx` (audit inside a transaction) | 5 |
| `apps/api/src/services/notify.service.ts`, `template-store.service.ts`, `services/hr-change/notices.ts` (new), `workers/hr-change-expiry.worker.ts` (new), `server.ts` | notifications + expiry sweep | 6 |
| `apps/api/src/controllers/hr-approvals.controller.ts` (new), `controllers/hrms.controller.ts` | `/api/hr/approvals` | 7 |
| `apps/api/src/services/hr-rekey.service.ts` (new), `apps/api/scripts/hr-rekey.ts` (new), `apps/api/package.json` | rotation | 8 |
| `apps/web/src/services/hr-api.ts`, `lib/hr-approvals.ts` (new), `components/people/HrApprovalsInbox.tsx`, `HrApprovalCard.tsx` (new), `pages/People.tsx`, `pages/settings/HrmsSettingsCard.tsx` | inbox UI | 9 |

---

### Task 1: HR key ring and field cipher

**SECURITY-CRITICAL (crypto, keys). Implementer: Opus. Review: Opus.**

**Files:**
- Create: `apps/api/src/config/hr-key-ring.ts`, `apps/api/src/utils/hr-crypto.ts`
- Modify: `apps/api/src/config/env.ts:~155` (after `ENCRYPTION_KEY`; a `superRefine` on the object for the cross-check), `apps/api/src/config/production-secrets.ts:10-25`
- Modify: `apps/api/vitest.config.ts` and `apps/api/vitest.integration.config.ts` `env`: `HR_DATA_KEYS: "v1:<a fixed 64-hex test value, different from the ENCRYPTION_KEY there>"`, with a "test-only, not a credential" comment
- Create: `apps/api/tests/unit/hr-crypto.test.ts`, `apps/api/tests/unit/production-secrets.test.ts` (none exists today)

**Interfaces:**
- Produces (`config/hr-key-ring.ts`, pure, no imports from `env`):

```ts
// Immutable (frozen, keys in a private #field). Prints and JSON-serialises as "HrKeyRing{active:v2, versions:[1,2]}", never key bytes.
export class HrKeyRing {
  get active(): number;                          // the version new ciphertexts are written under
  keyFor(version: number): Buffer | undefined;   // a COPY of the raw 32-byte key (caller may zero it)
  versions(): number[];                          // ascending, a fresh array
}
/** null when raw is undefined or blank. Throws Error(message) when malformed; the message never contains key material. */
export function parseHrKeyRing(raw: string | undefined, activeRaw?: string | number): HrKeyRing | null;
/** null when fine; otherwise one plain sentence for the boot error. Runs parseHrKeyRing and also refuses a ring key equal to ENCRYPTION_KEY (C9). */
export function hrKeyRingProblem(raw: string | undefined, activeRaw: string | number | undefined, encryptionKeyHex: string): string | null;
```

  Rules: entries are comma-separated and trimmed, each `^v([1-9][0-9]{0,3}):([0-9a-fA-F]{64})$`. Refused: a duplicate version, the same key bytes under two versions, an `activeRaw` not in the ring, an empty entry. Active = `activeRaw ?? max(version)`.
- Produces (`utils/hr-crypto.ts`):

```ts
export interface HrAad { orgId: string; entity: string; id: string; field: string }
export function hrAadString(a: HrAad): string;                       // "orgId|entity|id|field"; throws on an empty part or one containing "|"
export function hrKeyRingConfigured(): boolean;
export function getHrKeyRing(): HrKeyRing;                           // memoised from env; throws AppError(503, HR_KEYS_MESSAGE, { code: "HR_KEYS_MISSING" })
export function encryptHrField(plaintext: string, aad: HrAad, ring?: HrKeyRing): string;
export function decryptHrField(payload: string, aad: HrAad, ring?: HrKeyRing): string;
export function hrCipherVersion(payload: string): number | null;
export function reencryptHrField(payload: string, aad: HrAad, ring?: HrKeyRing): string; // returns the SAME string when already on the active version; 409 HR_REKEY_DOWNGRADE when the payload is on a NEWER version than the active (pinned) one
export function wrapHrDataKey(dek: Buffer, aad: HrAad, ring?: HrKeyRing): string;        // for phase 3 file keys; same format, own sub-key (D4)
export function unwrapHrDataKey(wrapped: string, aad: HrAad, ring?: HrKeyRing): Buffer;
export function rewrapHrDataKey(wrapped: string, aad: HrAad, ring?: HrKeyRing): string;  // reencryptHrField for wrapped keys (same-string and downgrade rules)
export function hrBlindIndex(purpose: string, normalized: string, orgId: string, ring?: HrKeyRing): string; // "v<N>:<64 hex>", active version
export function hrBlindIndexCandidates(purpose: string, normalized: string, orgId: string, ring?: HrKeyRing): string[]; // one per ring version, active first
export function canonicalJson(value: unknown): string;               // recursively sorted object keys (UTF-16 code unit); arrays keep order. THROWS on "__proto__" keys, NaN/Infinity/-0, undefined (incl. array holes), BigInt, functions, symbols, cycles and any non-plain object (Map, Set, Date, Buffer, class instance; toJSON is not called): pass dates as ISO strings
export const HR_KEYS_MESSAGE = "HR encryption keys are not configured on this server. Ask whoever runs it to set HR_DATA_KEYS.";
```

  Errors are `AppError`s with codes: `HR_DECRYPT_FAILED` (500, "This HR record could not be decrypted."), `HR_KEY_VERSION_UNKNOWN` (503, "This HR record was encrypted with key v<N>, which this server no longer has."), `HR_CIPHER_MALFORMED` (500). No message or log line ever includes plaintext, ciphertext or key bytes.
- Produces (`env.ts`): `HR_DATA_KEYS?: string` and `HR_DATA_KEY_ACTIVE?: number` (blank means unset, the `PLATFORM_ADMIN_REQUIRE_MFA` preprocess pattern). The object-level refine calls `hrKeyRingProblem(HR_DATA_KEYS, HR_DATA_KEY_ACTIVE, ENCRYPTION_KEY)`, so a bad ring fails boot in every environment (D2).
- Produces (`production-secrets.ts`): `SecretEnv` gains `HR_DATA_KEYS?: string`. `productionSecretsToCheck` appends `["HR_DATA_KEYS v<N>", <hex>]` for each ring entry when it is set.

- [ ] **Step 1: Write the failing tests** in `hr-crypto.test.ts` (rings are built with `parseHrKeyRing`, never from env, except the two `getHrKeyRing` cases, which `vi.mock("../../src/config/env.js")`):

```ts
const K1 = "11".repeat(32), K2 = "22".repeat(32), ENC = "33".repeat(32);
const aad = { orgId: "org-1", entity: "HrChangeRequest", id: "req-1", field: "payload" };
describe("parseHrKeyRing / hrKeyRingProblem", () => {
  it("returns null for undefined and blank");
  it("takes the highest version as active, or the pinned one"); // "v1:K1,v2:K2" -> 2; ("v1:K1,v2:K2", "1") -> 1
  it("refuses a malformed entry, a duplicate version, a reused key, a pin not in the ring, and v0"); // each throws; message has no hex run of 64
  it("refuses a ring key equal to ENCRYPTION_KEY"); // hrKeyRingProblem(`v1:${ENC}`, undefined, ENC) matches /ENCRYPTION_KEY/
});
describe("field cipher", () => {
  it("round-trips and prefixes the active version");           // startsWith("v2:"), 4 colon-separated parts
  it("never repeats a ciphertext for the same plaintext");
  it("binds every AAD part: another orgId, entity, id or field fails with HR_DECRYPT_FAILED");
  it("fails a flipped ciphertext byte or tag with HR_DECRYPT_FAILED");
  it("decrypts a v1 payload after v2 becomes active (Review Focus 4)");
  it("answers HR_KEY_VERSION_UNKNOWN (503) naming v1 once v1 leaves the ring (Review Focus 4)");
  it("reencryptHrField moves v1 to v2 and returns a v2 payload unchanged");
  it("hrAadString refuses an empty part and a '|'");
});
describe("data-key wrap and blind index", () => {
  it("wraps and unwraps a 32-byte key, AAD-bound");
  it("hrBlindIndex is stable for the same purpose, value and org, and differs by purpose and by org");
  it("hrBlindIndexCandidates has one entry per version, the active one first, equal to hrBlindIndex");
});
describe("no ring", () => {
  it("getHrKeyRing throws 503 HR_KEYS_MISSING, and encryptHrField without a ring does too (Review Focus 5)");
});
it("canonicalJson sorts nested keys and keeps array order");
```

  In `production-secrets.test.ts`: `it("checks each HR ring key's entropy by version when HR_DATA_KEYS is set, and adds nothing when unset")`.

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hr-crypto.test.ts tests/unit/production-secrets.test.ts`
Expected: FAIL (modules missing).

- [ ] **Step 3: Implement** to the Interfaces. Use `crypto.hkdfSync("sha256", key, Buffer.alloc(0), info, 32)` for the sub-keys (D4), `createCipheriv("aes-256-gcm", subKey, iv)` with `setAAD(Buffer.from(hrAadString(aad), "utf8"))`. GCM checks the tag, so no separate MAC is needed. Write a header comment that names C9, the format, D2, D3 and D4, and why `ENCRYPTION_KEY` stays separate (it also seeds the kiosk HMAC).

- [ ] **Step 4: Run the tests to verify they pass, then type-check**

Run: `npm run test -w apps/api -- tests/unit/hr-crypto.test.ts tests/unit/production-secrets.test.ts && npm run lint -w apps/api`
Expected: PASS; tsc exit 0.

- [ ] **Step 5: Commit (only when the user says so)**

```bash
git add apps/api/src/config/hr-key-ring.ts apps/api/src/utils/hr-crypto.ts apps/api/src/config/env.ts apps/api/src/config/production-secrets.ts apps/api/vitest.config.ts apps/api/vitest.integration.config.ts apps/api/tests/unit/hr-crypto.test.ts apps/api/tests/unit/production-secrets.test.ts
git commit -m "feat(hr): HR_DATA_KEYS key ring and AAD-bound field cipher"
```

---

### Task 2: The key ring on every deployment surface, and the HRMS switch fails closed without it

**Keys. Implementer: Sonnet. Review: Opus.**

**Files:**
- Modify: `.env.example` (after `ENCRYPTION_KEY`), `apps/api/.env.production.example`, `apps/api/.env.uat.example`
- Modify: `docker-compose.yml:~61` and `docker-compose.external-db.yml:~46`: `HR_DATA_KEYS: ${HR_DATA_KEYS:-}` and `HR_DATA_KEY_ACTIVE: ${HR_DATA_KEY_ACTIVE:-}`
- Modify: `deploy/helm/timesphere/secrets.example.yaml` (a secret, so it rides `existingSecretName` through `envFrom`, not the configmap), `deploy/helm/timesphere/values.yaml:15` (the secrets comment)
- Modify: `install.sh:~482` and `install.ps1:~335`: a FRESH install writes `HR_DATA_KEYS=v1:<rand_hex32>`. It is not added to `REQUIRED_KEYS` (upgrades must boot). `update.*` does not touch `.env`.
- Modify: `.github/workflows/ci.yml:369,805` (e2e envs) and `scripts/ci-docker.mjs:87`: a fixed test ring, so e2e can use HRMS later
- Modify: `packages/shared/src/hrms.ts` (`HrmsSettingsView.encryptionKeysConfigured: boolean`; `HrmsSettingsInput = Omit<HrmsSettingsView, "updatedAt" | "encryptionKeysConfigured">`)
- Modify: `apps/api/src/services/hrms-settings.service.ts` (`toView`, `saveHrmsSettings`)
- Create: `apps/api/tests/unit/hr-key-ring-surfaces.test.ts`; modify `apps/api/tests/unit/hrms-settings.test.ts`

**Interfaces:**
- Consumes: `hrKeyRingConfigured()` (Task 1).
- Produces: `HrmsSettingsView.encryptionKeysConfigured`. `saveHrmsSettings` turning `enabled` false-to-true while `!hrKeyRingConfigured()` gives `AppError(409, "Set HR_DATA_KEYS on the server before switching on People (HR).", { code: "HR_KEYS_MISSING" })`. This is checked BEFORE the plan check. Turning anything off, and saving with core already on, stay accepted (Review Focus 5).
- Template copy (the same text in all three env templates):

```
# HR data key ring (People (HR) module): encrypts HR fields and file keys. Separate from ENCRYPTION_KEY.
# Format: v1:<64 hex>[,v2:<64 hex>]. Newest version encrypts; older ones only decrypt.
# Generate: echo "v1:$(openssl rand -hex 32)". Unset = People (HR) cannot be switched on.
# Rotate: add v2, deploy, run `npm run hr:rekey -w apps/api -- --apply`, then remove v1.
# HR_DATA_KEY_ACTIVE pins the encrypting version during a rolling deploy.
HR_DATA_KEYS=""
# HR_DATA_KEY_ACTIVE=
```

- [ ] **Step 1: Write the failing tests**
  - `hr-key-ring-surfaces.test.ts` (source-reads, the `settings-tabs.test.ts` `read` helper shape):
    - `it("compose forwards HR_DATA_KEYS and HR_DATA_KEY_ACTIVE as optional (':-', never ':?') in both files")`;
    - `it("every env template documents HR_DATA_KEYS")`;
    - `it("the Helm secrets example carries HR_DATA_KEYS and the configmap does not")`;
    - `it("install.sh and install.ps1 generate a v1 ring on a fresh install, and neither lists it as required")`;
    - `it("CI e2e envs and ci-docker set a ring that differs from their ENCRYPTION_KEY")`.
  - `hrms-settings.test.ts` (mock `../../src/utils/hr-crypto.js` with a mutable `configured` flag):
    - `it("refuses switching core on without a key ring, with HR_KEYS_MISSING, before asking the plan")`: `getPlanningEntitlements` is not called;
    - `it("still saves other fields while core stays on without a ring, and lets core be switched off")`;
    - `it("reports encryptionKeysConfigured in the view")`.

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hr-key-ring-surfaces.test.ts tests/unit/hrms-settings.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** the surfaces and the service change. On the web side, `HrmsSettingsCard` already sends a whole `HrmsSettingsInput`: confirm that it does not spread the view (which would send `encryptionKeysConfigured` and trip `.strict()`). Task 9 adds the warning text.

- [ ] **Step 4: Run the tests to verify they pass, then type-check both apps**

Run: `npm run build -w packages/shared && npm run test -w apps/api -- tests/unit/hr-key-ring-surfaces.test.ts tests/unit/hrms-settings.test.ts tests/unit/hrms-routes.test.ts && npm run lint -w apps/api && npm run lint -w apps/web`
Expected: PASS; exit 0. Also run `docker compose -f docker-compose.yml config -q` (PowerShell tool) with no `HR_DATA_KEYS` set: it must not error. Skip this if Docker is not running, and say so.

- [ ] **Step 5: Commit (only when the user says so)**

```bash
git add .env.example apps/api/.env.production.example apps/api/.env.uat.example docker-compose.yml docker-compose.external-db.yml deploy/helm/timesphere/secrets.example.yaml deploy/helm/timesphere/values.yaml install.sh install.ps1 .github/workflows/ci.yml scripts/ci-docker.mjs packages/shared/src/hrms.ts apps/api/src/services/hrms-settings.service.ts apps/api/tests/unit/hr-key-ring-surfaces.test.ts apps/api/tests/unit/hrms-settings.test.ts
git commit -m "feat(hr): HR_DATA_KEYS on compose, Helm, installers and CI; core cannot switch on without it"
```

---

### Task 3: `HrChangeRequest` table, enums and shared types

**Migration. Implementer: Opus. Review: Opus.**

**Files:**
- Modify: `apps/api/prisma/schema.prisma` (after `model HrmsSettings`, ~`:6314`)
- Create: `apps/api/prisma/migrations/20261214120000_hrms_change_requests/migration.sql`
- Modify: `packages/shared/src/hrms.ts`
- Create: `apps/api/tests/unit/hrms-change-requests-migration.test.ts`

**Interfaces:**
- Produces (Prisma):

```prisma
enum HrChangeKind { PROFILE_SENSITIVE PROBATION_EXTEND PROBATION_TERMINATE NOTICE_WAIVE LWD_CHANGE PAYROLL_REOPEN DOCUMENT_PURGE FNF_SIGNOFF }
enum HrChangeStatus { PENDING APPROVED REJECTED CANCELLED EXPIRED }
/// Maker-checker request (spec 3.2, S2, S3, S7). No FKs (D6). payloadEnc/beforeEnc: hr-crypto, AAD field "payload"/"before".
model HrChangeRequest {
  id            String         @id @default(uuid()) @db.VarChar(191)
  kind          HrChangeKind
  subjectUserId String         @db.VarChar(191)
  field         String         @db.VarChar(64)    // "-" when the kind has no field
  fieldLabel    String         @db.VarChar(80)    // stored so a list never needs the handler
  payloadEnc    String         @db.Text
  beforeEnc     String?        @db.Text
  payloadHash   String         @db.Char(64)
  beforeMasked  String?        @db.VarChar(120)
  afterMasked   String?        @db.VarChar(120)
  reason        String         @db.VarChar(500)
  makerId       String         @db.VarChar(191)
  checkerId     String?        @db.VarChar(191)
  status        HrChangeStatus @default(PENDING)
  decisionNote  String?        @db.VarChar(500)
  viaFallback   Boolean        @default(false)
  pendingKey    String?        @unique @db.VarChar(191) // "<kind>:<subjectUserId>:<field>" while PENDING, NULL after (S7)
  createdAt     DateTime       @default(now())
  decidedAt     DateTime?
  expiresAt     DateTime
  @@index([status, expiresAt])
  @@index([subjectUserId, status])
  @@index([makerId, status])
}
```

- Produces (shared `hrms.ts`; type-only imports stay):

```ts
export const hrChangeKinds = ["PROFILE_SENSITIVE", "PROBATION_EXTEND", "PROBATION_TERMINATE", "NOTICE_WAIVE", "LWD_CHANGE", "PAYROLL_REOPEN", "DOCUMENT_PURGE", "FNF_SIGNOFF"] as const;
export type HrChangeKind = (typeof hrChangeKinds)[number];
export const hrChangeStatuses = ["PENDING", "APPROVED", "REJECTED", "CANCELLED", "EXPIRED"] as const;
export type HrChangeStatus = (typeof hrChangeStatuses)[number];
export const HR_CHANGE_TTL_DAYS = 14;
export const HR_CHANGE_KIND_LABELS: Record<HrChangeKind, string> = {
  PROFILE_SENSITIVE: "Profile change", PROBATION_EXTEND: "Probation extension", PROBATION_TERMINATE: "Probation termination",
  NOTICE_WAIVE: "Notice period waiver", LWD_CHANGE: "Last working day change", PAYROLL_REOPEN: "Payroll month re-open",
  DOCUMENT_PURGE: "Document purge", FNF_SIGNOFF: "Full and final sign-off"
};
export interface HrPersonRef { id: string; name: string; avatarUrl: string | null }
export interface HrChangeRequestView {
  id: string; kind: HrChangeKind; status: HrChangeStatus; field: string; fieldLabel: string;
  subject: HrPersonRef; maker: HrPersonRef; checker: HrPersonRef | null;
  reason: string; decisionNote: string | null; beforeMasked: string | null; afterMasked: string | null;
  payloadHash: string; viaFallback: boolean; createdAt: string; decidedAt: string | null; expiresAt: string;
  /** For the caller, judged by the server (the S2 rules are never re-implemented in the web). */
  canDecide: boolean; blockedReason: string | null; canCancel: boolean; canReveal: boolean;
}
export const hrApprovalScopes = ["waiting", "pending", "mine", "decided"] as const;
export type HrApprovalScope = (typeof hrApprovalScopes)[number];
export interface HrApprovalsList { items: HrChangeRequestView[]; counts: { waiting: number; pending: number; mine: number }; nextCursor: string | null }
export interface HrRevealedValues { before: string | null; after: string }
```

  A PENDING row past `expiresAt` is served as `status: "EXPIRED"`, `canDecide: false` (Task 5).

- [ ] **Step 1: Write the failing test** `hrms-change-requests-migration.test.ts` (comment-stripped, lower-cased SQL, as `hrms-roles.test.ts` does):
  - `it("is marked @rerunnable")`;
  - `it("creates HrChangeRequest only behind an information_schema.TABLES guard, IF NOT EXISTS, with the house charset")`;
  - `it("declares the kind and status enums with exactly the shared lists, in order")`: parse `enum(...)` for `kind` and `status` and compare with `hrChangeKinds` and `hrChangeStatuses`;
  - `it("has a UNIQUE key on pendingKey and the three indexes")`;
  - `it("declares no foreign keys (D6)")`;
  - `it("the Prisma enums equal the shared lists")`: slice the `enum HrChangeKind { }` and `enum HrChangeStatus { }` blocks from `schema.prisma`.

- [ ] **Step 2: Run to verify it fails**

Run: `npm run test -w apps/api -- tests/unit/hrms-change-requests-migration.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** the model, the migration (one guarded `CREATE TABLE`, columns as the model, `ENUM(...) NOT NULL`, `status` default `'PENDING'`, `viaFallback BOOLEAN NOT NULL DEFAULT false`, `UNIQUE INDEX \`HrChangeRequest_pendingKey_key\`(\`pendingKey\`)`, the three `INDEX` names in Prisma's default naming) and the shared types. Header comment: what, why (spec 3.2, S7, D6), and "the first phase-2+ handler needs no DDL".

- [ ] **Step 4: Run the tests to verify they pass; validate, generate and type-check**

Run: `npm run build -w packages/shared && npm run test -w apps/api -- tests/unit/hrms-change-requests-migration.test.ts tests/unit/migration-portability.test.ts && cd apps/api && npx prisma validate --schema prisma/schema.prisma && cd ../.. && npm run prisma:generate -w apps/api && npm run lint -w apps/api`
Expected: PASS; the schema is valid; tsc exit 0. If `prisma generate` hits EPERM, a running dev server holds the engine DLL: report it and do not kill a process you did not start.

- [ ] **Step 5: Commit (only when the user says so)**

```bash
git add apps/api/prisma/schema.prisma apps/api/prisma/migrations/20261214120000_hrms_change_requests packages/shared/src/hrms.ts apps/api/tests/unit/hrms-change-requests-migration.test.ts
git commit -m "feat(hr): HrChangeRequest table and shared maker-checker types"
```

---

### Task 4: Engine part 1: handler registry, checker eligibility, envelope, create

**SECURITY-CRITICAL (maker-checker, auth). Implementer: Opus. Review: Opus.**

**Files:**
- Create: `apps/api/src/services/hr-change/registry.ts`, `eligibility.ts`, `envelope.ts`, `hr-change.service.ts`, `handlers/index.ts` (empty in 1b; a comment says phases 2-7 register here; imported once by `app.ts`)
- Modify: `apps/api/src/app.ts` (side-effect import of `services/hr-change/handlers/index.js`)
- Modify: `apps/api/src/services/audit.service.ts` (add `auditTx`, signature in Task 5's Interfaces: the same arguments as `audit()` with a leading `Prisma.TransactionClient`)
- Create: `apps/api/tests/helpers/hr-change-world.ts` (a fake tenant: `hrChangeRequest`, `user` + `userRoles`, `role` + `rolePermission`, `hrmsSettings`, `auditLog`, `notification`; a serialised `$transaction` with snapshot rollback; P2002 on `pendingKey`, all in the `leave-world.ts` style)
- Create: `apps/api/tests/helpers/hr-test-handler.ts` (the test-only handler, D1)
- Create: `apps/api/tests/unit/hr-change-eligibility.test.ts`, `apps/api/tests/unit/hr-change-create.test.ts`

**Interfaces:**
- Consumes: `encryptHrField`, `canonicalJson`, `HrAad` (Task 1); `assertHrmsModuleEnabled`, `getHrmsSettings` (1a); `HrChangeKind`, `HR_CHANGE_TTL_DAYS` (Task 3); `COUNTED_PEOPLE` (`people-visibility.service.ts`); `resolveHeldRoles` (shared).
- Produces (`registry.ts`):

```ts
export interface HrActor { id: string; role: string; permissions: readonly string[]; ip?: string }
export interface HrApplyContext<P> { tx: Prisma.TransactionClient; requestId: string; subjectUserId: string; makerId: string; checkerId: string; field: string; payload: P }
export interface HrChangeHandler<P = unknown> {
  kind: HrChangeKind;
  module: HrmsModule;                                   // gate on create and approve (D9)
  sensitive: boolean;                                   // subject notices (D8)
  payloadSchema: z.ZodType<P>;
  field(payload: P): string;                            // /^[A-Za-z0-9_.-]{1,64}$/, "-" for none
  fieldLabel(field: string): string;                    // <= 80 chars
  mayMake?(actor: HrActor, subjectUserId: string): boolean; // default: actor.permissions includes "hr:manage"
  readBefore(tx: Prisma.TransactionClient, subjectUserId: string, payload: P): Promise<string | null>;
  after(payload: P): string;                            // the new value as display text (encrypted, never stored plain)
  mask(value: string): string;                          // usually maskLast4
  apply(ctx: HrApplyContext<P>): Promise<void>;         // runs inside the decision transaction; throw AppError to refuse
}
export function registerHrChangeHandler<P>(h: HrChangeHandler<P>): void; // throws on a duplicate kind
export function hrChangeHandler(kind: HrChangeKind): HrChangeHandler | null;
export function resetHrChangeHandlersForTests(): void;  // throws unless NODE_ENV === "test"
export function maskLast4(value: string): string;       // "XXXX" + last 4 when length > 4, else "XXXX"
```

- Produces (`eligibility.ts`, pure):

```ts
export interface CheckerFacts {
  actorId: string; actorHeldRoles: readonly string[];   // HELD roles (S2), read from the database
  makerId: string; subjectUserId: string;
  approveRoleNames: readonly string[];                  // roles whose grants include hr:approve (SUPER_ADMIN, HR_ADMIN today)
  otherCheckerCount: number;                            // active humans holding a NON-super-admin approve role, minus maker, subject and actor
  fallbackOn: boolean;                                  // HrmsSettings.checkerFallbackToSuperAdmin
}
export type CheckerVerdict = { ok: true; viaFallback: boolean } | { ok: false; code: string; message: string };
export function checkerVerdict(f: CheckerFacts): CheckerVerdict;
```

  Order and exact refusals:
  1. `actorId === makerId`: `HR_SELF_MAKER`, "You made this request, so someone else must decide it.";
  2. `actorId === subjectUserId`: `HR_SELF_SUBJECT`, "This change is about you, so someone else must decide it.";
  3. the actor holds a non-super-admin approve role: ok, `viaFallback: false`;
  4. the actor holds SUPER_ADMIN: if `!fallbackOn`, `HR_FALLBACK_OFF`, "A super admin can decide HR changes only when \"Let a super admin approve\" is on in HR settings."; if `otherCheckerCount > 0`, `HR_FALLBACK_NOT_NEEDED`, "An HR admin can decide this, so a super admin can't."; otherwise ok with `viaFallback: true`;
  5. otherwise: `HR_NOT_CHECKER`, "You can't decide HR changes."
- Produces (`envelope.ts`):

```ts
export function sealPayload(payload: unknown, aad: HrAad): { payloadEnc: string; payloadHash: string }; // envelope {v:1, salt(32B b64url), payload}; hash per D5
export function openPayload(payloadEnc: string, aad: HrAad): { payload: unknown; hash: string };        // recomputes the hash from the decrypted salt
export function payloadHashMatches(a: string, b: string): boolean;                                       // timingSafeEqual on equal-length hex, false otherwise
```

- Produces (`hr-change.service.ts`, part 1):

```ts
export async function createHrChangeRequest(actor: HrActor, input: { kind: HrChangeKind; subjectUserId: string; payload: unknown; reason: string }): Promise<HrChangeRequestView>;
export async function eligibleCheckerIds(excludeIds: readonly string[]): Promise<{ regular: string[]; superAdmins: string[] }>; // held roles, active humans
export async function hasPendingSensitiveHrRequest(subjectUserId: string): Promise<boolean>; // for phase 2's work-email guard (S1)
export function toHrChangeView(row, names: Map<string, HrPersonRef>, caller: CallerFacts, now: Date): HrChangeRequestView; // pure
```

  The create sequence:
  1. Handler lookup, else 422 `HR_KIND_UNAVAILABLE` ("This kind of HR change isn't available yet.").
  2. `assertHrmsModuleEnabled(handler.module)`.
  3. `mayMake`, else 403 `HR_NOT_MAKER`.
  4. `reason`: trimmed, 3-500 characters, else 422.
  5. Parse with `handler.payloadSchema` (a ZodError gives 422).
  6. The subject is an active human, else 404 "Person not found".
  7. Checkers: if `regular` (excluding maker and subject) is empty and (fallback is off, or `superAdmins` minus maker and subject is empty), 409 `HR_NO_CHECKER`: "Nobody else can approve this yet. A super admin can give someone the HR admin role, or turn on \"Let a super admin approve\" in HR settings." (D7).
  8. In one transaction: generate the id up front (the AAD needs it); `readBefore`; seal the payload (AAD field `"payload"`); encrypt the before value (AAD field `"before"`) when not null; store `beforeMasked`/`afterMasked` from `mask`; `pendingKey = kind:subject:field`; `expiresAt = now + 14 days`; `auditTx(tx, actor.id, "hr.change_requested", "HrChangeRequest", id, { kind, field, subjectUserId, beforeMasked, afterMasked })`.
  9. A P2002 on `pendingKey` gives 409 `HR_REQUEST_PENDING`: "A change to this is already waiting for approval."

- [ ] **Step 1: Write the failing tests**
  - `hr-test-handler.ts`: `TEST_HANDLER` of kind `PROFILE_SENSITIVE`, module `"core"`, sensitive, payload `{ field: "designation", value: string }`. `readBefore` returns the user's designation, `apply` updates it, and `apply` counts its calls in an exported `applyCalls` array.
  - `hr-change-eligibility.test.ts` (pure):

```ts
it("refuses the maker, even one who also holds SUPER_ADMIN and HR_ADMIN (Review Focus 3)");
it("refuses the subject, whatever roles they hold");
it("accepts a holder of HR_ADMIN whose active role is something else (held roles, S2)");
it("refuses a super admin while fallback is off, naming the setting");
it("refuses a super admin when another HR admin exists, and accepts with viaFallback once none does (Review Focus 1)");
it("refuses ADMIN, HR, MANAGER: HR_NOT_CHECKER");
it("checks maker before subject before role, so the first refusal is the most specific");
```

  - `hr-change-create.test.ts` (the world helper, with `assertHrmsModuleEnabled` mocked to pass unless a test flips it):

```ts
it("stores an encrypted payload with no plaintext anywhere in the row, the audit metadata or the view"); // JSON.stringify(row, audit, view) has no "Senior Engineer"
it("stores masked before/after, a 64-hex payloadHash, field, fieldLabel, a pendingKey and expiresAt = createdAt + 14 days");
it("refuses a second pending request for the same kind, subject and field with HR_REQUEST_PENDING, and allows a different field");
it("refuses a kind with no registered handler with HR_KIND_UNAVAILABLE");
it("refuses an actor without hr:manage with HR_NOT_MAKER, unless the handler's mayMake allows them");
it("refuses with HR_NO_CHECKER when the maker is the only HR admin and fallback is off (Review Focus 1)");
it("accepts the same request once fallback is on and a super admin other than the maker exists");
it("counts held roles: an HR_ADMIN whose active role is EMPLOYEE is a checker");
it("refuses while the handler's module is switched off (D9)");
it("answers 503 HR_KEYS_MISSING without writing a row when no ring is configured (Review Focus 5)");
it("hasPendingSensitiveHrRequest is true only while a sensitive request is PENDING");
it("never imports approval delegation"); // source-read: no "approval-delegation" in services/hr-change/**
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hr-change-eligibility.test.ts tests/unit/hr-change-create.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** to the Interfaces. `eligibleCheckerIds` reads the approve role names once (`role.findMany` where `permissions.some.permission.key = "hr:approve"`), then users `{ ...COUNTED_PEOPLE, status: "ACTIVE" }` holding one by `roleId` OR `userRoles.some`. Header comment on `hr-change.service.ts`: the rules (spec 3.2, S2, S3, S7), D1, D5, D7, D9, D10 and where phases plug in.

- [ ] **Step 4: Run the tests to verify they pass, then type-check**

Run: `npm run test -w apps/api -- tests/unit/hr-change-eligibility.test.ts tests/unit/hr-change-create.test.ts && npm run lint -w apps/api`
Expected: PASS; exit 0.

- [ ] **Step 5: Commit (only when the user says so)**

```bash
git add apps/api/src/services/hr-change apps/api/src/app.ts apps/api/src/services/audit.service.ts apps/api/tests/helpers/hr-change-world.ts apps/api/tests/helpers/hr-test-handler.ts apps/api/tests/unit/hr-change-eligibility.test.ts apps/api/tests/unit/hr-change-create.test.ts
git commit -m "feat(hr): maker-checker registry, held-role checker rules and request creation"
```

---

### Task 5: Engine part 2: approve, reject, cancel, expire, reveal, list

**SECURITY-CRITICAL (maker-checker, concurrency). Implementer: Opus. Review: Opus.**

**Files:**
- Modify: `apps/api/src/services/hr-change/hr-change.service.ts`
- Create: `apps/api/tests/unit/hr-change-decide.test.ts`, `apps/api/tests/integration/hr-change-request.integration.test.ts`

**Interfaces:**
- Consumes: Task 4's registry, eligibility, envelope and world; `decryptHrField` (Task 1).
- Produces:

```ts
// audit.service.ts (added in Task 4)
export async function auditTx(tx: Prisma.TransactionClient, actorId: string | undefined, action: string, entity: string, entityId?: string, metadata?: object, provenance?: AuditProvenance): Promise<void>;
// hr-change.service.ts
export async function approveHrChangeRequest(actor: HrActor, id: string, body: unknown /* { payloadHash: string(64 hex), note?: string <=500 } */): Promise<HrChangeRequestView>;
export async function rejectHrChangeRequest(actor: HrActor, id: string, body: unknown /* { note: string 3..500 } */): Promise<HrChangeRequestView>;
export async function cancelHrChangeRequest(actor: HrActor, id: string, body: unknown /* { reason?: string <=500 } */): Promise<HrChangeRequestView>;
export async function revealHrChangeRequest(actor: HrActor, id: string): Promise<HrRevealedValues>;
export async function listHrChangeRequests(actor: HrActor, query: unknown /* { scope: HrApprovalScope; cursor?: string; take?: 1..50, default 25 } */): Promise<HrApprovalsList>;
export async function getHrChangeRequestView(actor: HrActor, id: string): Promise<HrChangeRequestView>;
export async function expireDueHrChangeRequests(now?: Date): Promise<Array<{ id: string; makerId: string; fieldLabel: string; subjectUserId: string }>>;
```

- **Approve:**
  1. Read the row without a lock, for `subjectUserId`. Missing gives 404 "Request not found". The same 404 goes to a caller who may not see the request.
  2. If not PENDING: 409 `HR_REQUEST_DECIDED`, "This request was already decided."
  3. If `now >= expiresAt`: flip it to EXPIRED in its own transaction (conditional), then 409 `HR_REQUEST_EXPIRED`, "This request expired on <YYYY-MM-DD>. Ask for it again."
  4. `!payloadHashMatches(body.payloadHash, row.payloadHash)`: 409 `HR_PAYLOAD_CHANGED`, "This request changed since you opened it. Refresh and review it again."
  5. Handler lookup, else 409 `HR_KIND_UNAVAILABLE`. Then `assertHrmsModuleEnabled(handler.module)`.
  6. `$transaction`: `SELECT id FROM \`User\` WHERE id IN (subject, actor) ORDER BY id FOR UPDATE`, then `SELECT id FROM \`HrChangeRequest\` WHERE id = ? FOR UPDATE` (D10). Re-read the row (refuse unless PENDING). Read the actor's held roles, the approve role names, `otherCheckerCount` and `fallbackOn` inside the transaction, and refuse on `checkerVerdict` with 403 and its code. `openPayload` checks the recomputed hash against the column (`HR_PAYLOAD_INTEGRITY`, 500). Parse with `payloadSchema`. Claim with `updateMany({ where: { id, status: "PENDING" }, data: { status: "APPROVED", checkerId, decidedAt, decisionNote, viaFallback, pendingKey: null } })`; a count other than 1 gives 409 `HR_REQUEST_DECIDED`. Then `handler.apply`. Then `auditTx(..., "hr.change_approved", ..., { kind, field, subjectUserId, makerId, viaFallback, beforeMasked, afterMasked })`.
  7. Notices (Task 6) after commit.
- **Reject:** the same lock and verdict (a maker or subject cannot reject either; they cancel). The conditional flip goes to REJECTED, clears `pendingKey`, and audits `hr.change_rejected` `{ kind, field, subjectUserId, makerId }`. There is no payload hash, apply or module gate.
- **Cancel:** maker only. A caller without `hr:view` who is not the maker gets 404; one with it gets 403 "Only the person who made this request can cancel it." Conditional flip to CANCELLED, clear `pendingKey`, audit `hr.change_cancelled`.
- **Reveal:** the caller holds `hr:sensitive:view` and may see the request. Decrypt `after` (from the payload via `handler.after`, or, when no handler is registered, the masked value) and `before`. Audit `hr.change_revealed` `{ requestId, kind, field }`, with no values. It works in any status.
- **List:** callers with `hr:view` see every request.
  - `waiting` = PENDING, not expired, `canDecide`;
  - `pending` = PENDING;
  - `mine` = `makerId = caller`;
  - `decided` = everything else, newest `decidedAt` first.

  The cursor is the last id, with ties broken by `createdAt` then `id`. `canDecide` and `blockedReason` come from `checkerVerdict`, run once per item with facts loaded once per call (no N+1). `canReveal` = holds `hr:sensitive:view`. `canCancel` = maker and PENDING. A PENDING row past `expiresAt` is served as EXPIRED.

- **Carried from the Task 3-4 review (binding on every path above):**
  - **Canonical ids (B1).** `User.id` is `utf8mb4_unicode_ci`, so a lookup by `"SUBJECT"` finds `"subject"`. Every id compared, stored, locked, keyed or audited is the one the database returned (`activePerson`, or the row's own `subjectUserId`/`makerId`), never `actor.id` or a route parameter as typed. Set exclusions and self-checks use `sameUserId`/`withoutIds`, as `checkerVerdict` does. The checker's id comes from their `User` row read inside the decision transaction, and that is the id written to `checkerId`, passed to `handler.apply` and audited.
  - **Stale "before" (N5).** Inside approve's transaction, before `handler.apply`, re-read the current value with `handler.readBefore(tx, subjectUserId, payload)` and compare it with the decrypted `beforeEnc` (both null, or equal strings). If it changed since the request was made, refuse with 409 `HR_BEFORE_CHANGED`, "This value changed after the request was made. Reject it and ask again.", apply nothing and leave the request PENDING (the checker rejects it; the maker re-asks against the current value). Refusing is chosen over auditing the new masked value: the checker approved a specific before-to-after change, and must not apply it over a value they never saw. Test: `it("refuses with HR_BEFORE_CHANGED when the value changed after the request was made, and applies nothing (N5)")`.
  - **Fallback race (N6).** When `checkerVerdict` answers `viaFallback: true`, lock the settings row in the same decision transaction, `SELECT id FROM \`HrmsSettings\` WHERE id = 'global' FOR SHARE`, after the User and HrChangeRequest locks (D10 order, then settings), and read `checkerFallbackToSuperAdmin` and `otherCheckerCount` after taking it, so a concurrent "turn fallback off" or a new HR admin cannot slip between the verdict and the claim. Test: `it("a fallback approval locks HrmsSettings FOR SHARE in the decision transaction (N6)")` (the world logs the `$queryRaw`).
  - **Every expire path clears `pendingKey` (S1).** Approve's "already expired" flip, the daily sweep (`expireDueHrChangeRequests`) and create's in-transaction expiry (Task 4, `expireStalePending`) all set `status: "EXPIRED", pendingKey: null, decidedAt` with a conditional update on `status: "PENDING"` and `expiresAt <= now`, and audit `hr.change_expired` with masked values only. Test: `it("every expire path clears pendingKey, so the same (kind, subject, field) can be asked for again at once")`.
  - **Sealed columns are omitted by default (N3).** The tenant client omits `payloadEnc` and `beforeEnc` (`TENANT_CLIENT_OMIT` in `config/prisma.ts`). Approve and reveal read them explicitly (`select: { payloadEnc: true, beforeEnc: true, ... }`); list, view and the sweep never do.

- [ ] **Step 1: Write the failing tests**
  - `hr-change-decide.test.ts` (the world helper; `TEST_HANDLER` registered in `beforeEach`, reset in `afterEach`):

```ts
it("an HR admin approves: apply runs once, status APPROVED, pendingKey cleared, audit inside the same transaction");
it("two approvals racing apply once; the loser gets 409 HR_REQUEST_DECIDED and writes nothing (Review Focus 2)"); // Promise.all on the serialised world
it("an apply that throws rolls back the status flip and the audit row; the request stays PENDING");
it("refuses a stale payloadHash with HR_PAYLOAD_CHANGED and applies nothing");
it("refuses an expired request with HR_REQUEST_EXPIRED and leaves it EXPIRED with pendingKey cleared");
it("the maker cannot approve or reject; the subject cannot either, even holding SUPER_ADMIN and HR_ADMIN (Review Focus 3)");
it("re-reads held roles inside the transaction: an HR_ADMIN revoked after listing is refused");
it("a super admin approves via fallback only when on and no other HR admin exists; viaFallback is stored and audited (Review Focus 1)");
it("approve with no registered handler answers 409 HR_KIND_UNAVAILABLE; reject and cancel still work (D1)");
it("approve while core is switched off answers 403 HRMS_MODULE_OFF; reject and cancel still work (D9)");
it("a request made under v1 approves after v2 is active; with v1 removed it answers 503 HR_KEY_VERSION_UNKNOWN and applies nothing (Review Focus 4)");
it("reveal needs hr:sensitive:view, returns before/after and audits hr.change_revealed without values");
it("reveal and approve answer 503 HR_KEYS_MISSING without a ring, and the list still answers (Review Focus 5)");
it("cancel: maker only; a non-maker with hr:view gets 403, without hr:view 404");
it("list scopes: waiting excludes the caller's own and expired requests; counts match; an expired PENDING row reads EXPIRED");
it("list loads checker facts once, not once per row"); // role.findMany called once for 10 rows
it("no audit row, view or error message for any decision contains the plaintext value");
```

  - `hr-change-request.integration.test.ts` (real MySQL; follow `scim.controller.integration.test.ts` for the tenant client and `tests/helpers/tenant-context.ts` for the context; seed roles through `seedTenant`, which already ran in global setup; create a maker HR_ADMIN, a checker HR_ADMIN and a subject; register `TEST_HANDLER`):

```ts
it("two concurrent approvals of one request apply exactly once against real MySQL (Review Focus 2)");
  // Promise.allSettled([approve(checkerA), approve(checkerB)]): one fulfilled, one rejected 409; subject.designation set once; 1 hr.change_approved row
it("two concurrent creates for the same kind, subject and field leave one PENDING row (the unique pendingKey)");
it("a decided request frees its pendingKey: a new request for the same field is accepted");
```

  Falsify both: remove the `status: "PENDING"` condition from the claim, and drop the unique index in a scratch copy. Both tests must go red. Restore both.

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hr-change-decide.test.ts`, then `npm run test:integration -w apps/api -- tests/integration/hr-change-request.integration.test.ts`
Expected: FAIL. The integration tier needs local MySQL; if it is down, report that and do not skip silently.

- [ ] **Step 3: Implement** to the Interfaces.

- [ ] **Step 4: Run the tests to verify they pass, then type-check**

Run: `npm run test -w apps/api -- tests/unit/hr-change-decide.test.ts tests/unit/hr-change-create.test.ts tests/unit/hr-change-eligibility.test.ts tests/unit/hr-audit-visibility.test.ts && npm run test:integration -w apps/api && npm run lint -w apps/api`
Expected: PASS (the whole integration tier: it shares one database, `fileParallelism: false`); exit 0.

- [ ] **Step 5: Commit (only when the user says so)**

```bash
git add apps/api/src/services/hr-change/hr-change.service.ts apps/api/tests/unit/hr-change-decide.test.ts apps/api/tests/integration/hr-change-request.integration.test.ts
git commit -m "feat(hr): decide, cancel, expire and reveal HR change requests under row locks"
```

---

### Task 6: HR change notifications and the daily expiry sweep

**HR-confidential mail. Implementer: Sonnet. Review: Opus.**

**Files:**
- Modify: `apps/api/src/services/notify.service.ts` (`NotificationCategory`, `SETTINGS_FIELD`, `dispatchTransactional` gains `skipAuditBcc?: boolean`, passed as `sendMail({ skipBcc })`)
- Modify: `apps/api/src/services/template-store.service.ts` (the three maps that list `hr.probation`: vars, description, sample)
- Create: `apps/api/src/services/hr-change/notices.ts`; modify `hr-change.service.ts` to call it after commit (through `runInBackground`, per the static-analysis memory)
- Create: `apps/api/src/workers/hr-change-expiry.worker.ts`; modify `apps/api/src/server.ts` (start it beside `startLeaveAccrualWorker`, NOT inside any `SLA_ENABLED` gate)
- Create: `apps/api/tests/unit/hr-change-notices.test.ts`

**Interfaces:**
- Produces: categories `"hr.change_requested"` (SETTINGS_FIELD `"emailLeaveRequested"`), `"hr.change_decided"` (`"emailLeaveDecided"`), `"hr.change_notice"` (`null`: an in-app row; its email is transactional, D8). Editable template keys `hr.change_requested` and `hr.change_decided` only, vars `["name", "subject", "message", "appUrl"]`, fallback `templates.hrNotice`.
- **Decision (review, 2026-12-14): the subject's email is NOT editable.** `hr.change_notice` is the account-takeover guard, so a super admin must not be able to reword or blank it. It is not in `TEMPLATE_KEYS` or any template map; `noticeSubject` sends the fixed `templates.hrNotice` copy straight through `sendMail({ template: "hr.change_notice", skipBcc: true })`, so a stored override is never read. Not `sensitive` (no credential or value in the body, and the warning keeps its retry); to an active human only (never an AI agent identity).
- `GET /email-templates/:key/log` withholds `payload` (the rendered body) for `hr.*` keys; the row still shows. Chosen over not storing the body, so a deferred HR send keeps its retry.
- Ordering and resilience: at request, the subject's notice goes FIRST, before the checkers'. A failed name lookup still sends every notice, with placeholders ("a colleague" / "Someone"). The sweep catches a failing row's flip (logged by request id and error code, never the message) and goes on, and hands each flipped batch to `onBatch` (the worker's maker notices) as it goes, so a later failure loses no notice.

```ts
export async function noticeChangeRequested(req: NoticeRow, checkerIds: readonly string[]): Promise<void>;
export async function noticeChangeDecided(req: NoticeRow, outcome: "APPROVED" | "REJECTED" | "EXPIRED", checkerName: string | null): Promise<void>;
export async function noticeSubject(req: NoticeRow, moment: "requested" | "applied"): Promise<void>; // sensitive handlers only; skipAuditBcc: true
export type NoticeRow = { id: string; fieldLabel: string; subjectUserId: string; subjectName: string; makerId: string; makerName: string };
export function startHrChangeExpiryWorker(): void; // cron "40 2 * * *" -> runOncePerTick("hr-change-expiry", "day", () => runForEveryOrg("hr-change-expiry", ...))
```

- Copy (titles and bodies are fixed; no value, note or reason ever appears; link `/app/people/approvals?id=<id>`):
  - to each checker: title "HR change waiting for approval"; body "<maker> asked to change <fieldLabel> for <subject>.";
  - to the maker: title "Your HR change was approved", "…was rejected" or "…has expired"; body "<fieldLabel> for <subject>: approved by <checker>." / "rejected by <checker>." / "nobody decided it within 14 days.";
  - to the subject at request: title "A change to your HR record was requested"; body "<maker> asked to change your <fieldLabel>. You will get another notice if it is approved. If you did not expect this, tell HR now.";
  - to the subject at apply: title "Your <fieldLabel> was changed"; body "<checker> approved a change to your <fieldLabel> that <maker> requested. If you did not expect this, tell HR now."
- Recipients: checkers = `eligibleCheckerIds` regular, or the fallback super admins when that is the path (minus maker and subject). The maker only if they are not the actor of the decision. The subject's notice goes even when the subject is the maker (the account-takeover guard).

- [ ] **Step 1: Write the failing tests** `hr-change-notices.test.ts` (mock `dispatchNotification` and `dispatchTransactional`):

```ts
it("every new category is exempt from the audit BCC and maps to the expected toggle");
it("checkers get hr.change_requested; with fallback, the super admins other than maker and subject do");
it("the subject gets an in-app hr.change_notice and a fixed-copy email (sendMail, skipBcc) at request and at apply, sensitive handlers only");
it("an enabled stored override for hr.change_notice is ignored; an AI agent subject gets no email");
it("the subject notice is sent even when the subject made the request");
it("no title, body or email var contains the before/after value, the reason or the decision note");
it("the maker gets hr.change_decided on approve, reject and expiry, but not when they decided it themselves");
it("dispatchTransactional({ skipAuditBcc: true }) sends with skipBcc");
it("the expiry worker expires due PENDING rows in each org once per day and tells each maker");
it("server.ts starts the expiry worker outside the SLA gate"); // source-read
it("each editable template key is in the vars, description and sample maps; hr.change_notice is in none");
```

- [ ] **Step 2: Run to verify they fail**

Run: `npm run test -w apps/api -- tests/unit/hr-change-notices.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement** to the Interfaces. A notice failure is logged with the request id and never fails the decision. The audit row is already committed, and the mail queue retries.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm run test -w apps/api -- tests/unit/hr-change-notices.test.ts tests/unit/hr-change-decide.test.ts tests/unit/hr-probation-mail.test.ts tests/unit/notify-dispatch-role-mutes.test.ts tests/unit/email-role-mutes.test.ts && npm run lint -w apps/api && npm run lint:promises`
Expected: PASS; exit 0. Any template-store or email-matrix test that enumerates keys must stay green: add the keys wherever it demands, never relax the test.

- [ ] **Step 5: Commit (only when the user says so)**

```bash
git add apps/api/src/services/notify.service.ts apps/api/src/services/template-store.service.ts apps/api/src/services/hr-change apps/api/src/workers/hr-change-expiry.worker.ts apps/api/src/server.ts apps/api/tests/unit/hr-change-notices.test.ts
git commit -m "feat(hr): HR change notices (no values, never BCC'd) and the daily expiry sweep"
```

---

### Task 7: `/api/hr/approvals` routes

**SECURITY-CRITICAL (auth, IDOR). Implementer: Opus. Review: Opus.**

**Files:**
- Create: `apps/api/src/controllers/hr-approvals.controller.ts`
- Modify: `apps/api/src/controllers/hrms.controller.ts` (`hrmsRouter.use("/approvals", hrApprovalsRouter)`, and the header comment's route list)
- Create: `apps/api/tests/unit/hr-approvals-routes.test.ts`

**Interfaces:**
- Consumes: `requireHrAccess` (1a); every Task 5 service function. The actor is `{ id, role, permissions, ip: req.ip }` from `req.user`.
- Routes (`requireAuth` is router-wide via `hrmsRouter`):

| Method and path | Gate | Service |
|---|---|---|
| `GET /approvals?scope=&cursor=&take=` | `HR_VIEW` | `listHrChangeRequests` |
| `GET /approvals/:id` | `HR_VIEW` | `getHrChangeRequestView` |
| `POST /approvals/:id/reveal` | `HR_SENSITIVE_VIEW` | `revealHrChangeRequest` (POST: it writes an audit row and must never be cached; `Cache-Control: no-store`) |
| `POST /approvals/:id/approve` | `HR_APPROVE` | `approveHrChangeRequest` |
| `POST /approvals/:id/reject` | `HR_APPROVE` | `rejectHrChangeRequest` |
| `POST /approvals/:id/cancel` | signed in | `cancelHrChangeRequest` (the service decides maker / 403 / 404) |

  There is no create route (D1). An unknown `scope` gives 422.

- [ ] **Step 1: Write the failing tests** (the router plus the `requireAuth` mock with mutable role and permissions, as `hrms-routes.test.ts` does; service functions mocked):

```ts
it("an ADMIN (no hr:*) gets 403 on every route except cancel, which the service answers");
it("HR (hr:view, no hr:approve) can list and read but gets 403 on approve, reject and reveal");
it("HR_ADMIN reaches approve, reject and reveal; reveal answers Cache-Control: no-store");
it("passes the raw body and the caller's ip to the service (validate() discards its parse)");
it("maps service AppErrors (409 HR_REQUEST_DECIDED, 503 HR_KEYS_MISSING) to the same status and code (Review Focus 5)");
it("offers no route that creates a request"); // POST /api/hr/approvals -> 404
```

- [ ] **Step 2: Run to verify it fails**

Run: `npm run test -w apps/api -- tests/unit/hr-approvals-routes.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement.**

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm run test -w apps/api -- tests/unit/hr-approvals-routes.test.ts tests/unit/hrms-routes.test.ts && npm run lint -w apps/api`
Expected: PASS; exit 0.

- [ ] **Step 5: Commit (only when the user says so)**

```bash
git add apps/api/src/controllers/hr-approvals.controller.ts apps/api/src/controllers/hrms.controller.ts apps/api/tests/unit/hr-approvals-routes.test.ts
git commit -m "feat(hr): /api/hr/approvals list, read, reveal, approve, reject and cancel"
```

---

### Task 8: Rotation: the re-key registry and `npm run hr:rekey`

**Keys. Implementer: Opus. Review: Opus.**

**Files:**
- Create: `apps/api/src/services/hr-rekey.service.ts`, `apps/api/scripts/hr-rekey.ts`
- Modify: `apps/api/package.json` (`"hr:rekey": "tsx scripts/hr-rekey.ts"`)
- Create: `apps/api/tests/unit/hr-rekey.test.ts`

**Interfaces:**
- Consumes: `reencryptHrField`, `hrCipherVersion`, `getHrKeyRing` (Task 1); `runForEveryOrg` (`workers/run-for-every-org.ts`).
- Produces:

```ts
/** Every encrypted HR column. Phases 2+ append (EmployeeProfile fields, HrDocument wrapped keys, blind indexes). */
export const HR_CIPHER_COLUMNS: ReadonlyArray<{ table: "HrChangeRequest"; column: "payloadEnc" | "beforeEnc"; aadEntity: "HrChangeRequest"; aadField: "payload" | "before" }>;
export interface HrRekeyReport { orgSlug: string; columns: Array<{ table: string; column: string; byVersion: Record<string, number>; rewritten: number; failed: number }> }
export async function rekeyHrData(opts: { apply: boolean; batchSize?: number /* default 200 */ }): Promise<HrRekeyReport>; // current tenant
```

  The algorithm, per column:
  1. Count rows by version prefix (`SUBSTRING_INDEX(col, ':', 1)`).
  2. With `apply`, page through the rows whose prefix is not the active version: `reencryptHrField(value, { orgId, entity, id, field })`, then a compare-and-swap `UPDATE \`<table>\` SET \`<col>\` = ? WHERE id = ? AND \`<col>\` = ?`. A concurrent writer wins; the row is picked up next run.
  3. A row that fails to decrypt is counted in `failed` with its id logged, never its value, and the run continues.

  Table and column names come only from `HR_CIPHER_COLUMNS` (asserted against a regex before use with `Prisma.raw`). Field columns move with `reencryptHrField`; wrapped data-key columns (phase 3) move with `rewrapHrDataKey` (their own sub-key, D4), so registry entries for those must say which they are. It refuses to run (dry run included) while `HR_DATA_KEY_ACTIVE` pins a version lower than the newest key in the ring: that is the mid-rolling-deploy state (D3), and re-keying then would at best do nothing and at worst try to move v2 rows down to v1 (`reencryptHrField` refuses that per row with 409 `HR_REKEY_DOWNGRADE`; the up-front check makes it one clear message instead of a failed count). The script defaults to a dry run and needs `--apply` to write. It prints one line per org and column (`<org> HrChangeRequest.payloadEnc v1=3 v2=10 rewritten=3 failed=0`). It exits 1 if any `failed > 0`. It refuses to run without a ring (`HR_KEYS_MISSING`).

- [ ] **Step 1: Write the failing tests** (prisma `$queryRaw`/`$executeRaw` mocked over an in-memory table):

```ts
it("dry run reports counts by version and writes nothing");
it("--apply moves every v1 value to v2, and the result decrypts with the same AAD (Review Focus 4)");
it("a second apply rewrites nothing");
it("a row changed between read and write is left alone (compare-and-swap) and counted on the next run");
it("a row that fails to decrypt is counted in failed, logged by id only, and the rest still move");
it("refuses an identifier not in HR_CIPHER_COLUMNS");
it("refuses to run while HR_DATA_KEY_ACTIVE pins a version below the newest key, and never writes a lower version");
it("the registry covers every encrypted column in schema.prisma"); // source-read: every `*Enc` field in a model named Hr* appears
```

- [ ] **Step 2: Run to verify it fails**

Run: `npm run test -w apps/api -- tests/unit/hr-rekey.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement.** The script header gives the rotation runbook (D3), word for word as the env templates.

- [ ] **Step 4: Run the tests to verify they pass**

Run: `npm run test -w apps/api -- tests/unit/hr-rekey.test.ts && npm run lint -w apps/api`
Expected: PASS; exit 0.

- [ ] **Step 5: Commit (only when the user says so)**

```bash
git add apps/api/src/services/hr-rekey.service.ts apps/api/scripts/hr-rekey.ts apps/api/package.json apps/api/tests/unit/hr-rekey.test.ts
git commit -m "feat(hr): hr:rekey moves HR ciphertext to the active key version"
```

---

### Task 9: The HR approvals inbox (web)

**UI. Implementer: Sonnet. Review: Sonnet.**

**Files:**
- Modify: `apps/web/src/services/hr-api.ts` (append)
- Create: `apps/web/src/lib/hr-approvals.ts`, `apps/web/src/components/people/HrApprovalsInbox.tsx`, `apps/web/src/components/people/HrApprovalCard.tsx`
- Modify: `apps/web/src/pages/People.tsx` (`PeopleApprovalsPage` renders `PageHeader` + `HrApprovalsInbox`; the "Coming soon" copy goes), `apps/web/src/pages/settings/HrmsSettingsCard.tsx` (the key warning)
- Create: `apps/web/tests/unit/hr-approvals.test.ts`

**Interfaces:**
- Consumes: `HrChangeRequestView`, `HrApprovalsList`, `HrApprovalScope`, `HrRevealedValues`, `HR_CHANGE_KIND_LABELS` (Task 3); the routes (Task 7); `HrmsSettingsView.encryptionKeysConfigured` (Task 2).
- Produces:

```ts
// services/hr-api.ts
export const hrApprovalsKey = (scope: HrApprovalScope) => ["hr", "approvals", scope] as const;
export const hrApprovalsApi = {
  list: async (scope: HrApprovalScope, cursor?: string): Promise<HrApprovalsList>,
  approve: async (id: string, payloadHash: string, note?: string): Promise<HrChangeRequestView>,
  reject: async (id: string, note: string): Promise<HrChangeRequestView>,
  cancel: async (id: string, reason?: string): Promise<HrChangeRequestView>,
  reveal: async (id: string): Promise<HrRevealedValues> // useMutation only; never a query
};
// lib/hr-approvals.ts (pure)
export const HR_CHANGE_STATUS_TEXT: Record<HrChangeStatus, string>; // PENDING "Waiting for approval", APPROVED "Approved", REJECTED "Rejected", CANCELLED "Cancelled", EXPIRED "Expired"
export const HR_CHANGE_STATUS_TONE: Record<HrChangeStatus, "warning" | "success" | "destructive" | "muted">;
export function expiryLabel(expiresAt: string, now: Date): string; // "Expires today" | "Expires in 1 day" | "Expires in N days" | "Expired"
export function approvalTabs(counts: HrApprovalsList["counts"], canApprove: boolean): Array<{ scope: HrApprovalScope; label: string; count: number | null }>;
// "Waiting for me" (only when canApprove), "All pending", "My requests", "Decided"
export const HR_APPROVAL_ERROR_REFRESH = new Set(["HR_REQUEST_DECIDED", "HR_REQUEST_EXPIRED", "HR_PAYLOAD_CHANGED"]);
```

- UI rules:
  - Tabs from `approvalTabs` (`canApprove` = the user holds `hr:approve`). The default is "Waiting for me" when available, else "All pending". `?id=<id>` scrolls to and outlines that card.
  - Each card shows: kind label and field label, subject (avatar and name), "Requested by <maker>", relative time, `expiryLabel`, the reason, and before and after masked side by side ("Current" / "New").
  - "Show values" appears only when `canReveal`. It calls `reveal` through `useMutation`, holds the result in component state, clears it on unmount and on a tab change, and shows "Viewing values is recorded in the audit log."
  - Approve appears only when `canDecide`. It sends the card's `payloadHash` and asks for an optional note. Reject appears when `canDecide` and opens a dialog with a required note of 3-500 characters. When the caller holds `hr:approve` but `!canDecide`, the buttons are hidden and `blockedReason` shows as muted text. Cancel appears when `canCancel` and is confirmed.
  - On an error whose `code` is in `HR_APPROVAL_ERROR_REFRESH`: show the server message and invalidate `["hr", "approvals"]`. On `HR_KEYS_MISSING`: show the server message. On `HR_REQUEST_BUSY` (409, lock contention): show the server message and leave the card as is, so the person can try again. On `HR_MAKER_INACTIVE` (409, the maker was deactivated) and `HR_APPLY_FAILED` (500): show the server message.
  - Wherever a reason or a note is typed (the maker's reason, the reject note, the approve note), the field shows the help text "Don't type the new value here; it is shown to everyone who can see requests." (Reasons and notes are stored and listed in clear; only values are sealed.)
  - Decided cards show the status badge, the checker, `decidedAt`, the decision note and "Approved by a super admin (no other HR admin)" when `viaFallback`.
  - Empty states: "Waiting for me": "Nothing is waiting for you."; "All pending": "No HR changes are waiting for approval."; "My requests": "You haven't asked for any HR changes."; "Decided": "No decided HR changes yet." The page subtitle: "Sensitive HR changes wait here until a second person approves them. Nobody approves their own request."
  - A banner when `settings.encryptionKeysConfigured === false` (read `HR_SETTINGS_KEY`, since `hr:view` holders can): "HR encryption keys are not set on this server, so values can't be shown or approved. Ask whoever runs TimeSphere to set HR_DATA_KEYS." `HrmsSettingsCard` shows the same sentence above the core switch.
  - Mobile first: cards stack, actions wrap, touch targets at least 44px, no horizontal scroll at 360px. Load more with `nextCursor`.

- [ ] **Step 1: Write the failing tests** `hr-approvals.test.ts`:

```ts
it("expiryLabel counts whole days and says Expired after expiresAt");
it("approvalTabs shows 'Waiting for me' only to a checker, with counts");
it("every status has text and a tone");
it("hrApprovalsApi.approve posts the payloadHash"); // mock api.post
it("the approvals page no longer says Coming soon and mounts HrApprovalsInbox"); // source-read People.tsx
it("revealed values never enter the React Query cache"); // source-read: reveal used only via useMutation; no queryKey containing "reveal"
it("the inbox and the settings card both show the HR_DATA_KEYS warning (Review Focus 5)"); // source-read for "HR_DATA_KEYS"
```

- [ ] **Step 2: Run to verify it fails**

Run: `npm run build -w packages/shared && npm run test -w apps/web -- tests/unit/hr-approvals.test.ts`
Expected: FAIL.

- [ ] **Step 3: Implement.** Follow `components/attendance/ApprovalsInbox.tsx` and `ApprovalCard.tsx` for the look and the mutation shape. Use `runInBackground` for fire-and-forget invalidations.

- [ ] **Step 4: Run the tests to verify they pass, then type-check and lint promises**

Run: `npm run test -w apps/web -- tests/unit/hr-approvals.test.ts tests/unit/people-nav.test.ts tests/unit/hrms-settings-rows.test.ts && npm run lint -w apps/web && npm run lint:promises`
Expected: PASS; exit 0.

- [ ] **Step 5: Commit (only when the user says so)**

```bash
git add apps/web/src/services/hr-api.ts apps/web/src/lib/hr-approvals.ts apps/web/src/components/people apps/web/src/pages/People.tsx apps/web/src/pages/settings/HrmsSettingsCard.tsx apps/web/tests/unit/hr-approvals.test.ts
git commit -m "feat(hr): HR approvals inbox replaces the placeholder"
```

---

### Task 10: Gates, migrations, live check and the final review

**Verification. Implementer: Sonnet. Then the final whole-branch review: Opus.**

- [ ] **Step 1: The suites, one after another.** Run `npm run build -w packages/shared && npm run test -w apps/api`, then `npm run test:integration -w apps/api`, then `npm run test -w apps/web`.
Expected: all pass. A 10-second SMTP timeout in the agent-identity test is a known flake: verify against a `git stash -u` baseline before blaming this branch.

- [ ] **Step 2: Lint gates.** Run `npm run lint -w apps/api && npm run lint -w apps/web && npm run lint:promises && npm run lint:ratchet`.
Expected: exit 0. Never raise the ratchet baseline.

- [ ] **Step 3: Migrate the dev tenants.** Run `npm run migrate:tenants -w apps/api` twice (the second run must be a no-op), then `npm run db:generate`.
Expected: every tenant reports `20261214120000_hrms_change_requests` applied.

- [ ] **Step 4: Dev key ring.** Add `HR_DATA_KEYS="v1:<openssl rand -hex 32>"` to `apps/api/.env` (gitignored; never commit it; never echo the value into a log or the report).

- [ ] **Step 5: Live check** (the `run-timesphere` skill; batch it in one browser session). **The dev box sends real mail through Gmail SMTP:** first confirm with the user that the test accounts' addresses are safe to mail, or point SMTP at a sink. Insert data with a scratch script in the scratchpad, never in the repo. The script uses `sealPayload`/`encryptHrField` with the dev ring to insert PENDING rows of kind `PROFILE_SENSITIVE`. It sends no notifications. Then check:
  1. HR_ADMIN: People > HR approvals shows the tabs and the cards with masked values. "Show values" reveals them, and `/app/audit` shows `hr.change_revealed` without values.
  2. Approve answers "This kind of HR change isn't available yet." (D1: no production handler). Reject with a note works and the card moves to Decided.
  3. A row whose maker is the signed-in HR_ADMIN shows no buttons and the blocked reason; Cancel works.
  4. HR (no `hr:approve`): there is no "Waiting for me" tab and no approve or reject.
  5. ADMIN: no People nav entry; `GET /api/hr/approvals` answers 403.
  6. Phone width (360px) and both themes: no horizontal scroll, and the targets are at least 44px.
  7. Restart the API without `HR_DATA_KEYS`: the inbox still lists; "Show values" answers the HR_DATA_KEYS message (503, not 500); both pages show the warning; switching People (HR) core on from off is refused.
  8. Restore the key. Then delete the scratch rows.

- [ ] **Step 6: Rotation smoke on the dev tenant.** With the scratch rows present, add `v2` to the ring, restart, and run `npm run hr:rekey -w apps/api` (dry run: rows on v1), then with `-- --apply` (all on v2), then dry run again (zero on v1). Then remove v1 and confirm reveal still works. Restore a v1-only ring only if no data is on v2: otherwise keep v2 and say so in the report.

- [ ] **Step 7: Graph and status.** The post-commit hook runs `python -m graphify update .`. Confirm `git status` shows only this phase's files (plus the pre-existing `package-lock.json`). Nothing is committed without the user's go-ahead. Report the commit list or the staged set.

- [ ] **Step 8: Final whole-branch review (Opus).** Scope:
  - the cipher and AAD (Task 1), and the fail-closed behaviour (D2);
  - the checker rules and held roles (Tasks 4 and 5);
  - the lock order and the conditional claim (D10);
  - no values in audit, mail or errors;
  - the route gates (Task 7) and the re-key compare-and-swap (Task 8);
  - the five Review Focus lines.

---

## Self-review notes

- **Spec coverage:**
  - C9 key ring, AAD, DEK wrap and blind index (Task 1); rotation (Tasks 1 and 8).
  - 3.2 table, states, rules and the 14-day expiry (Tasks 3-6); "an expired request cannot be approved" (Task 5).
  - S2: held roles, the fallback, no delegation, `payloadHash` (Tasks 4 and 5).
  - S3: encrypted payloads, masked audit, reveal with `hr:sensitive:view` (Tasks 4 and 5).
  - S4: inherited from 1a; every new action is `hr.*`. S7: `pendingKey` (Tasks 3 and 4).
  - C10: `hr.*` categories exempt by prefix (Task 6). 3.2 subject notice (Task 6, D8).
  - 3.11 approvals inbox (Task 9).
  - S1 is split. Its notice plumbing is here. The email-swap refusal and the 72-hour cooling need the work-email change path and profile fields, so phase 2 wires `hasPendingSensitiveHrRequest`.
- **Out of 1b by the revised build order:** every real handler (phases 2-7), My Profile, documents, checklists, probation reviews, offboarding, payroll, and the docs prose (phase 8).
- **Type consistency:**
  - `HrActor`, `HrChangeHandler`, `checkerVerdict`, `sealPayload`/`openPayload`, `eligibleCheckerIds` (Task 4) are used unchanged in Tasks 5-7.
  - `HrChangeRequestView` and `HrApprovalsList` (Task 3) are served by Task 5 and consumed by Task 9.
  - `encryptionKeysConfigured` (Task 2) is read by Task 9.
  - `auditTx` is added in Task 4 (create) and reused in Task 5 (decisions).
- **Proportion:** bodies are left to implementers. Fixed here: the cipher format, the env format, the refusal codes and messages, the notice copy and the UI copy, because tests, operators or users read them verbatim.
