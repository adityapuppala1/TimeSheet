/**
 * Programme phase 3: the hiring migration, pinned against schema.prisma so the two cannot drift, and re-runnable. The role and its
 * grants are in hrms-roles.test.ts; tests/integration/hr-hiring.integration.test.ts runs it again on real MySQL.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";

const NAME = "20261227100000_hrms_hiring";
const read = (path: string) => readFileSync(new URL(`../../prisma/${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const sql = read(`migrations/${NAME}/migration.sql`).split("\n").filter((line) => !line.startsWith("--")).join("\n");
const schema = read("schema.prisma");

const TABLES = ["HrHiringSettings", "HrJob", "HrCandidate", "HrApplication", "HrApplicationEvent", "HrCandidateFile", "HrCandidateNotice"];

/** Added by phase 4 (hrms-interviews-offers-migration.test.ts), and for people a job board sent (20270109100000_hr_outside_services_after_sending). */
const LATER = new Set(["HrJob.interviewPlan", "HrApplication.noticeDueAt", "HrApplication.noticeSentAt", "HrApplication.resumeRefused"]);

function modelOf(model: string) {
  const lines = schema.split(`\nmodel ${model} {\n`)[1].split("\n}")[0].split("\n");
  const fields = lines.flatMap((line) => {
    const m = /^ {2}(\w+)\s+(\w+)(\?)?\s*(.*)$/.exec(line);
    return m ? [{ name: m[1], type: m[2], optional: m[3] === "?", attrs: m[4] }] : [];
  });
  const lists = (kind: string) => lines.flatMap((line) => new RegExp(`^ {2}@@${kind}\\(\\[([^\\]]+)\\]`).exec(line)?.[1].split(", ").join("+") ?? []);
  return { fields, unique: [...fields.filter((f) => f.attrs.includes("@unique")).map((f) => f.name), ...lists("unique")], index: lists("index") };
}

const bodyOf = (table: string) => sql.split(`CREATE TABLE IF NOT EXISTS \`${table}\` (`)[1].split("\n  )")[0].split("\n").map((l) => l.trim().replace(/,$/, ""));

describe(`tenant migration ${NAME}`, () => {
  it.each(TABLES)("%s has exactly the model's columns, sizes, unique keys and indexes", (table) => {
    const body = bodyOf(table);
    const model = modelOf(table);
    const columns = body.filter((l) => l.startsWith("`"));
    const fields = model.fields.filter((f) => !LATER.has(`${table}.${f.name}`));
    expect(columns.map((c) => /`(\w+)`/.exec(c)![1])).toEqual(fields.map((f) => f.name));
    for (const [i, field] of fields.entries()) {
      expect(/ NOT NULL/.test(columns[i]), columns[i]).toBe(!field.optional);
      const size = /@db\.VarChar\((\d+)\)/.exec(field.attrs)?.[1];
      if (size) expect(columns[i]).toContain(`VARCHAR(${size})`);
    }
    const keys = (prefix: string) => body.filter((l) => l.startsWith(prefix)).map((l) => /\(([^)]+)\)$/.exec(l)![1].replaceAll("`", "").split(", ").join("+")).sort();
    expect(keys("UNIQUE INDEX")).toEqual([...model.unique].sort());
    expect(keys("INDEX")).toEqual([...model.index].sort());
  });

  it("has the keys the rules rely on", () => {
    expect(modelOf("HrJob").unique).toEqual(expect.arrayContaining(["requisitionId", "slug", "code"]));
    expect(modelOf("HrCandidate").unique).toEqual(["email"]);
    expect(modelOf("HrApplication").unique).toEqual(["activeKey"]);
    expect(modelOf("HrCandidateFile").unique).toEqual(["currentKey"]);
  });

  it("is re-runnable: every table and column is guarded, nothing is dropped, and no key points at a user", () => {
    expect(isRerunnable(fileURLToPath(new URL("../../prisma/migrations", import.meta.url)), NAME)).toBe(true);
    for (const table of TABLES) expect(sql, table).toMatch(new RegExp(`TABLE_NAME = '${table}'\\s*\\);\\s*SET @sql := IF\\(@tbl = 0,\\s*'CREATE TABLE IF NOT EXISTS \`${table}\``));
    expect(sql).toMatch(/TABLE_NAME = 'HrRequisition' AND COLUMN_NAME = 'recruiterId'/);
    expect(sql).toContain("INSERT IGNORE INTO `HrCodeCounter`");
    expect(sql).not.toMatch(/\b(DROP|DELETE|FOREIGN|TRUNCATE)\b/);
  });
});
