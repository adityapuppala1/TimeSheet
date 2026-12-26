/**
 * HRMS phase 3a, Task 1: the `HrDocumentType` and `HrDocument` tables and the 11 seeded types
 * (spec 3.5, C8, C9, section 7; plan 3a D2, D4, D5, D10, D12, D14).
 *
 * WHY THE SQL IS PINNED AGAINST THE PRISMA MODELS AND THE SHARED LISTS: `schema.prisma` types the
 * client, this migration builds the tables on every install, and `@timesheet/shared` is what the web
 * and the API validate with. A column or an enum value in one and not the others is a query that fails
 * on some installs only. The omit list is pinned too: `TENANT_CLIENT_OMIT` is what keeps the wrapped
 * data key, the plaintext hash and the storage path out of every read that does not name them, so a
 * sensitive column added without an omit entry would leak through the first `include`.
 *
 * D4: the uploader's file name is never stored. The only name column is the generated `fileName`.
 * The bytes are not in the database at all: no BLOB column exists.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { hrDocumentCategories, hrDocumentStatuses } from "@timesheet/shared";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";
import { TENANT_CLIENT_OMIT } from "../../src/config/prisma.js";

const NAME = "20261214140000_hrms_documents";
const PRISMA_DIR = path.resolve(fileURLToPath(new URL("../../prisma", import.meta.url)));
const MIGRATIONS_DIR = path.join(PRISMA_DIR, "migrations");
const TABLES = ["HrDocumentType", "HrDocument"] as const;
/** Later migrations that add `HrDocument` columns and indexes with their own guarded DDL (and pin them in
 *  their own tests): `expiryRemindedDays` and the `expiresOn` index (plan 3b D9, hrms-policies-migration.test.ts),
 *  and the `preJoinerId` index (plan 4b D12, the 3a carry-over; hrms-pre-joiners-migration.test.ts), and `expiryReminderAttempts` (gap fix D2, the bounded
 *  reminder retries; 20261216130000_hrms_gap_fixes_documents). The column and index checks below read the UNION of these migrations, so the model still has to match the SQL. */
const LATER = ["20261214150000_hrms_policies_expiry", "20261215120000_hrms_pre_joiners", "20261216130000_hrms_gap_fixes_documents", "20261222100000_hrms_document_versions", "20270110100000_hr_document_changes"];

/** `--` comments stripped (they describe the very SQL being matched), case kept. Read lazily so a
 *  missing file fails these tests by name rather than the whole suite at collection. */
const raw = () =>
  readFileSync(path.join(MIGRATIONS_DIR, NAME, "migration.sql"), "utf8")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");
const code = () => raw().toLowerCase();
const laterCode = () =>
  LATER.map((name) => readFileSync(path.join(MIGRATIONS_DIR, name, "migration.sql"), "utf8"))
    .join("\n")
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

const ENUMS: Record<string, readonly string[]> = { HrDocumentCategory: hrDocumentCategories, HrDocumentStatus: hrDocumentStatuses };

/** A MySQL ENUM(...) as it reads inside the PREPAREd CREATE (quotes doubled), lower-cased as in `code()`. */
const sqlEnum = (values: readonly string[]) => "enum(" + values.map((v) => "''" + v.toLowerCase() + "''").join(", ") + ")";

/** The MySQL column type Prisma expects for a model field, lower-cased as in `code()`. Throws on a
 *  shape it does not know, so a new kind of field has to be mapped here rather than skipped. */
