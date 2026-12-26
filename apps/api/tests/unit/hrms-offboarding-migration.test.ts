/**
 * HRMS phase 6, Task 1: the offboarding migration (spec 3.8, C11, section 7; plan 6 D2, D9, D10).
 *
 * WHY THE SQL IS PINNED AGAINST THE PRISMA MODELS AND THE SHARED LISTS: `schema.prisma` types the client, this
 * migration builds the tables and columns on every install, and `@timesheet/shared` is what the web and the API
 * validate with. A column or an enum value in one and not the others is a query that fails on some installs only.
 *
 * The migration is re-runnable: every DDL sits behind its own information_schema guard and runs through PREPARE, the
 * ENUM append runs only while COLUMN_TYPE lacks the new kinds, and both seed INSERTs are INSERT ... SELECT ... WHERE
 * NOT EXISTS, so a re-run meets its own output and does nothing. All data here is invented.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  hrChangeKinds,
  hrChecklistOwnerRoles,
  hrChecklistTemplateInputSchema,
  hrExitFnfStatuses,
  hrExitStatuses,
  hrExitTypes,
  hrRetentionCaseStatuses,
  hrRetentionHoldReasons,
  hrRetentionSubjectKinds
} from "@timesheet/shared";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";
import { emptyHrWorld, hrWorldClient } from "../helpers/hr-change-world.js";

const NAME = "20261215160000_hrms_offboarding";
const PRISMA_DIR = path.resolve(fileURLToPath(new URL("../../prisma", import.meta.url)));
const MIGRATIONS_DIR = path.join(PRISMA_DIR, "migrations");
const TABLES = ["HrExit", "HrRetentionCase"] as const;
/** The seeded template's fixed id (named in the migration header). */
const SEED_ID = "5b7e2c94-1d3a-4f6b-8e0c-7a9d2f4b6c31";

const file = () => readFileSync(path.join(MIGRATIONS_DIR, NAME, "migration.sql"), "utf8");
/** `--` comments stripped (they describe the very SQL being matched), case kept. */
const raw = () =>
  file()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
const code = () => raw().toLowerCase();
const header = () => file().split("\n").filter((line) => line.startsWith("--")).join("\n");

const schema = () => readFileSync(path.join(PRISMA_DIR, "schema.prisma"), "utf8");

/** The body of `<keyword> <name> { ... }` in schema.prisma, `//` comments stripped. String search, not a regex. */
function prismaBlock(keyword: "enum" | "model", name: string): string {
  const text = schema().replace(/\r\n/g, "\n");
  const opening = `\n${keyword} ${name} {`;
  const start = text.indexOf(opening);
  expect(start, `${keyword} ${name} is missing from schema.prisma`).toBeGreaterThanOrEqual(0);
  const end = text.indexOf("\n}", start + opening.length);
  return text
    .slice(start + opening.length, end)
    .split("\n")
    .map((line) => (line.includes("//") ? line.slice(0, line.indexOf("//")) : line))
    .join("\n");
}

const prismaEnum = (name: string) => prismaBlock("enum", name).split(/\s+/).filter(Boolean);

function modelFields(name: string): { name: string; type: string; optional: boolean; attrs: string }[] {
  return prismaBlock("model", name)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^[a-zA-Z]\w*\s/.test(line))
    .map((line) => {
      const [field, type, ...rest] = line.split(/\s+/);
      return { name: field, type: type.replace(/\?$/, ""), optional: type.endsWith("?"), attrs: rest.join(" ") };
    });
}

const ENUMS = ["HrExitType", "HrExitStatus", "HrExitFnfStatus", "HrRetentionSubjectKind", "HrRetentionCaseStatus", "HrRetentionHoldReason"] as const;

/** A MySQL ENUM(...) as it reads inside a PREPAREd string (quotes doubled), lower-cased as in `code()`. */
const sqlEnum = (values: readonly string[]) => "enum(" + values.map((v) => "''" + v.toLowerCase() + "''").join(", ") + ")";

