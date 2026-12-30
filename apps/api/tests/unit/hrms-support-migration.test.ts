/**
 * Programme phase 7: the support migration, pinned against schema.prisma so the two cannot drift, and re-runnable.
 * tests/integration/hr-support.integration.test.ts runs it again on real MySQL.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";

const NAME = "20261231100000_hrms_support";
const read = (path: string) => readFileSync(new URL(`../../prisma/${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const sql = read(`migrations/${NAME}/migration.sql`).split("\n").filter((line) => !line.startsWith("--")).join("\n");
const schema = read("schema.prisma");

const TABLES = [...schema.matchAll(/^model (Hr(?:Helpdesk|Case|Private|Committee|Expense|PolicySection|PolicyText)\w*) \{/gm)].map((m) => m[1]);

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
  /** Columns that a later migration added. */
  const LATER: Record<string, string[]> = { HrExpenseBatch: ["salaryMonth", "salaryRunId"] };
  it.each(TABLES)("%s has exactly the model's columns, sizes, unique keys and indexes", (table) => {
    const body = bodyOf(table);
    const model = modelOf(table);
    const columns = body.filter((l) => l.startsWith("`"));
    const fields = model.fields.filter((f) => !LATER[table]?.includes(f.name));
    expect(columns.map((c) => /`(\w+)`/.exec(c)![1])).toEqual(fields.map((f) => f.name));
    for (const [i, field] of fields.entries()) {
      expect(/ NOT NULL/.test(columns[i]), columns[i]).toBe(!field.optional);
      const size = /@db\.VarChar\((\d+)\)/.exec(field.attrs)?.[1];
      if (size) expect(columns[i]).toContain(`VARCHAR(${size})`);
    }
    const keys = (prefix: string) => body.filter((l) => l.startsWith(prefix)).map((l) => /\(([^)]+)\)$/.exec(l)![1].replaceAll("`", "").split(", ").join("+")).sort();
    expect(keys("UNIQUE INDEX")).toEqual([...model.unique].sort());
    expect(keys("INDEX")).toEqual(model.index.filter((i) => !LATER[table]?.includes(i)).sort());
  });

  it("covers every table of the phase", () => {
    expect(TABLES).toHaveLength(21);
  });

  it("has the keys the rules rely on", () => {
    expect(modelOf("HrCase").unique).toEqual(["code"]);
    expect(modelOf("HrCommitteeMember").unique).toEqual(["liveKey"]);
    expect(modelOf("HrPrivateCaseReader").unique).toEqual(["caseId+personIdx"]);
    expect(modelOf("HrExpenseLine").unique).toEqual(["claimId+lineId"]);
    expect(modelOf("HrExpenseBatchClaim").unique).toEqual(["liveKey"]);
  });

  it("a private report has no plain column that names a person, says what it is about, or which kind it is", () => {
    const plain = TABLES.filter((t) => t.startsWith("HrPrivateCase")).flatMap((t) => modelOf(t).fields.filter((f) => !/(Enc|Idx)$/.test(f.name)).map((f) => f.name));
    expect(new Set(plain)).toEqual(new Set(["id", "code", "status", "version", "statusVersion", "raiserNewsAt", "raiserSeenAt", "readerNewsAt", "closedAt", "keepUntil", "erasedAt", "createdAt", "updatedAt", "caseId", "seq", "at", "addedAt", "endedAt", "seenAt", "sizeBytes", "storageKey", "shreddedAt"]));
  });

  it("is re-runnable: every table and column is guarded, nothing is dropped, and no key points at a user", () => {
    expect(isRerunnable(fileURLToPath(new URL("../../prisma/migrations", import.meta.url)), NAME)).toBe(true);
    for (const table of TABLES) expect(sql, table).toMatch(new RegExp(`TABLE_NAME = '${table}'\\s*\\);\\s*SET @sql := IF\\(@tbl = 0,\\s*'CREATE TABLE IF NOT EXISTS \`${table}\``));
    expect(sql).toMatch(/TABLE_NAME = 'User' AND COLUMN_NAME = 'signInResetByOtherAt'/);
    expect(sql).toContain("INSERT IGNORE INTO `HrCodeCounter`");
    expect(sql).not.toMatch(/\b(DROP|DELETE|FOREIGN|TRUNCATE|UPDATE)\b/);
  });
});
