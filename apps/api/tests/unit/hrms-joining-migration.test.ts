/**
 * Programme phase 5: the joining and assets migration, pinned against schema.prisma so the two cannot drift, and re-runnable.
 * tests/integration/hr-joining.integration.test.ts runs it again on real MySQL.
 */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";

const NAME = "20261229100000_hrms_joining";
const read = (path: string) => readFileSync(new URL(`../../prisma/${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const sql = read(`migrations/${NAME}/migration.sql`).split("\n").filter((line) => !line.startsWith("--")).join("\n");
const schema = read("schema.prisma");
const TABLES = [
  "HrJoinerLink",
  "HrJoinerPortal",
  "HrJoinerDetails",
  "HrJoinerPolicyRead",
  "HrJoinerQuestion",
  "HrDocumentHint",
  "HrJoiningPlan",
  "HrBackgroundCheck",
  "HrLetter",
  "HrJoiningSettings",
  "HrImageModelCheck",
  "HrAssetSettings",
  "HrAssetType",
  "HrAsset",
  "HrAssetIssue",
  "HrAssetEvent"
];
/** What the follow-up migration added: not in the first one's tables. */
const FOLLOW_UP = "20261231200000_hrms_joining_followup";
const LATER = [
  ["HrJoinerPortal", "accessEndedAt", "DATETIME(3) NULL"],
  ["HrJoinerDetails", "attempts", "INTEGER NOT NULL DEFAULT 0"],
  ["HrLetter", "filingTriedAt", "DATETIME(3) NULL"]
];
const COLUMNS = [
  ["HrChecklistTemplateTask", "action", "VARCHAR(24) NULL"],
  ["HrChecklistTask", "action", "VARCHAR(24) NULL"],
  ["HrDocumentType", "hiddenFromPerson", "BOOLEAN NOT NULL DEFAULT false"],
  ["EmployeeProfile", "parentName", "VARCHAR(120) NULL"],
  ["EmployeeProfile", "skillCategory", "VARCHAR(16) NULL"],
  ["EmployeeProfile", "esiEnc", "TEXT NULL"],
  ["EmployeeProfile", "esiLast4", "VARCHAR(4) NULL"]
];

function modelOf(model: string) {
  const lines = schema.split(`\nmodel ${model} {\n`)[1].split("\n}")[0].split("\n");
  const fields = lines.flatMap((line) => {
    const [name = "", type = "", ...attrs] = line.trim().split(/ +/);
    return /^[a-zA-Z]/.test(name) ? [{ name, type: type.replace("?", ""), optional: type.endsWith("?"), attrs: attrs.join(" ") }] : [];
  });
  const lists = (kind: string) => lines.flatMap((line) => new RegExp(`^ {2}@@${kind}\\(\\[([^\\]]+)\\]`).exec(line)?.[1].split(", ").join("+") ?? []);
  return { fields, unique: [...fields.filter((f) => f.attrs.includes("@unique")).map((f) => f.name), ...lists("unique")], index: lists("index") };
}
type Field = ReturnType<typeof modelOf>["fields"][number];
const TYPES: Record<string, string> = { DateTime: "DATETIME(3)", Boolean: "BOOLEAN", Int: "INTEGER", Json: "JSON" };
function typeOf(f: Field): string {
  const size = /@db\.VarChar\((\d+)\)/.exec(f.attrs)?.[1];
  const native = /@db\.(Date|Text|MediumText)\b/.exec(f.attrs)?.[1].toUpperCase();
  const type = size ? `VARCHAR(${size})` : (native ?? TYPES[f.type]);
  return `\`${f.name}\` ${type} ${f.optional ? "NULL" : "NOT NULL"}`;
}
const bodyOf = (table: string) => sql.split(`CREATE TABLE IF NOT EXISTS \`${table}\` (`)[1].split("\n  )")[0].split("\n").map((l) => l.trim().replace(/,$/, ""));

describe(`tenant migration ${NAME}`, () => {
  it("comes after phase 4's", () => {
    const all = readdirSync(new URL("../../prisma/migrations", import.meta.url)).filter((n) => /^\d{14}_/.test(n)).sort();
    expect(all.indexOf(NAME)).toBeGreaterThan(all.indexOf("20261228100000_hrms_interviews_offers"));
  });

  it.each(TABLES)("%s has exactly the model's columns, types, unique keys and indexes", (table) => {
    const body = bodyOf(table);
    const model = modelOf(table);
    expect(body.filter((l) => l.startsWith("`")).map((l) => l.split(" DEFAULT ")[0])).toEqual(model.fields.filter((f) => !LATER.some(([t, column]) => t === table && column === f.name)).map(typeOf));
    const keys = (prefix: string) => body.filter((l) => l.startsWith(prefix)).map((l) => l.slice(l.indexOf("(") + 1, -1).replaceAll("`", "").split(", ").join("+")).sort();
    expect(keys("UNIQUE INDEX")).toEqual([...model.unique].sort());
    expect(keys("INDEX")).toEqual([...model.index].sort());
  });

  it("has the keys the races rely on", () => {
    expect(modelOf("HrJoinerLink").unique).toEqual(["tokenHash"]);
    expect(modelOf("HrJoinerDetails").unique).toEqual(["userId"]);
    expect(modelOf("HrLetter").unique).toEqual(["draftKey", "code+version"]);
    expect(modelOf("HrAsset").unique).toEqual(["code", "serialKey"]);
    expect(modelOf("HrAssetIssue").unique).toEqual(["openKey"]);
  });

  it("is additive and re-runnable: every table and column is guarded, nothing is dropped or updated, and no key points at a user", () => {
    expect(isRerunnable(fileURLToPath(new URL("../../prisma/migrations", import.meta.url)), NAME)).toBe(true);
    for (const table of TABLES) expect(sql, table).toMatch(new RegExp(`TABLE_NAME = '${table}'\\s*\\);\\s*SET @sql := IF\\(@tbl = 0,\\s*'CREATE TABLE IF NOT EXISTS \`${table}\``));
    for (const [table, column, type] of COLUMNS) {
      expect(sql).toMatch(new RegExp(`TABLE_NAME = '${table}' AND COLUMN_NAME = '${column}'\\s*\\);\\s*SET @sql := IF\\(@col = 0,`));
      expect(sql).toContain(`ADD COLUMN \`${column}\` ${type}'`);
    }
    // The change kind is appended: no stored value moves.
    expect(sql).toContain("''RETENTION_ERASE'', ''JOINING_DETAILS'') NOT NULL'");
    expect(sql.match(/\bMODIFY\b/g)).toHaveLength(1);
    expect(sql).not.toMatch(/\b(DROP|DELETE|FOREIGN|TRUNCATE)\b/);
    // What it updates is the standard templates, and only while nobody has edited them.
    for (const statement of sql.split(";").filter((s) => s.split("\n").some((line) => line.trimStart().startsWith("UPDATE ")))) expect(statement).toMatch(/`version` = 1|template/i);
  });
});

describe(`tenant migration ${FOLLOW_UP}`, () => {
  const later = read(`migrations/${FOLLOW_UP}/migration.sql`).split("\n").filter((line) => !line.startsWith("--")).join("\n");

  it("adds the model's columns, each guarded, and does nothing else", () => {
    expect(isRerunnable(fileURLToPath(new URL("../../prisma/migrations", import.meta.url)), FOLLOW_UP)).toBe(true);
    for (const [table, column, type] of LATER) {
      expect(typeOf(modelOf(table).fields.find((f) => f.name === column)!)).toBe(`\`${column}\` ${type.split(" DEFAULT ")[0]}`);
      expect(later).toMatch(new RegExp(`TABLE_NAME = '${table}' AND COLUMN_NAME = '${column}'\\s*\\);\\s*SET @sql := IF\\(@col = 0,`));
      expect(later).toContain(`'ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` ${type}'`);
    }
    expect(later.match(/ALTER TABLE/g)).toHaveLength(LATER.length);
    expect(later).not.toMatch(/\b(DROP|DELETE|UPDATE|INSERT|MODIFY|CREATE|TRUNCATE)\b/);
  });
});
