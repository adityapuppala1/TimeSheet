/**
 * HRMS phase 4a, Task 1: the checklist tables and the seeded "Standard joining" template (spec 3.3;
 * plan 4a D1, D3, D4, D9).
 *
 * WHY THE SQL IS PINNED AGAINST THE PRISMA MODELS AND THE SHARED LISTS: `schema.prisma` types the
 * client, this migration builds the tables on every install, and `@timesheet/shared` is what the web
 * and the API validate with. A column or an enum value in one and not the others is a query that fails
 * on some installs only.
 *
 * The migration is re-runnable: every DDL sits behind its own information_schema guard, and both seed
 * INSERTs are INSERT ... SELECT ... WHERE NOT EXISTS, so a re-run meets its own output and does nothing.
 * The seeded tasks go in only while the template has none, so a re-run never undoes an HR edit (which
 * re-inserts the task rows, D3).
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  HR_CHECKLIST_NAMED_OWNER_ROLES,
  hrChecklistKinds,
  hrChecklistOwnerRoles,
  hrChecklistRunStatuses,
  hrChecklistTaskStatuses,
  hrChecklistTemplateInputSchema
} from "@timesheet/shared";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";
import { TENANT_CLIENT_OMIT } from "../../src/config/prisma.js";
import { HR_CHECKLIST_OPEN_KEY_MAX, hrChecklistOpenKey } from "../../src/services/hr-checklists/checklist-keys.js";
import { emptyHrWorld, hrWorldClient } from "../helpers/hr-change-world.js";

const NAME = "20261215100000_hrms_checklists";
const PRISMA_DIR = path.resolve(fileURLToPath(new URL("../../prisma", import.meta.url)));
const MIGRATIONS_DIR = path.join(PRISMA_DIR, "migrations");
const TABLES = ["HrChecklistTemplate", "HrChecklistTemplateTask", "HrChecklistRun", "HrChecklistTask"] as const;
/** The seeded template's fixed id (named in the migration header). */
const SEED_ID = "8d3f6b2a-4c1e-4a7d-9b5f-2e6c8a0d4f17";

/** `--` comments stripped (they describe the very SQL being matched), case kept. Read lazily so a
 *  missing file fails these tests by name rather than the whole suite at collection. */
const file = () => readFileSync(path.join(MIGRATIONS_DIR, NAME, "migration.sql"), "utf8");
const raw = () =>
  file()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
const code = () => raw().toLowerCase();
const header = () => file().split("\n").filter((line) => line.startsWith("--")).join("\n");

const schema = () => readFileSync(path.join(PRISMA_DIR, "schema.prisma"), "utf8");

/** Later migrations that add an `HrChecklistRun` column with their own guarded DDL (and pin it in their own tests):
 *  `preJoinerId`, the run's second subject (plan 4b D10, hrms-pre-joiners-migration.test.ts), and `payrollMonth`, the
 *  third (plan 7 D12, hrms-payroll-migration.test.ts). The column check below reads the UNION of the migrations, so the
 *  model still has to match the SQL. */
const LATER = ["20261215120000_hrms_pre_joiners", "20261215180000_hrms_payroll"];
const laterCode = () =>
  LATER.map((name) => readFileSync(path.join(MIGRATIONS_DIR, name, "migration.sql"), "utf8"))
    .join("\n")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .toLowerCase();

/** The body of `<keyword> <name> { ... }` in schema.prisma (up to the first `}` at a line start),
 *  `//` comments stripped. String search, not a regex: no backtracking over the long schema. */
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

const ENUMS = ["HrChecklistKind", "HrChecklistOwnerRole", "HrChecklistRunStatus", "HrChecklistTaskStatus", "HrChecklistAssigneeSource"] as const;

/** A MySQL ENUM(...) as it reads inside the PREPAREd CREATE (quotes doubled), lower-cased as in `code()`. */
const sqlEnum = (values: readonly string[]) => "enum(" + values.map((v) => "''" + v.toLowerCase() + "''").join(", ") + ")";

