/**
 * `npm run hr:rekey` (plan 1b Task 8, decision D3, Review Focus 4; spec section 6 C9): the registry
 * of encrypted HR columns and the per-tenant re-key that moves every value onto the active ring
 * version.
 *
 * The tenant's `$queryRaw` / `$executeRaw` run over an in-memory table that understands exactly the
 * SQL shapes hr-rekey.service.ts issues (anything else throws, so a new query cannot slip past the
 * fake untested). The same SQL runs against real MySQL in tests/integration/hr-rekey.integration.test.ts.
 *
 * Every key is a throwaway generated for this run (randomBytes); rings are passed explicitly.
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Prisma, PrismaClient } from "@prisma/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseHrKeyRing, type HrKeyRing } from "../../src/config/hr-key-ring.js";
import { decryptHrField, encryptHrField, unwrapHrDataKey, wrapHrDataKey } from "../../src/utils/hr-crypto.js";
import {
  HR_CIPHER_COLUMNS,
  HR_REKEY_ORG_WHERE,
  assertHrRingReadyForRekey,
  formatHrRekeyReport,
  hrCipherOps,
  hrRekeyExitCode,
  hrRekeyReportFailed,
  parseHrRekeyArgs,
  rekeyHrData,
  type HrCipherColumn,
  type HrRekeyColumnReport,
  type HrRekeyReport
} from "../../src/services/hr-rekey.service.js";
import { runInTenant } from "../helpers/tenant-context.js";

const hex = () => randomBytes(32).toString("hex");
const K1 = hex();
const K2 = hex();
const K7 = hex();
const ring = (raw: string, active?: number): HrKeyRing => parseHrKeyRing(raw, active)!;
const RING_1 = ring(`v1:${K1}`);
const RING_12 = ring(`v1:${K1},v2:${K2}`);
const RING_2_ONLY = ring(`v2:${K2}`);
const ORG = "org-rekey";
const SLUG = "acme";

const aadFor = (id: string, field: "payload" | "before", orgId = ORG) => ({ orgId, entity: "HrChangeRequest", id, field });

type Row = { id: string; payloadEnc: string; beforeEnc: string | null };
interface Plain { payload: string; before: string | null }

/* ------------------------------------------------------------------ *
 * An in-memory HrChangeRequest table behind the raw SQL the service issues
 * ------------------------------------------------------------------ */

interface FakeTable {
  rows: Row[];
  client: PrismaClient;
  queryRaw: ReturnType<typeof vi.fn>;
  executeRaw: ReturnType<typeof vi.fn>;
  /** Runs just before a compare-and-swap UPDATE on `id` reaches the table (a concurrent writer). */
  beforeUpdate?: (id: string) => void;
  /** Answer "no such table/column" to the information_schema probe. */
  missing: boolean;
}

const COUNT = /^SELECT SUBSTRING_INDEX\(`(\w+)`, ':', 1\) AS version, COUNT\(\*\) AS n FROM `(\w+)` WHERE `\w+` IS NOT NULL GROUP BY version$/;
const PAGE = /^SELECT id, `(\w+)` AS value FROM `(\w+)` WHERE `\w+` IS NOT NULL AND id > \?( AND SUBSTRING_INDEX\(`\w+`, ':', 1\) (<>|=) \?)? ORDER BY id LIMIT \?$/;
/** BINARY, not COLLATE utf8mb4_bin: MariaDB refuses a utf8mb4 collation on a column of another charset. */
const UPDATE = /^UPDATE `(\w+)` SET `(\w+)` = \? WHERE id = \? AND BINARY `\w+` = \?$/;
const PROBE = /^SELECT COUNT\(\*\) AS n FROM information_schema\.COLUMNS WHERE TABLE_SCHEMA = DATABASE\(\) AND TABLE_NAME = \? AND COLUMN_NAME = \?$/;

