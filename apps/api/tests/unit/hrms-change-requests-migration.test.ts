/**
 * HRMS phase 1b, Task 3: the `HrChangeRequest` table (the maker-checker request, spec 3.2, S2, S3, S7).
 *
 * WHY THE SQL IS PINNED AGAINST BOTH THE PRISMA SCHEMA AND THE SHARED LISTS: the enums live in three
 * places that never meet at runtime. `schema.prisma` types the client, this migration builds the
 * column on every install, and `@timesheet/shared` is what the web and the service validate kinds and
 * statuses against. A kind present in one and not the others is a request the database refuses (or the
 * web can't label) on some installs only. The indexes are pinned too: a `@@index` in the model with no
 * matching `INDEX` in the SQL is drift that `prisma migrate diff` would report on every deploy.
 *
 * D6: no foreign keys. Subject, maker and checker are plain ids so the request (an audit-grade record)
 * outlives the accounts. S7: `pendingKey` is the nullable UNIQUE that allows one PENDING request per
 * (kind, subject, field); it is cleared on decision, and NULLs never collide.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { hrChangeKinds, hrChangeStatuses, HR_CHANGE_KIND_LABELS, HR_CHANGE_TTL_DAYS, hrApprovalScopes } from "@timesheet/shared";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";

const NAME = "20261214120000_hrms_change_requests";
const PRISMA_DIR = path.resolve(fileURLToPath(new URL("../../prisma", import.meta.url)));
const MIGRATIONS_DIR = path.join(PRISMA_DIR, "migrations");

/** Model fields and indexes a later migration adds with its own guarded DDL (and pins in its own
 *  test): `flag`, `matchIdx` and the matchIdx index by 20261214130000_hrms_employee_profile (plan 2 D10);
 *  `erasedAt` by 20261215160000_hrms_offboarding (plan 6 D11); `decisionNoteEnc` by 20270103100000_hrms_followup. */
const ADDED_LATER = new Set(["flag", "matchIdx", "erasedAt", "decisionNoteEnc"]);
/** The kinds this migration created; 20261215160000_hrms_offboarding appends EXIT_INITIATE and RETENTION_ERASE
 *  (hrms-offboarding-migration.test.ts pins that MODIFY). */
const KINDS_CREATED_HERE = 8;
const INDEXES_ADDED_LATER = new Set(["matchIdx"]);

/** Lower-cased, `--` comments stripped (they describe the very SQL being matched). Read lazily so a
 *  missing file fails these tests by name rather than the whole suite at collection. */
const code = () =>
  readFileSync(path.join(MIGRATIONS_DIR, NAME, "migration.sql"), "utf8")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .toLowerCase();

const schema = () => readFileSync(path.join(PRISMA_DIR, "schema.prisma"), "utf8");

/** The body of `<keyword> <name> { ... }` in schema.prisma, `//` comments stripped. */
function prismaBlock(keyword: "enum" | "model", name: string): string {
  const match = schema().match(new RegExp(`^${keyword} ${name} \\{([\\s\\S]*?)^\\}`, "m"));
  expect(match, `${keyword} ${name} is missing from schema.prisma`).not.toBeNull();
  return (match?.[1] ?? "").replace(/\/\/.*$/gm, "");
}

function prismaEnum(name: string): string[] {
  return prismaBlock("enum", name).split(/\s+/).filter(Boolean);
}

/** The values of the `ENUM(...)` declared for `column`, in order (quotes are doubled inside PREPARE). */
function sqlEnum(column: string): string[] {
  const match = code().match(new RegExp(`\`${column}\`\\s+enum\\(([^)]*)\\)`));
  expect(match, `no ENUM column ${column}`).not.toBeNull();
  return [...(match?.[1] ?? "").matchAll(/'+([a-z_]+)'+/g)].map((m) => m[1].toUpperCase());
}

/** The CREATE TABLE body: from the column list's opening paren to the table options. */
function createBody(): string {
  const match = code().match(/create table if not exists `hrchangerequest` \(([\s\S]*?)\n\s*\) default character set/);
  expect(match, "no CREATE TABLE IF NOT EXISTS `HrChangeRequest` (...) DEFAULT CHARACTER SET").not.toBeNull();
  return match?.[1] ?? "";
}