/** The MySQL column type Prisma expects for a model field, lower-cased as in `code()`. Throws on a
 *  shape it does not know, so a new kind of field has to be mapped here rather than skipped. */
function expectedSqlType(field: { name: string; type: string; attrs: string }): string {
  const native = field.attrs.match(/@db\.(\w+)(?:\((\d+)\))?/);
  if (native) {
    const [, kind, size] = native;
    if (kind === "VarChar" && size) return `varchar(${size})`;
    if (kind === "SmallInt" && !size) return "smallint";
    if (kind === "Date" && !size) return "date";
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

/** The SQL default Prisma's @default maps to (as it reads inside the PREPAREd string), or null when
 *  the database has none. */
function expectedSqlDefault(field: { type: string; attrs: string }): string | null {
  const match = field.attrs.match(/@default\(([^)]*\)?)\)/);
  if (!match) return null;
  const value = match[1];
  if (value === "now()") return "current_timestamp(3)";
  if (value === "uuid()") return null; // client-side
  if ((ENUMS as readonly string[]).includes(field.type)) return `''${value.toLowerCase()}''`;
  return value.toLowerCase();
}

/** The CREATE TABLE body of `table`: from the column list's opening paren to the table options. */
function createBody(table: string): string {
  const match = code().match(new RegExp(`create table if not exists \`${table.toLowerCase()}\` \\(([\\s\\S]*?)\\n\\s*\\) default character set`));
  expect(match, `no CREATE TABLE IF NOT EXISTS \`${table}\` (...) DEFAULT CHARACTER SET`).not.toBeNull();
  return match?.[1] ?? "";
}

/** The column lines of a CREATE TABLE body ("`name` rest,"), parsed by position rather than a regex. */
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

/** The columns `table` has once every migration ran: its CREATE TABLE here plus the later guarded ADD COLUMNs. */
const allColumnsOf = (table: string) => [
  ...columnsOf(createBody(table)),
  ...[...laterCode().matchAll(new RegExp(`'alter table \`${table.toLowerCase()}\` add column \`(\\w+)\` ([^']*)'`, "g"))].map((m) => ({ name: m[1], rest: m[2] }))
];