function fakeTable(rows: Row[]): FakeTable {
  const state = { rows, missing: false } as FakeTable;
  const normalise = (q: Prisma.Sql) => q.sql.replace(/\s+/g, " ").replaceAll(" COLLATE utf8mb4_bin", "").trim();
  const column = (name: string) => {
    if (name !== "payloadEnc" && name !== "beforeEnc") throw new Error(`fake table has no column ${name}`);
    return name;
  };

  state.queryRaw = vi.fn(async (q: Prisma.Sql) => {
    const sql = normalise(q);
    const values = q.values as unknown[];
    if (PROBE.test(sql)) return [{ n: state.missing ? 0n : 1n }];
    let m = COUNT.exec(sql);
    if (m) {
      const col = column(m[1]);
      const counts = new Map<string, number>();
      for (const row of state.rows) {
        const value = row[col];
        if (value === null) continue;
        const version = value.split(":")[0];
        counts.set(version, (counts.get(version) ?? 0) + 1);
      }
      return [...counts].map(([version, n]) => ({ version, n: BigInt(n) }));
    }
    m = PAGE.exec(sql);
    if (m) {
      const col = column(m[1]);
      const [after, ...rest] = values as [string, ...unknown[]];
      const version = m[3] ? (rest.shift() as string) : undefined;
      const equal = m[4] === "=";
      const limit = Number(rest[0]);
      return state.rows
        .filter((r) => r[col] !== null && r.id > after && (version === undefined || (r[col]!.split(":")[0] === version) === equal))
        .sort((a, b) => (a.id < b.id ? -1 : 1))
        .slice(0, limit)
        .map((r) => ({ id: r.id, value: r[col] }));
    }
    throw new Error(`fake $queryRaw: unexpected SQL: ${sql}`);
  });

  state.executeRaw = vi.fn(async (q: Prisma.Sql) => {
    const sql = normalise(q);
    const m = UPDATE.exec(sql);
    if (!m) throw new Error(`fake $executeRaw: unexpected SQL: ${sql}`);
    const col = column(m[2]);
    const [next, id, previous] = q.values as [string, string, string];
    state.beforeUpdate?.(id);
    const row = state.rows.find((r) => r.id === id);
    if (!row || row[col] !== previous) return 0;
    row[col] = next;
    return 1;
  });

  state.client = { $queryRaw: state.queryRaw, $executeRaw: state.executeRaw } as unknown as PrismaClient;
  return state;
}

const ids = ["req-a", "req-b", "req-c", "req-d", "req-e"];

/** Seeds rows a..c on v1 (c without a before value) and d..e on v2. */
function seed(): { table: FakeTable; plain: Map<string, Plain> } {
  const plain = new Map<string, Plain>();
  const rows: Row[] = ids.map((id, index) => {
    const keyRing = index < 3 ? RING_1 : RING_12;
    const payload = `payload secret ${id}`;
    const before = id === "req-c" ? null : `before secret ${id}`;
    plain.set(id, { payload, before });
    return {
      id,
      payloadEnc: encryptHrField(payload, aadFor(id, "payload"), keyRing),
      beforeEnc: before === null ? null : encryptHrField(before, aadFor(id, "before"), keyRing)
    };
  });
  return { table: fakeTable(rows), plain };
}

const rekey = (table: FakeTable, opts: Parameters<typeof rekeyHrData>[0]) => runInTenant(table.client, () => rekeyHrData(opts), ORG, SLUG);
const columnReport = (report: HrRekeyReport, column: string) => report.columns.find((c) => c.column === column)!;
const snapshot = (table: FakeTable) => JSON.stringify(table.rows);

afterEach(() => vi.restoreAllMocks());

