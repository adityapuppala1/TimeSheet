/**
 * HRMS phase 7, Task 1: the payroll migration (spec 3.9, C1; plan 7 D3, D4, D9, D12).
 *
 * WHY THE SQL IS PINNED AGAINST THE PRISMA MODELS: `schema.prisma` types the client and this migration builds the
 * columns on every install. A column in one and not the other is a query that fails on some installs only.
 *
 * The migration is re-runnable: every DDL sits behind its own information_schema guard and runs through PREPARE, and
 * both seed INSERTs are INSERT ... SELECT ... WHERE NOT EXISTS, so a re-run meets its own output and does nothing.
 * All data here is invented.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { HR_CHECKLIST_MONTH_OWNER_ROLES, hrChecklistKinds, hrChecklistTemplateInputSchema } from "@timesheet/shared";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";

const NAME = "20261215180000_hrms_payroll";
const PRISMA_DIR = path.resolve(fileURLToPath(new URL("../../prisma", import.meta.url)));
const MIGRATIONS_DIR = path.join(PRISMA_DIR, "migrations");
/** The seeded template's fixed id (named in the migration header). */
const SEED_ID = "cce4d3c3-8d78-49da-a0fb-18dc43db8996";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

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

/** The body of `model <name> { ... }` in schema.prisma, `//` comments stripped. String search, not a regex. */
function prismaModel(name: string): string {
  const text = schema().replace(/\r\n/g, "\n");
  const opening = `\nmodel ${name} {`;
  const start = text.indexOf(opening);
  expect(start, `model ${name} is missing from schema.prisma`).toBeGreaterThanOrEqual(0);
  const end = text.indexOf("\n}", start + opening.length);
  return text
    .slice(start + opening.length, end)
    .split("\n")
    .map((line) => (line.includes("//") ? line.slice(0, line.indexOf("//")) : line))
    .join("\n");
}

