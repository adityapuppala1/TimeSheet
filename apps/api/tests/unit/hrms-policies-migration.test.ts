/**
 * HRMS phase 3b, Task 1: the policy library tables, `HrDocument.expiryRemindedDays` with the
 * `expiresOn` index, and the seeded `COMPANY_POLICY` document type (spec 3.5, 7; plan 3b D1, D3, D7, D9).
 *
 * WHY THE SQL IS PINNED AGAINST THE PRISMA MODELS AND THE SHARED LISTS: `schema.prisma` types the
 * client, this migration builds the tables on every install, and `@timesheet/shared` is what the web
 * and the API validate with. A column or an enum value in one and not the others is a query that fails
 * on some installs only. The omit list is pinned too: the acceptance IP is personal data, and
 * `TENANT_CLIENT_OMIT` is what keeps it out of every read that does not name it (D7).
 *
 * The migration is re-runnable: every DDL sits behind its own information_schema guard, and the seed
 * INSERTs are INSERT ... SELECT ... WHERE NOT EXISTS, so a re-run meets its own output and does nothing.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { HR_COMPANY_POLICY_TYPE_CODE, hrDocumentCategories, hrPolicyKinds } from "@timesheet/shared";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";
import { TENANT_CLIENT_OMIT } from "../../src/config/prisma.js";

const NAME = "20261214150000_hrms_policies_expiry";
const PRISMA_DIR = path.resolve(fileURLToPath(new URL("../../prisma", import.meta.url)));
const MIGRATIONS_DIR = path.join(PRISMA_DIR, "migrations");
const TABLES = ["HrCompanyPolicy", "HrCompanyPolicyVersion", "HrPolicyAcknowledgement"] as const;

/** `--` comments stripped (they describe the very SQL being matched), case kept. Read lazily so a
 *  missing file fails these tests by name rather than the whole suite at collection. */
const raw = () =>
  readFileSync(path.join(MIGRATIONS_DIR, NAME, "migration.sql"), "utf8")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
const code = () => raw().toLowerCase();
const header = () => readFileSync(path.join(MIGRATIONS_DIR, NAME, "migration.sql"), "utf8").split("\n").filter((line) => line.startsWith("--")).join("\n");

const schema = () => readFileSync(path.join(PRISMA_DIR, "schema.prisma"), "utf8");

/** The body of `<keyword> <name> { ... }` in schema.prisma (up to the first `}` at a line start),
 *  `//` comments stripped. String search, not a regex: no backtracking over the 7 000-line schema. */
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

/** A MySQL ENUM(...) as it reads inside the PREPAREd CREATE (quotes doubled), lower-cased as in `code()`. */
const sqlEnum = (values: readonly string[]) => "enum(" + values.map((v) => "''" + v.toLowerCase() + "''").join(", ") + ")";

/** The MySQL column type Prisma expects for a model field, lower-cased as in `code()`. Throws on a
 *  shape it does not know, so a new kind of field has to be mapped here rather than skipped. */
function expectedSqlType(field: { name: string; type: string; attrs: string }): string {
  const native = field.attrs.match(/@db\.(\w+)(?:\((\d+)\))?/);
  if (native) {
    const [, kind, size] = native;
    if (kind === "VarChar" && size) return `varchar(${size})`;
    if (kind === "MediumText" && !size) return "mediumtext";
    if (kind === "TinyInt" && !size) return "tinyint";
    throw new Error(`${field.name}: unmapped native type @db.${kind}${size ?? ""}`);
  }
  if (field.type === "HrPolicyKind") return sqlEnum(prismaEnum("HrPolicyKind"));
  switch (field.type) {
    case "String":
      return "varchar(191)";
    case "Int":
      return "integer";
    case "DateTime":
      return "datetime(3)";
    case "Json":
      return "json";
    default:
      throw new Error(`${field.name}: unmapped Prisma type ${field.type}`);
  }
}

/** The SQL default Prisma's @default maps to, or null when the database has none. */
function expectedSqlDefault(field: { attrs: string }): string | null {
  const match = field.attrs.match(/@default\(([^)]*\)?)\)/);
  if (!match) return null;
  const value = match[1];
  if (value === "now()") return "current_timestamp(3)";
  if (value === "uuid()") return null; // client-side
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

