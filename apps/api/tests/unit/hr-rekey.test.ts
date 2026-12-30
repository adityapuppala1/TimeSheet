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
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Prisma, PrismaClient } from "@prisma/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseHrKeyRing, type HrKeyRing } from "../../src/config/hr-key-ring.js";
import { hrChangeKinds } from "@timesheet/shared";
import { sealPayload } from "../../src/services/hr-change/envelope.js";
import "../../src/services/hr-change/handlers/index.js";
import { hrChangeHandler } from "../../src/services/hr-change/registry.js";
import { PROFILE_CHANGE_HANDLER } from "../../src/services/hr-profile/profile-change.handler.js";
import { BANK_INDEX_PURPOSE, profileAad, type HrProfileCipherField } from "../../src/services/hr-profile/profile-fields.js";
import {
  decryptHrField,
  decryptHrFile,
  encryptHrField,
  encryptHrFile,
  getHrKeyRing,
  hrBlindIndex,
  hrBlindIndexCandidates,
  newHrDataKey,
  unwrapHrDataKey,
  wrapHrDataKey
} from "../../src/utils/hr-crypto.js";
import {
  HR_CIPHER_COLUMNS,
  HR_REKEY_ORG_WHERE,
  assertHrCipherColumnShape,
  assertHrRingReadyForRekey,
  recomputeHrBlindIndex,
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

type Row = { id: string; payloadEnc: string; beforeEnc: string | null; payloadHash?: string; matchIdx?: string | null };
interface Plain { payload: string; before: string | null }
type ProfileRow = { userId: string; panEnc: string | null; uanEnc: string | null; bankAccountEnc: string | null; bankAccountIdx: string | null };
/** An HrDocument row as the re-key sees it: the id and the wrapped data key (null once purged, plan 3a D10). */
type DocRow = { id: string; dataKeyEnc: string | null };
type Cells = Record<string, string | null | undefined>;

/* ------------------------------------------------------------------ *
 * In-memory HrChangeRequest and EmployeeProfile tables behind the raw SQL the service issues
 * ------------------------------------------------------------------ */

interface FakeTable {
  /** HrChangeRequest rows (keyed by `id`). */
  rows: Row[];
  /** EmployeeProfile rows (keyed by `userId`: the fake refuses any other id column for it). */
  profiles: ProfileRow[];
  /** HrDocument rows (plan 3a Task 7: live ones carry a wrapped data key, purged ones null). */
  docs: DocRow[];
  /** Programme phase 3: candidates' expected pay and résumé keys. Empty unless a test fills them. */
  applications: Array<{ id: string; expectedPayEnc: string | null }>;
  candidateFiles: DocRow[];
  /** Programme phase 7: rows of the support tables, by table. */
  support: Record<string, Cells[]>;
  client: PrismaClient;
  queryRaw: ReturnType<typeof vi.fn>;
  executeRaw: ReturnType<typeof vi.fn>;
  /** Runs just before a compare-and-swap UPDATE of `table`.`column` on `id` reaches the table (a concurrent writer). */
  beforeUpdate?: (id: string, column: string, table: string) => void;
  /** Answer "no such table/column" to the information_schema probe. */
  missing: boolean;
}

const COUNT = /^SELECT SUBSTRING_INDEX\(`(\w+)`, ':', 1\) AS keyVersionLabel, COUNT\(\*\) AS n FROM `(\w+)` WHERE `\w+` IS NOT NULL GROUP BY keyVersionLabel$/;
const PAGE =
  /^SELECT `(\w+)` AS id, `(\w+)` AS value(?:, `(\w+)` AS source, `(\w+)` AS guard)? FROM `(\w+)` WHERE `(\w+)` IS NOT NULL AND `(\w+)` > \?( AND SUBSTRING_INDEX\(`(\w+)`, ':', 1\) (<>|=) \?)? ORDER BY `(\w+)` LIMIT \?$/;
/** BINARY, not COLLATE utf8mb4_bin: MariaDB refuses a utf8mb4 collation on a column of another charset. */
const UPDATE = /^UPDATE `(\w+)` SET `(\w+)` = \? WHERE `(\w+)` = \? AND BINARY `(\w+)` = \?(?: AND BINARY `(\w+)` = \?)?$/;
/** The re-read after a lost compare-and-swap. */
const REREAD = /^SELECT `(\w+)` AS value FROM `(\w+)` WHERE `(\w+)` = \?$/;
const PROBE = /^SELECT COUNT\(\*\) AS n FROM information_schema\.COLUMNS WHERE TABLE_SCHEMA = DATABASE\(\) AND TABLE_NAME = \? AND COLUMN_NAME = \?$/;

const FAKE_SCHEMA: Record<string, { idColumn: string; columns: string[] }> = {
  HrChangeRequest: { idColumn: "id", columns: ["payloadEnc", "beforeEnc", "decisionNoteEnc", "matchIdx", "payloadHash"] },
  EmployeeProfile: { idColumn: "userId", columns: ["panEnc", "uanEnc", "esiEnc", "bankAccountEnc", "bankAccountIdx"] },
  /** Plan 3a: empty unless a test seeds `docs` (the wrapped data keys' rotation, plan 3a Task 7). */
  HrDocument: { idColumn: "id", columns: ["dataKeyEnc"] },
  /** Plan 6 D2/D6: an exit's sealed reason and interview. Always empty here: the `field` path is covered above. */
  HrExit: { idColumn: "id", columns: ["reasonEnc", "interviewEnc"] },
  /** Programme phase 3. */
  HrApplication: { idColumn: "id", columns: ["expectedPayEnc"] },
  HrCandidateFile: { idColumn: "id", columns: ["dataKeyEnc"] },
  /** Bulk upload: always empty here, like HrExit. */
  HrResumeBatchItem: { idColumn: "id", columns: ["detailsEnc"] },
  /** Programme phase 4: always empty here, like HrExit. */
  HrRequisition: { idColumn: "id", columns: ["budgetEnc"] },
  HrOfferVersion: { idColumn: "id", columns: ["payEnc", "letterEnc"] },
  /** Programme phase 5: empty unless a test fills `support`. */
  HrJoinerDetails: { idColumn: "preJoinerId", columns: ["dataEnc"] },
  HrJoinerPortal: { idColumn: "preJoinerId", columns: ["cannotJoinEnc"] },
  HrJoinerQuestion: { idColumn: "id", columns: ["textEnc", "answerEnc"] },
  HrBackgroundCheck: { idColumn: "id", columns: ["noteEnc"] },
  HrLetter: { idColumn: "id", columns: ["letterEnc", "payEnc"] },
  /** Programme phase 7: empty unless a test fills `support`. */
  HrCase: { idColumn: "id", columns: ["detailsEnc", "ratingCommentEnc"] },
  HrCaseEvent: { idColumn: "id", columns: ["textEnc"] },
  HrCaseFile: { idColumn: "id", columns: ["nameEnc", "dataKeyEnc"] },
  HrExpenseReceipt: { idColumn: "id", columns: ["nameEnc", "dataKeyEnc"] },
  /** Programme phase 8: the same. */
  HrExitClearance: { idColumn: "id", columns: ["noteEnc"] },
  HrPayRecord: { idColumn: "id", columns: ["payEnc", "noteEnc"] },
  HrPayRound: { idColumn: "id", columns: ["budgetEnc", "overBudgetNoteEnc"] },
  HrPayRoundLine: { idColumn: "id", columns: ["payEnc", "noteEnc"] },
  /** Surveys and training: the same. */
  HrSurveyAnswer: { idColumn: "id", columns: ["textEnc", "groupEnc"] },
  HrSurveyNamedAnswer: { idColumn: "id", columns: ["answersEnc"] },
  HrTrainingCertificate: { idColumn: "id", columns: ["nameEnc", "dataKeyEnc"] },
  HrBenefitEvent: { idColumn: "id", columns: ["detailsEnc"] },
  HrBenefitFamilyMember: { idColumn: "id", columns: ["detailsEnc", "agreedEnc", "pendingEnc"] },
  HrBenefitNominee: { idColumn: "id", columns: ["detailsEnc"] },
  HrBenefitEnrolment: { idColumn: "id", columns: ["memberNumberEnc"] },
  HrBenefitFile: { idColumn: "id", columns: ["nameEnc", "dataKeyEnc"] },
  HrBenefitInsurerLine: { idColumn: "id", columns: ["detailsEnc"] },
  /** Learning courses: quiz attempts, and the key of each part of a lesson file. */
  HrLearningAttempt: { idColumn: "id", columns: ["sheetEnc", "answersEnc"] },
  HrLearningFilePart: { idColumn: "id", columns: ["dataKeyEnc"] },
  HrSalaryEntry: { idColumn: "id", columns: ["detailsEnc", "noteEnc"] },
  HrSalaryItem: { idColumn: "id", columns: ["detailsEnc"] },
  HrSalaryMovement: { idColumn: "id", columns: ["amountsEnc"] },
  HrSalaryRun: { idColumn: "id", columns: ["saltEnc", "totalsEnc", "sentBackReasonEnc"] },
  HrSalaryResult: { idColumn: "id", columns: ["refusalEnc", "inputEnc", "resultEnc", "sumsEnc"] },
  HrSalaryNote: { idColumn: "id", columns: ["noteEnc"] },
  HrSalaryCorrection: { idColumn: "id", columns: ["detailsEnc", "noteEnc"] },
  HrSalaryClaim: { idColumn: "id", columns: ["detailsEnc", "reasonEnc"] },
  HrSalaryPreviousIncome: { idColumn: "id", columns: ["detailsEnc", "reasonEnc", "changeReasonEnc"] },
  HrSalaryProof: { idColumn: "id", columns: ["nameEnc", "dataKeyEnc"] },
  HrSalaryFile: { idColumn: "id", columns: ["reasonEnc"] },
  HrSalarySettlement: { idColumn: "id", columns: ["decisionsEnc"] },
  HrSalaryBonusYear: { idColumn: "id", columns: ["decisionsEnc", "replacedEnc", "sentBackReasonEnc"] },
  HrSalaryBonusLine: { idColumn: "id", columns: ["dataEnc"] },
  HrServiceConnection: { idColumn: "id", columns: ["secretsEnc", "webhookSecretEnc"] },
  HrServiceRequest: { idColumn: "id", columns: ["noteEnc"] },
  HrServiceFile: { idColumn: "id", columns: ["nameEnc", "dataKeyEnc"] },
  HrPrivateCase: { idColumn: "id", columns: ["raisedByEnc", "raisedByIdx", "bodyEnc"] },
  HrPrivateCaseEvent: { idColumn: "id", columns: ["bodyEnc"] },
  HrPrivateCaseReader: { idColumn: "id", columns: ["personEnc", "personIdx"] },
  HrPrivateCaseFile: { idColumn: "id", columns: ["metaEnc", "dataKeyEnc"] },
  HrPrivateCaseAccess: { idColumn: "id", columns: ["entryEnc"] }
};

function fakeTable(rows: Row[], profiles: ProfileRow[] = [], docs: DocRow[] = []): FakeTable {
  const state = { rows, profiles, docs, applications: [], candidateFiles: [], support: {}, missing: false } as FakeTable;
  const normalise = (q: Prisma.Sql) => q.sql.replace(/\s+/g, " ").replaceAll(" COLLATE utf8mb4_bin", "").trim();
  const tableOf = (name: string): { idColumn: string; rows: Cells[] } => {
    const shape = FAKE_SCHEMA[name];
    if (!shape) throw new Error(`fake has no table ${name}`);
    const rowsByTable: Record<string, unknown[]> = { HrChangeRequest: state.rows, EmployeeProfile: state.profiles, HrDocument: state.docs, HrExit: [], HrApplication: state.applications, HrCandidateFile: state.candidateFiles, HrResumeBatchItem: [], HrRequisition: [], HrOfferVersion: [], ...state.support };
    return { idColumn: shape.idColumn, rows: (rowsByTable[name] ?? []) as unknown as Cells[] };
  };
  const column = (table: string, name: string) => {
    if (!FAKE_SCHEMA[table]?.columns.includes(name)) throw new Error(`fake table ${table} has no column ${name}`);
    return name;
  };
  const idColumn = (table: string, name: string) => {
    if (FAKE_SCHEMA[table]?.idColumn !== name) throw new Error(`fake table ${table} is not keyed by ${name}`);
    return name;
  };
  const cell = (row: Cells, name: string) => row[name] ?? null;

  state.queryRaw = vi.fn(async (q: Prisma.Sql) => {
    const sql = normalise(q);
    const values = q.values as unknown[];
    if (PROBE.test(sql)) return [{ n: state.missing ? 0n : 1n }];
    let m = COUNT.exec(sql);
    if (m) {
      const col = column(m[2], m[1]);
      const counts = new Map<string, number>();
      for (const row of tableOf(m[2]).rows) {
        const value = cell(row, col);
        if (value === null) continue;
        const version = value.split(":")[0];
        counts.set(version, (counts.get(version) ?? 0) + 1);
      }
      return [...counts].map(([keyVersionLabel, n]) => ({ keyVersionLabel, n: BigInt(n) }));
    }
    m = REREAD.exec(sql);
    if (m) {
      const col = column(m[2], m[1]);
      const id = idColumn(m[2], m[3]);
      const row = tableOf(m[2]).rows.find((r) => r[id] === values[0]);
      return row ? [{ value: cell(row, col) }] : [];
    }
    m = PAGE.exec(sql);
    if (m) {
      const [, idSel, valueCol, sourceCol, guardCol, tableName, , idWhere, filter, , op, idOrder] = m;
      const id = idColumn(tableName, idSel);
      idColumn(tableName, idWhere);
      idColumn(tableName, idOrder);
      const col = column(tableName, valueCol);
      if (sourceCol) column(tableName, sourceCol);
      if (guardCol) column(tableName, guardCol);
      const [after, ...rest] = values as [string, ...unknown[]];
      const version = filter ? (rest.shift() as string) : undefined;
      const equal = op === "=";
      const limit = Number(rest[0]);
      return tableOf(tableName)
        .rows.filter((r) => {
          const value = cell(r, col);
          return value !== null && String(r[id]) > after && (version === undefined || (value.split(":")[0] === version) === equal);
        })
        .sort((a, b) => (String(a[id]) < String(b[id]) ? -1 : 1))
        .slice(0, limit)
        .map((r) => ({
          id: r[id],
          value: cell(r, col),
          ...(sourceCol ? { source: cell(r, sourceCol), guard: cell(r, guardCol) } : {})
        }));
    }
    throw new Error(`fake $queryRaw: unexpected SQL: ${sql}`);
  });

  state.executeRaw = vi.fn(async (q: Prisma.Sql) => {
    const sql = normalise(q);
    const m = UPDATE.exec(sql);
    if (!m) throw new Error(`fake $executeRaw: unexpected SQL: ${sql}`);
    const [, tableName, setCol, idWhere, casCol, guardCol] = m;
    const id = idColumn(tableName, idWhere);
    const col = column(tableName, setCol);
    if (casCol !== col) throw new Error("fake $executeRaw: the CAS must compare the column it sets");
    if (guardCol) column(tableName, guardCol);
    const [next, idValue, previous, guardValue] = q.values as [string, string, string, string | undefined];
    state.beforeUpdate?.(idValue, col, tableName);
    const row = tableOf(tableName).rows.find((r) => r[id] === idValue);
    if (!row || cell(row, col) !== previous) return 0;
    if (guardCol && cell(row, guardCol) !== guardValue) return 0;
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

  it("a lost swap on a row that is gone or already on the active version is skipped, not raced", async () => {
    const { table } = seed();
    const fresh = encryptHrField("rewritten on v2 by the app", aadFor("req-b", "payload"), RING_12);
    table.beforeUpdate = (id, column) => {
      if (column !== "payloadEnc") return;
      if (id === "req-a") table.rows = table.rows.filter((r) => r.id !== "req-a");
      if (id === "req-b") table.rows.find((r) => r.id === "req-b")!.payloadEnc = fresh;
    };

    const report = await rekey(table, { apply: true, ring: RING_12 });

    expect(columnReport(report, "payloadEnc")).toMatchObject({ toMove: 3, rewritten: 1, raced: 0, skipped: 2, failed: 0 });
    expect(table.rows.find((r) => r.id === "req-b")!.payloadEnc).toBe(fresh);
    expect(hrRekeyExitCode([report], 0)).toBe(0);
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
    expect(printed).not.toMatch(/ secret/);
  });

  it("refuses an identifier not in HR_CIPHER_COLUMNS", async () => {
    const { table } = seed();
    const foreign: HrCipherColumn = { table: "User", column: "passwordHash", idColumn: "id", aadEntity: "User", aadField: "password", kind: "field" };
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
    expect(`${printed}\n${JSON.stringify(report)}`).not.toMatch(/ secret/);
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
    expect(`${printed}\n${JSON.stringify(report)}`).not.toMatch(/ secret/);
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

/* ------------------------------------------------------------------ *
 * Plan 2 Task 6 (D13): EmployeeProfile ciphertexts and the two blind indexes
 * ------------------------------------------------------------------ */

const USER_A = "user-asha";
const USER_B = "user-ravi";
/** Invented, masked test data only (plan 2 Global Constraints). */
const ACCOUNT = "000123456789";
const OTHER_ACCOUNT = "000987654321";
const NEW_ACCOUNT = "000555666777";
const PAN = "ABCDE1234F";
const UAN = "100200300400";
const pAad = (userId: string, field: HrProfileCipherField) => profileAad(ORG, userId, field);
const indexOf = (account: string, keyRing: HrKeyRing) => hrBlindIndex(BANK_INDEX_PURPOSE, account, ORG, keyRing);
const registered = (table: string, column: string) => HR_CIPHER_COLUMNS.find((c) => c.table === table && c.column === column)!;

function profileRow(userId: string, keyRing: HrKeyRing, account = ACCOUNT): ProfileRow {
  return {
    userId,
    panEnc: encryptHrField(PAN, pAad(userId, "pan"), keyRing),
    uanEnc: encryptHrField(UAN, pAad(userId, "uan"), keyRing),
    bankAccountEnc: encryptHrField(account, pAad(userId, "bankAccount"), keyRing),
    bankAccountIdx: indexOf(account, keyRing)
  };
}

const bankChange = (accountNumber: string) => ({
  field: "bank" as const,
  value: { accountNumber, ifsc: "ABCD0123456", bankName: "Test Bank", accountHolderName: "Asha Test" }
});

/** A PENDING PROFILE_SENSITIVE bank request as the engine writes it: a sealed envelope, its hash, and
 *  the matchIdx of the requested account under the ring that was active then. */
function bankRequest(id: string, keyRing: HrKeyRing, account = ACCOUNT): Row {
  const { payloadEnc, payloadHash } = sealPayload(bankChange(account), aadFor(id, "payload"), keyRing);
  return { id, payloadEnc, beforeEnc: null, payloadHash, matchIdx: indexOf(account.replace(/\D/g, ""), keyRing) };
}

const profileOf = (table: FakeTable, userId: string) => table.profiles.find((p) => p.userId === userId)!;
const columnOf = (report: HrRekeyReport, table: string, column: string) => report.columns.find((c) => c.table === table && c.column === column)!;

describe("rekeyHrData: EmployeeProfile and blind indexes (plan 2 Task 6)", () => {
  it("--apply moves EmployeeProfile panEnc/uanEnc/bankAccountEnc from v1 to v2 using userId as the AAD id", async () => {
    const table = fakeTable([], [profileRow(USER_A, RING_1), profileRow(USER_B, RING_12, OTHER_ACCOUNT)]);

    const report = await rekey(table, { apply: true, ring: RING_12, batchSize: 1 });

    expect(report.refused).toBeNull();
    for (const column of ["panEnc", "uanEnc", "bankAccountEnc"]) {
      expect(columnOf(report, "EmployeeProfile", column)).toMatchObject({ byVersion: { v1: 1, v2: 1 }, toMove: 1, rewritten: 1, raced: 0, failed: 0 });
    }
    for (const [userId, account] of [
      [USER_A, ACCOUNT],
      [USER_B, OTHER_ACCOUNT]
    ] as const) {
      const row = profileOf(table, userId);
      expect(decryptHrField(row.panEnc!, pAad(userId, "pan"), RING_2_ONLY)).toBe(PAN);
      expect(decryptHrField(row.uanEnc!, pAad(userId, "uan"), RING_2_ONLY)).toBe(UAN);
      expect(decryptHrField(row.bankAccountEnc!, pAad(userId, "bankAccount"), RING_2_ONLY)).toBe(account);
      // Still bound to its own person: another userId's AAD does not open it.
      const other = userId === USER_A ? USER_B : USER_A;
      expect(() => decryptHrField(row.panEnc!, pAad(other, "pan"), RING_2_ONLY)).toThrow();
    }
  });

  it("--apply recomputes bankAccountIdx under v2, and the duplicate-account flag still matches with v1 removed", async () => {
    const table = fakeTable([], [profileRow(USER_A, RING_1)]);
    const v1Index = profileOf(table, USER_A).bankAccountIdx!;
    // Why the index must move: with v1 gone, a lookup (every ring version) no longer finds a v1 index.
    expect(hrBlindIndexCandidates(BANK_INDEX_PURPOSE, ACCOUNT, ORG, RING_2_ONLY)).not.toContain(v1Index);

    const report = await rekey(table, { apply: true, verify: true, ring: RING_12 });

    expect(columnOf(report, "EmployeeProfile", "bankAccountIdx")).toMatchObject({
      kind: "blindIndex",
      byVersion: { v1: 1 },
      toMove: 1,
      rewritten: 1,
      raced: 0,
      failed: 0,
      verified: 1,
      verifyFailed: 0
    });
    const stored = profileOf(table, USER_A).bankAccountIdx!;
    expect(stored).toBe(indexOf(ACCOUNT, RING_2_ONLY));
    // The handler's flag looks up every version of the requested account (hrBlindIndexCandidates).
    expect(hrBlindIndexCandidates(BANK_INDEX_PURPOSE, ACCOUNT, ORG, RING_2_ONLY)).toContain(stored);
    expect(hrRekeyReportFailed(report)).toBe(false);
  });

  it("the bankAccountIdx recompute equals what PROFILE_CHANGE_HANDLER.apply stores for a formatted account number", async () => {
    const envRing = getHrKeyRing();
    const upsert = vi.fn(async (_args: { create: Cells }) => ({ userId: USER_A }));
    const tx = { employeeProfile: { findUnique: vi.fn(async () => null), upsert } } as unknown as Prisma.TransactionClient;
    await runInTenant(
      fakeTable([]).client,
      () =>
        PROFILE_CHANGE_HANDLER.apply({
          tx,
          requestId: "req-apply",
          subjectUserId: USER_A,
          makerId: USER_A,
          checkerId: USER_B,
          field: "bank",
          payload: bankChange("0001-2345 6789")
        }),
      ORG,
      SLUG
    );
    const written = upsert.mock.calls[0][0].create;
    const stored = { bankAccountEnc: written.bankAccountEnc!, bankAccountIdx: written.bankAccountIdx! };

    // The rekey reads exactly these two columns (source and guard are both bankAccountEnc).
    const row = { id: USER_A, source: stored.bankAccountEnc, guard: stored.bankAccountEnc };
    expect(recomputeHrBlindIndex(registered("EmployeeProfile", "bankAccountIdx"), row, ORG, envRing)).toBe(stored.bankAccountIdx);
    // And the stored row passes --verify unchanged.
    const table = fakeTable([], [{ userId: USER_A, panEnc: null, uanEnc: null, ...stored }]);
    const report = await rekey(table, { apply: false, verify: true, ring: envRing });
    expect(columnOf(report, "EmployeeProfile", "bankAccountIdx")).toMatchObject({ verified: 1, verifyFailed: 0 });
  });

  it("a blind index on a version the ring no longer has does not refuse the tenant: it is recomputed from its readable source", async () => {
    // v1 is gone from the ring; the sources are already on v2, only the two indexes are still on v1.
    const profile = profileRow(USER_A, RING_12);
    profile.bankAccountIdx = indexOf(ACCOUNT, RING_1);
    const request = { ...bankRequest("req-bank", RING_12), matchIdx: indexOf(ACCOUNT, RING_1) };
    const table = fakeTable([request], [profile]);

    const report = await rekey(table, { apply: true, verify: true, ring: RING_2_ONLY });

    expect(report.refused).toBeNull();
    for (const [tableName, column] of [
      ["EmployeeProfile", "bankAccountIdx"],
      ["HrChangeRequest", "matchIdx"]
    ] as const) {
      expect(columnOf(report, tableName, column)).toMatchObject({ byVersion: { v1: 1 }, unknown: 0, toMove: 1, rewritten: 1, raced: 0, failed: 0, verified: 1, verifyFailed: 0 });
    }
    expect(profileOf(table, USER_A).bankAccountIdx).toBe(indexOf(ACCOUNT, RING_2_ONLY));
    expect(table.rows[0].matchIdx).toBe(indexOf(ACCOUNT, RING_2_ONLY));
    expect(hrRekeyExitCode([report], 0)).toBe(0);

    // A SOURCE on the removed version still refuses the whole tenant, writing nothing.
    const stale = fakeTable([], [profileRow(USER_B, RING_1)]);
    const before = JSON.stringify(stale.profiles);
    const refused = await rekey(stale, { apply: true, ring: RING_2_ONLY });
    expect(refused.refused).toMatchObject({ code: "HR_KEY_VERSION_UNKNOWN" });
    expect(columnOf(refused, "EmployeeProfile", "bankAccountEnc")).toMatchObject({ unknown: 1 });
    expect(columnOf(refused, "EmployeeProfile", "bankAccountIdx")).toMatchObject({ unknown: 0 });
    expect(stale.executeRaw).not.toHaveBeenCalled();
    expect(JSON.stringify(stale.profiles)).toBe(before);
  });

  it("--apply recomputes a PENDING bank request's matchIdx from its sealed payload, so it still matches with v1 removed", async () => {
    const table = fakeTable([bankRequest("req-bank", RING_1)]);
    const hash = table.rows[0].payloadHash;

    const report = await rekey(table, { apply: true, verify: true, ring: RING_12 });

    expect(columnOf(report, "HrChangeRequest", "matchIdx")).toMatchObject({ kind: "blindIndex", toMove: 1, rewritten: 1, failed: 0, verified: 1, verifyFailed: 0 });
    const row = table.rows[0];
    expect(row.payloadEnc.startsWith("v2:")).toBe(true);
    expect(row.payloadHash).toBe(hash); // a re-key never changes the hash the checker approves
    expect(row.matchIdx).toBe(indexOf(ACCOUNT, RING_2_ONLY));
    expect(hrBlindIndexCandidates(BANK_INDEX_PURPOSE, ACCOUNT, ORG, RING_2_ONLY)).toContain(row.matchIdx);
  });

  it("a bankAccountIdx row whose source changed mid-run is left alone (CAS on both columns) and moved next run", async () => {
    const table = fakeTable([], [profileRow(USER_A, RING_1), profileRow(USER_B, RING_1, OTHER_ACCOUNT)]);
    table.beforeUpdate = (id, column) => {
      if (column !== "bankAccountIdx") return;
      const row = profileOf(table, id);
      if (id === USER_A) {
        // A replica still on v1 applies a bank change: both columns change.
        row.bankAccountEnc = encryptHrField(NEW_ACCOUNT, pAad(USER_A, "bankAccount"), RING_1);
        row.bankAccountIdx = indexOf(NEW_ACCOUNT, RING_1);
      } else {
        // Only the source changes (the index is the one the run read): the CAS on the source catches it.
        row.bankAccountEnc = encryptHrField(NEW_ACCOUNT, pAad(USER_B, "bankAccount"), RING_12);
      }
    };

    const first = await rekey(table, { apply: true, ring: RING_12 });
    table.beforeUpdate = undefined;

    expect(columnOf(first, "EmployeeProfile", "bankAccountIdx")).toMatchObject({ toMove: 2, rewritten: 0, raced: 2, failed: 0 });
    expect(profileOf(table, USER_A).bankAccountIdx).toBe(indexOf(NEW_ACCOUNT, RING_1));
    expect(profileOf(table, USER_B).bankAccountIdx).toBe(indexOf(OTHER_ACCOUNT, RING_1));
    expect(hrRekeyExitCode([first], 0)).toBe(3);

    const second = await rekey(table, { apply: true, ring: RING_12 });

    expect(columnOf(second, "EmployeeProfile", "bankAccountIdx")).toMatchObject({ toMove: 2, rewritten: 2, raced: 0, failed: 0 });
    // Each index now follows the account the row actually holds.
    expect(profileOf(table, USER_A).bankAccountIdx).toBe(indexOf(NEW_ACCOUNT, RING_2_ONLY));
    expect(profileOf(table, USER_B).bankAccountIdx).toBe(indexOf(NEW_ACCOUNT, RING_2_ONLY));
    expect(hrRekeyExitCode([second], 0)).toBe(0);
  });

  it("a matchIdx cleared by a decision mid-run is left alone and counted as skipped, not raced (exit 0), and the next run finds nothing to move", async () => {
    const table = fakeTable([bankRequest("req-bank", RING_1)]);
    table.beforeUpdate = (id, column) => {
      if (column === "matchIdx") table.rows.find((r) => r.id === id)!.matchIdx = null;
    };

    const first = await rekey(table, { apply: true, ring: RING_12 });
    table.beforeUpdate = undefined;
    expect(columnOf(first, "HrChangeRequest", "matchIdx")).toMatchObject({ toMove: 1, rewritten: 0, raced: 0, skipped: 1 });
    expect(table.rows[0].matchIdx).toBeNull();
    // Nothing is left on an old version, so the run does not ask to be run again.
    expect(hrRekeyExitCode([first], 0)).toBe(0);
    expect(formatHrRekeyReport(first).join("\n")).toMatch(/matchIdx .*raced=0 skipped=1/);

    const second = await rekey(table, { apply: true, ring: RING_12 });
    expect(columnOf(second, "HrChangeRequest", "matchIdx")).toMatchObject({ byVersion: {}, toMove: 0, rewritten: 0 });
  });

  it("a matchIdx whose payload does not match its payloadHash fails by id (HR_PAYLOAD_INTEGRITY) and is not rewritten", async () => {
    const good = bankRequest("req-good", RING_1);
    const damaged = { ...bankRequest("req-damaged", RING_1), payloadHash: "f".repeat(64) };
    const table = fakeTable([good, damaged]);

    const report = await rekey(table, { apply: true, ring: RING_12 });

    expect(columnOf(report, "HrChangeRequest", "matchIdx")).toMatchObject({
      toMove: 2,
      rewritten: 1,
      failed: 1,
      failures: [{ id: "req-damaged", code: "HR_PAYLOAD_INTEGRITY" }]
    });
    expect(table.rows.find((r) => r.id === "req-damaged")!.matchIdx).toBe(indexOf(ACCOUNT, RING_1));
    expect(hrRekeyReportFailed(report)).toBe(true);
    const printed = `${formatHrRekeyReport(report).join("\n")}\n${JSON.stringify(report)}`;
    expect(printed).not.toContain(ACCOUNT);
    for (const row of table.rows) expect(printed).not.toContain(row.matchIdx!);
  });

  it("--verify checks every blind index equals a recompute, and reports a mismatch by id without writing", async () => {
    const table = fakeTable([bankRequest("req-bank", RING_12)], [profileRow(USER_A, RING_12), profileRow(USER_B, RING_12, OTHER_ACCOUNT)]);
    // Ravi's index points at Asha's account: on the active version, but not his account's index.
    profileOf(table, USER_B).bankAccountIdx = profileOf(table, USER_A).bankAccountIdx;
    const before = JSON.stringify(table.profiles);

    const report = await rekey(table, { apply: false, verify: true, ring: RING_12 });

    expect(columnOf(report, "EmployeeProfile", "bankAccountIdx")).toMatchObject({
      verified: 1,
      verifyFailed: 1,
      verifyFailures: [{ id: USER_B, code: "HR_BLIND_INDEX_MISMATCH" }]
    });
    expect(columnOf(report, "HrChangeRequest", "matchIdx")).toMatchObject({ verified: 1, verifyFailed: 0 });
    expect(table.executeRaw).not.toHaveBeenCalled();
    expect(JSON.stringify(table.profiles)).toBe(before);
    expect(hrRekeyReportFailed(report)).toBe(true);
    const printed = `${formatHrRekeyReport(report).join("\n")}\n${JSON.stringify(report)}`;
    expect(printed).toContain(USER_B);
    expect(printed).not.toContain(profileOf(table, USER_A).bankAccountIdx!);
  });

  it("the key check covers a blind index through its source: a source this ring cannot open refuses the workspace", async () => {
    // The source is already on v2 (its own column has nothing to move, so no check of its own), but
    // under another environment's v2 key; only the index is on v1.
    const otherEnvironment = ring(`v1:${K1},v2:${hex()}`);
    const row = profileRow(USER_A, otherEnvironment);
    row.bankAccountIdx = indexOf(ACCOUNT, RING_1);
    const table = fakeTable([], [row]);
    const before = JSON.stringify(table.profiles);

    const report = await rekey(table, { apply: true, ring: RING_12 });

    expect(report.refused).toMatchObject({ code: "HR_REKEY_KEY_MISMATCH", message: expect.stringContaining("EmployeeProfile.bankAccountIdx") });
    expect(columnOf(report, "EmployeeProfile", "bankAccountEnc")).toMatchObject({ toMove: 0 });
    expect(table.executeRaw).not.toHaveBeenCalled();
    expect(JSON.stringify(table.profiles)).toBe(before);
  });

  it("the matchIdx recompute is the handler's own matchIndex, for both kinds that declare one", async () => {
    const envRing = getHrKeyRing();
    const request = bankRequest("req-pin", envRing, "0001-2345 6789");
    const expected = await runInTenant(fakeTable([]).client, async () => PROFILE_CHANGE_HANDLER.matchIndex!(bankChange("0001-2345 6789"))!.index, ORG, SLUG);

    expect(recomputeHrBlindIndex(registered("HrChangeRequest", "matchIdx"), { id: "req-pin", source: request.payloadEnc, guard: request.payloadHash! }, ORG, envRing)).toBe(expected);

    // A joiner's details hold the bank among other fields (programme phase 5); the index is the same one.
    const joining = { bank: bankChange("0001-2345 6789").value, pan: "ABCPE1234F" };
    const sealed = sealPayload(joining, aadFor("req-joining", "payload"), envRing);
    const ofJoining = await runInTenant(fakeTable([]).client, async () => hrChangeHandler("JOINING_DETAILS")!.matchIndex!(joining)!.index, ORG, SLUG);
    expect(ofJoining).toBe(expected);
    expect(recomputeHrBlindIndex(registered("HrChangeRequest", "matchIdx"), { id: "req-joining", source: sealed.payloadEnc, guard: sealed.payloadHash }, ORG, envRing)).toBe(expected);

    // Another kind with a matchIndex would need its own source in HR_CIPHER_COLUMNS: fail loudly here.
    const withMatchIndex = hrChangeKinds.filter((kind) => hrChangeHandler(kind)?.matchIndex !== undefined);
    expect(withMatchIndex).toEqual(["PROFILE_SENSITIVE", "JOINING_DETAILS"]);
  });

  it("refuses an idColumn that is not 'id' or 'userId'", async () => {
    const table = fakeTable([]);
    for (const idColumn of ["subjectUserId", "id` OR 1=1 --", ""]) {
      const forged = { ...registered("EmployeeProfile", "panEnc"), idColumn } as unknown as HrCipherColumn;
      expect(() => assertHrCipherColumnShape(forged)).toThrow(/idColumn/);
      await expect(rekey(table, { apply: true, ring: RING_12, columns: [forged] })).rejects.toThrow(/HR_CIPHER_COLUMNS/);
    }
    // A blind index needs a registered source and purpose; a ciphertext column has neither.
    const index = registered("EmployeeProfile", "bankAccountIdx");
    expect(() => assertHrCipherColumnShape({ ...index, source: undefined })).toThrow(/source/);
    expect(() => assertHrCipherColumnShape({ ...index, purpose: "bank:account" })).toThrow(/purpose/);
    expect(() => assertHrCipherColumnShape({ ...index, source: { ...index.source!, guard: "x` OR 1=1 --" } })).toThrow(/identifier/);
    expect(() => assertHrCipherColumnShape({ ...registered("EmployeeProfile", "panEnc"), purpose: "bankAccount" })).toThrow(/purpose/);
    expect(table.queryRaw).not.toHaveBeenCalled();
    expect(table.executeRaw).not.toHaveBeenCalled();
  });
});

/* ------------------------------------------------------------------ *
 * Plan 3a Task 7: HrDocument wrapped data keys (the files are never touched)
 * ------------------------------------------------------------------ */

describe("rekeyHrData: HrDocument wrapped data keys (plan 3a Task 7)", () => {
  const dAad = (id: string, field: "file" | "dataKey") => ({ orgId: ORG, entity: "HrDocument", id, field });

  it("--apply re-wraps HrDocument.dataKeyEnc from v1 to v2 with its own id as the AAD id, and a purged row (null) is skipped", async () => {
    const dir = await mkdtemp(path.join(tmpdir(), "hr-rekey-docs-"));
    try {
      // Two live documents, each with its own data key and an encrypted file on disk; one purged row (key shredded).
      const plain = new Map<string, Buffer>();
      const docs: DocRow[] = [];
      for (const id of ["doc-a", "doc-b"]) {
        const bytes = Buffer.from(`%PDF-1.4 TS-PLAINTEXT-MARKER ${id}`, "latin1");
        const dek = newHrDataKey();
        await writeFile(path.join(dir, `${id}.bin`), encryptHrFile(bytes, dek, dAad(id, "file")));
        docs.push({ id, dataKeyEnc: wrapHrDataKey(dek, dAad(id, "dataKey"), RING_1) });
        dek.fill(0);
        plain.set(id, bytes);
      }
      docs.push({ id: "doc-purged", dataKeyEnc: null });
      const filesBefore = await Promise.all(["doc-a", "doc-b"].map((id) => readFile(path.join(dir, `${id}.bin`))));
      const table = fakeTable([], [], docs);

      const report = await rekey(table, { apply: true, verify: true, ring: RING_12 });

      expect(report.refused).toBeNull();
      expect(columnOf(report, "HrDocument", "dataKeyEnc")).toMatchObject({ byVersion: { v1: 2 }, toMove: 2, rewritten: 2, raced: 0, failed: 0, verified: 2, verifyFailed: 0 });
      // The purged row is never read, written or counted: its key stays shredded.
      expect(table.docs.find((d) => d.id === "doc-purged")!.dataKeyEnc).toBeNull();
      for (const call of table.executeRaw.mock.calls) expect((call[0] as Prisma.Sql).values).not.toContain("doc-purged");
      for (const [i, id] of ["doc-a", "doc-b"].entries()) {
        const moved = table.docs.find((d) => d.id === id)!.dataKeyEnc!;
        expect(moved.startsWith("v2:")).toBe(true);
        // v1 removed: the re-wrapped key opens under v2 alone, bound to its own id only.
        const dek = unwrapHrDataKey(moved, dAad(id, "dataKey"), RING_2_ONLY);
        expect(() => unwrapHrDataKey(moved, dAad(id === "doc-a" ? "doc-b" : "doc-a", "dataKey"), RING_2_ONLY)).toThrow();
        // The file was never touched: byte-identical, and it still decrypts with the re-wrapped key.
        const file = await readFile(path.join(dir, `${id}.bin`));
        expect(file.equals(filesBefore[i])).toBe(true);
        expect(decryptHrFile(file, dek, dAad(id, "file")).equals(plain.get(id)!)).toBe(true);
        dek.fill(0);
      }
      // A second run moves nothing.
      table.executeRaw.mockClear();
      const again = await rekey(table, { apply: true, ring: RING_12 });
      expect(columnOf(again, "HrDocument", "dataKeyEnc")).toMatchObject({ byVersion: { v2: 2 }, toMove: 0, rewritten: 0 });
      expect(table.executeRaw).not.toHaveBeenCalled();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe("rekeyHrData: candidates (programme phase 3)", () => {
  it("--apply moves a résumé's key and the expected pay, each under its own entity; an erased row is skipped", async () => {
    const fileAad = { orgId: ORG, entity: "HrCandidateFile", id: "f-1", field: "dataKey" };
    const payAad = { orgId: ORG, entity: "HrApplication", id: "a-1", field: "expectedPay" };
    const dek = newHrDataKey();
    const table = fakeTable([]);
    table.candidateFiles.push({ id: "f-1", dataKeyEnc: wrapHrDataKey(dek, fileAad, RING_1) }, { id: "f-2", dataKeyEnc: null });
    table.applications.push({ id: "a-1", expectedPayEnc: encryptHrField("18 lakh", payAad, RING_1) }, { id: "a-2", expectedPayEnc: null });
    const report = await rekey(table, { apply: true, verify: true, ring: RING_12 });
    expect(report.refused).toBeNull();
    for (const [name, column] of [["HrCandidateFile", "dataKeyEnc"], ["HrApplication", "expectedPayEnc"]]) expect(columnOf(report, name, column)).toMatchObject({ rewritten: 1, failed: 0, verified: 1, verifyFailed: 0 });
    expect(unwrapHrDataKey(table.candidateFiles[0].dataKeyEnc!, fileAad, RING_2_ONLY).equals(dek)).toBe(true);
    expect(decryptHrField(table.applications[0].expectedPayEnc!, payAad, RING_2_ONLY)).toBe("18 lakh");
    expect([table.candidateFiles[1].dataKeyEnc, table.applications[1].expectedPayEnc]).toEqual([null, null]);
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
  it("the registry covers every *Enc and *Idx column of every Hr* model and of EmployeeProfile", () => {
    const here = path.dirname(fileURLToPath(import.meta.url));
    const schema = readFileSync(path.resolve(here, "../../prisma/schema.prisma"), "utf8");
    const found: string[] = [];
    for (const block of schema.split(/^model /m).slice(1)) {
      const name = block.slice(0, block.indexOf(" "));
      if (!name.startsWith("Hr") && name !== "EmployeeProfile") continue;
      const body = block.slice(0, block.indexOf("\n}"));
      for (const line of body.split("\n")) {
        const [field, type] = line.trim().split(/\s+/);
        if ((field?.endsWith("Enc") || field?.endsWith("Idx")) && type?.startsWith("String")) found.push(`${name}.${field}`);
      }
    }
    expect(found).toEqual(expect.arrayContaining(["EmployeeProfile.bankAccountIdx", "HrChangeRequest.matchIdx", "EmployeeProfile.panEnc"]));
    const registeredColumns = HR_CIPHER_COLUMNS.map((c) => `${c.table}.${c.column}`);
    expect([...registeredColumns].sort()).toEqual([...found].sort());
    // Every *Idx column is a blind index recomputed from a registered source; every *Enc one is not.
    for (const c of HR_CIPHER_COLUMNS) expect(c.kind === "blindIndex").toBe(c.column.endsWith("Idx"));
  });

  it("is frozen and every identifier is a plain name", () => {
    expect(Object.isFrozen(HR_CIPHER_COLUMNS)).toBe(true);
    for (const column of HR_CIPHER_COLUMNS) {
      expect(Object.isFrozen(column)).toBe(true);
      expect(column.table).toMatch(/^[A-Za-z]\w*$/);
      expect(column.column).toMatch(/^[A-Za-z]\w*$/);
      expect(["id", "userId", "preJoinerId"]).toContain(column.idColumn);
      expect(["field", "dataKey", "blindIndex"]).toContain(column.kind);
      if (column.source) expect(Object.isFrozen(column.source)).toBe(true);
      expect(() => assertHrCipherColumnShape(column)).not.toThrow();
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
    skipped: 0,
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

describe("rekeyHrData: private reports (programme phase 7 D13)", () => {
  it("the sealed person and their index move together, so the person still finds their report once the old key is gone", async () => {
    const table = fakeTable([]);
    const aad = (entity: string, id: string, field: string) => ({ orgId: ORG, entity, id, field });
    const index = (keyRing: HrKeyRing) => hrBlindIndex("privateCasePerson", USER_A, ORG, keyRing);
    table.support = {
      HrPrivateCase: [{ id: "r-1", raisedByEnc: encryptHrField(USER_A, aad("HrPrivateCase", "r-1", "raisedBy"), RING_1), raisedByIdx: index(RING_1), bodyEnc: encryptHrField("{}", aad("HrPrivateCase", "r-1", "body"), RING_1) }],
      HrPrivateCaseReader: [{ id: "p-1", personEnc: encryptHrField(USER_A, aad("HrPrivateCaseReader", "p-1", "person"), RING_1), personIdx: index(RING_1) }]
    };
    const report = await rekey(table, { apply: true, verify: true, ring: RING_12 });
    expect(hrRekeyReportFailed(report)).toBe(false);
    const [[row], [reader]] = [table.support.HrPrivateCase, table.support.HrPrivateCaseReader];
    expect([row.raisedByIdx, reader.personIdx]).toEqual([index(RING_2_ONLY), index(RING_2_ONLY)]);
    expect(decryptHrField(row.raisedByEnc!, aad("HrPrivateCase", "r-1", "raisedBy"), RING_2_ONLY)).toBe(USER_A);
    expect(decryptHrField(reader.personEnc!, aad("HrPrivateCaseReader", "p-1", "person"), RING_2_ONLY)).toBe(USER_A);
    expect(JSON.stringify(report)).not.toContain(USER_A);
  });
});

describe("the counting query on MySQL", () => {
  it("groups by a name that is no column of any table: GROUP BY takes a column before an alias (some have `version`)", () => {
    const schema = readFileSync(fileURLToPath(new URL("../../prisma/schema.prisma", import.meta.url)), "utf8");
    const source = readFileSync(fileURLToPath(new URL("../../src/services/hr-rekey.service.ts", import.meta.url)), "utf8");
    const alias = /GROUP BY (\w+)`/.exec(source)?.[1];
    expect(alias).toBeDefined();
    expect(schema).not.toMatch(new RegExp(`^ {2}${alias} `, "m"));
    expect(schema).toMatch(/^ {2}version /m);
  });
});