describe("rekeyHrData", () => {
  it("dry run reports counts by version and writes nothing", async () => {
    const { table } = seed();
    const before = snapshot(table);

    const report = await rekey(table, { apply: false, ring: RING_12, batchSize: 2 });

    expect(report).toMatchObject({ orgSlug: SLUG, activeVersion: 2, apply: false, refused: null });
    expect(columnReport(report, "payloadEnc")).toMatchObject({ table: "HrChangeRequest", byVersion: { v1: 3, v2: 2 }, toMove: 3, rewritten: 0, failed: 0 });
    expect(columnReport(report, "beforeEnc")).toMatchObject({ byVersion: { v1: 2, v2: 2 }, toMove: 2, rewritten: 0, failed: 0 });
    expect(table.executeRaw).not.toHaveBeenCalled();
    expect(snapshot(table)).toBe(before);
    expect(hrRekeyReportFailed(report)).toBe(false);
  });

  it("--apply moves every v1 value to v2, and the result decrypts with the same AAD (Review Focus 4)", async () => {
    const { table, plain } = seed();

    const report = await rekey(table, { apply: true, ring: RING_12, batchSize: 2 });

    expect(columnReport(report, "payloadEnc")).toMatchObject({ byVersion: { v1: 3, v2: 2 }, toMove: 3, rewritten: 3, raced: 0, failed: 0 });
    expect(columnReport(report, "beforeEnc")).toMatchObject({ toMove: 2, rewritten: 2, failed: 0 });
    for (const row of table.rows) {
      const expected = plain.get(row.id)!;
      expect(row.payloadEnc.startsWith("v2:")).toBe(true);
      // Readable with v2 alone: v1 can now be removed from the ring.
      expect(decryptHrField(row.payloadEnc, aadFor(row.id, "payload"), RING_2_ONLY)).toBe(expected.payload);
      if (expected.before === null) expect(row.beforeEnc).toBeNull();
      else expect(decryptHrField(row.beforeEnc!, aadFor(row.id, "before"), RING_2_ONLY)).toBe(expected.before);
      // Still bound to its own row: another id's AAD does not open it.
      expect(() => decryptHrField(row.payloadEnc, aadFor("someone-else", "payload"), RING_2_ONLY)).toThrow();
    }
  });

  it("a second apply rewrites nothing", async () => {
    const { table } = seed();
    await rekey(table, { apply: true, ring: RING_12 });
    const after = snapshot(table);
    table.executeRaw.mockClear();

    const report = await rekey(table, { apply: true, ring: RING_12 });

    expect(columnReport(report, "payloadEnc")).toMatchObject({ byVersion: { v2: 5 }, toMove: 0, rewritten: 0 });
    expect(columnReport(report, "beforeEnc")).toMatchObject({ byVersion: { v2: 4 }, toMove: 0, rewritten: 0 });
    expect(table.executeRaw).not.toHaveBeenCalled();
    expect(snapshot(table)).toBe(after);
  });

  it("a row changed between read and write is left alone (compare-and-swap) and counted on the next run", async () => {
    const { table } = seed();
    const concurrent = encryptHrField("written by someone else", aadFor("req-b", "payload"), RING_1);
    table.beforeUpdate = (id) => {
      if (id !== "req-b") return;
      table.beforeUpdate = undefined;
      table.rows.find((r) => r.id === "req-b")!.payloadEnc = concurrent;
    };

    const first = await rekey(table, { apply: true, ring: RING_12 });
    expect(columnReport(first, "payloadEnc")).toMatchObject({ toMove: 3, rewritten: 2, raced: 1, failed: 0 });
    expect(table.rows.find((r) => r.id === "req-b")!.payloadEnc).toBe(concurrent);
    expect(hrRekeyReportFailed(first)).toBe(false);

    const second = await rekey(table, { apply: true, ring: RING_12 });
    expect(columnReport(second, "payloadEnc")).toMatchObject({ byVersion: { v1: 1, v2: 4 }, toMove: 1, rewritten: 1, raced: 0 });
    const moved = table.rows.find((r) => r.id === "req-b")!.payloadEnc;
    expect(decryptHrField(moved, aadFor("req-b", "payload"), RING_2_ONLY)).toBe("written by someone else");
  });

  it("a row that fails to decrypt is counted in failed, logged by id only, and the rest still move", async () => {
    const { table } = seed();
    // req-a carries req-b's ciphertext: right key, wrong AAD, so its tag check fails.
    const stolen = table.rows.find((r) => r.id === "req-b")!.payloadEnc;
    table.rows.find((r) => r.id === "req-a")!.payloadEnc = stolen;
    const logs = [vi.spyOn(console, "log"), vi.spyOn(console, "info"), vi.spyOn(console, "warn"), vi.spyOn(console, "error")];

    const report = await rekey(table, { apply: true, ring: RING_12 });

    const payload = columnReport(report, "payloadEnc");
    expect(payload).toMatchObject({ toMove: 3, rewritten: 2, failed: 1, failures: [{ id: "req-a", code: "HR_DECRYPT_FAILED" }] });
    expect(table.rows.find((r) => r.id === "req-a")!.payloadEnc).toBe(stolen);
    expect(table.rows.find((r) => r.id === "req-b")!.payloadEnc.startsWith("v2:")).toBe(true);
    expect(columnReport(report, "beforeEnc")).toMatchObject({ rewritten: 2, failed: 0 });
    expect(hrRekeyReportFailed(report)).toBe(true);

    // The service itself never logs; the script prints the formatted report, which names ids only.
    for (const spy of logs) expect(spy).not.toHaveBeenCalled();
    const printed = formatHrRekeyReport(report).join("\n");
    expect(printed).toContain("req-a");
    expect(printed).toContain("HR_DECRYPT_FAILED");
    for (const row of table.rows) {
      expect(printed).not.toContain(row.payloadEnc);
      expect(JSON.stringify(report)).not.toContain(row.payloadEnc);
    }
    expect(printed).not.toMatch(/secret/);
  });

  it("refuses an identifier not in HR_CIPHER_COLUMNS", async () => {
    const { table } = seed();
    const foreign: HrCipherColumn = { table: "User", column: "passwordHash", aadEntity: "User", aadField: "password", kind: "field" };
    const injected: HrCipherColumn = { ...HR_CIPHER_COLUMNS[0], table: "HrChangeRequest`; DROP TABLE `User" };
    const lookalike: HrCipherColumn = { ...HR_CIPHER_COLUMNS[0] };

    for (const column of [foreign, injected, lookalike]) {
      await expect(rekey(table, { apply: true, ring: RING_12, columns: [column] })).rejects.toThrow(/HR_CIPHER_COLUMNS/);
    }
    expect(table.queryRaw).not.toHaveBeenCalled();
    expect(table.executeRaw).not.toHaveBeenCalled();
  });

  it("refuses to run while HR_DATA_KEY_ACTIVE pins a version below the newest key, and never writes a lower version", async () => {
    const { table } = seed();
    const before = snapshot(table);
    const pinned = ring(`v1:${K1},v2:${K2}`, 1);

    for (const apply of [false, true]) {
      const error: unknown = await rekey(table, { apply, ring: pinned }).then(
        () => null,
        (e: unknown) => e
      );
      expect(error).toMatchObject({ code: "HR_REKEY_PINNED", statusCode: 409, message: expect.stringMatching(/HR_DATA_KEY_ACTIVE/) });
    }
    expect(table.queryRaw).not.toHaveBeenCalled();
    expect(table.executeRaw).not.toHaveBeenCalled();
    expect(snapshot(table)).toBe(before);
    expect(() => assertHrRingReadyForRekey(pinned)).toThrow(/HR_DATA_KEY_ACTIVE/);
  });

  it("accepts an unpinned ring and one pinned to its newest key", () => {
    expect(() => assertHrRingReadyForRekey(RING_12)).not.toThrow();
    expect(() => assertHrRingReadyForRekey(ring(`v1:${K1},v2:${K2}`, 2))).not.toThrow();
    expect(() => assertHrRingReadyForRekey(RING_1)).not.toThrow();
  });

  it("refuses to write a tenant holding rows on a version the ring does not have, reporting the counts", async () => {
    const { table } = seed();
    table.rows.push(
      { id: "req-f", payloadEnc: encryptHrField("lost secret", aadFor("req-f", "payload"), ring(`v7:${K7}`)), beforeEnc: null },
      { id: "req-g", payloadEnc: "plaintext secret that should never be printed", beforeEnc: null }
    );
    const before = snapshot(table);

    const report = await rekey(table, { apply: true, ring: RING_12 });

    expect(report.refused).toMatchObject({ code: "HR_KEY_VERSION_UNKNOWN" });
    expect(columnReport(report, "payloadEnc")).toMatchObject({ byVersion: { v1: 3, v2: 2, v7: 1, malformed: 1 }, unknown: 2, rewritten: 0 });
    expect(table.executeRaw).not.toHaveBeenCalled();
    expect(snapshot(table)).toBe(before);
    expect(hrRekeyReportFailed(report)).toBe(true);
    const printed = formatHrRekeyReport(report).join("\n");
    expect(printed).toMatch(/v7=1/);
    expect(printed).toMatch(/HR_KEY_VERSION_UNKNOWN/);
    expect(`${printed}\n${JSON.stringify(report)}`).not.toMatch(/secret/);
  });

  it("--apply refuses the workspace, writing nothing, when rows already on the active version do not open with this ring's active key (HR_REKEY_KEY_MISMATCH)", async () => {
    const { table } = seed();
    const before = snapshot(table);
    // Same version numbers, a different v2 key: the script run with another environment's keys.
    const wrongActive = ring(`v1:${K1},v2:${hex()}`);

    const report = await rekey(table, { apply: true, ring: wrongActive });

    expect(report.refused).toMatchObject({ code: "HR_REKEY_KEY_MISMATCH" });
    expect(table.executeRaw).not.toHaveBeenCalled();
    expect(snapshot(table)).toBe(before);
    expect(columnReport(report, "payloadEnc")).toMatchObject({ toMove: 3, rewritten: 0, failed: 0 });
    expect(hrRekeyReportFailed(report)).toBe(true);
    const printed = formatHrRekeyReport(report).join("\n");
    expect(printed).toMatch(/HR_REKEY_KEY_MISMATCH/);
    expect(`${printed}\n${JSON.stringify(report)}`).not.toMatch(/secret/);
  });

  it("--apply with no row on the active version yet checks older rows with their own key, and refuses on a mismatch", async () => {
    const { table } = seed();
    table.rows = table.rows.slice(0, 3); // v1 only
    const before = snapshot(table);
    const wrongOld = ring(`v1:${hex()},v2:${K2}`);

    const report = await rekey(table, { apply: true, ring: wrongOld });

    expect(report.refused).toMatchObject({ code: "HR_REKEY_KEY_MISMATCH" });
    expect(table.executeRaw).not.toHaveBeenCalled();
    expect(snapshot(table)).toBe(before);

    // With the right keys the same rows move.
    const ok = await rekey(table, { apply: true, ring: RING_12 });
    expect(ok.refused).toBeNull();
    expect(columnReport(ok, "payloadEnc")).toMatchObject({ rewritten: 3, failed: 0 });
  });

  it("a dry run does not check keys (it only counts)", async () => {
    const { table } = seed();
    const report = await rekey(table, { apply: false, ring: ring(`v1:${K1},v2:${hex()}`) });
    expect(report.refused).toBeNull();
    expect(columnReport(report, "payloadEnc")).toMatchObject({ toMove: 3 });
  });

  it("--verify decrypts every row and reports failures by id without writing", async () => {
    const { table } = seed();
    await rekey(table, { apply: true, ring: RING_12 });
    // req-e now carries req-d's (v2) ciphertext: on the active version, but bound to another row.
    table.rows.find((r) => r.id === "req-e")!.payloadEnc = table.rows.find((r) => r.id === "req-d")!.payloadEnc;
    const before = snapshot(table);
    table.executeRaw.mockClear();

    const report = await rekey(table, { apply: false, verify: true, ring: RING_12, batchSize: 2 });

    expect(columnReport(report, "payloadEnc")).toMatchObject({ verified: 4, verifyFailed: 1, verifyFailures: [{ id: "req-e", code: "HR_DECRYPT_FAILED" }] });
    expect(columnReport(report, "beforeEnc")).toMatchObject({ verified: 4, verifyFailed: 0 });
    expect(table.executeRaw).not.toHaveBeenCalled();
    expect(snapshot(table)).toBe(before);
    expect(hrRekeyReportFailed(report)).toBe(true);
  });

  it("--apply --verify verifies after moving, so the moved rows are covered", async () => {
    const { table } = seed();
    const report = await rekey(table, { apply: true, verify: true, ring: RING_12 });
    expect(columnReport(report, "payloadEnc")).toMatchObject({ rewritten: 3, verified: 5, verifyFailed: 0 });
    expect(hrRekeyReportFailed(report)).toBe(false);
  });

  it("a tenant not yet migrated to the table is reported, not failed", async () => {
    const { table } = seed();
    table.missing = true;

    const report = await rekey(table, { apply: true, ring: RING_12 });

    for (const column of report.columns) expect(column).toMatchObject({ tableMissing: true, byVersion: {}, rewritten: 0 });
    expect(table.queryRaw).toHaveBeenCalledTimes(HR_CIPHER_COLUMNS.length); // the probe only
    expect(hrRekeyReportFailed(report)).toBe(false);
  });
});