describe(`tenant migration ${NAME}`, () => {
  it("is marked @rerunnable", () => {
    expect(isRerunnable(MIGRATIONS_DIR, NAME)).toBe(true);
  });

  it("creates HrChangeRequest only behind an information_schema.TABLES guard, IF NOT EXISTS, with the house charset", () => {
    const sql = code();
    expect(sql).toMatch(/information_schema\.tables\s+where\s+table_schema\s*=\s*database\(\)\s+and\s+table_name\s*=\s*'hrchangerequest'/);
    expect(sql).toMatch(/set @sql := if\(@tbl = 0,\s*'create table if not exists `hrchangerequest`/);
    expect(sql).toMatch(/\) default character set utf8mb4 collate utf8mb4_unicode_ci'/);
    expect(sql).toMatch(/prepare stmt from @sql;\s*execute stmt;\s*deallocate prepare stmt;/);
    // One guarded statement and nothing outside it: no bare DDL that a re-run would meet twice.
    expect(sql.match(/create table/g)).toHaveLength(1);
    expect(sql).not.toMatch(/alter table|drop |insert |update /);
  });

  it("declares the kind and status enums with exactly the shared lists, in order", () => {
    expect(sqlEnum("kind")).toEqual(hrChangeKinds.slice(0, KINDS_CREATED_HERE));
    expect(sqlEnum("status")).toEqual([...hrChangeStatuses]);
    expect(createBody()).toMatch(/`status` enum\([^)]*\) not null default ''pending''/);
  });

  it("has a column for every field of the model, with matching nullability", () => {
    const body = createBody();
    const fields = prismaBlock("model", "HrChangeRequest")
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => /^[a-zA-Z]\w*\s/.test(line))
      .map((line) => {
        const [name, type] = line.split(/\s+/);
        return { name, optional: type.endsWith("?") };
      })
      .filter((field) => !ADDED_LATER.has(field.name));
    expect(fields.map((f) => f.name)).toContain("pendingKey");
    const columns = [...body.matchAll(/^\s*`(\w+)`\s+([^\n]*?),?$/gm)].map((m) => ({ name: m[1], rest: m[2] }));
    expect(columns.map((c) => c.name).sort()).toEqual(fields.map((f) => f.name.toLowerCase()).sort());
    for (const field of fields) {
      const column = columns.find((c) => c.name === field.name.toLowerCase());
      expect(column?.rest, field.name).toMatch(field.optional ? /\bnull\b/ : /\bnot null\b/);
      if (field.optional) expect(column?.rest, field.name).not.toMatch(/\bnot null\b/);
    }
    expect(body).toMatch(/`viafallback` boolean not null default false/);
    expect(body).toMatch(/`createdat` datetime\(3\) not null default current_timestamp\(3\)/);
    expect(body).toMatch(/`payloadhash` char\(64\) not null/);
    expect(body).toMatch(/`payloadenc` text not null/);
    expect(body).toMatch(/primary key \(`id`\)/);
  });

  it("has a UNIQUE key on pendingKey and an index for every @@index in the model", () => {
    const body = createBody();
    expect(body).toMatch(/unique index `hrchangerequest_pendingkey_key`\(`pendingkey`\)/);
    expect(prismaBlock("model", "HrChangeRequest")).toMatch(/pendingKey\s+String\?\s+@unique/);

    const indexes = [...prismaBlock("model", "HrChangeRequest").matchAll(/@@index\(\[([^\]]+)\]\)/g)]
      .map((m) => m[1].split(",").map((s) => s.trim()))
      .filter((cols) => !INDEXES_ADDED_LATER.has(cols.join(",")));
    // The queries Tasks 4-7 run: the expiry sweep and pending counts, the inbox by status in creation
    // order, everything about one person (the S1 work-email guard), and "my requests".
    expect(indexes).toEqual([
      ["status", "expiresAt"],
      ["status", "createdAt"],
      ["subjectUserId", "status"],
      ["makerId", "status"]
    ]);
    for (const cols of indexes) {
      const name = `hrchangerequest_${cols.join("_")}_idx`.toLowerCase();
      const list = cols.map((c) => `\`${c.toLowerCase()}\``).join(", ");
      expect(body, name).toContain(`index \`${name}\`(${list})`);
    }
    expect(body.match(/\bindex `/g)).toHaveLength(indexes.length + 1);
  });

  it("declares no foreign keys (D6)", () => {
    expect(code()).not.toMatch(/foreign key|references|constraint/);
    expect(prismaBlock("model", "HrChangeRequest")).not.toMatch(/@relation/);
  });

  it("the Prisma enums equal the shared lists", () => {
    expect(prismaEnum("HrChangeKind")).toEqual([...hrChangeKinds]);
    expect(prismaEnum("HrChangeStatus")).toEqual([...hrChangeStatuses]);
  });
});

describe("shared maker-checker constants", () => {
  it("labels every kind, and requests expire after 14 days (spec 3.2)", () => {
    expect(Object.keys(HR_CHANGE_KIND_LABELS).sort()).toEqual([...hrChangeKinds].sort());
    for (const kind of hrChangeKinds) expect(HR_CHANGE_KIND_LABELS[kind].length).toBeGreaterThan(0);
    expect(HR_CHANGE_TTL_DAYS).toBe(14);
    expect([...hrApprovalScopes]).toEqual(["waiting", "pending", "mine", "decided"]);
  });
});
