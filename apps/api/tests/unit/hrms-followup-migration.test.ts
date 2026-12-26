/** Migration 20270103100000_hrms_followup: two nullable columns, added only while they are missing, and no data change. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8").replaceAll("\r\n", "\n");
const sql = read("../../prisma/migrations/20270103100000_hrms_followup/migration.sql");
const schema = read("../../prisma/schema.prisma");
const model = (name: string) => schema.split(`\nmodel ${name} {\n`)[1].split("\n}")[0];

describe("tenant migration 20270103100000_hrms_followup", () => {
  it("adds the two columns of the models, both nullable, each behind its own check", () => {
    expect([...sql.matchAll(/ALTER TABLE `(\w+)` ADD COLUMN `(\w+)` (\w+) NULL/g)].map((m) => m.slice(1))).toEqual([
      ["LeaveRequest", "countedDays", "JSON"],
      ["HrChangeRequest", "decisionNoteEnc", "TEXT"]
    ]);
    expect(sql.match(/IF\(@col = 0,/g)).toHaveLength(2);
    expect(model("LeaveRequest")).toMatch(/\n\s+countedDays\s+Json\?/);
    expect(model("HrChangeRequest")).toMatch(/\n\s+decisionNoteEnc\s+String\?\s+@db\.Text/);
  });

  it("can run twice and changes no data", () => {
    expect(sql).toContain("-- @rerunnable");
    expect(sql).not.toMatch(/^\s*(UPDATE|DELETE|INSERT|DROP|TRUNCATE)\b/im);
  });
});