function modelField(model: string, name: string): { type: string; optional: boolean; attrs: string } | undefined {
  for (const line of prismaModel(model).split("\n")) {
    const [field, type, ...rest] = line.trim().split(/\s+/);
    if (field === name && type) return { type: type.replace(/\?$/, ""), optional: type.endsWith("?"), attrs: rest.join(" ") };
  }
  return undefined;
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

const inserts = () =>
  raw()
    .split(/;\s*\n/)
    .map((s) => s.trim().replace(/\s+/g, " ").replace(/;$/, ""))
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
  const parts = flat
    .slice(fromAt + " FROM (".length, aliasAt)
    .trim()
    .split(" UNION ALL ")
    .map((p) => p.trim());
  const first = splitSqlValues(parts[0].replace(/^SELECT /, ""));
  const names = first.map((v) => v.slice(v.lastIndexOf(" AS ") + 4).replace(/`/g, ""));
  const rows = parts.map((part, i) => {
    const values = i === 0 ? first.map((v) => v.slice(0, v.lastIndexOf(" AS "))) : splitSqlValues(part.replace(/^SELECT /, ""));
    expect(values, part.slice(0, 120)).toHaveLength(names.length);
    return Object.fromEntries(names.map((n, j) => [n, literal(values[j])]));
  });
  return { columns, outer, rows, guard: flat.slice(aliasAt + ") AS `t` WHERE ".length) };
}

/** Plan 7 D12: title, owner, offset from the month's last day. All required. */
const SEEDED_TASKS: [string, string, number][] = [
  ["Confirm new joiners' bank and PAN details are verified", "HR", -7],
  ["Chase pending leave requests and attendance corrections", "HR", -3],
  ["Collect variable pay, reimbursements and deductions (outside TimeSphere)", "FINANCE", -3],
  ["Review new joiners and leavers for the month", "HR", 1],
  ["Send the month for lock approval", "HR", 1],
  ["Approve and lock the month", "HR", 2],
  ["Export inputs to the payroll provider", "FINANCE", 2],
  ["Hand off full and final inputs for leavers", "FINANCE", 2],
  ["Confirm the provider processed the month", "FINANCE", 7]
];

/** D4's nine lock request columns, in migration order, with their SQL and Prisma shapes. */
const LOCK_COLUMNS: [string, string, string, boolean, string][] = [
  ["lockRequestedById", "varchar(191) null", "String", true, "@db.VarChar(191)"],
  ["lockRequestedAt", "datetime(3) null", "DateTime", true, ""],
  ["lockReviewHash", "char(64) null", "String", true, "@db.Char(64)"],
  ["lockForce", "boolean not null default false", "Boolean", false, "@default(false)"],
  ["lockNote", "varchar(500) null", "String", true, "@db.VarChar(500)"],
  ["lockReviewStaleAt", "datetime(3) null", "DateTime", true, ""],
  ["lockSentBackAt", "datetime(3) null", "DateTime", true, ""],
  ["lockSentBackById", "varchar(191) null", "String", true, "@db.VarChar(191)"],
  ["lockSentBackReason", "varchar(500) null", "String", true, "@db.VarChar(500)"]
];

describe(`tenant migration ${NAME}`, () => {
  it("is @rerunnable, guards every DDL with information_schema, and adds no FK and no enum change", () => {
    expect(isRerunnable(MIGRATIONS_DIR, NAME)).toBe(true);
    const sql = code();
    const ddl = prepared();
    // 9 lock columns + preparedById + payrollMonth + its index + payrollExportProfile.
    expect(ddl).toHaveLength(13);
    expect(sql.match(/prepare stmt from @sql;\s*execute stmt;\s*deallocate prepare stmt;/g)).toHaveLength(ddl.length);
    for (const { guardVar, statement } of ddl) {
      const lower = statement.toLowerCase();
      if (lower.startsWith("create index")) {
        expect(guardVar).toBe("idx");
        continue;
      }
      expect(guardVar).toBe("col");
      const m = lower.match(/^alter table `(\w+)` add column `(\w+)` /);
      expect(m, statement).not.toBeNull();
      // The guard for this exact column precedes it.
      expect(sql).toMatch(new RegExp(`information_schema\\.columns\\s+where\\s+table_schema\\s*=\\s*database\\(\\)\\s+and\\s+table_name\\s*=\\s*'${m![1]}'\\s+and\\s+column_name\\s*=\\s*'${m![2]}'\\s*\\)`));
    }
    expect(sql).toMatch(/information_schema\.statistics\s+where\s+table_schema\s*=\s*database\(\)\s+and\s+table_name\s*=\s*'hrchecklistrun'\s+and\s+index_name\s*=\s*'hrchecklistrun_payrollmonth_idx'/);
    // No DDL outside a PREPAREd string, no destructive statement, no FK and no enum change.
    const outsideStrings = sql.replace(/'(?:[^']|'')*'/g, "''");
    expect(outsideStrings).not.toMatch(/\b(create table|alter table|create index|drop |rename )/);
    expect(sql).not.toMatch(/\bdrop\b|\bdelete\s+from\b|\btruncate\b|^\s*update\s/m);
    expect(sql).not.toMatch(/foreign key|references|constraint|\bmodify\b|\benum\(/);
    for (const model of ["PayrollMonthLock", "PayrollMonthSnapshot"]) expect(prismaModel(model)).not.toMatch(/@relation/);

    const h = header();
    expect(h).toMatch(/spec 3\.9/);
    expect(h).toMatch(/\bC1\b/);
    for (const d of ["D3", "D4", "D12"]) expect(h).toMatch(new RegExp(`\\b${d}\\b`));
    expect(h).toMatch(/no FK \(1b D6\)/i);
    expect(h).toMatch(/no enum change/i);
    expect(h).toMatch(/never logged, audited or mailed/);
  });

  it("adds the nine PayrollMonthLock columns, preparedById, payrollMonth with its index, and payrollExportProfile default GENERIC", () => {
    const statements = prepared().map((d) => d.statement.toLowerCase());
    const expected = [
      ...LOCK_COLUMNS.map(([name, sqlType]) => `alter table \`payrollmonthlock\` add column \`${name.toLowerCase()}\` ${sqlType}`),
      "alter table `payrollmonthsnapshot` add column `preparedbyid` varchar(191) null",
      "alter table `hrchecklistrun` add column `payrollmonth` varchar(7) null",
      "create index `hrchecklistrun_payrollmonth_idx` on `hrchecklistrun`(`payrollmonth`)",
      "alter table `hrmssettings` add column `payrollexportprofile` varchar(16) not null default ''generic''"
    ];
    expect(statements).toEqual(expected);
    // The models agree.
    for (const [name, , type, optional, attrs] of LOCK_COLUMNS) expect(modelField("PayrollMonthLock", name), name).toEqual({ type, optional, attrs });
    expect(modelField("PayrollMonthSnapshot", "preparedById")).toEqual({ type: "String", optional: true, attrs: "@db.VarChar(191)" });
    expect(modelField("HrChecklistRun", "payrollMonth")).toEqual({ type: "String", optional: true, attrs: "@db.VarChar(7)" });
    expect(prismaModel("HrChecklistRun")).toMatch(/@@index\(\[payrollMonth\]\)/);
    expect(modelField("HrmsSettings", "payrollExportProfile")).toEqual({ type: "String", optional: false, attrs: '@default("GENERIC") @db.VarChar(16)' });
  });

  it("seeds STANDARD_PAYROLL once, PAYROLL kind, version 1, with the nine D12 tasks, owners only HR, FINANCE or ADMIN", () => {
    expect(SEED_ID).toMatch(UUID);
    expect(hrChecklistKinds as readonly string[]).toContain("PAYROLL");
    const { guard, row } = templateSeed();
    expect(row).toEqual({
      id: SEED_ID,
      code: "STANDARD_PAYROLL",
      kind: "PAYROLL",
      name: "Monthly payroll inputs",
      description: expect.any(String),
      version: 1,
      createdById: null,
      updatedAt: "CURRENT_TIMESTAMP(3)"
    });
    expect(guard).toBe("`code` = 'STANDARD_PAYROLL' OR (`kind` = 'PAYROLL' AND `name` = 'Monthly payroll inputs')");

    const seed = taskSeed();
    expect(seed.columns).toEqual(["id", "templateId", "title", "description", "ownerRole", "ownerUserId", "offsetDays", "required", "requiresDocumentTypeId", "sortOrder"]);
    expect(seed.outer).toEqual(["`t`.`id`", `'${SEED_ID}'`, "`t`.`title`", "NULL", "`t`.`ownerRole`", "NULL", "`t`.`offsetDays`", "`t`.`required`", "NULL", "`t`.`sortOrder`"]);
    expect(seed.guard).toBe(
      `EXISTS (SELECT 1 FROM \`HrChecklistTemplate\` WHERE \`id\` = '${SEED_ID}') AND NOT EXISTS (SELECT 1 FROM \`HrChecklistTemplateTask\` WHERE \`templateId\` = '${SEED_ID}')`
    );
    expect(seed.rows.map((r) => [r.title, r.ownerRole, r.offsetDays])).toEqual(SEEDED_TASKS);
    expect(seed.rows.every((r) => r.required === true)).toBe(true);
    expect(seed.rows.map((r) => r.sortOrder)).toEqual(SEEDED_TASKS.map((_, i) => i + 1));
    const ids = seed.rows.map((r) => String(r.id));
    for (const id of ids) expect(id).toMatch(UUID);
    expect(new Set([...ids, SEED_ID]).size).toBe(ids.length + 1);
    // A month has no employee or manager (D12).
    expect([...HR_CHECKLIST_MONTH_OWNER_ROLES]).toEqual(["HR", "FINANCE", "ADMIN"]);
    for (const [, ownerRole] of SEEDED_TASKS) expect(HR_CHECKLIST_MONTH_OWNER_ROLES as readonly string[]).toContain(ownerRole);

    // A template the API would accept as typed.
    const parsed = hrChecklistTemplateInputSchema.parse({
      kind: row.kind,
      name: row.name,
      description: row.description,
      tasks: SEEDED_TASKS.map(([title, ownerRole, offsetDays]) => ({ title, description: null, ownerRole, ownerUserId: null, offsetDays, required: true, requiresDocumentTypeId: null }))
    });
    expect(parsed.tasks).toHaveLength(9);

    // Nothing else is written: two INSERTs, and no invented person anywhere.
    expect(inserts()).toHaveLength(2);
    expect(raw()).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}|Asha|Ravi|Meera|Kiran/i);
  });
});
