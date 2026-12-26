/**
 * HRMS phase 2, Task 1: the `EmployeeProfile` table, `HrChangeRequest.flag` and (Task 3)
 * `HrChangeRequest.matchIdx` with its index (spec 3.4, C9; plan 2 D1, D10).
 *
 * WHY THE SQL IS PINNED AGAINST THE PRISMA MODEL: `schema.prisma` types the client and this migration
 * builds the table on every install. A column in one and not the other is a query that fails on some
 * installs only. The omit list is pinned too: `TENANT_CLIENT_OMIT` is what keeps the ciphertexts, the
 * blind index and the plain-but-sensitive columns out of every read that does not name them (D1), so a
 * sensitive column added to the model without an omit entry would leak through the first `include`.
 *
 * Spec anti-goal: a full Aadhaar number is never stored. The only Aadhaar column is `aadhaarLast4`,
 * CHAR(4), and the test fails if anything wider appears.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";
import { TENANT_CLIENT_OMIT } from "../../src/config/prisma.js";

const NAME = "20261214130000_hrms_employee_profile";
const PRISMA_DIR = path.resolve(fileURLToPath(new URL("../../prisma", import.meta.url)));
const MIGRATIONS_DIR = path.join(PRISMA_DIR, "migrations");

/** Lower-cased, `--` comments stripped (they describe the very SQL being matched). Read lazily so a
 *  missing file fails these tests by name rather than the whole suite at collection. */
const code = () =>
  readFileSync(path.join(MIGRATIONS_DIR, NAME, "migration.sql"), "utf8")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n")
    .toLowerCase();

const schema = () => readFileSync(path.join(PRISMA_DIR, "schema.prisma"), "utf8");

/** The body of `model <name> { ... }` in schema.prisma, `//` comments stripped. */
function prismaModel(name: string): string {
  const match = schema().match(new RegExp(`^model ${name} \\{([\\s\\S]*?)^\\}`, "m"));
  expect(match, `model ${name} is missing from schema.prisma`).not.toBeNull();
  return (match?.[1] ?? "").replace(/\/\/.*$/gm, "");
}

function modelFields(name: string): { name: string; type: string; optional: boolean; attrs: string }[] {
  return prismaModel(name)
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^[a-zA-Z]\w*\s/.test(line))
    .map((line) => {
      const [field, type, ...rest] = line.split(/\s+/);
      return { name: field, type: type.replace(/\?$/, ""), optional: type.endsWith("?"), attrs: rest.join(" ") };
    });
}

/** The MySQL column type Prisma expects for a model field, lower-cased as in `code()`. Throws on a
 *  shape it does not know, so a new kind of field has to be mapped here rather than skipped. */
function expectedSqlType(field: { name: string; type: string; attrs: string }): string {
  const native = field.attrs.match(/@db\.(\w+)(?:\((\d+)\))?/);
  if (native) {
    const [, kind, size] = native;
    if (kind === "VarChar" && size) return `varchar(${size})`;
    if (kind === "Char" && size) return `char(${size})`;
    if (kind === "Text" && !size) return "text";
    throw new Error(`${field.name}: unmapped native type @db.${kind}${size ? `(${size})` : ""}`);
  }
  switch (field.type) {
    case "String":
      return "varchar(191)";
    case "Json":
      return "json";
    case "Int":
      return "integer";
    case "DateTime":
      return "datetime(3)";
    case "Boolean":
      return "boolean";
    default:
      throw new Error(`${field.name}: unmapped Prisma type ${field.type}`);
  }
}

/** The CREATE TABLE body: from the column list's opening paren to the table options. */
function createBody(): string {
  const match = code().match(/create table if not exists `employeeprofile` \(([\s\S]*?)\n\s*\) default character set/);
  expect(match, "no CREATE TABLE IF NOT EXISTS `EmployeeProfile` (...) DEFAULT CHARACTER SET").not.toBeNull();
  return match?.[1] ?? "";
}

const columnsOf = (body: string) => [...body.matchAll(/^\s*`(\w+)`\s+([^\n]*?),?$/gm)].map((m) => ({ name: m[1], rest: m[2] }));

