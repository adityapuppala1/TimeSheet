/**
 * HRMS phase 8, Task 2 (plan 8 D9): the data access log's index migration.
 *
 * What is pinned: the folder sorts after every phase 7 migration; the file declares `@rerunnable` (so the setup doctor may
 * re-run it) and carries one information_schema.STATISTICS guard on the exact index name, with the DDL run through
 * PREPARE/EXECUTE/DEALLOCATE, so a second run is a no-op; the DDL is the online form; and schema.prisma declares the same
 * index, so Prisma's name (`AuditLog_action_createdAt_idx`) and the migration's agree.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";

const NAME = "20261216100000_hrms_access_log_index";
const INDEX = "AuditLog_action_createdAt_idx";
const PRISMA_DIR = path.resolve(fileURLToPath(new URL("../../prisma", import.meta.url)));
const MIGRATIONS_DIR = path.join(PRISMA_DIR, "migrations");

const file = () => readFileSync(path.join(MIGRATIONS_DIR, NAME, "migration.sql"), "utf8");
/** `--` comments stripped (they describe the very SQL being matched). */
const code = () =>
  file()
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");

/** The AuditLog model's body in schema.prisma, `//` comments stripped. */
function auditLogModel(): string {
  const text = readFileSync(path.join(PRISMA_DIR, "schema.prisma"), "utf8").replace(/\r\n/g, "\n");
  const start = text.indexOf("\nmodel AuditLog {");
  expect(start).toBeGreaterThanOrEqual(0);
  const end = text.indexOf("\n}", start);
  return text
    .slice(start, end)
    .split("\n")
    .map((line) => (line.includes("//") ? line.slice(0, line.indexOf("//")) : line))
    .join("\n");
}

describe(`migration ${NAME}`, () => {
  it("sorts after every earlier HRMS migration, phase 7's payroll included", () => {
    const names = readdirSync(MIGRATIONS_DIR).filter((n) => /^\d{14}_/.test(n)).sort();
    expect(names).toContain("20261215180000_hrms_payroll");
    expect(names.indexOf(NAME)).toBeGreaterThan(names.indexOf("20261215180000_hrms_payroll"));
  });

  it("is declared re-runnable, the way the setup doctor reads it", () => {
    expect(isRerunnable(MIGRATIONS_DIR, NAME)).toBe(true);
  });

  it("guards the DDL on information_schema.STATISTICS for the exact index name, then runs it through PREPARE/EXECUTE", () => {
    const sql = code();
    expect(sql).toMatch(/information_schema\.STATISTICS/);
    expect(sql).toMatch(/TABLE_SCHEMA = DATABASE\(\)/);
    expect(sql).toMatch(/TABLE_NAME = 'AuditLog'/);
    expect(sql).toContain(`INDEX_NAME = '${INDEX}'`);
    expect(sql).toMatch(/SET @sql := IF\(@idx = 0,/);
    expect(sql).toMatch(/'SELECT 1'/);
    expect(sql).toMatch(/PREPARE stmt FROM @sql;\s*EXECUTE stmt;\s*DEALLOCATE PREPARE stmt;/);
  });

  it("adds exactly one secondary index on (action, createdAt), online, and changes nothing else", () => {
    const sql = code();
    expect(sql).toContain(`ALTER TABLE \`AuditLog\` ADD INDEX \`${INDEX}\`(\`action\`, \`createdAt\`), ALGORITHM=INPLACE, LOCK=NONE`);
    // Exactly one DDL: no table, no column, no drop, no data change.
    expect(sql.match(/\bALTER TABLE\b/g)).toHaveLength(1);
    for (const forbidden of [/\bCREATE TABLE\b/i, /\bDROP\b/i, /\bADD COLUMN\b/i, /\bUPDATE\s+`?\w/i, /\bINSERT\s+INTO\b/i, /\bDELETE\s+FROM\b/i]) {
      expect(sql, String(forbidden)).not.toMatch(forbidden);
    }
    // MariaDB-only `IF NOT EXISTS` on an index is refused by MySQL; the guard does the job instead.
    expect(sql).not.toMatch(/ADD INDEX IF NOT EXISTS/i);
  });

  it("schema.prisma declares the same index, so Prisma's default name is the migration's", () => {
    expect(auditLogModel()).toMatch(/@@index\(\[action, createdAt\]\)/);
  });
});
