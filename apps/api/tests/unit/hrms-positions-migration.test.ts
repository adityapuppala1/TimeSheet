/**
 * Programme phase 2: the positions migration, pinned against schema.prisma so the two cannot drift, and re-runnable.
 * tests/integration/hr-positions.integration.test.ts runs it again on real MySQL.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";

const NAME = "20261226100000_hrms_positions";
const read = (path: string) => readFileSync(new URL(`../../prisma/${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const sql = read(`migrations/${NAME}/migration.sql`).split("\n").filter((line) => !line.startsWith("--")).join("\n");
const schema = read("schema.prisma");

const TABLES = ["HrCodeCounter", "HrPosition", "HrHeadcountPlan", "HrRequisition", "HrApprovalRequest", "HrApprovalStep"];
/** Added by phase 3 (hrms-hiring-migration.test.ts) and phase 4 (hrms-interviews-offers-migration.test.ts). */
const LATER = new Set(["HrRequisition.recruiterId", "HrRequisition.budgetEnc"]);
const SETTINGS = ["positionsEnabled", "hiringEnabled", "positionRequired", "overBudgetRule"];

function modelOf(model: string) {
  const lines = schema.split(`\nmodel ${model} {\n`)[1].split("\n}")[0].split("\n");
  const fields = lines.flatMap((line) => {
    const m = /^ {2}(\w+)\s+(\w+)(\?)?\s*(.*)$/.exec(line);
    return m ? [{ name: m[1], type: m[2], optional: m[3] === "?", attrs: m[4] }] : [];
  });
  const lists = (kind: string) => lines.flatMap((line) => new RegExp(`^ {2}@@${kind}\\(\\[([^\\]]+)\\]`).exec(line)?.[1].split(", ").join("+") ?? []);
  return { fields, unique: [...fields.filter((f) => f.attrs.includes("@unique")).map((f) => f.name), ...lists("unique")], index: lists("index") };
}
type Field = ReturnType<typeof modelOf>["fields"][number];

const TYPES: Record<string, string> = { DateTime: "DATETIME(3)", Boolean: "BOOLEAN", Int: "INTEGER", Json: "JSON" };
function columnOf(f: Field): string {
  const size = /@db\.VarChar\((\d+)\)/.exec(f.attrs)?.[1];
  const native = /@db\.(Date|Text)\b/.exec(f.attrs)?.[1].toUpperCase();
  const type = (size && `VARCHAR(${size})`) || native || TYPES[f.type];
  const defaults: [string, string][] = [["@default(now())", " DEFAULT CURRENT_TIMESTAMP(3)"], ["@default(false)", " DEFAULT false"], ['@default("ANYONE")', " DEFAULT ''ANYONE''"]];
  return `\`${f.name}\` ${type} ${f.optional ? "NULL" : "NOT NULL"}${defaults.find(([attr]) => f.attrs.includes(attr))?.[1] ?? ""}`;
}
const bodyOf = (table: string) => sql.split(`CREATE TABLE IF NOT EXISTS \`${table}\` (`)[1].split("\n  )")[0].split("\n").map((l) => l.trim().replace(/,$/, ""));

describe(`tenant migration ${NAME}`, () => {
  it.each(TABLES)("%s has exactly the model's columns, unique keys and indexes", (table) => {
    const body = bodyOf(table);
    const model = modelOf(table);
    expect(body.filter((l) => l.startsWith("`"))).toEqual(model.fields.filter((f) => !LATER.has(`${table}.${f.name}`)).map(columnOf));
    const keys = (prefix: string) => body.filter((l) => l.startsWith(prefix)).map((l) => /\(([^)]+)\)$/.exec(l)![1].replaceAll("`", "").split(", ").join("+")).sort();
    expect(keys("UNIQUE INDEX")).toEqual([...model.unique].sort());
    expect(keys("INDEX")).toEqual(model.index.filter((i) => !LATER.has(`${table}.${i}`)).sort());
  });

  it("has the keys the rules rely on: one holder, one open requisition, one pending approval", () => {
    expect(modelOf("HrPosition").unique).toContain("holderId");
    expect(modelOf("HrRequisition").unique).toContain("openKey");
    expect(modelOf("HrApprovalRequest").unique).toContain("openKey");
    expect(sql.match(/\) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci'/g)).toHaveLength(TABLES.length);
  });

  it("is re-runnable: every statement is guarded, the counters are never reset, and nothing else is written", () => {
    expect(isRerunnable(fileURLToPath(new URL("../../prisma/migrations", import.meta.url)), NAME)).toBe(true);
    for (const table of TABLES) expect(sql, table).toMatch(new RegExp(`TABLE_NAME = '${table}'\\s*\\);\\s*SET @sql := IF\\(@tbl = 0,\\s*'CREATE TABLE IF NOT EXISTS \`${table}\``));
    const settings = modelOf("HrmsSettings").fields;
    for (const column of SETTINGS) {
      expect(sql, column).toMatch(new RegExp(`TABLE_NAME = 'HrmsSettings' AND COLUMN_NAME = '${column}'\\s*\\);\\s*SET @sql := IF\\(@col = 0,`));
      expect(sql).toContain(`ADD COLUMN ${columnOf(settings.find((f) => f.name === column)!)}'`);
    }
    expect(sql.match(/\bINSERT\b[^;]*/g)).toEqual(["INSERT IGNORE INTO `HrCodeCounter` (`scope`, `nextNumber`) VALUES ('POSITION', 1), ('REQUISITION', 1)"]);
    expect(sql).not.toMatch(/\b(DROP|UPDATE|DELETE|MODIFY|CHANGE|FOREIGN)\b/);
  });
});