describe(`tenant migration ${NAME}`, () => {
  it("is marked @rerunnable", () => {
    expect(isRerunnable(MIGRATIONS_DIR, NAME)).toBe(true);
  });

  it("creates EmployeeProfile only behind an information_schema.TABLES guard, IF NOT EXISTS, with the house charset", () => {
    const sql = code();
    expect(sql).toMatch(/information_schema\.tables\s+where\s+table_schema\s*=\s*database\(\)\s+and\s+table_name\s*=\s*'employeeprofile'/);
    expect(sql).toMatch(/set @sql := if\(@tbl = 0,\s*'create table if not exists `employeeprofile`/);
    expect(sql).toMatch(/\) default character set utf8mb4 collate utf8mb4_unicode_ci'/);
    // One guarded statement per DDL, each executed through PREPARE: no bare DDL a re-run would meet twice.
    expect(sql.match(/create table/g)).toHaveLength(1);
    expect(sql.match(/alter table/g)).toHaveLength(2);
    expect(sql.match(/create index/g)).toHaveLength(1);
    expect(sql.match(/prepare stmt from @sql;\s*execute stmt;\s*deallocate prepare stmt;/g)).toHaveLength(4);
    expect(sql).not.toMatch(/drop |insert |update /);
  });

  it("has userId as the primary key and an index on bankAccountIdx", () => {
    const body = createBody();
    expect(body).toMatch(/primary key \(`userid`\)/);
    expect(body).toContain("index `employeeprofile_bankaccountidx_idx`(`bankaccountidx`)");
    expect(body.match(/\bindex `/g)).toHaveLength(1);
    expect(prismaModel("EmployeeProfile")).toMatch(/userId\s+String\s+@id\s+@db\.VarChar\(191\)/);
    expect([...prismaModel("EmployeeProfile").matchAll(/@@index\(\[([^\]]+)\]\)/g)].map((m) => m[1].trim())).toEqual(["bankAccountIdx"]);
    expect(body).toMatch(/`createdat` datetime\(3\) not null default current_timestamp\(3\)/);
    expect(body).toMatch(/`updatedat` datetime\(3\) not null/);
  });

  it("adds HrChangeRequest.flag only behind an information_schema.COLUMNS guard, never ADD COLUMN IF NOT EXISTS", () => {
    const sql = code();
    expect(sql).toMatch(
      /information_schema\.columns\s+where\s+table_schema\s*=\s*database\(\)\s+and\s+table_name\s*=\s*'hrchangerequest'\s+and\s+column_name\s*=\s*'flag'/
    );
    expect(sql).toMatch(/set @sql := if\(@col = 0,\s*'alter table `hrchangerequest` add column `flag` varchar\(160\) null'/);
    expect(sql).not.toMatch(/add column if not exists/);
    expect(prismaModel("HrChangeRequest")).toMatch(/\bflag\s+String\?\s+@db\.VarChar\(160\)/);
  });

  it("adds HrChangeRequest.matchIdx VARCHAR(80) and its index, each behind its own information_schema guard (plan 2 D10)", () => {
    const sql = code();
    expect(sql).toMatch(
      /information_schema\.columns\s+where\s+table_schema\s*=\s*database\(\)\s+and\s+table_name\s*=\s*'hrchangerequest'\s+and\s+column_name\s*=\s*'matchidx'/
    );
    expect(sql).toMatch(/set @sql := if\(@col = 0,\s*'alter table `hrchangerequest` add column `matchidx` varchar\(80\) null'/);
    expect(sql).toMatch(
      /information_schema\.statistics\s+where\s+table_schema\s*=\s*database\(\)\s+and\s+table_name\s*=\s*'hrchangerequest'\s+and\s+index_name\s*=\s*'hrchangerequest_matchidx_idx'/
    );
    expect(sql).toMatch(/set @sql := if\(@idx = 0,\s*'create index `hrchangerequest_matchidx_idx` on `hrchangerequest`\(`matchidx`\)'/);
    // The column follows the model exactly (type and nullability), and the model declares the index.
    const field = modelFields("HrChangeRequest").find((f) => f.name === "matchIdx");
    expect(field).toMatchObject({ type: "String", optional: true });
    expect(expectedSqlType(field!)).toBe("varchar(80)");
    expect(prismaModel("HrChangeRequest")).toMatch(/@@index\(\[matchIdx\]\)/);
  });

  it("declares no foreign keys", () => {
    expect(code()).not.toMatch(/foreign key|references|constraint/);
    expect(prismaModel("EmployeeProfile")).not.toMatch(/@relation/);
  });

  it("has no column that could hold a full Aadhaar number", () => {
    const aadhaar = columnsOf(createBody()).filter((c) => c.name.includes("aadhaar"));
    expect(aadhaar).toEqual([{ name: "aadhaarlast4", rest: "char(4) null" }]);
    expect(code()).not.toMatch(/aadhaar(?!last4)/);
    expect(modelFields("EmployeeProfile").filter((f) => /aadhaar/i.test(f.name)).map((f) => f.name)).toEqual(["aadhaarLast4"]);
    expect(prismaModel("EmployeeProfile")).toMatch(/aadhaarLast4\s+String\?\s+@db\.Char\(4\)/);
  });

  it("the Prisma model and the migration list the same EmployeeProfile columns", () => {
    // The rest came with 20261229100000_hrms_joining (hrms-joining-migration.test.ts).
    const fields = modelFields("EmployeeProfile").filter((f) => !["esiEnc", "esiLast4", "parentName", "skillCategory"].includes(f.name));
    const columns = columnsOf(createBody());
    expect(columns.map((c) => c.name).sort()).toEqual(fields.map((f) => f.name.toLowerCase()).sort());
    for (const field of fields) {
      const column = columns.find((c) => c.name === field.name.toLowerCase());
      // The SQL type of EVERY column follows its Prisma attrs, so neither side can drift alone.
      expect(column?.rest.split(/\s+/)[0], field.name).toBe(expectedSqlType(field));
      expect(column?.rest, field.name).toMatch(field.optional ? /\bnull\b/ : /\bnot null\b/);
      if (field.optional) expect(column?.rest, field.name).not.toMatch(/\bnot null\b/);
    }
    // The ciphertexts are TEXT (an envelope, not a bounded string); the masked copies are short.
    for (const enc of ["panenc", "uanenc", "bankaccountenc"]) expect(columns.find((c) => c.name === enc)?.rest).toBe("text null");
    for (const last4 of ["panlast4", "uanlast4", "bankaccountlast4"]) expect(columns.find((c) => c.name === last4)?.rest).toBe("varchar(4) null");
    for (const json of ["currentaddress", "permanentaddress", "emergencycontacts"]) expect(columns.find((c) => c.name === json)?.rest).toBe("json null");
  });

  it("TENANT_CLIENT_OMIT hides every encrypted, index and plain-sensitive EmployeeProfile column", () => {
    const omit = (TENANT_CLIENT_OMIT as Record<string, Record<string, boolean>>).employeeProfile;
    expect(omit).toEqual({
      panEnc: true,
      uanEnc: true,
      esiEnc: true,
      bankAccountEnc: true,
      bankAccountIdx: true,
      legalName: true,
      aadhaarLast4: true,
      bankIfsc: true,
      bankName: true,
      accountHolderName: true,
      previousWorkEmail: true
    });
    // Every *Enc and *Idx column of the model is in the list, so a later one cannot slip past.
    for (const field of modelFields("EmployeeProfile").filter((f) => /(Enc|Idx)$/.test(f.name))) {
      expect(omit[field.name], field.name).toBe(true);
    }
    // The 1b entries, plus the request's blind index (plan 2 D10: never served) and the sealed note of a pay decision.
    expect(TENANT_CLIENT_OMIT.hrChangeRequest).toEqual({ payloadEnc: true, beforeEnc: true, matchIdx: true, decisionNoteEnc: true });
  });
});
