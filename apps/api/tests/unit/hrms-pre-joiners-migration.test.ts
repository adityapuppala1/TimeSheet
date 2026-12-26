/**
 * HRMS phase 4b, Task 1: the pre-joiner table, the checklist run's second subject and the two carry-over
 * indexes (spec 3.6, C6; plan 4b D1, D2, D10, D12).
 *
 * WHY THE SQL IS PINNED AGAINST THE PRISMA MODELS AND THE SHARED LISTS: `schema.prisma` types the
 * client, this migration builds the table on every install, and `@timesheet/shared` is what the web and
 * the API validate with. A column or an enum value in one and not the others is a query that fails on
 * some installs only.
 *
 * The migration is re-runnable: every DDL sits behind its own information_schema guard (TABLES, COLUMNS
 * or STATISTICS) and runs through PREPARE, so a re-run meets its own output and does nothing. It seeds
 * nothing. All data here is invented.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { hrPreJoinerStatuses, hrPreJoinerWithdrawReasons } from "@timesheet/shared";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";
import { emptyHrWorld, hrWorldClient } from "../helpers/hr-change-world.js";

const NAME = "20261215120000_hrms_pre_joiners";
const PRISMA_DIR = path.resolve(fileURLToPath(new URL("../../prisma", import.meta.url)));
const MIGRATIONS_DIR = path.join(PRISMA_DIR, "migrations");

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

const ENUMS = ["HrPreJoinerStatus", "HrPreJoinerWithdrawReason", "EmploymentType"] as const;

/** A MySQL ENUM(...) as it reads inside the PREPAREd CREATE (quotes doubled), lower-cased as in `code()`. */
const sqlEnum = (values: readonly string[]) => "enum(" + values.map((v) => "''" + v.toLowerCase() + "''").join(", ") + ")";

/** The MySQL column type Prisma expects for a model field, lower-cased as in `code()`. Throws on a
 *  shape it does not know, so a new kind of field has to be mapped here rather than skipped. */