const literal = (value: string): string | boolean | number | null => {
  if (/^null$/i.test(value)) return null;
  if (/^true$/i.test(value)) return true;
  if (/^false$/i.test(value)) return false;
  if (/^-?\d+$/.test(value)) return Number(value);
  const quoted = value.match(/^'([\s\S]*)'$/);
  if (quoted) return quoted[1].replaceAll("''", "'");
  return value; // an expression (UUID(), CURRENT_TIMESTAMP(3))
};

interface SeedRow {
  guard: string;
  row: Record<string, string | boolean | number | null>;
}

/** Every INSERT into HrDocumentType, parsed: its column list, its SELECT values and its NOT EXISTS condition. */
function seeds(): SeedRow[] {
  const statements = raw()
    .split(";")
    .map((s) => s.trim())
    .filter((s) => /^insert\s+into\s/i.test(s));
  // Cut at fixed markers rather than one big regex: the shape is checked piece by piece, with no backtracking.
  const HEAD = "INSERT INTO `HrDocumentType` (";
  const GUARD = "FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM `HrDocumentType` WHERE ";
  return statements.map((statement) => {
    const flat = statement.replace(/\s+/g, " ");
    const label = `INSERT is not INSERT ... SELECT ... FROM DUAL WHERE NOT EXISTS (...): ${flat.slice(0, 120)}`;
    const columnsEnd = flat.indexOf(") SELECT ");
    const guardAt = flat.indexOf(GUARD);
    expect(flat.startsWith(HEAD) && columnsEnd > 0 && guardAt > columnsEnd && flat.endsWith(")"), label).toBe(true);
    const columnList = flat.slice(HEAD.length, columnsEnd);
    const valueList = flat.slice(columnsEnd + ") SELECT ".length, guardAt).trim();
    const guard = flat.slice(guardAt + GUARD.length, -1);
    const columns = columnList.split(",").map((c) => c.trim().replace(/`/g, ""));
    const values = splitSqlValues(valueList).map(literal);
    expect(values, statement.slice(0, 120)).toHaveLength(columns.length);
    return { guard: guard.trim(), row: Object.fromEntries(columns.map((c, i) => [c, values[i]])) };
  });
}

describe(`tenant migration ${NAME}`, () => {
  it("is marked @rerunnable and every CREATE, ADD COLUMN and ADD INDEX sits behind its information_schema guard", () => {
    expect(isRerunnable(MIGRATIONS_DIR, NAME)).toBe(true);
    const sql = code();
    for (const table of TABLES) {
      const lower = table.toLowerCase();
      expect(sql).toMatch(new RegExp(`information_schema\\.tables\\s+where\\s+table_schema\\s*=\\s*database\\(\\)\\s+and\\s+table_name\\s*=\\s*'${lower}'\\s*\\)`));
      expect(sql).toMatch(new RegExp(`set @sql := if\\(@tbl = 0,\\s*'create table if not exists \`${lower}\` \\(`));
    }
    expect(sql).toMatch(
      /information_schema\.columns\s+where\s+table_schema\s*=\s*database\(\)\s+and\s+table_name\s*=\s*'hrdocument'\s+and\s+column_name\s*=\s*'expiryremindeddays'/
    );
    expect(sql).toMatch(/set @sql := if\(@col = 0,\s*'alter table `hrdocument` add column `expiryremindeddays` tinyint null'/);
    expect(sql).toMatch(
      /information_schema\.statistics\s+where\s+table_schema\s*=\s*database\(\)\s+and\s+table_name\s*=\s*'hrdocument'\s+and\s+index_name\s*=\s*'hrdocument_expireson_idx'/
    );
    expect(sql).toMatch(/set @sql := if\(@idx = 0,\s*'create index `hrdocument_expireson_idx` on `hrdocument`\(`expireson`\)'/);
    // One guarded statement per DDL (3 tables, 1 column, 1 index), each executed through PREPARE:
    // no bare DDL a re-run would meet twice.
    expect(sql.match(/create table/g)).toHaveLength(3);
    expect(sql.match(/alter table/g)).toHaveLength(1);
    expect(sql.match(/create index/g)).toHaveLength(1);
    expect(sql.match(/prepare stmt from @sql;\s*execute stmt;\s*deallocate prepare stmt;/g)).toHaveLength(5);
    expect(sql).not.toMatch(/add column if not exists|drop |delete |update /);
    // The order of the plan: the HrDocument column and index, the three tables, then the seeds.
    expect(sql.indexOf("add column `expiryremindeddays`")).toBeLessThan(sql.indexOf("create index"));
    expect(sql.indexOf("create index")).toBeLessThan(sql.indexOf("create table"));
    expect(sql.lastIndexOf("create table")).toBeLessThan(sql.indexOf("insert into"));
    // The header says what and why.
    expect(header()).toMatch(/1b D6/);
    expect(header()).toMatch(/privacy notice text is not personal data/i);
    expect(header()).toMatch(/omitted/i);
  });

  it("creates HrCompanyPolicy, HrCompanyPolicyVersion and HrPolicyAcknowledgement IF NOT EXISTS with the house charset and no foreign keys", () => {
    const sql = code();
    expect(sql.match(/\) default character set utf8mb4 collate utf8mb4_unicode_ci'/g)).toHaveLength(3);
    expect(sql).not.toMatch(/foreign key|references|constraint/);
    for (const table of TABLES) {
      expect(prismaBlock("model", table)).not.toMatch(/@relation/);
      expect(createBody(table)).toMatch(/primary key \(`id`\)/);
    }
    // Keys and indexes follow the models' @unique / @@unique / @@index exactly.
    const policy = createBody("HrCompanyPolicy");
    expect(policy).toContain(indexLine("HrCompanyPolicy", ["singletonKey"], true));
    expect(policy).toContain(indexLine("HrCompanyPolicy", ["kind", "title"], true));
    expect(policy).toContain(indexLine("HrCompanyPolicy", ["archivedAt"], false));
    expect(policy.match(/\bindex `/g)).toHaveLength(3);
    expect(prismaBlock("model", "HrCompanyPolicy")).toMatch(/singletonKey\s+String\?\s+@unique/);
    expect(prismaBlock("model", "HrCompanyPolicy")).toMatch(/@@unique\(\[kind, title\]\)/);
    expect(prismaBlock("model", "HrCompanyPolicy")).toMatch(/@@index\(\[archivedAt\]\)/);

    const version = createBody("HrCompanyPolicyVersion");
    expect(version).toContain(indexLine("HrCompanyPolicyVersion", ["documentId"], true));
    expect(version).toContain(indexLine("HrCompanyPolicyVersion", ["policyId", "number"], true));
    expect(version.match(/\bindex `/g)).toHaveLength(2);
    expect(prismaBlock("model", "HrCompanyPolicyVersion")).toMatch(/documentId\s+String\?\s+@unique/);
    expect(prismaBlock("model", "HrCompanyPolicyVersion")).toMatch(/@@unique\(\[policyId, number\]\)/);

    const ack = createBody("HrPolicyAcknowledgement");
    expect(ack).toContain(indexLine("HrPolicyAcknowledgement", ["versionId", "userId"], true));
    expect(ack).toContain(indexLine("HrPolicyAcknowledgement", ["userId"], false));
    expect(ack).toContain(indexLine("HrPolicyAcknowledgement", ["policyId", "userId"], false));
    expect(ack.match(/\bindex `/g)).toHaveLength(3);
    expect(prismaBlock("model", "HrPolicyAcknowledgement")).toMatch(/@@unique\(\[versionId, userId\]\)/);
  });

  it("seeds COMPANY_POLICY as POLICY_ACK, not employee-uploadable, not verified, not sensitive, in three steps that never collide on the name", () => {
    const rows = seeds();
    expect(rows).toHaveLength(3);
    expect(code().match(/insert into/g)).toHaveLength(3);
    const expected = {
      id: "UUID()",
      code: "COMPANY_POLICY",
      category: "POLICY_ACK",
      description: null,
      uploadNotice: null,
      employeeCanUpload: false,
      requiresVerification: false,
      hasExpiry: false,
      maskedCopyOnly: false,
      sensitive: false,
      retentionYearsAfterExit: 8,
      sortOrder: 200,
      updatedAt: "CURRENT_TIMESTAMP(3)"
    };
    const [first, fallback, lastResort] = rows;
    expect(first.row).toEqual({ ...expected, name: "Company policy" });
    expect(first.guard).toBe("`code` = 'COMPANY_POLICY' OR `name` = 'Company policy'");
    // The fallback runs when no COMPANY_POLICY row exists yet and an HR-made type holds the first name;
    // it is guarded on its own name too, so a type already holding it skips it rather than failing
    // HrDocumentType_name_key (the collation compares names case-insensitively).
    expect(fallback.row).toEqual({ ...expected, name: "Company policy (policy library)" });
    expect(fallback.guard).toBe("`code` = 'COMPANY_POLICY' OR `name` = 'Company policy (policy library)'");
    // The last resort, when HR-made types hold both names: the fallback name plus a random suffix,
    // guarded on the code only, so the tenant migration never halts on the name key.
    const suffixed = "CONCAT('Company policy (policy library) ', CONVERT(LEFT(UUID(), 8) USING utf8mb4))";
    expect(lastResort.row).toEqual({ ...expected, name: suffixed });
    expect(lastResort.guard).toBe("`code` = 'COMPANY_POLICY'");
    expect(hrDocumentCategories as readonly string[]).toContain("POLICY_ACK");
    // The API finds the type by the shared code constant, never by its (possibly fallback) name.
    expect(HR_COMPANY_POLICY_TYPE_CODE).toBe(expected.code);
    // Literal names fit the 80-character name limit; the suffixed one is 32 + 8 characters.
    for (const { row } of [first, fallback]) expect(String(row.name).length).toBeLessThanOrEqual(80);
    expect("Company policy (policy library) ".length + 8).toBeLessThanOrEqual(80);
  });

  it("backticks every `sensitive` column reference", () => {
    const sql = raw();
    expect(sql).toMatch(/`sensitive`/);
    // Every occurrence of the reserved word is a backticked identifier.
    const bare = [...sql.matchAll(/(^|[^`\w])sensitive([^`\w]|$)/gi)];
    expect(bare).toEqual([]);
  });

  it("Prisma models and the migration list the same columns; the kind ENUM matches hrPolicyKinds", () => {
    for (const table of TABLES) {
      const fields = modelFields(table);
      const columns = columnsOf(createBody(table));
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
    // The kind enum lives in three places; all three agree, in order.
    expect([...hrPolicyKinds]).toEqual(["POLICY", "PRIVACY_NOTICE"]);
    expect(prismaEnum("HrPolicyKind")).toEqual([...hrPolicyKinds]);
    expect(columnsOf(createBody("HrCompanyPolicy")).find((c) => c.name === "kind")?.rest).toBe(`${sqlEnum(hrPolicyKinds)} not null`);
    // The notice text is MEDIUMTEXT (20 000 characters of utf8mb4 overflow a TEXT); the IP fits IPv6.
    expect(columnsOf(createBody("HrCompanyPolicyVersion")).find((c) => c.name === "body")?.rest).toBe("mediumtext null");
    expect(columnsOf(createBody("HrPolicyAcknowledgement")).find((c) => c.name === "ipaddress")?.rest).toBe("varchar(45) null");
  });

  it("TENANT_CLIENT_OMIT hides hrPolicyAcknowledgement.ipAddress", () => {
    const omit = TENANT_CLIENT_OMIT as Record<string, Record<string, boolean>>;
    expect(omit.hrPolicyAcknowledgement).toEqual({ ipAddress: true });
    // Nothing on the policy and version tables is personal; the document omit list is unchanged.
    expect(omit.hrCompanyPolicy).toBeUndefined();
    expect(omit.hrCompanyPolicyVersion).toBeUndefined();
    expect(omit.hrDocument).toEqual({ dataKeyEnc: true, sha256: true, storageKey: true });
    // No new encrypted column: policy files reuse HrDocument.dataKeyEnc.
    for (const table of TABLES) expect(modelFields(table).filter((f) => /(Enc|Idx)$/.test(f.name)).map((f) => f.name), table).toEqual([]);
  });

  it("HrDocument gains expiryRemindedDays and an index on expiresOn", () => {
    const field = modelFields("HrDocument").find((f) => f.name === "expiryRemindedDays");
    expect(field).toMatchObject({ type: "Int", optional: true });
    expect(expectedSqlType(field!)).toBe("tinyint");
    expect(field!.attrs).not.toMatch(/@default/);
    expect(prismaBlock("model", "HrDocument")).toMatch(/@@index\(\[expiresOn\]\)/);
  });
});