/** The index (or unique key) Prisma names for `cols` on `table`, as the SQL line declares it. */
function indexLine(table: string, cols: string[], unique: boolean): string {
  const name = `${table}_${cols.join("_")}_${unique ? "key" : "idx"}`.toLowerCase();
  const quoted = cols.map((c) => "`" + c.toLowerCase() + "`").join(", ");
  return `${unique ? "unique index" : "index"} \`${name}\`(${quoted})`;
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

/** A parsed SQL literal: a string, a boolean, an integer, NULL, or an expression kept as text. */
type SqlValue = string | boolean | number | null;

const literal = (value: string): SqlValue => {
  if (/^null$/i.test(value)) return null;
  if (/^true$/i.test(value)) return true;
  if (/^false$/i.test(value)) return false;
  if (/^-?\d+$/.test(value)) return Number(value);
  const quoted = value.match(/^'([\s\S]*)'$/);
  if (quoted) return quoted[1].replaceAll("''", "'");
  return value; // an expression (UUID(), CURRENT_TIMESTAMP(3), a subselect)
};

/** Every INSERT statement, whitespace collapsed. */
const inserts = () =>
  raw()
    .split(";")
    .map((s) => s.trim().replace(/\s+/g, " "))
    .filter((s) => /^insert\s+into\s/i.test(s));

/** The template seed: its columns, values and NOT EXISTS condition. */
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

/** The task seed: one INSERT ... SELECT over a UNION ALL of literal rows, with its WHERE guard. */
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
  // The first SELECT names the derived table's columns with AS; the rest are positional.
  const first = splitSqlValues(parts[0].replace(/^SELECT /, ""));
  const names = first.map((v) => v.slice(v.lastIndexOf(" AS ") + 4).replace(/`/g, ""));
  const rows = parts.map((part, i) => {
    const values = i === 0 ? first.map((v) => v.slice(0, v.lastIndexOf(" AS "))) : splitSqlValues(part.replace(/^SELECT /, ""));
    expect(values, part.slice(0, 120)).toHaveLength(names.length);
    return Object.fromEntries(names.map((n, j) => [n, literal(values[j])]));
  });
  return { columns, outer, rows, guard: flat.slice(aliasAt + ") AS `t` WHERE ".length) };
}

/** `(SELECT `id` FROM `HrDocumentType` WHERE `code` = '<CODE>' AND ... LIMIT 1)` -> its code, else null. */
const DOC_SUBSELECT_HEAD = "(SELECT `id` FROM `HrDocumentType` WHERE `code` = '";
const DOC_SUBSELECT_TAIL = "' AND `category` NOT IN ('MEDICAL', 'POLICY_ACK') LIMIT 1)";
function docCode(value: unknown): string | null {
  if (value === null) return null;
  const s = String(value);
  expect(s.startsWith(DOC_SUBSELECT_HEAD) && s.endsWith(DOC_SUBSELECT_TAIL), s).toBe(true);
  return s.slice(DOC_SUBSELECT_HEAD.length, -DOC_SUBSELECT_TAIL.length);
}

/** The plan's table (plan 4a Task 1): title, owner, offset, required, document code. */
const SEEDED_TASKS: [string, string, number, boolean, string | null][] = [
  ["Send the welcome email and first-day plan", "HR", -3, true, null],
  ["Prepare the laptop and work accounts", "IT", -2, true, null],
  ["Set up building access and the ID card", "ADMIN", 0, true, null],
  ["Share your PAN card", "EMPLOYEE", 0, true, "PAN_CARD"],
  ["Fill in your bank and emergency contact details in My HR profile", "EMPLOYEE", 3, true, null],
  ["First-week check-in", "MANAGER", 5, true, null],
  ["Share your address proof", "EMPLOYEE", 7, true, "ADDRESS_PROOF"],
  ["Read and accept the company policies", "EMPLOYEE", 7, true, null],
  ["Add to payroll and statutory registrations (PF and ESI where they apply)", "FINANCE", 7, true, null],
  ["Share your degree certificate", "EMPLOYEE", 14, false, "DEGREE_CERTIFICATE"],
  ["30-day check-in", "MANAGER", 30, false, null]
];

describe(`tenant migration ${NAME}`, () => {
  it("is marked @rerunnable and every CREATE sits behind its information_schema guard", () => {
    expect(isRerunnable(MIGRATIONS_DIR, NAME)).toBe(true);
    const sql = code();
    for (const table of TABLES) {
      const lower = table.toLowerCase();
      expect(sql).toMatch(new RegExp(`information_schema\\.tables\\s+where\\s+table_schema\\s*=\\s*database\\(\\)\\s+and\\s+table_name\\s*=\\s*'${lower}'\\s*\\)`));
      expect(sql).toMatch(new RegExp(`set @sql := if\\(@tbl = 0,\\s*'create table if not exists \`${lower}\` \\(`));
    }
    // One guarded statement per table, each executed through PREPARE: no bare DDL a re-run would meet twice.
    expect(sql.match(/create table/g)).toHaveLength(4);
    expect(sql.match(/prepare stmt from @sql;\s*execute stmt;\s*deallocate prepare stmt;/g)).toHaveLength(4);
    expect(sql).not.toMatch(/alter table|create index|add column|drop |delete |update /);
    // The order of the plan: the four tables, then the template seed, then its tasks.
    expect(sql.lastIndexOf("create table")).toBeLessThan(sql.indexOf("insert into"));
    expect(sql.indexOf("insert into `hrchecklisttemplate` (")).toBeLessThan(sql.indexOf("insert into `hrchecklisttemplatetask` ("));
    // The header says what and why.
    const h = header();
    expect(h).toMatch(/spec 3\.3/);
    expect(h).toMatch(/D1/);
    expect(h).toMatch(/D3/);
    expect(h).toMatch(/D9/);
    expect(h).toMatch(/no FK \(1b D6\)/i);
    expect(h).toMatch(/only ONBOARDING is live; OFFBOARDING and PAYROLL are seeded by phases 6 and 7/);
    expect(h).toMatch(/task text and notes are free text: never logged or audited \(D14\)/i);
    expect(h).toContain(SEED_ID);
  });

  it("creates the four tables IF NOT EXISTS with the house charset and no foreign keys", () => {
    const sql = code();
    expect(sql.match(/\) default character set utf8mb4 collate utf8mb4_unicode_ci'/g)).toHaveLength(4);
    expect(sql).not.toMatch(/foreign key|references|constraint/);
    for (const table of TABLES) {
      expect(prismaBlock("model", table)).not.toMatch(/@relation/);
      expect(createBody(table)).toMatch(/primary key \(`id`\)/);
    }
    // Keys and indexes follow the models' @unique / @@unique / @@index exactly.
    const template = createBody("HrChecklistTemplate");
    expect(template).toContain(indexLine("HrChecklistTemplate", ["code"], true));
    expect(template).toContain(indexLine("HrChecklistTemplate", ["kind", "name"], true));
    expect(template).toContain(indexLine("HrChecklistTemplate", ["kind", "archivedAt"], false));
    expect(template.match(/\bindex `/g)).toHaveLength(3);
    expect(prismaBlock("model", "HrChecklistTemplate")).toMatch(/code\s+String\?\s+@unique/);
    expect(prismaBlock("model", "HrChecklistTemplate")).toMatch(/@@unique\(\[kind, name\]\)/);
    expect(prismaBlock("model", "HrChecklistTemplate")).toMatch(/@@index\(\[kind, archivedAt\]\)/);

    const templateTask = createBody("HrChecklistTemplateTask");
    expect(templateTask).toContain(indexLine("HrChecklistTemplateTask", ["templateId", "sortOrder"], false));
    expect(templateTask.match(/\bindex `/g)).toHaveLength(1);
    expect(prismaBlock("model", "HrChecklistTemplateTask")).toMatch(/@@index\(\[templateId, sortOrder\]\)/);

    // One OPEN run per (kind, subject): the nullable unique openKey (S7 pattern; NULLs never clash).
    const run = createBody("HrChecklistRun");
    expect(run).toContain(indexLine("HrChecklistRun", ["openKey"], true));
    expect(run).toContain(indexLine("HrChecklistRun", ["status", "kind"], false));
    expect(run).toContain(indexLine("HrChecklistRun", ["subjectUserId"], false));
    // The runs list: by status, newest first (the view's startedAt is createdAt).
    expect(run).toContain(indexLine("HrChecklistRun", ["status", "createdAt"], false));
    expect(run.match(/\bindex `/g)).toHaveLength(4);
    expect(prismaBlock("model", "HrChecklistRun")).toMatch(/@@index\(\[status, createdAt\]\)/);
    expect(prismaBlock("model", "HrChecklistRun")).toMatch(/openKey\s+String\?\s+@unique/);

    const runTask = createBody("HrChecklistTask");
    expect(runTask).toContain(indexLine("HrChecklistTask", ["runId", "sortOrder"], false));
    expect(runTask).toContain(indexLine("HrChecklistTask", ["assigneeId", "status"], false));
    expect(runTask).toContain(indexLine("HrChecklistTask", ["status", "dueDate"], false));
    expect(runTask.match(/\bindex `/g)).toHaveLength(3);
  });

  it("the kind, owner, status and source ENUMs match the shared lists in order", () => {
    expect(prismaEnum("HrChecklistKind")).toEqual([...hrChecklistKinds]);
    expect(prismaEnum("HrChecklistOwnerRole")).toEqual([...hrChecklistOwnerRoles]);
    expect(prismaEnum("HrChecklistRunStatus")).toEqual([...hrChecklistRunStatuses]);
    expect(prismaEnum("HrChecklistTaskStatus")).toEqual([...hrChecklistTaskStatuses]);
    expect(prismaEnum("HrChecklistAssigneeSource")).toEqual(["AUTO", "MANUAL"]);
    const column = (table: string, name: string) => columnsOf(createBody(table)).find((c) => c.name === name.toLowerCase())?.rest;
    expect(column("HrChecklistTemplate", "kind")).toBe(`${sqlEnum(hrChecklistKinds)} not null`);
    expect(column("HrChecklistRun", "kind")).toBe(`${sqlEnum(hrChecklistKinds)} not null`);
    expect(column("HrChecklistTemplateTask", "ownerRole")).toBe(`${sqlEnum(hrChecklistOwnerRoles)} not null`);
    expect(column("HrChecklistTask", "ownerRole")).toBe(`${sqlEnum(hrChecklistOwnerRoles)} not null`);
    expect(column("HrChecklistRun", "status")).toBe(`${sqlEnum(hrChecklistRunStatuses)} not null default ''open''`);
    expect(column("HrChecklistTask", "status")).toBe(`${sqlEnum(hrChecklistTaskStatuses)} not null default ''todo''`);
    expect(column("HrChecklistTask", "assigneeSource")).toBe(`${sqlEnum(["AUTO", "MANUAL"])} not null default ''auto''`);
  });

  it("seeds Standard joining once, under a fixed id, guarded on its code and name; its tasks only when the template has none", () => {
    const { guard, row } = templateSeed();
    expect(row).toEqual({
      id: SEED_ID,
      code: "STANDARD_JOINING",
      kind: "ONBOARDING",
      name: "Standard joining",
      description: expect.any(String),
      version: 1,
      createdById: null,
      updatedAt: "CURRENT_TIMESTAMP(3)"
    });
    expect(guard).toBe("`code` = 'STANDARD_JOINING' OR (`kind` = 'ONBOARDING' AND `name` = 'Standard joining')");
    // The fixed id is a real UUID (the API's routes 404 a non-UUID template id), named once for each statement.
    expect(SEED_ID).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(inserts().filter((s) => s.startsWith("INSERT INTO `HrChecklistTemplate` ("))).toHaveLength(1);

    const seed = taskSeed();
    expect(seed.columns).toEqual(["id", "templateId", "title", "description", "ownerRole", "ownerUserId", "offsetDays", "required", "requiresDocumentTypeId", "sortOrder"]);
    expect(seed.outer).toEqual(["UUID()", `'${SEED_ID}'`, "`t`.`title`", "NULL", "`t`.`ownerRole`", "NULL", "`t`.`offsetDays`", "`t`.`required`", "`t`.`requiresDocumentTypeId`", "`t`.`sortOrder`"]);
    // Only when the template exists and has no task at all: a re-run never duplicates them, and an HR edit
    // (delete and re-insert, D3) is never undone.
    expect(seed.guard).toBe(
      `EXISTS (SELECT 1 FROM \`HrChecklistTemplate\` WHERE \`id\` = '${SEED_ID}') AND NOT EXISTS (SELECT 1 FROM \`HrChecklistTemplateTask\` WHERE \`templateId\` = '${SEED_ID}')`
    );
    // The plan's eleven tasks, in order, in plain English.
    expect(seed.rows.map((r) => [r.title, r.ownerRole, r.offsetDays, r.required, docCode(r.requiresDocumentTypeId)])).toEqual(SEEDED_TASKS);
    expect(seed.rows.map((r) => r.sortOrder)).toEqual(SEEDED_TASKS.map((_, i) => i + 1));

    // The seed is a template the API would accept as typed (limits, owners, offsets), so editing it is no surprise.
    const parsed = hrChecklistTemplateInputSchema.parse({
      kind: row.kind,
      name: row.name,
      description: row.description,
      tasks: SEEDED_TASKS.map(([title, ownerRole, offsetDays, required, doc]) => ({
        title,
        description: null,
        ownerRole,
        ownerUserId: null,
        offsetDays,
        required,
        requiresDocumentTypeId: doc ? "3f2b8c1e-6d4a-4f7b-9c2e-1a5d7e9f0b3c" : null
      }))
    });
    expect(parsed.tasks).toHaveLength(11);
    // Every task's owner is a real role; named owners are left to the HR queue (no ownerUserId in a seed).
    for (const [, ownerRole] of SEEDED_TASKS) expect(hrChecklistOwnerRoles as readonly string[]).toContain(ownerRole);
    expect(SEEDED_TASKS.some(([, role]) => (HR_CHECKLIST_NAMED_OWNER_ROLES as readonly string[]).includes(role))).toBe(true);
  });

  it("requires document types by code through subselects, never MEDICAL or POLICY_ACK codes, and backticks any `sensitive` reference", () => {
    const codes = taskSeed()
      .rows.map((r) => docCode(r.requiresDocumentTypeId))
      .filter((c): c is string => c !== null);
    expect(codes).toEqual(["PAN_CARD", "ADDRESS_PROOF", "DEGREE_CERTIFICATE"]);
    // Never a health or policy type by code, and the subselect refuses one by category too (an HR edit could
    // have moved a seeded type), so the column is NULL rather than a MEDICAL type (D9, section 7 3a).
    const sql = raw();
    for (const banned of ["MEDICAL_FITNESS", "COMPANY_POLICY"]) expect(sql).not.toContain(banned);
    expect(sql.match(/`category` NOT IN \('MEDICAL', 'POLICY_ACK'\)/g)).toHaveLength(3);
    // No literal document type id: install ids differ.
    expect(sql).not.toMatch(/`requiresDocumentTypeId`\s*=|'[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}' AS `requiresDocumentTypeId`/);
    // Every occurrence of the reserved word, if any, is a backticked identifier.
    const bare = [...sql.matchAll(/(^|[^`\w])sensitive([^`\w]|$)/gi)];
    expect(bare).toEqual([]);
  });

  it("Prisma models and the migration list the same columns", () => {
    for (const table of TABLES) {
      // action came with 20261229100000_hrms_joining (hrms-joining-migration.test.ts).
      const fields = modelFields(table).filter((f) => f.name !== "action");
      const columns = allColumnsOf(table);
      expect(columns.map((c) => c.name).sort(), table).toEqual(fields.map((f) => f.name.toLowerCase()).sort());
      for (const field of fields) {
        const label = `${table}.${field.name}`;
        const column = columns.find((c) => c.name === field.name.toLowerCase())!;
        // The SQL type of EVERY column follows its Prisma attrs, so neither side can drift alone.
        expect(column.rest.startsWith(`${expectedSqlType(field)} `), `${label}: ${column.rest}`).toBe(true);
        expect(column.rest, label).toMatch(field.optional ? /\bnull\b/ : /\bnot null\b/);
        if (field.optional) expect(column.rest, label).not.toMatch(/\bnot null\b/);
        const def = expectedSqlDefault(field);
        if (def === null) expect(column.rest, label).not.toMatch(/\bdefault\b/);
        else expect(column.rest, label).toMatch(new RegExp(`\\bdefault ${def.replace(/[()]/g, "\\$&")}$`));
      }
    }
    // The free-text columns hold at most what the shared limits allow (D3, D14).
    const col = (table: string, name: string) => columnsOf(createBody(table)).find((c) => c.name === name.toLowerCase())?.rest;
    expect(col("HrChecklistTemplate", "name")).toBe("varchar(80) not null");
    expect(col("HrChecklistTemplate", "description")).toBe("varchar(300) null");
    expect(col("HrChecklistTemplateTask", "title")).toBe("varchar(120) not null");
    expect(col("HrChecklistTask", "note")).toBe("varchar(500) null");
    expect(col("HrChecklistRun", "cancelReason")).toBe("varchar(500) null");
    expect(col("HrChecklistRun", "anchorDate")).toBe("date not null");
    expect(col("HrChecklistTask", "lastRemindedOn")).toBe("date null");
    // A run task's offset is INTEGER: a manual due date is stored as a new offset (D8) and may sit further
    // from the anchor than a template offset (SMALLINT, -90..365) can.
    expect(col("HrChecklistTask", "offsetDays")).toBe("integer not null");
    expect(col("HrChecklistTemplateTask", "offsetDays")).toBe("smallint not null");
    // No cipher column: the free text is HR data but not "sensitive" in the field-cipher sense (D14).
    const omit = TENANT_CLIENT_OMIT as Record<string, Record<string, boolean>>;
    for (const table of TABLES) {
      expect(modelFields(table).filter((f) => /(Enc|Idx)$/.test(f.name)).map((f) => f.name), table).toEqual([]);
      expect(omit[table.charAt(0).toLowerCase() + table.slice(1)], table).toBeUndefined();
    }
  });

  it("the test world enforces the same unique keys (NULL open keys never clash) and Prisma's atomic increment", async () => {
    const { client } = hrWorldClient(emptyHrWorld());
    const template = { kind: "ONBOARDING", name: "Standard joining", updatedAt: new Date() };
    const created = await client.hrChecklistTemplate.create({ data: { ...template, code: "STANDARD_JOINING" } });
    expect(created).toMatchObject({ version: 1, archivedAt: null, createdById: null });
    // (kind, name) compares case-insensitively, as the collation does.
    await expect(client.hrChecklistTemplate.create({ data: { ...template, name: "STANDARD JOINING" } })).rejects.toMatchObject({ code: "P2002" });
    // HR-made templates have no code: their NULL codes never clash.
    await expect(client.hrChecklistTemplate.create({ data: { ...template, name: "Engineering joining" } })).resolves.toBeTruthy();
    await expect(client.hrChecklistTemplate.create({ data: { ...template, name: "Sales joining" } })).resolves.toBeTruthy();
    await expect(client.hrChecklistTemplate.create({ data: { ...template, name: "Other", code: "STANDARD_JOINING" } })).rejects.toMatchObject({ code: "P2002" });
    await expect(client.hrChecklistTemplate.create({ data: { ...template, kind: "OFFBOARDING" } })).resolves.toBeTruthy();
    const bumped = await client.hrChecklistTemplate.update({ where: { id: created.id }, data: { version: { increment: 1 }, updatedById: "user-hr" } });
    expect(bumped).toMatchObject({ version: 2, updatedById: "user-hr" });

    const run = { templateId: created.id, templateVersion: 1, templateName: "Standard joining", kind: "ONBOARDING", anchorDate: new Date("2026-12-01"), startedById: "user-hr" };
    const open = await client.hrChecklistRun.create({ data: { ...run, subjectUserId: "user-asha", openKey: "ONBOARDING:user:user-asha" } });
    expect(open).toMatchObject({ status: "OPEN", cancelReason: null, completedAt: null });
    await expect(client.hrChecklistRun.create({ data: { ...run, subjectUserId: "user-asha", openKey: "ONBOARDING:user:user-asha" } })).rejects.toMatchObject({ code: "P2002" });
    await client.hrChecklistRun.update({ where: { id: open.id }, data: { status: "CANCELLED", openKey: null } });
    await client.hrChecklistRun.create({ data: { ...run, subjectUserId: "user-asha", status: "CANCELLED" } });
    await expect(client.hrChecklistRun.create({ data: { ...run, subjectUserId: "user-asha", openKey: "ONBOARDING:user:user-asha" } })).resolves.toBeTruthy();

    const taskRow = await client.hrChecklistTask.create({
      data: { runId: open.id, title: "Prepare the laptop and work accounts", ownerRole: "IT", offsetDays: -2, dueDate: new Date("2026-11-29"), required: true, sortOrder: 1 }
    });
    expect(taskRow).toMatchObject({ status: "TODO", assigneeId: null, assigneeSource: "AUTO", lastRemindedOn: null, note: null });
  });

  it("the test world's updateMany is one statement: a duplicate openKey raises P2002 and changes no row", async () => {
    const world = emptyHrWorld();
    const { client } = hrWorldClient(world);
    const run = { templateId: SEED_ID, templateVersion: 1, templateName: "Standard joining", kind: "ONBOARDING", anchorDate: new Date("2026-12-01"), startedById: "user-hr" };
    const key = hrChecklistOpenKey("ONBOARDING", "user-asha");
    await client.hrChecklistRun.create({ data: { ...run, subjectUserId: "user-asha", openKey: key } });
    const done = await client.hrChecklistRun.create({ data: { ...run, subjectUserId: "user-asha", status: "DONE", completedAt: new Date() } });
    // Reopening the DONE run (a conditional updateMany, as Task 4's reopen may write it) while a newer run is OPEN.
    await expect(
      client.hrChecklistRun.updateMany({ where: { id: done.id, status: "DONE" }, data: { status: "OPEN", completedAt: null, openKey: key } })
    ).rejects.toMatchObject({ code: "P2002" });
    expect(world.hrChecklistRun.find((r) => r.id === done.id)).toMatchObject({ status: "DONE", openKey: null });
    expect(world.hrChecklistRun.find((r) => r.id === done.id)?.completedAt).toBeInstanceOf(Date);
    // A conditional updateMany that breaks nothing still writes, and a miss writes nothing.
    await expect(client.hrChecklistRun.updateMany({ where: { id: done.id, status: "OPEN" }, data: { cancelReason: "x" } })).resolves.toEqual({ count: 0 });
    await expect(client.hrChecklistRun.updateMany({ where: { id: done.id, status: "DONE" }, data: { templateVersion: { increment: 1 } } })).resolves.toEqual({ count: 1 });
    expect(world.hrChecklistRun.find((r) => r.id === done.id)?.templateVersion).toBe(2);
  });

  it("hrChecklistOpenKey is '<kind>:user:<id>' and falls back to sha256 when the key would overflow VARCHAR(191)", () => {
    expect(HR_CHECKLIST_OPEN_KEY_MAX).toBe(191);
    expect(hrChecklistOpenKey("ONBOARDING", "user-asha")).toBe("ONBOARDING:user:user-asha");
    // The longest kind plus the longest User id (VARCHAR(191)) overflows the plain form.
    const longId = "u".repeat(191);
    const hashed = hrChecklistOpenKey("OFFBOARDING", longId);
    const plain = "OFFBOARDING:user:" + longId;
    expect(hashed).toBe("sha256:" + createHash("sha256").update(plain, "utf8").digest("hex"));
    expect(hashed).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(hashed.length).toBeLessThanOrEqual(HR_CHECKLIST_OPEN_KEY_MAX);
    // Deterministic per (kind, subject); different kinds or subjects never share a key.
    expect(hrChecklistOpenKey("OFFBOARDING", longId)).toBe(hashed);
    expect(hrChecklistOpenKey("PAYROLL", longId)).not.toBe(hashed);
    expect(hrChecklistOpenKey("OFFBOARDING", `${"u".repeat(190)}v`)).not.toBe(hashed);
    // The boundary: exactly 191 characters stays plain; 192 is hashed.
    const fits = "x".repeat(191 - "ONBOARDING:user:".length);
    expect(hrChecklistOpenKey("ONBOARDING", fits)).toBe(`ONBOARDING:user:${fits}`);
    expect(hrChecklistOpenKey("ONBOARDING", `${fits}x`)).toMatch(/^sha256:/);
    // Every possible key fits the column, whatever the kind.
    for (const kind of hrChecklistKinds) expect(hrChecklistOpenKey(kind, longId).length, kind).toBeLessThanOrEqual(HR_CHECKLIST_OPEN_KEY_MAX);
  });

  it("seeds no OFFBOARDING or PAYROLL template (D1)", () => {
    const sql = raw();
    // The kinds appear only in the ENUM declarations: never in a seed row or a guard.
    for (const statement of inserts()) {
      expect(statement).not.toMatch(/OFFBOARDING|PAYROLL/);
    }
    expect(sql.match(/(?<!')'(OFFBOARDING|PAYROLL)'(?!')/g) ?? []).toEqual([]);
    expect(sql.match(/''OFFBOARDING''/g)).toHaveLength(2);
    expect(sql.match(/''PAYROLL''/g)).toHaveLength(2);
    expect(sql).not.toMatch(/Standard exit|Monthly payroll inputs/i);
    expect(inserts()).toHaveLength(2);
  });
});