function expectedSqlType(field: { name: string; type: string; attrs: string }): string {
  const native = field.attrs.match(/@db\.(\w+)(?:\((\d+)\))?/);
  if (native) {
    const [, kind, size] = native;
    if (kind === "VarChar" && size) return `varchar(${size})`;
    if (kind === "Date" && !size) return "date";
    throw new Error(`${field.name}: unmapped native type @db.${kind}${size ?? ""}`);
  }
  if ((ENUMS as readonly string[]).includes(field.type)) return sqlEnum(prismaEnum(field.type));
  switch (field.type) {
    case "String":
      return "varchar(191)";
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

/** The index (or unique key) Prisma names for `cols` on `table`, as the SQL line declares it. */
function indexLine(table: string, cols: string[], unique: boolean): string {
  const name = `${table}_${cols.join("_")}_${unique ? "key" : "idx"}`.toLowerCase();
  const quoted = cols.map((c) => "`" + c.toLowerCase() + "`").join(", ");
  return `${unique ? "unique index" : "index"} \`${name}\`(${quoted})`;
}

/** The guarded column add: `information_schema.COLUMNS` count into @col, then the ALTER through PREPARE. */
const columnGuard = (table: string, column: string) =>
  new RegExp(
    `set @col := \\(\\s*select count\\(\\*\\) from information_schema\\.columns\\s+where\\s+table_schema\\s*=\\s*database\\(\\)\\s+and\\s+table_name\\s*=\\s*'${table}'\\s+and\\s+column_name\\s*=\\s*'${column}'\\s*\\);\\s*set @sql := if\\(@col = 0,\\s*'alter table \`${table}\` add column \`${column}\` ([^']+)',\\s*'select 1'\\s*\\);\\s*prepare stmt from @sql;\\s*execute stmt;\\s*deallocate prepare stmt;`
  );

/** The guarded index: `information_schema.STATISTICS` count into @idx, then the CREATE INDEX through PREPARE. */
const indexGuard = (table: string, index: string, column: string) =>
  new RegExp(
    `set @idx := \\(\\s*select count\\(\\*\\) from information_schema\\.statistics\\s+where\\s+table_schema\\s*=\\s*database\\(\\)\\s+and\\s+table_name\\s*=\\s*'${table}'\\s+and\\s+index_name\\s*=\\s*'${index}'\\s*\\);\\s*set @sql := if\\(@idx = 0,\\s*'create index \`${index}\` on \`${table}\`\\(\`${column}\`\\)',\\s*'select 1'\\s*\\);\\s*prepare stmt from @sql;\\s*execute stmt;\\s*deallocate prepare stmt;`
  );

describe(`tenant migration ${NAME}`, () => {
  it("is marked @rerunnable and every CREATE, ADD COLUMN and ADD INDEX sits behind its information_schema guard", () => {
    expect(isRerunnable(MIGRATIONS_DIR, NAME)).toBe(true);
    const sql = code();
    // 1. The table, behind information_schema.TABLES.
    expect(sql).toMatch(/information_schema\.tables\s+where\s+table_schema\s*=\s*database\(\)\s+and\s+table_name\s*=\s*'hrprejoiner'\s*\)/);
    expect(sql).toMatch(/set @sql := if\(@tbl = 0,\s*'create table if not exists `hrprejoiner` \(/);
    // 2. The run's second subject, behind information_schema.COLUMNS (never ADD COLUMN IF NOT EXISTS, which MySQL rejects).
    expect(sql).toMatch(columnGuard("hrchecklistrun", "prejoinerid"));
    // 3. The two indexes, each behind information_schema.STATISTICS.
    expect(sql).toMatch(indexGuard("hrchecklistrun", "hrchecklistrun_prejoinerid_idx", "prejoinerid"));
    expect(sql).toMatch(indexGuard("hrdocument", "hrdocument_prejoinerid_idx", "prejoinerid"));

    // Exactly these four DDL statements, each executed through PREPARE: no bare DDL a re-run would meet twice.
    expect(sql.match(/create table/g)).toHaveLength(1);
    expect(sql.match(/add column/g)).toHaveLength(1);
    expect(sql.match(/create index/g)).toHaveLength(2);
    expect(sql.match(/prepare stmt from @sql;\s*execute stmt;\s*deallocate prepare stmt;/g)).toHaveLength(4);
    expect(sql).not.toMatch(/add column if not exists|if not exists `prejoinerid`|drop |delete |update |rename /);
    // The plan's order: the table, the column, then its index, then the document index.
    expect(sql.indexOf("create table")).toBeLessThan(sql.indexOf("add column `prejoinerid`"));
    expect(sql.indexOf("add column `prejoinerid`")).toBeLessThan(sql.indexOf("create index `hrchecklistrun_prejoinerid_idx`"));
    expect(sql.indexOf("create index `hrchecklistrun_prejoinerid_idx`")).toBeLessThan(sql.indexOf("create index `hrdocument_prejoinerid_idx`"));

    // The header says what and why.
    const h = header();
    expect(h).toMatch(/spec 3\.6/);
    expect(h).toMatch(/C6/);
    for (const d of ["D1", "D2", "D10", "D12"]) expect(h).toMatch(new RegExp(`\\b${d}\\b`));
    expect(h).toMatch(/no FK \(1b D6\)/i);
    expect(h).toMatch(/no seed/i);
    expect(h).toMatch(/personalEmail and phone are personal data of a non-user: never logged or audited \(D2\)/);
  });

  it("creates HrPreJoiner IF NOT EXISTS with the house charset, the unique userId and no foreign keys", () => {
    const sql = code();
    expect(sql.match(/\) default character set utf8mb4 collate utf8mb4_unicode_ci'/g)).toHaveLength(1);
    expect(sql).not.toMatch(/foreign key|references|constraint/);
    expect(prismaBlock("model", "HrPreJoiner")).not.toMatch(/@relation/);

    const body = createBody("HrPreJoiner");
    expect(body).toMatch(/primary key \(`id`\)/);
    // One account per pre-joiner (D9): a nullable unique key, so NULLs (not yet joined) never clash.
    expect(body).toContain(indexLine("HrPreJoiner", ["userId"], true));
    // The Upcoming list by planned date (D18), and the duplicate check by personal email (D1).
    expect(body).toContain(indexLine("HrPreJoiner", ["status", "plannedJoinDate"], false));
    expect(body).toContain(indexLine("HrPreJoiner", ["personalEmail"], false));
    expect(body.match(/\bindex `/g)).toHaveLength(3);
    const model = prismaBlock("model", "HrPreJoiner");
    expect(model).toMatch(/userId\s+String\?\s+@unique @db\.VarChar\(191\)/);
    expect(model).toMatch(/@@index\(\[status, plannedJoinDate\]\)/);
    expect(model).toMatch(/@@index\(\[personalEmail\]\)/);
    // The personal email is a plain lookup, never a unique key (D1: a duplicate is harmless; HR withdraws one).
    expect(model).not.toMatch(/personalEmail[^\n]*@unique/);
    expect(model).not.toMatch(/@@unique/);
  });

  it("the status, withdraw-reason and employment-type ENUMs match the shared lists and User's enum in order", () => {
    expect(prismaEnum("HrPreJoinerStatus")).toEqual([...hrPreJoinerStatuses]);
    expect(prismaEnum("HrPreJoinerWithdrawReason")).toEqual([...hrPreJoinerWithdrawReasons]);
    expect([...hrPreJoinerStatuses]).toEqual(["OFFERED", "ACCEPTED", "JOINED", "WITHDRAWN"]);
    expect([...hrPreJoinerWithdrawReasons]).toEqual(["DECLINED_OFFER", "OFFER_WITHDRAWN", "NO_SHOW", "OTHER"]);
    // The copied value lands in User.employmentType on conversion: the same enum, the same order.
    expect(prismaEnum("EmploymentType")).toEqual(["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN"]);
    expect(modelFields("HrPreJoiner").find((f) => f.name === "employmentType")).toMatchObject({ type: "EmploymentType", optional: true });
    expect(modelFields("User").find((f) => f.name === "employmentType")).toMatchObject({ type: "EmploymentType", optional: true });

    const column = (name: string) => columnsOf(createBody("HrPreJoiner")).find((c) => c.name === name.toLowerCase())?.rest;
    expect(column("status")).toBe(`${sqlEnum(hrPreJoinerStatuses)} not null default ''offered''`);
    expect(column("withdrawReason")).toBe(`${sqlEnum(hrPreJoinerWithdrawReasons)} null`);
    expect(column("employmentType")).toBe(`${sqlEnum(["FULL_TIME", "PART_TIME", "CONTRACT", "INTERN"])} null`);
  });

  it("adds HrChecklistRun.preJoinerId and indexes it, and indexes HrDocument.preJoinerId (the 3a carry-over)", () => {
    const sql = code();
    // The column matches the model: a nullable VARCHAR(191) plain id (no FK, 1b D6).
    expect(sql.match(columnGuard("hrchecklistrun", "prejoinerid"))?.[1]).toBe("varchar(191) null");
    const run = modelFields("HrChecklistRun").find((f) => f.name === "preJoinerId");
    expect(run).toMatchObject({ type: "String", optional: true });
    expect(run?.attrs).toBe("@db.VarChar(191)");
    expect(prismaBlock("model", "HrChecklistRun")).toMatch(/@@index\(\[preJoinerId\]\)/);
    // The model's doc comment names the one-subject rule.
    expect(schema()).toMatch(/exactly one of subjectUserId and preJoinerId \(plan 4b D10\)/);
    // The 3a carry-over: HrDocument.preJoinerId (nullable since 3a) gets its index here.
    expect(prismaBlock("model", "HrDocument")).toMatch(/@@index\(\[preJoinerId\]\)/);
    expect(modelFields("HrDocument").find((f) => f.name === "preJoinerId")).toMatchObject({ type: "String", optional: true, attrs: "@db.VarChar(191)" });
    // HrDocument's column already exists (3a): this migration adds no HrDocument column.
    expect(sql).not.toMatch(/alter table `hrdocument`/);
    expect(schema()).not.toMatch(/Every 3a path sets and requires it/);
  });

  it("seeds nothing", () => {
    const sql = code();
    expect(sql).not.toMatch(/insert\s+into|replace\s+into|\bupdate\s+`|\bdelete\s+from/);
    // Nothing personal sits in the migration either: no email, no phone, no name literal.
    expect(raw()).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}|\+91|Asha|Ravi/i);
  });

  it("Prisma models and the migration list the same columns", () => {
    // `erasedAt` is added by 20261215160000_hrms_offboarding (plan 6 D11), which pins it in its own test;
    // `employeeCodeReason` by 20261225100000_hrms_organisation, likewise.
    const fields = modelFields("HrPreJoiner").filter((f) => f.name !== "erasedAt" && f.name !== "employeeCodeReason");
    const columns = columnsOf(createBody("HrPreJoiner"));
    expect(columns.map((c) => c.name).sort()).toEqual(fields.map((f) => f.name.toLowerCase()).sort());
    for (const field of fields) {
      const label = `HrPreJoiner.${field.name}`;
      const column = columns.find((c) => c.name === field.name.toLowerCase())!;
      // The SQL type of EVERY column follows its Prisma attrs, so neither side can drift alone.
      expect(column.rest.startsWith(`${expectedSqlType(field)} `), `${label}: ${column.rest}`).toBe(true);
      expect(column.rest, label).toMatch(field.optional ? /\bnull\b/ : /\bnot null\b/);
      if (field.optional) expect(column.rest, label).not.toMatch(/\bnot null\b/);
      const def = expectedSqlDefault(field);
      if (def === null) expect(column.rest, label).not.toMatch(/\bdefault\b/);
      else expect(column.rest, label).toMatch(new RegExp(`\\bdefault ${def.replace(/[()]/g, "\\$&")}$`));
    }
    // The limits of the User columns the values are copied into on conversion (D1), and the D2 personal data.
    const col = (name: string) => columns.find((c) => c.name === name.toLowerCase())?.rest;
    expect(col("name")).toBe("varchar(120) not null");
    expect(col("personalEmail")).toBe("varchar(254) null");
    expect(col("phone")).toBe("varchar(40) null");
    expect(col("plannedJoinDate")).toBe("date not null");
    expect(col("designation")).toBe("varchar(120) null");
    expect(col("department")).toBe("varchar(80) null");
    expect(col("createdById")).toBe("varchar(191) not null");
    const user = (name: string) => modelFields("User").find((f) => f.name === name)?.attrs ?? "";
    expect(user("designation")).toMatch(/@db\.VarChar\(120\)/);
    expect(user("department")).toMatch(/@db\.VarChar\(80\)/);
    expect(user("phoneNumber")).toMatch(/@db\.VarChar\(40\)/);
    // No cipher column (D2: not "sensitive" in the spec 3.4 sense; hr:rekey needs no change).
    expect(fields.filter((f) => /(Enc|Idx)$/.test(f.name)).map((f) => f.name)).toEqual([]);
  });

  it("the test world has HrPreJoiner with its unique userId and the D2 omit list, and HrChecklistRun.preJoinerId", async () => {
    const world = emptyHrWorld();
    const { client, raw: statements } = hrWorldClient(world);
    const base = { name: "Asha Test", plannedJoinDate: new Date("2027-01-05"), createdById: "user-hr" };
    const asha = await client.hrPreJoiner.create({ data: { ...base, personalEmail: "asha.personal@example.com", phone: "+91 90000 00000" } });
    // The database defaults, and the D2 columns left out of a read that does not name them.
    expect(asha).toMatchObject({ status: "OFFERED", userId: null, acceptedAt: null, joinedAt: null, withdrawnAt: null, withdrawReason: null, managerId: null, siteId: null });
    expect(asha).not.toHaveProperty("personalEmail");
    expect(asha).not.toHaveProperty("phone");
    expect(asha.updatedAt).toBeInstanceOf(Date);
    expect(await client.hrPreJoiner.findUnique({ where: { id: asha.id }, select: { personalEmail: true, phone: true } })).toEqual({
      personalEmail: "asha.personal@example.com",
      phone: "+91 90000 00000"
    });
    // userId is unique once set; NULLs (not yet joined) never clash.
    const ravi = await client.hrPreJoiner.create({ data: { ...base, name: "Ravi Test" } });
    await client.hrPreJoiner.update({ where: { id: asha.id }, data: { status: "JOINED", userId: "user-asha" } });
    await expect(client.hrPreJoiner.update({ where: { id: ravi.id }, data: { userId: "USER-ASHA" } })).rejects.toMatchObject({ code: "P2002" });
    // The personal email is a plain lookup, not a key: a duplicate row is allowed (D1).
    await expect(client.hrPreJoiner.create({ data: { ...base, personalEmail: "asha.personal@example.com" } })).resolves.toBeTruthy();

    // A run belongs to a pre-joiner through preJoinerId (null by default).
    const run = { templateId: "8d3f6b2a-4c1e-4a7d-9b5f-2e6c8a0d4f17", templateVersion: 1, templateName: "Standard joining", kind: "ONBOARDING", anchorDate: new Date("2027-01-05"), startedById: "user-hr" };
    const userRun = await client.hrChecklistRun.create({ data: { ...run, subjectUserId: "user-ravi" } });
    expect(userRun.preJoinerId).toBeNull();
    const preRun = await client.hrChecklistRun.create({ data: { ...run, preJoinerId: ravi.id, openKey: `ONBOARDING:prejoiner:${ravi.id}` } });
    expect(preRun).toMatchObject({ subjectUserId: null, preJoinerId: ravi.id });

    // The pre-joiner locks are recorded like every other raw lock (the D13 order is checked by Tasks 3-6).
    await client.$queryRaw`SELECT id FROM HrPreJoiner WHERE id = ${ravi.id} FOR UPDATE`;
    await client.$queryRaw`SELECT id FROM HrPreJoiner WHERE id = ${ravi.id} LOCK IN SHARE MODE`;
    expect(statements).toEqual([
      { sql: "SELECT id FROM HrPreJoiner WHERE id = ? FOR UPDATE", values: [ravi.id] },
      { sql: "SELECT id FROM HrPreJoiner WHERE id = ? LOCK IN SHARE MODE", values: [ravi.id] }
    ]);
  });
});
