/** The part F migration, pinned against schema.prisma so the two cannot drift: additive, re-runnable, and no workspace changes. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";

const NAME = "20270106100000_hr_bulk_resumes_ai_switches";
const read = (path: string) => readFileSync(new URL(`../../prisma/${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const sql = read(`migrations/${NAME}/migration.sql`).split("\n").filter((line) => !line.startsWith("--")).join("\n");
const schema = read("schema.prisma");
const modelLines = (model: string) => schema.split(`\nmodel ${model} {\n`)[1]!.split("\n}")[0]!.split("\n");

describe(`tenant migration ${NAME}`, () => {
  it.each(["HrResumeBatch", "HrResumeBatchItem"])("%s has the model's columns, sizes and indexes", (table) => {
    const body = sql.split(`CREATE TABLE IF NOT EXISTS \`${table}\` (`)[1]!.split("\n)")[0]!.split("\n").map((l) => l.trim());
    const columns = body.filter((l) => l.startsWith("`"));
    const fields = modelLines(table).flatMap((line) => {
      const m = /^ {2}(\w+)\s+\w+(\?)?\s*(.*)$/.exec(line);
      return m ? [{ name: m[1]!, optional: m[2] === "?", size: /@db\.VarChar\((\d+)\)/.exec(m[3]!)?.[1] }] : [];
    });
    expect(columns.map((c) => /`(\w+)`/.exec(c)![1])).toEqual(fields.map((f) => f.name));
    for (const [i, field] of fields.entries()) {
      expect(columns[i]!.includes(" NOT NULL"), columns[i]).toBe(!field.optional);
      if (field.size) expect(columns[i]).toContain(`VARCHAR(${field.size})`);
    }
    expect(body.filter((l) => /^(UNIQUE )?INDEX/.test(l))).toHaveLength(modelLines(table).filter((l) => /^ {2}@@(unique|index)/.test(l)).length);
  });

  it("leaves every workspace as it was: AI greetings stay on, HR data goes where the rest does", () => {
    expect(sql).toContain("ADD COLUMN `celebrationMessagesEnabled` BOOLEAN NOT NULL DEFAULT true");
    expect(sql).toContain("ADD COLUMN `hrDataProviderId` VARCHAR(191) NULL");
    const settings = modelLines("GlobalAISettings").join("\n");
    expect(settings).toMatch(/celebrationMessagesEnabled\s+Boolean\s+@default\(true\)/);
    expect(settings).toMatch(/hrDataProviderId\s+String\?/);
  });

  it("is re-runnable and additive", () => {
    expect(isRerunnable(fileURLToPath(new URL("../../prisma/migrations", import.meta.url)), NAME)).toBe(true);
    expect(sql).not.toMatch(/\b(DROP|DELETE|TRUNCATE|FOREIGN)\b/);
  });
});
