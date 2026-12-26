/**
 * Programme phase 6: the performance migration, pinned against schema.prisma so the two cannot drift, and re-runnable.
 * tests/integration/hr-performance.integration.test.ts runs it again on real MySQL.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";

const NAME = "20261230100000_hrms_performance";
const read = (path: string) => readFileSync(new URL(`../../prisma/${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const sql = read(`migrations/${NAME}/migration.sql`).split("\n").filter((line) => !line.startsWith("--")).join("\n");
const schema = read("schema.prisma");

const TABLES = [...schema.matchAll(/^model (HrPerf\w+|HrImprovement\w+) \{/gm)].map((m) => m[1]);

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
  it("creates the twelve tables and nothing else", () => {
    expect(TABLES).toHaveLength(12);
    expect([...sql.matchAll(/CREATE TABLE IF NOT EXISTS `(\w+)`/g)].map((m) => m[1])).toEqual(TABLES);
  });

  it.each(TABLES)("%s has exactly the model's columns, sizes, unique keys and indexes", (table) => {
    const body = bodyOf(table);
    const model = modelOf(table);
    const columns = body.filter((l) => l.startsWith("`"));
    expect(columns.map((c) => /`(\w+)`/.exec(c)![1])).toEqual(model.fields.map((f) => f.name));
    for (const [i, field] of model.fields.entries()) {
      expect(/ NOT NULL/.test(columns[i]), columns[i]).toBe(!field.optional);
      const size = /@db\.VarChar\((\d+)\)/.exec(field.attrs)?.[1];
      if (size) expect(columns[i]).toContain(`VARCHAR(${size})`);
    }
    const keys = (prefix: string) => body.filter((l) => l.startsWith(prefix)).map((l) => /\(([^)]+)\)$/.exec(l)![1].replaceAll("`", "").split(", ").join("+")).sort();
    expect(keys("UNIQUE INDEX")).toEqual([...model.unique].sort());
    expect(keys("INDEX")).toEqual([...model.index].sort());
  });

  it("has the keys the races rely on", () => {
    expect(modelOf("HrPerfEntry").unique).toEqual(["cycleId+userId"]);
    expect(modelOf("HrPerfReview").unique).toEqual(["entryId+kind"]);
    expect(modelOf("HrPerfPeerRequest").unique).toEqual(["entryId+authorId"]);
    expect(modelOf("HrPerfReminder").unique).toEqual(["cycleId+recipientId+step+day"]);
  });

  it("is re-runnable: every table is guarded, nothing is dropped, no key points at a user, and no grant is needed", () => {
    expect(isRerunnable(fileURLToPath(new URL("../../prisma/migrations", import.meta.url)), NAME)).toBe(true);
    for (const table of TABLES) expect(sql, table).toContain(`TABLE_NAME = '${table}'`);
    expect(sql).not.toMatch(/\b(DROP|DELETE|FOREIGN|TRUNCATE|INSERT|UPDATE)\b/);
  });
});
