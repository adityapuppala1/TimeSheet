/**
 * HRMS known-gap fixes, Lane A: migration 20261216120000_hrms_access_log_hardening (A1 AuditLog.userAgent, A5
 * HrmsSettings.accessLogRetentionYears, A3 the HrRateLimitCounter table).
 *
 * Pinned: it sorts after phase 8's index migration; it is declared re-runnable; every DDL statement sits behind its own
 * information_schema guard (COLUMNS for each column, TABLES for the table) and runs through PREPARE/EXECUTE/DEALLOCATE, so a
 * second run is a no-op; the counter table's primary key is its key (the upsert needs exactly one unique key), it has the
 * resetAt index the sweep reads, and a declared charset and collation; and schema.prisma declares the same columns, types
 * and index, so the generated client and the database agree.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";

const NAME = "20261216120000_hrms_access_log_hardening";
const PRISMA_DIR = path.resolve(fileURLToPath(new URL("../../prisma", import.meta.url)));
const MIGRATIONS_DIR = path.join(PRISMA_DIR, "migrations");

const code = () =>
  readFileSync(path.join(MIGRATIONS_DIR, NAME, "migration.sql"), "utf8")
    .replace(/\r\n/g, "\n")
    .split("\n")
    .filter((line) => !line.trimStart().startsWith("--"))
    .join("\n");

function model(name: string): string {
  const text = readFileSync(path.join(PRISMA_DIR, "schema.prisma"), "utf8").replace(/\r\n/g, "\n");
  const start = text.indexOf(`\nmodel ${name} {`);
  expect(start, name).toBeGreaterThanOrEqual(0);
  return text
    .slice(start, text.indexOf("\n}", start))
    .split("\n")
    .map((line) => (line.includes("//") ? line.slice(0, line.indexOf("//")) : line))
    .join("\n");
}

describe(`migration ${NAME}`, () => {
  it("sorts after phase 8's index migration and is declared re-runnable", () => {
    const names = readdirSync(MIGRATIONS_DIR).filter((n) => /^\d{14}_/.test(n)).sort();
    expect(names.indexOf(NAME)).toBeGreaterThan(names.indexOf("20261216100000_hrms_access_log_index"));
    expect(isRerunnable(MIGRATIONS_DIR, NAME)).toBe(true);
  });

  it("guards each column on information_schema.COLUMNS and the table on information_schema.TABLES, each through PREPARE/EXECUTE", () => {
    const sql = code();
    expect(sql).toContain("TABLE_NAME = 'AuditLog' AND COLUMN_NAME = 'userAgent'");
    expect(sql).toContain("'ALTER TABLE `AuditLog` ADD COLUMN `userAgent` VARCHAR(255) NULL'");
    expect(sql).toContain("TABLE_NAME = 'HrmsSettings' AND COLUMN_NAME = 'accessLogRetentionYears'");
    expect(sql).toContain("'ALTER TABLE `HrmsSettings` ADD COLUMN `accessLogRetentionYears` INTEGER NOT NULL DEFAULT 7'");
    expect(sql).toMatch(/information_schema\.TABLES\s+WHERE TABLE_SCHEMA = DATABASE\(\) AND TABLE_NAME = 'HrRateLimitCounter'/);
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS `HrRateLimitCounter`");
    expect(sql.match(/SET @sql := IF\(@(col|tbl) = 0,/g)).toHaveLength(3);
    expect(sql.match(/PREPARE stmt FROM @sql;\s*EXECUTE stmt;\s*DEALLOCATE PREPARE stmt;/g)).toHaveLength(3);
    expect(sql.match(/'SELECT 1'/g)).toHaveLength(3);
  });

  it("the counter table: key is the primary key, resetAt is indexed, charset and collation are declared", () => {
    const sql = code();
    expect(sql).toContain("`key` VARCHAR(191) NOT NULL");
    expect(sql).toContain("`hits` INTEGER NOT NULL");
    expect(sql).toContain("`resetAt` DATETIME(3) NOT NULL");
    expect(sql).toContain("INDEX `HrRateLimitCounter_resetAt_idx`(`resetAt`)");
    expect(sql).toContain("PRIMARY KEY (`key`)");
    expect(sql).toContain("DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci");
  });

  it("schema.prisma declares the same columns and index", () => {
    expect(model("AuditLog")).toMatch(/userAgent\s+String\?\s+@db\.VarChar\(255\)/);
    expect(model("HrmsSettings")).toMatch(/accessLogRetentionYears\s+Int\s+@default\(7\)/);
    const counter = model("HrRateLimitCounter");
    expect(counter).toMatch(/key\s+String\s+@id @db\.VarChar\(191\)/);
    expect(counter).toMatch(/hits\s+Int/);
    expect(counter).toMatch(/resetAt\s+DateTime\s+@db\.DateTime\(3\)/);
    expect(counter).toContain("@@index([resetAt])");
  });
});
