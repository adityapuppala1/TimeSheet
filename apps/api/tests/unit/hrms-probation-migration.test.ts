/**
 * HRMS phase 5, Task 1: the probation review table (spec 3.7, C5; plan 5 D2-D4, D12).
 *
 * WHY THE SQL IS PINNED AGAINST THE PRISMA MODEL AND THE SHARED LIST: `schema.prisma` types the client,
 * this migration builds the table on every install, and `@timesheet/shared` is what the web and the API
 * validate with. A column or an enum value in one and not the others is a query that fails on some
 * installs only.
 *
 * The migration is re-runnable: its one DDL sits behind an information_schema.TABLES guard and runs
 * through PREPARE (and is IF NOT EXISTS besides), so a re-run meets its own output and does nothing. It
 * seeds nothing. All data here is invented.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { hrProbationRecommendations } from "@timesheet/shared";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";
import { emptyHrWorld, hrWorldClient } from "../helpers/hr-change-world.js";

const NAME = "20261215140000_hrms_probation_reviews";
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

const ENUMS = ["HrProbationReviewStatus", "HrProbationRecommendation"] as const;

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

describe(`tenant migration ${NAME}`, () => {
  it("is marked @rerunnable and its CREATE sits behind an information_schema guard", () => {
    expect(isRerunnable(MIGRATIONS_DIR, NAME)).toBe(true);
    const sql = code();
    expect(sql).toMatch(/information_schema\.tables\s+where\s+table_schema\s*=\s*database\(\)\s+and\s+table_name\s*=\s*'hrprobationreview'\s*\)/);
    expect(sql).toMatch(/set @sql := if\(@tbl = 0,\s*'create table if not exists `hrprobationreview` \(/);
    // Exactly one DDL statement, executed through PREPARE: no bare DDL a re-run would meet twice.
    expect(sql.match(/create table/g)).toHaveLength(1);
    expect(sql.match(/prepare stmt from @sql;\s*execute stmt;\s*deallocate prepare stmt;/g)).toHaveLength(1);
    expect(sql).not.toMatch(/add column|create index|alter table|drop |delete |update |rename /);

    // The header says what and why.
    const h = header();
    expect(h).toMatch(/spec 3\.7/);
    expect(h).toMatch(/C5/);
    for (const d of ["D2", "D3", "D4", "D12"]) expect(h).toMatch(new RegExp(`\\b${d}\\b`));
    expect(h).toMatch(/no FK \(1b D6\)/i);
    expect(h).toMatch(/no seed/i);
    expect(h).toMatch(/strengths and improvements are HR free text: never logged or audited \(D4\)/);
  });

  it("creates HrProbationReview IF NOT EXISTS with the house charset, the (userId, checkpointDays) unique key and no foreign keys", () => {
    const sql = code();
    expect(sql.match(/\) default character set utf8mb4 collate utf8mb4_unicode_ci'/g)).toHaveLength(1);
    expect(sql).not.toMatch(/foreign key|references|constraint/);
    expect(prismaBlock("model", "HrProbationReview")).not.toMatch(/@relation/);

    const body = createBody("HrProbationReview");
    expect(body).toMatch(/primary key \(`id`\)/);
    // One review per person and checkpoint (D3), which is also the worker's claim (D12).
    expect(body).toContain("unique index `hrprobationreview_userid_checkpointdays_key`(`userid`, `checkpointdays`)");
    expect(body.match(/\bindex `/g)).toHaveLength(1);
    const model = prismaBlock("model", "HrProbationReview");
    expect(model).toMatch(/@@unique\(\[userId, checkpointDays\]\)/);
    expect(model.match(/@@(unique|index)/g)).toHaveLength(1);
  });

  it("the status and recommendation ENUMs match the Prisma enums and the shared list in order", () => {
    expect(prismaEnum("HrProbationReviewStatus")).toEqual(["PENDING", "SUBMITTED"]);
    expect(prismaEnum("HrProbationRecommendation")).toEqual([...hrProbationRecommendations]);
    expect([...hrProbationRecommendations]).toEqual(["CONFIRM", "EXTEND", "TERMINATE"]);

    const column = (name: string) => columnsOf(createBody("HrProbationReview")).find((c) => c.name === name.toLowerCase())?.rest;
    expect(column("status")).toBe(`${sqlEnum(["PENDING", "SUBMITTED"])} not null default ''pending''`);
    expect(column("recommendation")).toBe(`${sqlEnum(hrProbationRecommendations)} null`);
  });

  it("seeds nothing", () => {
    const sql = code();
    expect(sql).not.toMatch(/insert\s+into|replace\s+into|\bupdate\s+`|\bdelete\s+from/);
    // Nothing personal sits in the migration either: no email, no name literal.
    expect(raw()).not.toMatch(/@[a-z0-9-]+\.[a-z]{2,}|Asha|Ravi|Meera/i);
  });

  it("Prisma model and migration list the same columns", () => {
    const fields = modelFields("HrProbationReview");
    const columns = columnsOf(createBody("HrProbationReview"));
    expect(columns.map((c) => c.name).sort()).toEqual(fields.map((f) => f.name.toLowerCase()).sort());
    for (const field of fields) {
      const label = `HrProbationReview.${field.name}`;
      const column = columns.find((c) => c.name === field.name.toLowerCase())!;
      // The SQL type of EVERY column follows its Prisma attrs, so neither side can drift alone.
      expect(column.rest.startsWith(`${expectedSqlType(field)} `), `${label}: ${column.rest}`).toBe(true);
      expect(column.rest, label).toMatch(field.optional ? /\bnull\b/ : /\bnot null\b/);
      if (field.optional) expect(column.rest, label).not.toMatch(/\bnot null\b/);
      const def = expectedSqlDefault(field);
      if (def === null) expect(column.rest, label).not.toMatch(/\bdefault\b/);
      else expect(column.rest, label).toMatch(new RegExp(`\\bdefault ${def.replace(/[()]/g, "\\$&")}$`));
    }
    const col = (name: string) => columns.find((c) => c.name === name.toLowerCase())?.rest;
    expect(col("userId")).toBe("varchar(191) not null");
    expect(col("checkpointDays")).toBe("integer not null");
    expect(col("dueOn")).toBe("date not null");
    expect(col("final")).toBe("boolean not null default false");
    expect(col("rating")).toBe("integer null");
    expect(col("strengths")).toBe("text null");
    expect(col("improvements")).toBe("text null");
    // No cipher column (D4: not a spec 3.4 sensitive field; hr:rekey needs no change).
    expect(fields.filter((f) => /(Enc|Idx)$/.test(f.name)).map((f) => f.name)).toEqual([]);
  });

  it("the test world has HrProbationReview with its unique (userId, checkpointDays) and the D4 omit list", async () => {
    const world = emptyHrWorld();
    const { client } = hrWorldClient(world);
    const base = { userId: "user-asha", checkpointDays: 30, dueOn: new Date("2027-03-02") };
    const pending = await client.hrProbationReview.create({ data: { ...base, remindedAt: new Date() } });
    // The database defaults, and the D4 columns left out of a read that does not name them.
    expect(pending).toMatchObject({ final: false, status: "PENDING", reviewerId: null, rating: null, recommendation: null, submittedAt: null });
    expect(pending).not.toHaveProperty("strengths");
    expect(pending).not.toHaveProperty("improvements");
    expect(pending.updatedAt).toBeInstanceOf(Date);
    // A second row for the same person and checkpoint is the P2002 the worker's claim and submit rely on.
    await expect(client.hrProbationReview.create({ data: { ...base, userId: "USER-ASHA" } })).rejects.toMatchObject({ code: "P2002" });
    // Another checkpoint, or another person, is a new row.
    await expect(client.hrProbationReview.create({ data: { ...base, checkpointDays: 89, final: true } })).resolves.toBeTruthy();
    await expect(client.hrProbationReview.create({ data: { ...base, userId: "user-ravi" } })).resolves.toBeTruthy();
    // The text comes back only when a select names it.
    await client.hrProbationReview.update({
      where: { id: pending.id },
      data: { status: "SUBMITTED", rating: 4, recommendation: "CONFIRM", strengths: "Clear notes", improvements: null, submittedAt: new Date() }
    });
    expect(await client.hrProbationReview.findUnique({ where: { id: pending.id }, select: { strengths: true, improvements: true } })).toEqual({
      strengths: "Clear notes",
      improvements: null
    });
  });
});
