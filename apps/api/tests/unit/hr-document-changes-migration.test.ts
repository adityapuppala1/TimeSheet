/** Migration 20270110100000_hr_document_changes: one switch, two nullable columns with an index, one change kind, each only while missing. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { hrChangeKinds } from "@timesheet/shared";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8").replaceAll("\r\n", "\n");
const file = read("../../prisma/migrations/20270110100000_hr_document_changes/migration.sql");
const sql = file.split("\n").filter((line) => !line.startsWith("--")).join("\n");
const schema = read("../../prisma/schema.prisma");
const model = (name: string) => schema.split(`\nmodel ${name} {\n`)[1].split("\n}")[0];

describe("tenant migration 20270110100000_hr_document_changes", () => {
  it("adds the columns and the index of the models, each behind its own check", () => {
    expect([...sql.matchAll(/ALTER TABLE `(\w+)` ADD COLUMN `(\w+)` ([^']+)'/g)].map((m) => m.slice(1))).toEqual([
      ["HrDocumentType", "allowSeveral", "BOOLEAN NOT NULL DEFAULT false"],
      ["HrDocument", "label", "VARCHAR(60) NULL"],
      ["HrDocument", "proposedFor", "VARCHAR(191) NULL"]
    ]);
    expect(sql).toContain("CREATE INDEX `HrDocument_proposedFor_idx` ON `HrDocument`(`proposedFor`)");
    expect(sql.match(/IF\(@(col|idx|done) = 0,/g)).toHaveLength(5);
    expect(sql.match(/ALTER TABLE|CREATE INDEX/g)).toHaveLength(5);
    expect(model("HrDocumentType")).toMatch(/\n\s+allowSeveral\s+Boolean\s+@default\(false\)/);
    expect(model("HrDocument")).toMatch(/\n\s+label\s+String\?\s+@db\.VarChar\(60\)/);
    expect(model("HrDocument")).toMatch(/\n\s+proposedFor\s+String\?/);
    expect(model("HrDocument")).toContain("@@index([proposedFor])");
  });

  it("appends DOCUMENT_CHANGE last and moves no other kind", () => {
    const kinds = [...sql.match(/MODIFY `kind` ENUM\(([^)]*)\) NOT NULL/)![1].matchAll(/''([A-Z_]+)''/g)].map((m) => m[1]);
    expect(kinds).toEqual([...hrChangeKinds]);
    expect(kinds.at(-1)).toBe("DOCUMENT_CHANGE");
  });

  it("switches several on for the seeded types of R3 only, once, before the last step, and changes nothing else", () => {
    expect(file).toContain("-- @rerunnable");
    expect(sql.match(/^\s*(UPDATE|DELETE|INSERT|DROP|TRUNCATE)\b/gim)).toEqual(["UPDATE"]);
    const update = sql.slice(sql.indexOf("UPDATE"), sql.indexOf(";", sql.indexOf("UPDATE")));
    expect([...update.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1])).toEqual(["DEGREE_CERTIFICATE", "RELIEVING_LETTER", "EXPERIENCE_LETTER", "ACCEPTED_OFFER", "BACKGROUND_REPORT", "ISSUED_"]);
    expect(update).toContain("WHERE @done = 0");
    expect(sql.indexOf("UPDATE")).toBeLessThan(sql.indexOf("MODIFY `kind`"));
  });
});
