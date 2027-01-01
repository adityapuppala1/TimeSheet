/** Buddy Chat's two variables on every surface a deployment is configured on, and its migrations against the schema and the
 *  shared plan table. The files under test hold placeholders and CI-only patterns, never a real key. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BUDDY_PLAN_COLUMNS, PLAN_TIER_LIMITS, planTiers } from "@timesheet/shared";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";
import { parseBuddyKeyRing } from "../../src/config/buddy-key-ring.js";
import { TENANT_CLIENT_OMIT } from "../../src/config/prisma.js";
import { knownWeakSecretProblem, productionSecretsToCheck } from "../../src/config/production-secrets.js";
import { BUDDY_SEARCH } from "../../src/utils/buddy-crypto.js";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(`../../../../${rel}`, import.meta.url)), "utf8").replace(/\r\n/g, "\n");

describe("BUDDY_DATA_KEYS on every deployment surface", () => {
  it.each(["docker-compose.yml", "docker-compose.external-db.yml"])("%s forwards both, optional", (file) => {
    const src = read(file);
    expect(src).toContain("BUDDY_DATA_KEYS: ${BUDDY_DATA_KEYS:-}");
    expect(src).toContain("BUDDY_DATA_KEY_ACTIVE: ${BUDDY_DATA_KEY_ACTIVE:-}");
  });
  it.each([".env.example", "apps/api/.env.production.example", "apps/api/.env.uat.example"])("%s explains it and holds no key", (file) => {
    expect(read(file)).toMatch(/^BUDDY_DATA_KEYS=""\n# BUDDY_DATA_KEY_ACTIVE=$/m);
  });
  it("Helm names it as a secret, never in the config map", () => {
    expect(read("deploy/helm/timesphere/secrets.example.yaml")).toMatch(/^\s+BUDDY_DATA_KEYS: "v1:CHANGE_ME/m);
    expect(read("deploy/helm/timesphere/templates/configmap.yaml")).not.toContain("BUDDY_DATA_KEYS");
  });
  it("a new install gets its own key, and an update does not require one", () => {
    expect(read("install.sh")).toMatch(/^BUDDY_DATA_KEYS=v1:\$\(rand_hex32\)$/m);
    expect(read("install.ps1")).toMatch(/^BUDDY_DATA_KEYS=v1:\$\(New-RandomHex32\)$/m);
    expect(read("install.sh").match(/^REQUIRED_KEYS=.*$/m)![0]).not.toContain("BUDDY");
    expect(read("install.ps1").match(/^\$RequiredKeys = .*$/m)![0]).not.toContain("BUDDY");
  });
  it("the setup guide and the deployment guide say how to make, keep and replace it", () => {
    for (const file of ["docs/NEW_ORGANIZATION_SETUP.md", "docs/DEPLOYMENT.md"]) expect(read(file), file).toContain("BUDDY_DATA_KEYS");
    expect(read("docs/DEPLOYMENT.md")).toContain("npm run buddy:rekey -w apps/api");
    expect(JSON.parse(read("apps/api/package.json")).scripts["buddy:rekey"]).toBe("tsx scripts/buddy-rekey.ts");
  });
  it("a production server refuses the keys this repository uses for tests", () => {
    const files = ["scripts/ci-docker.mjs", ".github/workflows/ci.yml", "apps/api/vitest.config.ts", "apps/api/vitest.integration.config.ts"];
    const rings = files.flatMap((file) => [...read(file).matchAll(/BUDDY_DATA_KEYS: "(v1:[0-9a-f]{64})"/g)].map((m) => m[1]));
    expect(rings).toHaveLength(5);
    for (const BUDDY_DATA_KEYS of rings) {
      const base = { JWT_ACCESS_SECRET: "a", JWT_REFRESH_SECRET: "b", PLATFORM_ADMIN_JWT_SECRET: "c", ENCRYPTION_KEY: "d" };
      const [name, value] = productionSecretsToCheck({ ...base, BUDDY_DATA_KEYS }).at(-1)!;
      expect(name).toBe("BUDDY_DATA_KEYS v1");
      expect(value).toBe(parseBuddyKeyRing(BUDDY_DATA_KEYS)!.keyFor(1)!.toString("hex"));
      expect(knownWeakSecretProblem(value)).toContain("committed to this repository");
    }
  });
});

/** A container that never hears of the directory writes chat files into its own disk, and loses them with the next update. */
describe("STORAGE_BUDDY_DIR on every deployment surface", () => {
  it.each(["docker-compose.yml", "docker-compose.external-db.yml"])("%s forwards it and mounts a volume exactly there", (file) => {
    const src = read(file);
    expect(src).toContain("STORAGE_BUDDY_DIR: ${STORAGE_BUDDY_DIR:-/app/buddy-private}");
    expect(src).toContain(":/app/buddy-private");
    // The scanner's own copies of what it is sent stay in memory.
    expect(src).toMatch(/tmpfs:\s*(?:#.*\n\s*)*(?:- |\[")\/tmp/);
  });
  it.each([".env.example", "apps/api/.env.production.example", "apps/api/.env.uat.example"])("%s explains it", (file) => {
    expect(read(file)).toContain("STORAGE_BUDDY_DIR");
  });
  it("Helm sets it and keeps it, and the image owns it", () => {
    expect(read("deploy/helm/timesphere/templates/configmap.yaml")).toContain("STORAGE_BUDDY_DIR:");
    expect(read("deploy/helm/timesphere/templates/api-deployment.yaml")).toContain("buddyDir");
    expect(read("apps/api/Dockerfile")).toContain("/app/buddy-private");
  });
  it("the deployment guide names it, and nginx never writes a chat's file to its own disk", () => {
    expect(read("docs/DEPLOYMENT.md")).toContain("| `STORAGE_BUDDY_DIR` |");
    const nginx = read("apps/web/nginx.conf.template");
    const block = nginx.slice(nginx.indexOf("location ~ ^/api/buddy/(?:chats/"));
    for (const line of ["proxy_request_buffering off;", "proxy_max_temp_file_size 0;", "client_max_body_size 9m;"]) expect(block.slice(0, block.indexOf("\n  }"))).toContain(line);
  });
  it("no copy of the folder ends up in the repository or in an image", () => {
    for (const file of [".gitignore", ".dockerignore"]) expect(read(file)).toContain("buddy-private");
  });
});

const code = (rel: string) => read(rel).split("\n").filter((line) => !line.startsWith("--")).join("\n");
const migrationsAt = (dir: string) => fileURLToPath(new URL(`../../prisma/${dir}`, import.meta.url));

describe("the migration of the plans", () => {
  const sql = code("apps/api/prisma/control/migrations/20270111100000_buddy_chat_entitlements/migration.sql");
  /** Each part that was added later has a migration of its own. */
  const LATER = [["buddyInvestigationsEnabled", "20270320110000_buddy_investigations_entitlement"], ["buddyPrivateEnabled", "20270325110000_buddy_private_entitlement"]] as const;
  const laterFiles = LATER.map(([, name]) => code(`apps/api/prisma/control/migrations/${name}/migration.sql`));
  const later = laterFiles.join(";");
  const updates = `${sql};${later}`.split(";").map((s) => s.trim()).filter((s) => s.startsWith("UPDATE"));

  it("adds the columns of the shared contract, off, each only when missing, and can run twice", () => {
    expect([...sql.matchAll(/ADD COLUMN `(\w+)`/g)].map((m) => m[1])).toEqual(BUDDY_PLAN_COLUMNS.filter((c) => !LATER.some(([column]) => column === c)));
    LATER.forEach(([column, name], i) => {
      expect([...laterFiles[i].matchAll(/ADD COLUMN `(\w+)`/g)].map((m) => m[1])).toEqual([column]);
      expect(isRerunnable(migrationsAt("control/migrations"), name), name).toBe(true);
    });
    for (const column of BUDDY_PLAN_COLUMNS) expect(`${sql}${later}`).toContain(`TABLE_NAME = 'PlanTierLimit' AND COLUMN_NAME = '${column}'`);
    expect(isRerunnable(migrationsAt("control/migrations"), "20270111100000_buddy_chat_entitlements")).toBe(true);
    expect(`${sql}${later}`).not.toMatch(/\b(DROP|INSERT|DELETE|MODIFY|TRUNCATE)\b/);
  });
  it.each(planTiers)("leaves %s as a new install has it", (tier) => {
    const values: Record<string, unknown> = {};
    for (const update of updates.filter((u) => u.includes(`'${tier}'`))) {
      const [, column, value] = /SET `(\w+)` = (\w+)/.exec(update)!;
      values[column] = value === "TRUE" ? true : Number(value);
      // Only a column still at its default.
      expect(update).toMatch(new RegExp(`AND \`${column}\` = (FALSE|0)$`));
    }
    const sold = PLAN_TIER_LIMITS[tier] as unknown as Record<string, unknown>;
    for (const column of BUDDY_PLAN_COLUMNS) expect(values[column] ?? (typeof sold[column] === "boolean" ? false : 0), column).toBe(sold[column]);
  });
});

describe("the migration of the tables", () => {
  const sql = code("apps/api/prisma/migrations/20270111100000_buddy_chat_foundation/migration.sql");
  const room = code("apps/api/prisma/migrations/20270112100000_buddy_chat_room/migration.sql");
  const groups = code("apps/api/prisma/migrations/20270113100000_buddy_chat_groups/migration.sql");
  const former = code("apps/api/prisma/migrations/20270114100000_buddy_chat_former_members/migration.sql");
  const dashboard = code("apps/api/prisma/migrations/20270115100000_buddy_chat_dashboard/migration.sql");
  const index = code("apps/api/prisma/migrations/20270117100000_buddy_chat_search_index/migration.sql");
  const reports = code("apps/api/prisma/migrations/20270118100000_buddy_chat_reports/migration.sql");
  const notices = code("apps/api/prisma/migrations/20270119100000_buddy_chat_notices/migration.sql");
  const files = code("apps/api/prisma/migrations/20270201100000_buddy_chat_files/migration.sql");
  const trust = code("apps/api/prisma/migrations/20270201110000_buddy_chat_file_trust/migration.sql");
  const investigations = code("apps/api/prisma/migrations/20270320100000_buddy_chat_investigations/migration.sql");
  const gaps = code("apps/api/prisma/migrations/20270310100000_buddy_chat_gaps/migration.sql");
  const secret = code("apps/api/prisma/migrations/20270325100000_buddy_chat_private/migration.sql");
  const rules = code("apps/api/prisma/migrations/20270415100000_buddy_chat_rules/migration.sql");
  const schema = read("apps/api/prisma/schema.prisma");
  const models = [...schema.matchAll(/^model (Buddy\w+) \{\n([\s\S]*?)\n\}/gm)];
  const scalar = /^ {2}(\w+) +(Int|BigInt|String|Boolean|DateTime|Json|Bytes)\b/gm;

  it("creates exactly the tables and columns of the schema, each only when missing", () => {
    const created = `${sql}${dashboard}${reports}${notices}${files}${investigations}${secret}${rules}`;
    expect([...created.matchAll(/CREATE TABLE IF NOT EXISTS `(\w+)`/g)].map((m) => m[1]).filter((name) => !name.startsWith("SignIn")).sort()).toEqual(models.map((m) => m[1]).sort());
    for (const [, name, body] of models) {
      const table = created.split(`CREATE TABLE IF NOT EXISTS \`${name}\` (`)[1].split("\n)")[0];
      const later = [...`${room}${groups}${former}${index}${trust}${gaps}${secret}`.matchAll(/ALTER TABLE `(\w+)` ADD COLUMN `(\w+)`/g)].filter((m) => m[1] === name).map((m) => m[2]);
      expect([...[...table.matchAll(/^ {2,4}`(\w+)` /gm)].map((m) => m[1]), ...later].sort(), name).toEqual([...body.matchAll(scalar)].map((m) => m[1]).sort());
    }
  });
  it("touches nothing else, and can run twice", () => {
    const statements = sql.split(";").map((s) => s.trim()).filter(Boolean);
    expect(statements.filter((s) => !s.startsWith("CREATE TABLE IF NOT EXISTS `Buddy"))).toEqual([]);
    expect(isRerunnable(migrationsAt("migrations"), "20270111100000_buddy_chat_foundation")).toBe(true);
  });
  it("makes room afterwards: wider positions, an index for old blocks, and where a former member's view ends", () => {
    expect([...room.matchAll(/'(ALTER TABLE [^']+)'/g)].map((m) => m[1])).toEqual([
      "ALTER TABLE `BuddySearchWord` MODIFY COLUMN `positions` VARBINARY(8192) NOT NULL",
      "ALTER TABLE `BuddySearchWord` ADD INDEX `BuddySearchWord_chatId_block_idx`(`chatId`, `block`)",
      "ALTER TABLE `BuddyChatMember` ADD COLUMN `toSeq` INTEGER NULL"
    ]);
    expect(isRerunnable(migrationsAt("migrations"), "20270112100000_buddy_chat_room")).toBe(true);
    expect(schema).toContain(`@db.VarBinary(${BUDDY_SEARCH.positionsMaxBytes})`);
  });
  it("then adds who can send, the name a former member knew, and the words of a request", () => {
    expect([...groups.matchAll(/'(ALTER TABLE .+)',$/gm)].map((m) => m[1])).toEqual([
      "ALTER TABLE `BuddyChat` ADD COLUMN `whoCanSend` VARCHAR(16) NOT NULL DEFAULT ''EVERYONE''",
      "ALTER TABLE `BuddyChatMember` ADD COLUMN `leftTitleEnc` BLOB NULL",
      "ALTER TABLE `BuddyContact` ADD COLUMN `noteEnc` TEXT NULL"
    ]);
    expect(isRerunnable(migrationsAt("migrations"), "20270113100000_buddy_chat_groups")).toBe(true);
  });
  it("then adds the change numbers that end a former member's view, and fills them in only where there is none", () => {
    expect([...former.matchAll(/'(ALTER TABLE .+)',$/gm)].map((m) => m[1])).toEqual([
      "ALTER TABLE `BuddyChatMember` ADD COLUMN `toChangeSeq` INTEGER NULL",
      "ALTER TABLE `BuddyMessage` ADD COLUMN `editChangeSeq` INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE `BuddyReaction` ADD COLUMN `changeSeq` INTEGER NOT NULL DEFAULT 0"
    ]);
    const updates = [...former.matchAll(/^UPDATE [^;]+;/gm)].map((m) => m[0]);
    expect(updates).toHaveLength(2);
    for (const update of updates) expect(update).toMatch(/hangeSeq` = 0;$/);
    expect(isRerunnable(migrationsAt("migrations"), "20270114100000_buddy_chat_former_members")).toBe(true);
  });
  it("then adds the dashboard's four tables, which have no column for a person, a chat or a group", () => {
    const tables = [...dashboard.matchAll(/CREATE TABLE IF NOT EXISTS `(\w+)` \(([\s\S]*?)\n\)/g)];
    expect(tables.map((m) => m[1])).toEqual(["BuddyDailyTotal", "BuddyHealthMinute", "BuddyDashboardState", "BuddyAlert"]);
    for (const [, name, columns] of tables) expect([...columns.matchAll(/^ {4}`(\w+)` /gm)].map((m) => m[1]).filter((c) => /user|person|chat|group|name|title|message/i.test(c)), name).toEqual([]);
    expect([...dashboard.matchAll(/'(ALTER TABLE .+)',$/gm)].map((m) => m[1])).toEqual([
      "ALTER TABLE `BuddyMessage` ADD INDEX `BuddyMessage_senderId_sentAt_idx`(`senderId`, `sentAt`)",
      "ALTER TABLE `GlobalNotificationSettings` ADD COLUMN `emailBuddyChatAlert` BOOLEAN NOT NULL DEFAULT true"
    ]);
    expect(dashboard).not.toMatch(/\b(DROP|INSERT|DELETE|MODIFY|TRUNCATE)\b/);
    expect(isRerunnable(migrationsAt("migrations"), "20270115100000_buddy_chat_dashboard")).toBe(true);
  });
  it("then adds only the index that a day is counted from", () => {
    const index = code("apps/api/prisma/migrations/20270116100000_buddy_chat_dashboard_writers/migration.sql");
    expect([...index.matchAll(/'(ALTER TABLE .+)',$/gm)].map((m) => m[1])).toEqual(["ALTER TABLE `BuddyMessage` ADD INDEX `BuddyMessage_kind_sentAt_senderId_idx`(`kind`, `sentAt`, `senderId`)"]);
    expect(index).not.toMatch(/\b(DROP|INSERT|UPDATE|DELETE|MODIFY|TRUNCATE|CREATE)\b/);
    expect(isRerunnable(migrationsAt("migrations"), "20270116100000_buddy_chat_dashboard_writers")).toBe(true);
  });
  it("then adds how far the search table of a chat is, and the tables of reports and notices", () => {
    expect([...index.matchAll(/'(ALTER TABLE .+)',$/gm)].map((m) => m[1])).toEqual([
      "ALTER TABLE `BuddyChat` ADD COLUMN `indexedChangeSeq` INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE `BuddyChat` ADD COLUMN `cleanedChangeSeq` INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE `BuddyChat` ADD COLUMN `indexingUntil` DATETIME(3) NULL"
    ]);
    const tables = (file: string) => [...file.matchAll(/CREATE TABLE IF NOT EXISTS `(\w+)`/g)].map((m) => m[1]);
    expect(tables(reports)).toEqual(["BuddyReport", "BuddyReportCopy", "BuddyReportEvent"]);
    expect(tables(notices)).toEqual(["BuddyMention", "BuddyPersonChoice"]);
    expect(tables(rules)).toEqual(["BuddyRulesAccepted"]);
    expect(isRerunnable(migrationsAt("migrations"), "20270415100000_buddy_chat_rules")).toBe(true);
    for (const file of [index, reports, notices]) expect(file).not.toMatch(/\b(DROP|INSERT|UPDATE [^C]|DELETE [^C]|MODIFY|TRUNCATE)\b/);
    for (const name of ["20270117100000_buddy_chat_search_index", "20270118100000_buddy_chat_reports", "20270119100000_buddy_chat_notices"]) expect(isRerunnable(migrationsAt("migrations"), name), name).toBe(true);
  });
  it("then adds the seven tables of files, and nothing to any other", () => {
    expect([...files.matchAll(/CREATE TABLE IF NOT EXISTS `(\w+)`/g)].map((m) => m[1])).toEqual(["BuddyFile", "BuddyBlob", "BuddyBlobPart", "BuddyPendingSend", "BuddyReportFile", "BuddyPin", "BuddyFileState"]);
    expect(files.split(";").map((s) => s.trim()).filter((s) => s !== "" && !s.startsWith("CREATE TABLE IF NOT EXISTS `Buddy"))).toEqual([]);
    expect(isRerunnable(migrationsAt("migrations"), "20270201100000_buddy_chat_files")).toBe(true);
    expect(isRerunnable(migrationsAt("migrations"), "20270201110000_buddy_chat_file_trust")).toBe(true);
  });
  it("then adds the seven tables of investigations, and when signing in was changed", () => {
    expect([...investigations.matchAll(/CREATE TABLE IF NOT EXISTS `(\w+)`/g)].map((m) => m[1]).sort()).toEqual(["BuddyInvestigation", "BuddyInvestigationApproval", "BuddyInvestigationApprover", "BuddyInvestigationChat", "BuddyInvestigationEvent", "BuddyInvestigationPerson", "BuddyInvestigationProposal", "SignInChange", "SignInRecord"]);
    expect(investigations).not.toMatch(/^(?:'?ALTER|UPDATE|DELETE|DROP) /m);
    expect([...investigations.matchAll(/^INSERT INTO [^;]+;/gm)].map((m) => m[0])).toEqual([expect.stringContaining("NOT EXISTS"), expect.stringContaining("NOT EXISTS")]);
    expect(investigations).not.toMatch(/\b(DROP|DELETE [^C]|MODIFY|TRUNCATE)\b/);
    expect(isRerunnable(migrationsAt("migrations"), "20270320100000_buddy_chat_investigations")).toBe(true);
    // The database itself refuses a second decision of the same person.
    expect(investigations).toContain("PRIMARY KEY (`investigationId`, `approverId`)");
  });
  it("then adds what a person hides from others, off for everybody, and the picture of a group and who adds people, as every group was before", () => {
    expect([...gaps.matchAll(/'(ALTER TABLE .+)',$/gm)].map((m) => m[1])).toEqual([
      "ALTER TABLE `BuddyPersonChoice` ADD COLUMN `hideReads` BOOLEAN NOT NULL DEFAULT false",
      "ALTER TABLE `BuddyPersonChoice` ADD COLUMN `hideStatus` BOOLEAN NOT NULL DEFAULT false",
      "ALTER TABLE `BuddyChat` ADD COLUMN `pictureId` VARCHAR(36) NULL",
      "ALTER TABLE `BuddyChat` ADD COLUMN `pictureAt` DATETIME(3) NULL",
      "ALTER TABLE `BuddyChat` ADD COLUMN `whoCanAdd` VARCHAR(16) NOT NULL DEFAULT ''ADMINS''",
      "ALTER TABLE `BuddyFile` ADD COLUMN `purpose` VARCHAR(16) NOT NULL DEFAULT ''MESSAGE''"
    ]);
    expect(gaps).not.toMatch(/\b(DROP|INSERT|UPDATE|DELETE|MODIFY|TRUNCATE|CREATE)\b/);
    expect(isRerunnable(migrationsAt("migrations"), "20270310100000_buddy_chat_gaps")).toBe(true);
  });
  it("then adds the seven tables of Private chat, with no way to a person's row or a stored file, and whether a reported text is proven", () => {
    const tables = [...secret.matchAll(/CREATE TABLE IF NOT EXISTS `(\w+)` \(([\s\S]*?)\n\)/g)];
    expect(tables.map((m) => m[1])).toEqual(["BuddyPrivatePerson", "BuddyPrivateDevice", "BuddyPrivateKey", "BuddyPrivateChat", "BuddyPrivateMessage", "BuddyPrivateItem", "BuddyPrivateEvent"]);
    expect([...secret.matchAll(/REFERENCES `(\w+)`/g)].map((m) => m[1])).toEqual(["BuddyPrivateDevice", "BuddyPrivateChat", "BuddyPrivateDevice"]);
    expect([...secret.matchAll(/'(ALTER TABLE .+)',$/gm)].map((m) => m[1])).toEqual(["ALTER TABLE `BuddyReport` ADD COLUMN `proof` VARCHAR(16) NULL"]);
    expect(secret).not.toMatch(/\b(DROP|INSERT|UPDATE [^C]|DELETE [^C]|MODIFY|TRUNCATE)\b/);
    expect(isRerunnable(migrationsAt("migrations"), "20270325100000_buddy_chat_private")).toBe(true);
    // Names of one-time keys differ in upper and lower case only.
    expect(secret).toContain("`keyId` VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL");
  });
  it("the tenant client never reads a sealed column unless it is named", () => {
    const sealed = models.flatMap(([, name, body]) => [...body.matchAll(/^ {2}(\w+Enc|wrappedKey)\b/gm)].map((m) => `${name[0].toLowerCase()}${name.slice(1)}.${m[1]}`));
    const omitted = Object.entries(TENANT_CLIENT_OMIT).filter(([model]) => model.startsWith("buddy")).flatMap(([model, columns]) => Object.keys(columns).map((column) => `${model}.${column}`));
    expect(sealed).toHaveLength(28);
    expect(omitted.sort()).toEqual(sealed.sort());
  });
  it("names what somebody wrote as encrypted", () => {
    const readable = models.flatMap(([, name, body]) => [...body.matchAll(/^ {2}(body|title|description|text|content|draft|word|term)\b/gm)].map((m) => `${name}.${m[1]}`));
    expect(readable).toEqual([]);
  });
});