/** The MySQL column type Prisma expects for a model field, lower-cased. Throws on an unmapped shape. */
function expectedSqlType(field: { name: string; type: string; attrs: string }): string {
  const native = field.attrs.match(/@db\.(\w+)(?:\((\d+)\))?/);
  if (native) {
    const [, kind, size] = native;
    if (kind === "VarChar" && size) return `varchar(${size})`;
    if (kind === "Date" && !size) return "date";
    if (kind === "Text" && !size) return "text";
    throw new Error(`${field.name}: unmapped native type @db.${kind}${size ?? ""}`);
  }
  if ((ENUMS as readonly string[]).includes(field.type)) return sqlEnum(prismaEnum(field.type));
  switch (field.type) {
    case "String":
      return "varchar(191)";
    case "Int":
      return "integer";
    case "Boolean":
      return "boolean";
    case "DateTime":
      return "datetime(3)";
    default:
      throw new Error(`${field.name}: unmapped Prisma type ${field.type}`);
  }
}

/** The SQL default Prisma's @default maps to (as it reads inside the PREPAREd string), or null. */
function expectedSqlDefault(field: { type: string; attrs: string }): string | null {
  const match = field.attrs.match(/@default\(([^)]*\)?)\)/);
  if (!match) return null;
  const value = match[1];
  if (value === "now()") return "current_timestamp(3)";
  if (value === "uuid()") return null;
  if ((ENUMS as readonly string[]).includes(field.type)) return `''${value.toLowerCase()}''`;
  return value.toLowerCase();
}

/** The CREATE TABLE body of `table`: from the column list's opening paren to the table options. */
function createBody(table: string): string {
  const match = code().match(new RegExp(`create table if not exists \`${table.toLowerCase()}\` \\(([\\s\\S]*?)\\n\\s*\\) default character set`));
  expect(match, `no CREATE TABLE IF NOT EXISTS \`${table}\` (...) DEFAULT CHARACTER SET`).not.toBeNull();
  return match?.[1] ?? "";
}

const columnsOf = (body: string) =>
  body
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("`"))
    .map((line) => {
      const close = line.indexOf("`", 1);
      const rest = line.slice(close + 1).trim();
      return { name: line.slice(1, close), rest: rest.endsWith(",") ? rest.slice(0, -1) : rest };
    });

/** The index (or unique key) Prisma names for `cols` on `table`, as the SQL line declares it. */
function indexLine(table: string, cols: string[], unique: boolean): string {
  const name = `${table}_${cols.join("_")}_${unique ? "key" : "idx"}`.toLowerCase();
  const quoted = cols.map((c) => "`" + c.toLowerCase() + "`").join(", ");
  return `${unique ? "unique index" : "index"} \`${name}\`(${quoted})`;
}

/** The PREPAREd statements, in file order: the text inside `SET @sql := IF(<guard>, '<statement>', 'SELECT 1')`. */
function prepared(): { guardVar: string; statement: string }[] {
  const out: { guardVar: string; statement: string }[] = [];
  for (const m of raw().matchAll(/SET @sql := IF\(@(\w+) = 0,\s*'([\s\S]*?)',\s*'SELECT 1'\s*\);/g)) out.push({ guardVar: m[1], statement: m[2].replace(/\s+/g, " ").trim() });
  return out;
}