describe("hrCipherOps", () => {
  it("moves a wrapped data key with its own sub-key (rewrap), never as a field value", () => {
    const dek = randomBytes(32);
    const aad = { orgId: ORG, entity: "HrDocument", id: "doc-1", field: "key" };
    const wrapped = wrapHrDataKey(dek, aad, RING_1);

    const moved = hrCipherOps("dataKey").move(wrapped, aad, RING_12);
    expect(moved.startsWith("v2:")).toBe(true);
    expect(unwrapHrDataKey(moved, aad, RING_2_ONLY).equals(dek)).toBe(true);
    expect(() => hrCipherOps("dataKey").check(moved, aad, RING_2_ONLY)).not.toThrow();

    expect(() => hrCipherOps("field").move(wrapped, aad, RING_12)).toThrow(expect.objectContaining({ code: "HR_DECRYPT_FAILED" }));
    expect(() => hrCipherOps("field").check(moved, aad, RING_2_ONLY)).toThrow(expect.objectContaining({ code: "HR_DECRYPT_FAILED" }));
  });
});

describe("HR_CIPHER_COLUMNS", () => {
  it("the registry covers every encrypted column in schema.prisma", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const schema = readFileSync(path.resolve(here, "../../prisma/schema.prisma"), "utf8");
    const found: string[] = [];
    for (const block of schema.split(/^model /m).slice(1)) {
      const name = block.slice(0, block.indexOf(" "));
      if (!name.startsWith("Hr")) continue;
      const body = block.slice(0, block.indexOf("\n}"));
      for (const line of body.split("\n")) {
        const [field, type] = line.trim().split(/\s+/);
        if (field?.endsWith("Enc") && type?.startsWith("String")) found.push(`${name}.${field}`);
      }
    }
    expect(found.length).toBeGreaterThan(0);
    const registered = HR_CIPHER_COLUMNS.map((c) => `${c.table}.${c.column}`);
    expect([...registered].sort()).toEqual([...found].sort());
  });

  it("is frozen and every identifier is a plain name", () => {
    expect(Object.isFrozen(HR_CIPHER_COLUMNS)).toBe(true);
    for (const column of HR_CIPHER_COLUMNS) {
      expect(Object.isFrozen(column)).toBe(true);
      expect(column.table).toMatch(/^[A-Za-z]\w*$/);
      expect(column.column).toMatch(/^[A-Za-z]\w*$/);
      expect(["field", "dataKey"]).toContain(column.kind);
    }
  });
});

