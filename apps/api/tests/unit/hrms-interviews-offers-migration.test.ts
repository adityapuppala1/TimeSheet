/**
 * Programme phase 4: the interviews and offers migration, pinned against schema.prisma so the two cannot drift, and re-runnable.
 * tests/integration/hr-interviews-offers.integration.test.ts runs it again on real MySQL.
 */
import { readFileSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isRerunnable } from "../../scripts/lib/migration-recovery.js";

const NAME = "20261228100000_hrms_interviews_offers";
const read = (path: string) => readFileSync(new URL(`../../prisma/${path}`, import.meta.url), "utf8").replace(/\r\n/g, "\n");
const sql = read(`migrations/${NAME}/migration.sql`).split("\n").filter((line) => !line.startsWith("--")).join("\n");
const schema = read("schema.prisma");
const TABLES = ["HrInterviewOfferSettings", "HrInterview", "HrInterviewer", "HrScorecard", "HrOffer", "HrOfferVersion", "HrOfferEvent"];
const COLUMNS = [["HrJob", "interviewPlan", "JSON NULL"], ["HrRequisition", "budgetEnc", "TEXT NULL"]];

function modelOf(model: string) {
  const lines = schema.split(`\nmodel ${model} {\n`)[1].split("\n}")[0].split("\n");
  const fields = lines.flatMap((line) => {
    const [name = "", type = "", ...attrs] = line.trim().split(/ +/);
    return /^[a-zA-Z]/.test(name) ? [{ name, type: type.replace("?", ""), optional: type.endsWith("?"), attrs: attrs.join(" ") }] : [];
  });
  const lists = (kind: string) => lines.flatMap((line) => new RegExp(`^ {2}@@${kind}\\(\\[([^\\]]+)\\]`).exec(line)?.[1].split(", ").join("+") ?? []);
  return { fields, unique: [...fields.filter((f) => f.attrs.includes("@unique")).map((f) => f.name), ...lists("unique")], index: lists("index") };
}
type Field = ReturnType<typeof modelOf>["fields"][number];
const TYPES: Record<string, string> = { DateTime: "DATETIME(3)", Boolean: "BOOLEAN", Int: "INTEGER", Json: "JSON" };
function typeOf(f: Field): string {
  const size = /@db\.VarChar\((\d+)\)/.exec(f.attrs)?.[1];
  const native = /@db\.(Date|Text|MediumText)\b/.exec(f.attrs)?.[1].toUpperCase();
  const type = size ? `VARCHAR(${size})` : (native ?? TYPES[f.type]);
  return `\`${f.name}\` ${type} ${f.optional ? "NULL" : "NOT NULL"}`;
}
const bodyOf = (table: string) => sql.split(`CREATE TABLE IF NOT EXISTS \`${table}\` (`)[1].split("\n  )")[0].split("\n").map((l) => l.trim().replace(/,$/, ""));

describe(`tenant migration ${NAME}`, () => {
  it("comes after phase 5's", () => {
    const all = readdirSync(new URL("../../prisma/migrations", import.meta.url)).filter((n) => /^\d{14}_/.test(n)).sort();
    expect(all.indexOf(NAME)).toBeGreaterThan(all.findIndex((n) => n.startsWith("20261227200000")));
  });

  it.each(TABLES)("%s has exactly the model's columns, types, unique keys and indexes", (table) => {
    const body = bodyOf(table);
    const model = modelOf(table);
    expect(body.filter((l) => l.startsWith("`")).map((l) => l.split(" DEFAULT ")[0])).toEqual(model.fields.map(typeOf));
    const keys = (prefix: string) => body.filter((l) => l.startsWith(prefix)).map((l) => l.slice(l.indexOf("(") + 1, -1).replaceAll("`", "").split(", ").join("+")).sort();
    expect(keys("UNIQUE INDEX")).toEqual([...model.unique].sort());
    expect(keys("INDEX")).toEqual([...model.index].sort());
  });

  it("has the keys the races rely on", () => {
    expect(modelOf("HrInterview").unique).toEqual(["openKey"]);
    expect(modelOf("HrOffer").unique).toEqual(expect.arrayContaining(["code", "openKey", "tokenHash", "preJoinerId"]));
    expect(modelOf("HrScorecard").unique).toEqual(["interviewId+interviewerId+version"]);
    expect(modelOf("HrOfferVersion").unique).toEqual(["offerId+version"]);
  });

  it("is additive and re-runnable: every table and column is guarded, nothing is dropped or updated, and no key points at a user", () => {
    expect(isRerunnable(fileURLToPath(new URL("../../prisma/migrations", import.meta.url)), NAME)).toBe(true);
    for (const table of TABLES) expect(sql, table).toMatch(new RegExp(`TABLE_NAME = '${table}'\\s*\\);\\s*SET @sql := IF\\(@tbl = 0,\\s*'CREATE TABLE IF NOT EXISTS \`${table}\``));
    for (const [table, column, type] of COLUMNS) {
      expect(sql).toMatch(new RegExp(`TABLE_NAME = '${table}' AND COLUMN_NAME = '${column}'\\s*\\);\\s*SET @sql := IF\\(@col = 0,`));
      expect(sql).toContain(`ADD COLUMN \`${column}\` ${type}'`);
    }
    expect(sql).toContain("INSERT IGNORE INTO `HrCodeCounter` (`scope`, `nextNumber`) VALUES ('OFFER', 1)");
    expect(sql).not.toMatch(/\b(DROP|DELETE|FOREIGN|TRUNCATE|UPDATE|MODIFY)\b/);
  });
});
