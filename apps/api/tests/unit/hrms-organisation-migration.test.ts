/**
 * Programme phase 1: the organisation migration. Pinned against schema.prisma (which types the client) so the two cannot drift, and
 * re-runnable: every table and column sits behind its own information_schema guard. tests/integration/hr-organisation.integration.test.ts
 * runs it twice on real MySQL.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";

const read = (path: string) => readFileSync(new URL(`../../prisma/${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const file = read("migrations/20261225100000_hrms_organisation/migration.sql");
const sql = file.split("\n").filter((line) => !line.startsWith("--")).join("\n");
const schema = read("schema.prisma");

const TABLES = ["HrDepartment", "HrGrade", "HrDesignation", "HrOrgText", "HrNumberSeries", "HrApprovalChain"];
const ADDED = [["HrmsSettings", "aiFeatures"], ["HrPreJoiner", "employeeCodeReason"]] as const;

function fieldsOf(model: string) {
  const body = schema.split(`\nmodel ${model} {\n`)[1].split("\n}")[0];
  return body.split("\n").flatMap((line) => {
    const m = /^ {2}(\w+)\s+(\w+)(\?)?\s*(.*)$/.exec(line);
    return m ? [{ name: m[1], type: m[2], optional: m[3] === "?", attrs: m[4] }] : [];
  });
}

function sqlTypeOf(f: ReturnType<typeof fieldsOf>[number]): string {
  const size = /@db\.VarChar\((\d+)\)/.exec(f.attrs)?.[1];
  if (size) return `VARCHAR(${size})`;
  const type = { DateTime: "DATETIME(3)", Boolean: "BOOLEAN", Int: "INTEGER", Json: "JSON" }[f.type];
  if (!type) throw new Error(`${f.name}: unmapped type ${f.type}`);
  return type;
}

const defaultOf = (attrs: string) => (attrs.includes("@default(now())") ? " DEFAULT CURRENT_TIMESTAMP(3)" : attrs.includes("@default(false)") ? " DEFAULT false" : "");
const bodyOf = (table: string) => sql.split(`CREATE TABLE IF NOT EXISTS \`${table}\` (`)[1].split("\n  )")[0];

describe("tenant migration 20261225100000_hrms_organisation", () => {
  it.each(TABLES)("%s has exactly the model's columns, types, nullability and defaults", (table) => {
    const columns = bodyOf(table)
      .split("\n")
      .filter((l) => l.trim().startsWith("`"))
      .map((l) => l.trim().replace(/,$/, "").replace(" CHARACTER SET utf8mb4 COLLATE utf8mb4_bin", ""));
    expect(columns).toEqual(fieldsOf(table).map((f) => `\`${f.name}\` ${sqlTypeOf(f)} ${f.optional ? "NULL" : "NOT NULL"}${defaultOf(f.attrs)}`));
  });

  it("has the keys the rules rely on, and compares the two text keys exactly", () => {
    expect(bodyOf("HrDepartment")).toContain("UNIQUE INDEX `HrDepartment_code_key`(`code`)");
    expect(bodyOf("HrGrade")).toContain("UNIQUE INDEX `HrGrade_nameKey_key`(`nameKey`)");
    expect(bodyOf("HrOrgText")).toContain("UNIQUE INDEX `HrOrgText_kind_textKey_key`(`kind`, `textKey`)");
    expect(bodyOf("HrOrgText")).toContain("INDEX `HrOrgText_targetId_idx`(`targetId`)");
    expect(bodyOf("HrNumberSeries")).toContain("PRIMARY KEY (`scope`)");
    expect(bodyOf("HrApprovalChain")).toContain("PRIMARY KEY (`kind`)");
    expect(sql.match(/`(textKey|nameKey)` VARCHAR\(191\) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin/g)).toHaveLength(2);
    expect(sql.match(/\) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci'/g)).toHaveLength(TABLES.length);
  });

  it("is re-runnable: every statement is guarded, and nothing is dropped, seeded or rewritten", () => {
    expect(isRerunnable(fileURLToPath(new URL("../../prisma/migrations", import.meta.url)), "20261225100000_hrms_organisation")).toBe(true);
    for (const table of TABLES) expect(sql, table).toMatch(new RegExp(`TABLE_NAME = '${table}'\\s*\\);\\s*SET @sql := IF\\(@tbl = 0,\\s*'CREATE TABLE IF NOT EXISTS \`${table}\``));
    for (const [table, column] of ADDED) {
      expect(sql, column).toMatch(new RegExp(`TABLE_NAME = '${table}' AND COLUMN_NAME = '${column}'\\s*\\);\\s*SET @sql := IF\\(@col = 0,\\s*'ALTER TABLE \`${table}\` ADD COLUMN \`${column}\` [A-Z0-9()]+ NULL'`));
      const field = fieldsOf(table).find((f) => f.name === column)!;
      expect(field.optional).toBe(true);
      expect(sql).toContain(`ADD COLUMN \`${column}\` ${sqlTypeOf(field)} NULL`);
    }
    expect(sql).not.toMatch(/\b(DROP|INSERT|UPDATE|DELETE|MODIFY|CHANGE|FOREIGN)\b/);
  });
});