describe("hrRekeyExitCode", () => {
  const report = (apply: boolean, columns: Array<Partial<HrRekeyColumnReport>>): HrRekeyReport => ({
    orgSlug: SLUG,
    activeVersion: 2,
    apply,
    verify: false,
    refused: null,
    columns: columns.map((c) => ({ ...emptyReportFor(), ...c }))
  });
  const emptyReportFor = (): HrRekeyColumnReport => ({
    table: "HrChangeRequest",
    column: "payloadEnc",
    kind: "field",
    tableMissing: false,
    byVersion: {},
    unknown: 0,
    toMove: 0,
    rewritten: 0,
    raced: 0,
    failed: 0,
    failures: [],
    verified: 0,
    verifyFailed: 0,
    verifyFailures: []
  });

  it("0 only when every row is on the active version and nothing failed", () => {
    expect(hrRekeyExitCode([report(false, [{ toMove: 0 }]), report(true, [{ rewritten: 4, raced: 0 }])], 0)).toBe(0);
  });

  it("3 when rows are still not on the active version: toMove on a dry run, raced after an apply", () => {
    expect(hrRekeyExitCode([report(false, [{ toMove: 0 }, { toMove: 2 }])], 0)).toBe(3);
    expect(hrRekeyExitCode([report(true, [{ toMove: 5, rewritten: 4, raced: 1 }])], 0)).toBe(3);
    // After an apply, toMove is the count from BEFORE the writes: it alone does not mean rows remain.
    expect(hrRekeyExitCode([report(true, [{ toMove: 5, rewritten: 5 }])], 0)).toBe(0);
  });

  it("1 when any workspace failed or was refused, whatever else is pending", () => {
    expect(hrRekeyExitCode([report(false, [{ toMove: 2 }])], 1)).toBe(1);
  });
});