function expectedSqlType(field: { name: string; type: string; attrs: string }): string {
  const native = field.attrs.match(/@db\.(\w+)(?:\((\d+)\))?/);
  if (native) {
    const [, kind, size] = native;
    if (kind === "VarChar" && size) return `varchar(${size})`;
    if (kind === "Char" && size) return `char(${size})`;
    if (kind === "Text" && !size) return "text";
    if (kind === "Date" && !size) return "date";
    if (kind === "TinyInt" && !size) return "tinyint";
    throw new Error(`${field.name}: unmapped native type @db.${kind}${size ?? ""}`);
  }
  if (field.type in ENUMS) return sqlEnum(prismaEnum(field.type));
  switch (field.type) {
    case "String":
      return "varchar(191)";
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

const columnsOf = (body: string) => [...body.matchAll(/^\s*`(\w+)`\s+([^\n]*?),?$/gm)].map((m) => ({ name: m[1], rest: m[2] }));

/** The columns `table` has once every migration ran: its CREATE TABLE here plus the later guarded ADD COLUMNs. */
const allColumnsOf = (table: string) => [
  ...columnsOf(createBody(table)),
  ...[...laterCode().matchAll(new RegExp(`'alter table \`${table.toLowerCase()}\` add column \`(\\w+)\` ([^']*)'`, "g"))].map((m) => ({ name: m[1], rest: m[2] }))
];
/** The index lines of `table` once every migration ran: its CREATE TABLE body plus the later guarded CREATE INDEXes,
 *  each in the CREATE TABLE form ("index `name`(`col`, ...)"). */
const allIndexText = (table: string) =>
  [
    createBody(table),
    ...[...laterCode().matchAll(new RegExp(`'create index (\`\\w+\`) on \`${table.toLowerCase()}\`(\\([^)]*\\))'`, "g"))].map((m) => `index ${m[1]}${m[2]}`)
  ].join("\n");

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
  statement: string;
  guardCode: string;
  guardName: string;
  row: Record<string, string | boolean | number | null>;
}

/** Every INSERT into HrDocumentType, parsed: its column list, its SELECT values and its NOT EXISTS keys. */
function seeds(): SeedRow[] {
  const statements = raw()
    .split(";")
    .map((s) => s.trim())
    .filter((s) => /^insert\s+into\s/i.test(s));
  return statements.map((statement) => {
    const match = statement.match(
      /^INSERT INTO `HrDocumentType` \(([^)]*)\)\s+SELECT ([\s\S]*?)\s+FROM DUAL\s+WHERE NOT EXISTS \(SELECT 1 FROM `HrDocumentType` WHERE `code` = '([A-Z_]+)' OR `name` = '((?:[^']|'')*)'\)$/
    );
    expect(match, `INSERT is not INSERT ... SELECT ... FROM DUAL WHERE NOT EXISTS (code OR name): ${statement.slice(0, 120)}`).not.toBeNull();
    const [, columnList, valueList, guardCode, guardName] = match!;
    const columns = columnList.split(",").map((c) => c.trim().replace(/`/g, ""));
    const values = splitSqlValues(valueList).map(literal);
    expect(values, statement.slice(0, 120)).toHaveLength(columns.length);
    return { statement, guardCode, guardName: guardName.replaceAll("''", "'"), row: Object.fromEntries(columns.map((c, i) => [c, values[i]])) };
  });
}

const AADHAAR_NOTICE = "Upload a masked Aadhaar only, showing just the last 4 digits. TimeSphere must never hold a full Aadhaar number.";

/** The plan's seed table: code, name, category, sensitive, employeeCanUpload, requiresVerification, hasExpiry, maskedCopyOnly. */
const PLAN_SEEDS: Array<[string, string, string, boolean, boolean, boolean, boolean, boolean]> = [
  ["PAN_CARD", "PAN card", "IDENTITY", true, true, true, false, false],
  ["AADHAAR_MASKED", "Aadhaar (masked copy)", "IDENTITY", true, true, true, false, true],
  ["PASSPORT", "Passport", "IDENTITY", true, true, true, true, false],
  ["ADDRESS_PROOF", "Address proof", "ADDRESS", false, true, true, false, false],
  ["DEGREE_CERTIFICATE", "Degree certificate", "EDUCATION", false, true, true, false, false],
  ["OFFER_LETTER", "Offer letter", "EMPLOYMENT", false, false, false, false, false],
  ["APPOINTMENT_LETTER", "Appointment letter", "EMPLOYMENT", false, false, false, false, false],
  ["RELIEVING_LETTER", "Relieving letter (previous employer)", "EMPLOYMENT", false, true, true, false, false],
  ["EXPERIENCE_LETTER", "Experience letter (previous employer)", "EMPLOYMENT", false, true, true, false, false],
  ["NDA", "Signed NDA", "EMPLOYMENT", false, false, false, false, false],
  ["MEDICAL_FITNESS", "Medical fitness certificate", "MEDICAL", true, true, true, false, false]
];

describe(`tenant migration ${NAME}`, () => {
  it("is marked @rerunnable", () => {
    expect(isRerunnable(MIGRATIONS_DIR, NAME)).toBe(true);
  });

  it("creates HrDocumentType and HrDocument only behind information_schema.TABLES guards, IF NOT EXISTS, with the house charset", () => {
    const sql = code();
    for (const table of TABLES) {
      const lower = table.toLowerCase();
      expect(sql).toMatch(new RegExp(`information_schema\\.tables\\s+where\\s+table_schema\\s*=\\s*database\\(\\)\\s+and\\s+table_name\\s*=\\s*'${lower}'\\s*\\)`));
      expect(sql).toMatch(new RegExp(`set @sql := if\\(@tbl = 0,\\s*'create table if not exists \`${lower}\` \\(`));
    }
    expect(sql.match(/\) default character set utf8mb4 collate utf8mb4_unicode_ci'/g)).toHaveLength(2);
    // One guarded statement per DDL, each executed through PREPARE: no bare DDL a re-run would meet twice.
    expect(sql.match(/create table/g)).toHaveLength(2);
    expect(sql.match(/prepare stmt from @sql;\s*execute stmt;\s*deallocate prepare stmt;/g)).toHaveLength(2);
    expect(sql).not.toMatch(/alter table|create index|drop |delete |update /);
    // The type table is created before its seeds, and the seeds come after both tables.
    expect(sql.indexOf("create table if not exists `hrdocumenttype`")).toBeLessThan(sql.indexOf("insert into"));
    expect(sql.lastIndexOf("create table")).toBeLessThan(sql.indexOf("insert into"));
  });

  it("declares no foreign keys", () => {
    expect(code()).not.toMatch(/foreign key|references|constraint/);
    for (const table of TABLES) expect(prismaBlock("model", table)).not.toMatch(/@relation/);
  });

  it("every INSERT is INSERT ... SELECT ... WHERE NOT EXISTS keyed on the code (or the name)", () => {
    const rows = seeds();
    expect(rows).toHaveLength(11);
    expect(code().match(/insert into/g)).toHaveLength(11);
    for (const { row, guardCode, guardName } of rows) {
      // The guard names the very row it inserts, so a re-run (or an admin's rename) meets its own output.
      expect(guardCode).toBe(row.code);
      expect(guardName).toBe(row.name);
      expect(row.id).toBe("UUID()");
      expect(row.updatedAt).toBe("CURRENT_TIMESTAMP(3)");
    }
  });

  it("seeds exactly the 11 codes of the plan table, MEDICAL_FITNESS as MEDICAL + sensitive, AADHAAR_MASKED with maskedCopyOnly", () => {
    const rows = seeds().map((s) => s.row);
    expect(rows.map((r) => r.code)).toEqual(PLAN_SEEDS.map((s) => s[0]));
    PLAN_SEEDS.forEach(([codeValue, name, category, sensitive, employeeCanUpload, requiresVerification, hasExpiry, maskedCopyOnly], index) => {
      expect(rows[index], codeValue).toMatchObject({
        code: codeValue,
        name,
        category,
        sensitive,
        employeeCanUpload,
        requiresVerification,
        hasExpiry,
        maskedCopyOnly,
        retentionYearsAfterExit: 8,
        sortOrder: (index + 1) * 10
      });
      expect(hrDocumentCategories as readonly string[]).toContain(category);
      expect(String(name).length).toBeLessThanOrEqual(80);
      expect(String(codeValue).length).toBeLessThanOrEqual(40);
      // D5: a MEDICAL type is always sensitive.
      if (category === "MEDICAL") expect(sensitive).toBe(true);
    });
    const aadhaar = rows.find((r) => r.code === "AADHAAR_MASKED")!;
    expect(aadhaar.uploadNotice).toBe(AADHAAR_NOTICE);
    for (const row of rows.filter((r) => r.code !== "AADHAAR_MASKED")) expect(row.uploadNotice ?? null, String(row.code)).toBeNull();
    expect(rows.find((r) => r.code === "MEDICAL_FITNESS")).toMatchObject({ category: "MEDICAL", sensitive: true });
    expect(rows.filter((r) => r.maskedCopyOnly === true).map((r) => r.code)).toEqual(["AADHAAR_MASKED"]);
  });

  it("has no column for an uploader's original file name", () => {
    const columns = columnsOf(createBody("HrDocument"));
    const nameish = columns.filter((c) => /name|original|upload(ed)?file|client/.test(c.name) && c.name !== "uploadedbyid");
    expect(nameish).toEqual([{ name: "filename", rest: "varchar(120) not null" }]);
    expect(code()).not.toMatch(/original(file)?name|clientname|uploadname/);
    expect(modelFields("HrDocument").filter((f) => /name|original/i.test(f.name)).map((f) => f.name)).toEqual(["fileName"]);
    // The bytes are not in the database.
    expect(code()).not.toMatch(/\b(long|medium|tiny)?blob\b|varbinary|\bbinary\(/);
  });

  it("the Prisma models and the migration list the same columns, and the ENUM values match the shared lists", () => {
    for (const table of TABLES) {
      // hiddenFromPerson came with 20261229100000_hrms_joining (hrms-joining-migration.test.ts).
      const fields = modelFields(table).filter((f) => f.name !== "hiddenFromPerson");
      // A STORED generated column is the database's own (Prisma cannot model it): checked on its own below.
      const columns = allColumnsOf(table).filter((c) => !/ as \(/.test(c.rest));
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
    // The enums live in three places; all three agree, in order.
    expect(prismaEnum("HrDocumentCategory")).toEqual([...hrDocumentCategories]);
    expect(prismaEnum("HrDocumentStatus")).toEqual([...hrDocumentStatuses]);
    expect(columnsOf(createBody("HrDocumentType")).find((c) => c.name === "category")?.rest).toBe(
      `${sqlEnum(hrDocumentCategories)} not null`
    );
    expect(columnsOf(createBody("HrDocument")).find((c) => c.name === "status")?.rest).toBe(
      `${sqlEnum(hrDocumentStatuses)} not null`
    );

    // Keys and indexes follow the models' @id / @unique / @@index.
    const typeBody = createBody("HrDocumentType");
    expect(typeBody).toMatch(/primary key \(`id`\)/);
    expect(typeBody).toContain("unique index `hrdocumenttype_code_key`(`code`)");
    expect(typeBody).toContain("unique index `hrdocumenttype_name_key`(`name`)");
    expect(typeBody).toContain("index `hrdocumenttype_archivedat_sortorder_idx`(`archivedat`, `sortorder`)");
    expect(typeBody.match(/\bindex `/g)).toHaveLength(3);

    expect(createBody("HrDocument")).toMatch(/primary key \(`id`\)/);
    const docBody = allIndexText("HrDocument");
    const docIndexes = [...prismaBlock("model", "HrDocument").matchAll(/@@index\(\[([^\]]+)\]\)/g)].map((m) => m[1].split(",").map((s) => s.trim()));
    expect(docIndexes).toEqual([["versionGroupId", "version"], ["proposedFor"], ["userId", "deletedAt"], ["status", "deletedAt", "createdAt"], ["typeId"], ["userId", "typeId", "sha256"], ["purgedAt"], ["expiresOn"], ["preJoinerId"]]);
    for (const cols of docIndexes) {
      const name = `hrdocument_${cols.map((c) => c.toLowerCase()).join("_")}_idx`;
      const quoted = cols.map((c) => "`" + c.toLowerCase() + "`").join(", ");
      expect(docBody).toContain(`index \`${name}\`(${quoted})`);
    }
    expect(docBody.match(/\bindex `/g)).toHaveLength(docIndexes.length);
    expect(docBody).not.toMatch(/unique index/);
    // Round 3: one current row per version group, enforced by a generated column + UNIQUE index (not in the Prisma model).
    expect(allColumnsOf("HrDocument").find((c) => c.name === "currentgroupkey")?.rest).toBe("varchar(191) as (if(`iscurrent`, `versiongroupid`, null)) stored");
    expect(laterCode()).toContain("'create unique index `hrdocument_currentgroupkey_key` on `hrdocument`(`currentgroupkey`)'");
    expect(modelFields("HrDocument").map((f) => f.name)).not.toContain("currentGroupKey");
    // The id is generated by the service before the file is written (the AAD needs it): no default.
    expect(modelFields("HrDocument").find((f) => f.name === "id")?.attrs).not.toMatch(/@default/);
  });

  it("TENANT_CLIENT_OMIT hides dataKeyEnc, sha256 and storageKey", () => {
    const omit = (TENANT_CLIENT_OMIT as Record<string, Record<string, boolean>>).hrDocument;
    expect(omit).toEqual({ dataKeyEnc: true, sha256: true, storageKey: true });
    // Every *Enc column of the model is in the list, so a later one cannot slip past.
    for (const field of modelFields("HrDocument").filter((f) => /(Enc|Idx)$/.test(f.name))) expect(omit[field.name], field.name).toBe(true);
    // Nothing on the type table is secret.
    expect((TENANT_CLIENT_OMIT as Record<string, unknown>).hrDocumentType).toBeUndefined();
  });
});
