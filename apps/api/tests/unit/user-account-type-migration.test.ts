/** Migration 20270104100000_user_account_type: the account tag, added only while it is missing, and service accounts tagged SYSTEM. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const read = (path: string) => readFileSync(fileURLToPath(new URL(path, import.meta.url)), "utf8").replaceAll("\r\n", "\n");
const sql = read("../../prisma/migrations/20270104100000_user_account_type/migration.sql");
const schema = read("../../prisma/schema.prisma");
const model = (name: string) => schema.split(`\nmodel ${name} {\n`)[1].split("\n}")[0];

describe("tenant migration 20270104100000_user_account_type", () => {
  it("adds one column, behind its own check, with the values and the default of the schema", () => {
    expect(sql.match(/ALTER TABLE/g)).toHaveLength(1);
    expect(sql).toContain("IF(@col = 0,");
    expect(sql).toContain("ENUM(''EMPLOYEE'', ''EXTERNAL'', ''SYSTEM'') NOT NULL DEFAULT ''EMPLOYEE''");
    expect(schema).toMatch(/enum AccountType \{\n\s+EMPLOYEE\n\s+EXTERNAL\n\s+SYSTEM\n\}/);
    expect(model("User")).toMatch(/\n\s+accountType\s+AccountType\s+@default\(EMPLOYEE\)/);
  });

  it("can run twice: the only data change tags service accounts and AI identities, and skips those tagged already", () => {
    expect(sql).toContain("-- @rerunnable");
    expect(sql).not.toMatch(/^\s*(DELETE|INSERT|DROP|TRUNCATE)\b/im);
    expect(sql.match(/^UPDATE\b/gim)).toHaveLength(1);
    expect(sql).toMatch(/WHERE `accountType` <> 'SYSTEM' AND \(`isAgent` = 1 OR `email` LIKE '%@system\.local'\)/);
  });

  it("every place that makes a service account or an AI identity tags it itself", () => {
    const seed = read("../../prisma/seed.ts");
    const tagged = seed.match(/accountType: "SYSTEM"/g) ?? [];
    const kept = seed.match(/update: \{ accountType: "SYSTEM" \}/g) ?? [];
    expect(kept.length).toBe(5);
    expect(tagged.length).toBe(kept.length * 2);
    expect(read("../../src/services/agent-identity.ts")).toContain('accountType: "SYSTEM"');
  });
});