describe("HR_REKEY_ORG_WHERE", () => {
  it("visits every workspace that is not archived, and archived ones that still have a database", () => {
    expect(HR_REKEY_ORG_WHERE).toEqual({ OR: [{ status: { not: "ARCHIVED" } }, { database: { isNot: null } }] });
  });
});

describe("parseHrRekeyArgs", () => {
  it("defaults to a dry run", () => {
    expect(parseHrRekeyArgs([])).toEqual({ apply: false, verify: false, batchSize: 200, help: false });
  });

  it("reads --apply, --verify and --batch-size", () => {
    expect(parseHrRekeyArgs(["--apply", "--verify", "--batch-size=50"])).toEqual({ apply: true, verify: true, batchSize: 50, help: false });
    expect(parseHrRekeyArgs(["--batch-size", "10"])).toMatchObject({ batchSize: 10 });
    expect(parseHrRekeyArgs(["--help"])).toMatchObject({ help: true });
  });

  it("refuses unknown arguments and a bad batch size", () => {
    expect(() => parseHrRekeyArgs(["--aply"])).toThrow(/--aply/);
    for (const bad of ["0", "-1", "1.5", "abc", "100000"]) expect(() => parseHrRekeyArgs([`--batch-size=${bad}`])).toThrow(/batch-size/);
  });
});