/** Splits a SQL value list at top-level commas, respecting '...' literals ('' escapes) and parens. */
function splitSqlValues(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let inQuote = false;
  let current = "";
  for (let i = 0; i < list.length; i++) {
    const ch = list[i];
    if (inQuote) {
      current += ch;
      if (ch === "'" && list[i + 1] === "'") current += list[++i];
      else if (ch === "'") inQuote = false;
      continue;
    }
    if (ch === "'") inQuote = true;
    else if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === "," && depth === 0) {
      out.push(current.trim());
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

type SqlValue = string | boolean | number | null;
const literal = (value: string): SqlValue => {
  if (/^null$/i.test(value)) return null;
  if (/^true$/i.test(value)) return true;
  if (/^false$/i.test(value)) return false;
  if (/^-?\d+$/.test(value)) return Number(value);
  const quoted = value.match(/^'([\s\S]*)'$/);
  if (quoted) return quoted[1].replaceAll("''", "'");
  return value;
};

/** Every INSERT statement, whitespace collapsed. */
const inserts = () =>
  raw()
    .split(";")
    .map((s) => s.trim().replace(/\s+/g, " "))
    .filter((s) => /^insert\s+into\s/i.test(s));

function templateSeed(): { guard: string; row: Record<string, SqlValue> } {
  const HEAD = "INSERT INTO `HrChecklistTemplate` (";
  const GUARD = "FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrChecklistTemplate` WHERE ";
  const flat = inserts().find((s) => s.startsWith(HEAD));
  expect(flat, "no INSERT INTO `HrChecklistTemplate`").toBeDefined();
  const columnsEnd = flat!.indexOf(") SELECT ");
  const guardAt = flat!.indexOf(GUARD);
  expect(columnsEnd > 0 && guardAt > columnsEnd && flat!.endsWith(")"), flat!.slice(0, 160)).toBe(true);
  const columns = flat!.slice(HEAD.length, columnsEnd).split(",").map((c) => c.trim().replace(/`/g, ""));
  const values = splitSqlValues(flat!.slice(columnsEnd + ") SELECT ".length, guardAt).trim()).map(literal);
  expect(values).toHaveLength(columns.length);
  return { guard: flat!.slice(guardAt + GUARD.length, -1).trim(), row: Object.fromEntries(columns.map((c, i) => [c, values[i]])) };
}

function taskSeed(): { columns: string[]; outer: string[]; rows: Record<string, SqlValue>[]; guard: string } {
  const HEAD = "INSERT INTO `HrChecklistTemplateTask` (";
  const statements = inserts().filter((s) => s.startsWith(HEAD));
  expect(statements, "exactly one INSERT INTO `HrChecklistTemplateTask`").toHaveLength(1);
  const flat = statements[0];
  const columnsEnd = flat.indexOf(") SELECT ");
  const fromAt = flat.indexOf(" FROM (");
  const aliasAt = flat.lastIndexOf(") AS `t` WHERE ");
  expect(columnsEnd > 0 && fromAt > columnsEnd && aliasAt > fromAt, flat.slice(0, 160)).toBe(true);
  const columns = flat.slice(HEAD.length, columnsEnd).split(",").map((c) => c.trim().replace(/`/g, ""));
  const outer = splitSqlValues(flat.slice(columnsEnd + ") SELECT ".length, fromAt));
  const union = flat.slice(fromAt + " FROM (".length, aliasAt).trim();
  const parts = union.split(" UNION ALL ").map((p) => p.trim());
  const first = splitSqlValues(parts[0].replace(/^SELECT /, ""));
  const names = first.map((v) => v.slice(v.lastIndexOf(" AS ") + 4).replace(/`/g, ""));
  const rows = parts.map((part, i) => {
    const values = i === 0 ? first.map((v) => v.slice(0, v.lastIndexOf(" AS "))) : splitSqlValues(part.replace(/^SELECT /, ""));
    expect(values, part.slice(0, 120)).toHaveLength(names.length);
    return Object.fromEntries(names.map((n, j) => [n, literal(values[j])]));
  });
  return { columns, outer, rows, guard: flat.slice(aliasAt + ") AS `t` WHERE ".length) };
}

/** Plan 6 D9: title, owner, offset from the last working day, required. */
const SEEDED_TASKS: [string, string, number, boolean][] = [
  ["Confirm the last working day and notice", "HR", -30, true],
  ["Plan the knowledge handover", "MANAGER", -21, true],
  ["Exit interview", "HR", -7, false],
  ["Return laptop, ID card and other assets", "EMPLOYEE", -1, true],
  ["Collect assets and confirm their condition", "IT", 0, true],
  ["Remove system access: email, SaaS tools, VPN", "IT", 0, true],
  ["Review API keys and integrations they created", "ADMIN", 0, true],
  ["Hand off full and final settlement inputs", "FINANCE", 3, true],
  ["Issue the relieving and experience letters", "HR", 7, true]
];

/** The eight kinds of 20261214120000_hrms_change_requests, in their order. */
const EARLIER_KINDS = ["PROFILE_SENSITIVE", "PROBATION_EXTEND", "PROBATION_TERMINATE", "NOTICE_WAIVE", "LWD_CHANGE", "PAYROLL_REOPEN", "DOCUMENT_PURGE", "FNF_SIGNOFF"];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe(`tenant migration ${NAME}`, () => {
  it("is marked @rerunnable and every DDL sits behind an information_schema guard", () => {
    expect(isRerunnable(MIGRATIONS_DIR, NAME)).toBe(true);
    const sql = code();
    // Six guarded DDL statements, each through PREPARE: two tables, the ENUM append, three columns.
    const ddl = prepared();
    expect(ddl.map((d) => d.statement.split(" ").slice(0, 3).join(" ").toLowerCase())).toEqual([
      "create table if",
      "create table if",
      "alter table `hrchangerequest`",
      "alter table `hrchangerequest`",
      "alter table `hrprejoiner`",
      "alter table `hrmssettings`"
    ]);
    expect(sql.match(/prepare stmt from @sql;\s*execute stmt;\s*deallocate prepare stmt;/g)).toHaveLength(ddl.length);
    // Every guard variable is set from information_schema just before its statement.
    for (const table of TABLES) {
      expect(sql).toMatch(new RegExp(`information_schema\\.tables\\s+where\\s+table_schema\\s*=\\s*database\\(\\)\\s+and\\s+table_name\\s*=\\s*'${table.toLowerCase()}'\\s*\\)`));
    }
    for (const [table, column] of [
      ["hrchangerequest", "erasedat"],
      ["hrprejoiner", "erasedat"],
      ["hrmssettings", "hrrecordretentionyears"]
    ]) {
      expect(sql).toMatch(new RegExp(`information_schema\\.columns\\s+where\\s+table_schema\\s*=\\s*database\\(\\)\\s+and\\s+table_name\\s*=\\s*'${table}'\\s+and\\s+column_name\\s*=\\s*'${column}'\\s*\\)`));
    }
    // No DDL outside a PREPAREd string, and no destructive statement anywhere.
    const outsideStrings = sql.replace(/'(?:[^']|'')*'/g, "''");
    expect(outsideStrings).not.toMatch(/\b(create table|alter table|create index|drop |rename )/);
    expect(sql).not.toMatch(/\bdrop\b|\bdelete\s+from\b|\btruncate\b|^\s*update\s/m);

    // The header says what and why.
    const h = header();
    expect(h).toMatch(/spec 3\.8/);
    expect(h).toMatch(/\bC11\b/);
    expect(h).toMatch(/section 7/);
    for (const d of ["D2", "D9", "D10"]) expect(h).toMatch(new RegExp(`\\b${d}\\b`));
    expect(h).toMatch(/no FK \(1b D6\)/i);
    expect(h).toMatch(/reasonEnc and interviewEnc are ciphertext/);
  });

  it("creates HrExit and HrRetentionCase IF NOT EXISTS with the house charset, their unique openKey and no foreign keys", () => {
    const sql = code();
    expect(sql.match(/\) default character set utf8mb4 collate utf8mb4_unicode_ci'/g)).toHaveLength(2);
    expect(sql).not.toMatch(/foreign key|references|constraint/);
    for (const table of TABLES) {
      expect(prismaBlock("model", table)).not.toMatch(/@relation/);
      const body = createBody(table);
      expect(body).toMatch(/primary key \(`id`\)/);
      // One open exit per person (D2) / one open case per subject (D10): the S7 nullable unique.
      expect(body).toContain(indexLine(table, ["openKey"], true));
      expect(prismaBlock("model", table)).toMatch(/openKey\s+String\?\s+@unique/);
    }
    const exitBody = createBody("HrExit");
    // The deactivation worker's scan (status, lastWorkingDate) and every per-person read (userId, status).
    expect(exitBody).toContain(indexLine("HrExit", ["status", "lastWorkingDate"], false));
    expect(exitBody).toContain(indexLine("HrExit", ["userId", "status"], false));
    expect(exitBody.match(/\bindex `/g)).toHaveLength(3);
    const caseBody = createBody("HrRetentionCase");
    expect(caseBody).toContain(indexLine("HrRetentionCase", ["status", "nextDueOn"], false));
    expect(caseBody.match(/\bindex `/g)).toHaveLength(2);
  });

  it("appends EXIT_INITIATE and RETENTION_ERASE to HrChangeRequest.kind after the eight existing kinds, guarded by COLUMN_TYPE", () => {
    const sql = code();
    const all = [...EARLIER_KINDS, "EXIT_INITIATE", "RETENTION_ERASE"];
    expect(hrChangeKinds.slice(0, all.length)).toEqual(all);
    const append = prepared().find((d) => /MODIFY `kind`/.test(d.statement));
    expect(append, "no MODIFY of HrChangeRequest.kind").toBeDefined();
    expect(append!.statement.toLowerCase()).toBe(`alter table \`hrchangerequest\` modify \`kind\` ${sqlEnum(all)} not null`);
    // The guard: only while COLUMN_TYPE lacks either new value, so a re-run is a no-op.
    expect(sql).toMatch(
      /information_schema\.columns\s+where\s+table_schema\s*=\s*database\(\)\s+and\s+table_name\s*=\s*'hrchangerequest'\s+and\s+column_name\s*=\s*'kind'\s+and\s+column_type\s+like\s+'%''exit_initiate''%'\s+and\s+column_type\s+like\s+'%''retention_erase''%'/
    );
  });

  it("adds erasedAt to HrChangeRequest and HrPreJoiner, and hrRecordRetentionYears DEFAULT 8 to HrmsSettings, each guarded", () => {
    const statements = prepared().map((d) => d.statement.toLowerCase());
    expect(statements).toContain("alter table `hrchangerequest` add column `erasedat` datetime(3) null");
    expect(statements).toContain("alter table `hrprejoiner` add column `erasedat` datetime(3) null");
    expect(statements).toContain("alter table `hrmssettings` add column `hrrecordretentionyears` integer not null default 8");
    // The models agree.
    expect(modelFields("HrChangeRequest").find((f) => f.name === "erasedAt")).toMatchObject({ type: "DateTime", optional: true });
    expect(modelFields("HrPreJoiner").find((f) => f.name === "erasedAt")).toMatchObject({ type: "DateTime", optional: true });
    expect(modelFields("HrmsSettings").find((f) => f.name === "hrRecordRetentionYears")).toMatchObject({ type: "Int", optional: false, attrs: "@default(8)" });
  });

  it("seeds STANDARD_EXIT with the nine D9 tasks under a NOT EXISTS guard, and nothing else", () => {
    expect(SEED_ID).toMatch(UUID);
    const { guard, row } = templateSeed();
    expect(row).toEqual({
      id: SEED_ID,
      code: "STANDARD_EXIT",
      kind: "OFFBOARDING",
      name: "Standard exit",
      description: expect.any(String),
      version: 1,
      createdById: null,
      updatedAt: "CURRENT_TIMESTAMP(3)"
    });
    expect(guard).toBe("`code` = 'STANDARD_EXIT' OR (`kind` = 'OFFBOARDING' AND `name` = 'Standard exit')");

    const seed = taskSeed();
    expect(seed.columns).toEqual(["id", "templateId", "title", "description", "ownerRole", "ownerUserId", "offsetDays", "required", "requiresDocumentTypeId", "sortOrder"]);
    expect(seed.outer).toEqual(["`t`.`id`", `'${SEED_ID}'`, "`t`.`title`", "NULL", "`t`.`ownerRole`", "NULL", "`t`.`offsetDays`", "`t`.`required`", "NULL", "`t`.`sortOrder`"]);
    expect(seed.guard).toBe(
      `EXISTS (SELECT 1 FROM \`HrChecklistTemplate\` WHERE \`id\` = '${SEED_ID}') AND NOT EXISTS (SELECT 1 FROM \`HrChecklistTemplateTask\` WHERE \`templateId\` = '${SEED_ID}')`
    );
    expect(seed.rows.map((r) => [r.title, r.ownerRole, r.offsetDays, r.required])).toEqual(SEEDED_TASKS);
    expect(seed.rows.map((r) => r.sortOrder)).toEqual(SEEDED_TASKS.map((_, i) => i + 1));
    // Fixed, distinct UUIDs (a re-run never duplicates them; the guard keeps an HR edit).
    const ids = seed.rows.map((r) => String(r.id));
    for (const id of ids) expect(id).toMatch(UUID);
    expect(new Set([...ids, SEED_ID]).size).toBe(ids.length + 1);

    // A template the API would accept as typed.
    const parsed = hrChecklistTemplateInputSchema.parse({
      kind: row.kind,
      name: row.name,
      description: row.description,
      tasks: SEEDED_TASKS.map(([title, ownerRole, offsetDays, required]) => ({ title, description: null, ownerRole, ownerUserId: null, offsetDays, required, requiresDocumentTypeId: null }))
    });
    expect(parsed.tasks).toHaveLength(9);
    for (const [, ownerRole] of SEEDED_TASKS) expect(hrChecklistOwnerRoles as readonly string[]).toContain(ownerRole);

    // Nothing else is written: two INSERTs, no other table.
    expect(inserts()).toHaveLength(2);
    expect(raw()).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}|Asha|Ravi|Meera|Kiran/i);
  });

  it("every ENUM matches its Prisma enum and the shared list in order", () => {
    const pairs: [string, readonly string[]][] = [
      ["HrExitType", hrExitTypes],
      ["HrExitStatus", hrExitStatuses],
      ["HrExitFnfStatus", hrExitFnfStatuses],
      ["HrRetentionSubjectKind", hrRetentionSubjectKinds],
      ["HrRetentionCaseStatus", hrRetentionCaseStatuses],
      ["HrRetentionHoldReason", hrRetentionHoldReasons],
      ["HrChangeKind", hrChangeKinds]
    ];
    for (const [name, shared] of pairs) expect(prismaEnum(name), name).toEqual([...shared]);
    const column = (table: string, name: string) => columnsOf(createBody(table)).find((c) => c.name === name.toLowerCase())?.rest;
    expect(column("HrExit", "type")).toBe(`${sqlEnum(hrExitTypes)} not null`);
    expect(column("HrExit", "status")).toBe(`${sqlEnum(hrExitStatuses)} not null default ''submitted''`);
    expect(column("HrExit", "fnfStatus")).toBe(`${sqlEnum(hrExitFnfStatuses)} not null default ''pending''`);
    expect(column("HrRetentionCase", "subjectKind")).toBe(`${sqlEnum(hrRetentionSubjectKinds)} not null`);
    expect(column("HrRetentionCase", "status")).toBe(`${sqlEnum(hrRetentionCaseStatuses)} not null default ''open''`);
    expect(column("HrRetentionCase", "holdReason")).toBe(`${sqlEnum(hrRetentionHoldReasons)} null`);
  });

  it("Prisma models and migration list the same columns", () => {
    // Added by 20270101100000_hrms_exits_pay, whose own test pins them.
    const later = ["clearanceRules", "clearanceAskedOn", "fnfDays", "fnfDayKind", "fnfDueOn", "fnfPaidOn", "fnfPaidById", "fnfRemindedOn", "settlementVersion"];
    for (const table of TABLES) {
      const fields = modelFields(table).filter((f) => table !== "HrExit" || !later.includes(f.name));
      const columns = columnsOf(createBody(table));
      expect(columns.map((c) => c.name).sort(), table).toEqual(fields.map((f) => f.name.toLowerCase()).sort());
      for (const field of fields) {
        const label = `${table}.${field.name}`;
        const column = columns.find((c) => c.name === field.name.toLowerCase())!;
        expect(column.rest.startsWith(`${expectedSqlType(field)} `), `${label}: ${column.rest}`).toBe(true);
        expect(column.rest, label).toMatch(field.optional ? /\bnull\b/ : /\bnot null\b/);
        if (field.optional) expect(column.rest, label).not.toMatch(/\bnot null\b/);
        const def = expectedSqlDefault(field);
        if (def === null) expect(column.rest, label).not.toMatch(/\bdefault\b/);
        else expect(column.rest, label).toMatch(new RegExp(`\\bdefault ${def.replace(/[()]/g, "\\$&")}$`));
      }
    }
    const exitCol = (name: string) => columnsOf(createBody("HrExit")).find((c) => c.name === name.toLowerCase())?.rest;
    // The two ciphertext columns (D2, D6) are TEXT; the days are DATE.
    expect(exitCol("reasonEnc")).toBe("text null");
    expect(exitCol("interviewEnc")).toBe("text null");
    expect(exitCol("submittedOn")).toBe("date not null");
    expect(exitCol("lastWorkingDate")).toBe("date null");
    expect(exitCol("rehireEligible")).toBe("boolean null");
    const fields = modelFields("HrExit");
    expect(fields.filter((f) => /Enc$/.test(f.name)).map((f) => f.name)).toEqual(["reasonEnc", "interviewEnc"]);
  });

  it("the test world has both tables with their unique openKey, the HrExit omit list, and the new columns' defaults", async () => {
    const world = emptyHrWorld();
    world.hrmsSettings.push({ id: "global" });
    world.hrChangeRequest.push({ id: "req-1", kind: "PROFILE_SENSITIVE", status: "APPROVED" });
    const { client } = hrWorldClient(world);
    const base = { userId: "user-asha", type: "RESIGNATION", submittedOn: new Date("2026-12-15"), submittedById: "user-asha", proposedLastDay: new Date("2027-02-13") };
    const exit = await client.hrExit.create({ data: { ...base, openKey: "exit:user-asha", reasonEnc: "v1:cipher" } });
    expect(exit).toMatchObject({ status: "SUBMITTED", fnfStatus: "PENDING", lastWorkingDate: null, rehireEligible: null, erasedAt: null });
    expect(exit).not.toHaveProperty("reasonEnc");
    expect(exit).not.toHaveProperty("interviewEnc");
    expect(exit.updatedAt).toBeInstanceOf(Date);
    expect(await client.hrExit.findUnique({ where: { id: exit.id }, select: { reasonEnc: true } })).toEqual({ reasonEnc: "v1:cipher" });
    await expect(client.hrExit.create({ data: { ...base, openKey: "EXIT:USER-ASHA" } })).rejects.toMatchObject({ code: "P2002" });
    // NULL open keys never clash (closed exits).
    await expect(client.hrExit.create({ data: { ...base, status: "WITHDRAWN", openKey: null } })).resolves.toBeTruthy();
    await expect(client.hrExit.create({ data: { ...base, status: "WITHDRAWN", openKey: null } })).resolves.toBeTruthy();

    const caseBase = { subjectKind: "USER", subjectUserId: "user-asha", exitDay: new Date("2026-03-31"), nextDueOn: new Date("2029-03-31") };
    const opened = await client.hrRetentionCase.create({ data: { ...caseBase, openKey: "retention:user:user-asha" } });
    expect(opened).toMatchObject({ status: "OPEN", holdReason: null, preJoinerId: null, closedAt: null });
    await expect(client.hrRetentionCase.create({ data: { ...caseBase, openKey: "retention:user:user-asha" } })).rejects.toMatchObject({ code: "P2002" });

    expect((await client.hrPreJoiner.create({ data: { name: "Kiran Test", plannedJoinDate: new Date("2027-01-04"), createdById: "hr" } })).erasedAt).toBeNull();
    expect((await client.hrChangeRequest.create({ data: { id: "req-2", kind: "PROFILE_SENSITIVE" } })).erasedAt).toBeNull();
    expect((await client.hrmsSettings.upsert({ where: { id: "other" }, update: {}, create: { id: "other" } })).hrRecordRetentionYears).toBe(8);
  });
});
