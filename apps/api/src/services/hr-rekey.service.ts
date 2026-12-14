/**
 * WHAT: HR key rotation for one tenant (spec 2026-12-14-hrms-design.md section 6 C9; plan 1b
 * Task 8, decision D3). Moves every value in every encrypted HR column onto the ring's active
 * version, so the old key can be removed. `scripts/hr-rekey.ts` (`npm run hr:rekey`) runs it for
 * every org; this module holds the rules and is what the tests drive.
 *
 * THE REGISTRY: HR_CIPHER_COLUMNS lists every encrypted HR column, with the AAD entity and field it
 * was written under and its kind: a `field` value moves with reencryptHrField, a wrapped `dataKey`
 * with rewrapHrDataKey (its own sub-key, D4). Later phases add their columns HERE and nowhere
 * else; hr-rekey.test.ts fails while an `*Enc` column of an `Hr*` model is missing from it. Table
 * and column names reach SQL only from this list (the very entries, checked against a plain-name
 * pattern), never from input.
 *
 * PER COLUMN:
 *   1. probe information_schema (a tenant not yet migrated has no table: reported, not failed);
 *   2. count rows by version prefix. A version the ring lacks, or a value that is no ciphertext at
 *      all ("malformed"), stops the whole tenant before anything is written (HR_KEY_VERSION_UNKNOWN,
 *      with the counts): the ring is missing a key, and that is the operator's call, not ours;
 *   3. with `apply`, a KEY CHECK first, across every column before any write: up to 5 rows already on
 *      the active version must decrypt (or, when a column has none yet, up to 5 rows on older
 *      versions, each with its own key). Any failure refuses the whole tenant, nothing written
 *      (HR_REKEY_KEY_MISMATCH): the ring has the right version NUMBERS but not the app's keys, which
 *      is the script run with another environment than the app's. Moving rows then would re-encrypt
 *      nothing readable, or fail every row;
 *   4. with `apply`, page by id through the rows not on the active version: re-encrypt under the
 *      AAD rebuilt from the tenant's orgId and the row's own id (never anything stored beside it),
 *      then a compare-and-swap `UPDATE ... WHERE id = ? AND BINARY col = <the value read>`. That single
 *      statement is the row's whole transaction: a concurrent writer wins (counted in `raced`, moved
 *      on the next run), and a row that fails is counted in `failed` with its id and error code
 *      while the rest still move;
 *   5. with `verify`, decrypt every row (after the apply, when both are asked) and count failures.
 *
 * REFUSES, before any query: a ring pinned below its newest key (HR_REKEY_PINNED: that is the
 * mid-rolling-deploy state of D3, where a re-key would do nothing or try to move rows DOWN, which
 * reencryptHrField also refuses per row with HR_REKEY_DOWNGRADE), and a column that is not one of
 * the registry's own entries. No ring at all is getHrKeyRing's 503 HR_KEYS_MISSING.
 *
 * NEVER LOGS: this module prints nothing. The report carries counts, row ids and error codes only,
 * never plaintext, ciphertext or key material; a non-ciphertext value's prefix is bucketed as
 * "malformed" rather than echoed, since it may be plaintext.
 */
import { Prisma } from "@prisma/client";

import { prisma } from "../config/prisma.js";
import { requireTenantContext } from "../config/tenant-context.js";
import { AppError } from "../middleware/error.js";
import { errorCodeOf } from "../utils/error-code.js";
import { decryptHrField, getHrKeyRing, reencryptHrField, rewrapHrDataKey, unwrapHrDataKey, type HrAad, type HrKeyRing } from "../utils/hr-crypto.js";

export type HrCipherKind = "field" | "dataKey";

export interface HrCipherColumn {
  readonly table: string;
  readonly column: string;
  /** AAD `entity` the column was written under. */
  readonly aadEntity: string;
  /** AAD `field` the column was written under. */
  readonly aadField: string;
  readonly kind: HrCipherKind;
}

/** Every encrypted HR column. Phases 2+ append (EmployeeProfile fields, HrDocument wrapped keys). */
export const HR_CIPHER_COLUMNS: ReadonlyArray<HrCipherColumn> = Object.freeze(
  (
    [
      { table: "HrChangeRequest", column: "payloadEnc", aadEntity: "HrChangeRequest", aadField: "payload", kind: "field" },
      { table: "HrChangeRequest", column: "beforeEnc", aadEntity: "HrChangeRequest", aadField: "before", kind: "field" }
    ] satisfies HrCipherColumn[]
  ).map((column) => Object.freeze(column))
);

const IDENTIFIER = /^[A-Za-z]\w{0,63}$/;
const VERSION_LABEL = /^v[1-9]\d{0,3}$/;
const MALFORMED = "malformed";
const DEFAULT_BATCH = 200;
const MAX_BATCH = 5000;
/** Ids kept per column for the printed report; the counts stay exact beyond it. */
const MAX_LISTED_FAILURES = 100;

/* ------------------------------------------------------------------ *
 * Refusals
 * ------------------------------------------------------------------ */

/** Throws 409 HR_REKEY_PINNED while HR_DATA_KEY_ACTIVE pins a version below the ring's newest (D3). */
export function assertHrRingReadyForRekey(ring: HrKeyRing): void {
  const newest = Math.max(...ring.versions());
  if (ring.active < newest) {
    throw new AppError(
      409,
      `HR_DATA_KEY_ACTIVE pins v${ring.active}, but the ring's newest key is v${newest}. Re-keying now would move nothing (or try to move v${newest} data down). Finish the rollout and unset HR_DATA_KEY_ACTIVE first.`,
      { code: "HR_REKEY_PINNED", details: { active: ring.active, newest } }
    );
  }
}

function assertRegistered(column: HrCipherColumn): void {
  // The registry's OWN entries only: a copy with the same names is still refused, so nothing built
  // at run time can reach Prisma.raw.
  if (!HR_CIPHER_COLUMNS.includes(column)) {
    throw new Error("hr:rekey only touches columns listed in HR_CIPHER_COLUMNS.");
  }
  if (!IDENTIFIER.test(column.table) || !IDENTIFIER.test(column.column)) {
    throw new Error("An HR_CIPHER_COLUMNS entry has a table or column name that is not a plain identifier.");
  }
}

/* ------------------------------------------------------------------ *
 * Per-kind operations
 * ------------------------------------------------------------------ */

export interface HrCipherOps {
  /** The value under the active version (the same string when already there). */
  move(value: string, aad: HrAad, ring: HrKeyRing): string;
  /** Throws unless the value opens under `aad`. */
  check(value: string, aad: HrAad, ring: HrKeyRing): void;
}

const OPS: Record<HrCipherKind, HrCipherOps> = {
  field: {
    move: (value, aad, ring) => reencryptHrField(value, aad, ring),
    check: (value, aad, ring) => {
      decryptHrField(value, aad, ring);
    }
  },
  dataKey: {
    move: (value, aad, ring) => rewrapHrDataKey(value, aad, ring),
    check: (value, aad, ring) => {
      unwrapHrDataKey(value, aad, ring).fill(0);
    }
  }
};

export function hrCipherOps(kind: HrCipherKind): HrCipherOps {
  return OPS[kind];
}

/* ------------------------------------------------------------------ *
 * The report
 * ------------------------------------------------------------------ */

export interface HrRekeyFailure {
  id: string;
  /** An error code (HR_DECRYPT_FAILED, HR_KEY_VERSION_UNKNOWN, ...), never a message. */
  code: string;
}

export interface HrRekeyColumnReport {
  table: string;
  column: string;
  kind: HrCipherKind;
  /** The tenant has no such table/column yet (not migrated): nothing to do. */
  tableMissing: boolean;
  /** Non-null rows per version ("v1", "v2", ...); a value that is no ciphertext counts as "malformed". */
  byVersion: Record<string, number>;
  /** Rows on a version the ring lacks, plus malformed ones. Any makes the tenant refuse. */
  unknown: number;
  /** Rows not on the active version, as counted before any write. */
  toMove: number;
  rewritten: number;
  /** Changed by someone else between read and write; left alone, moved on the next run. */
  raced: number;
  failed: number;
  failures: HrRekeyFailure[];
  verified: number;
  verifyFailed: number;
  verifyFailures: HrRekeyFailure[];
}

export interface HrRekeyReport {
  orgSlug: string;
  activeVersion: number;
  apply: boolean;
  verify: boolean;
  /** Set when the tenant was refused before any write: rows on a version the ring lacks, or a ring
   *  whose keys do not open this tenant's rows (the wrong environment). */
  refused: { code: "HR_KEY_VERSION_UNKNOWN" | "HR_REKEY_KEY_MISMATCH"; message: string } | null;
  columns: HrRekeyColumnReport[];
}

export interface HrRekeyOptions {
  apply: boolean;
  verify?: boolean;
  /** Rows per page; default 200. */
  batchSize?: number;
  /** Tests only; the script uses the configured ring. */
  ring?: HrKeyRing;
  /** A subset of HR_CIPHER_COLUMNS (its own entries); default all of it. */
  columns?: ReadonlyArray<HrCipherColumn>;
}

function emptyColumnReport(column: HrCipherColumn): HrRekeyColumnReport {
  return {
    table: column.table,
    column: column.column,
    kind: column.kind,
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
  };
}

function listFailure(list: HrRekeyFailure[], id: string, error: unknown): void {
  if (list.length < MAX_LISTED_FAILURES) list.push({ id, code: errorCodeOf(error) });
}

/* ------------------------------------------------------------------ *
 * SQL (identifiers only from the registry; every value is a bound parameter)
 * ------------------------------------------------------------------ */

const quoted = (name: string) => Prisma.raw(`\`${name}\``);
/** Case- and pad-exact comparison of a version prefix: a _ci collation would fold "V1" into "v1". */
const BIN = Prisma.raw("COLLATE utf8mb4_bin");

async function columnExists(column: HrCipherColumn): Promise<boolean> {
  const rows = await prisma.$queryRaw<Array<{ n: bigint | number }>>(
    Prisma.sql`SELECT COUNT(*) AS n FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ${column.table} AND COLUMN_NAME = ${column.column}`
  );
  return Number(rows[0]?.n ?? 0) > 0;
}

async function countByVersion(column: HrCipherColumn): Promise<Map<string, number>> {
  const t = quoted(column.table);
  const c = quoted(column.column);
  const rows = await prisma.$queryRaw<Array<{ version: string | null; n: bigint | number }>>(
    Prisma.sql`SELECT SUBSTRING_INDEX(${c}, ':', 1) ${BIN} AS version, COUNT(*) AS n FROM ${t} WHERE ${c} IS NOT NULL GROUP BY version`
  );
  const counts = new Map<string, number>();
  for (const row of rows) {
    // Only a version-shaped prefix is kept as a label: anything else may be plaintext.
    const label = typeof row.version === "string" && VERSION_LABEL.test(row.version) ? row.version : MALFORMED;
    counts.set(label, (counts.get(label) ?? 0) + Number(row.n));
  }
  return counts;
}

/** Rows whose version prefix is (`on`) or is not (`notOn`) the given label. */
type VersionFilter = { on: string } | { notOn: string };

/** The next page after `afterId`, by id; with a filter, only rows whose prefix matches it. */
async function page(column: HrCipherColumn, afterId: string, limit: number, filter?: VersionFilter): Promise<Array<{ id: string; value: string }>> {
  const t = quoted(column.table);
  const c = quoted(column.column);
  const prefix = Prisma.sql`SUBSTRING_INDEX(${c}, ':', 1) ${BIN}`;
  let versionFilter = Prisma.empty;
  if (filter && "on" in filter) versionFilter = Prisma.sql` AND ${prefix} = ${filter.on}`;
  else if (filter) versionFilter = Prisma.sql` AND ${prefix} <> ${filter.notOn}`;
  return prisma.$queryRaw<Array<{ id: string; value: string }>>(
    Prisma.sql`SELECT id, ${c} AS value FROM ${t} WHERE ${c} IS NOT NULL AND id > ${afterId}${versionFilter} ORDER BY id LIMIT ${limit}`
  );
}

/** 1 when the row still held `previous` and now holds `next`; 0 when someone changed it first.
 *  `BINARY col = ?` compares bytes: ciphertext is base64url, which a _ci collation would fold, and
 *  unlike `COLLATE utf8mb4_bin` it works whatever the column's charset (MariaDB refuses a utf8mb4
 *  collation on a column of another charset). */
async function compareAndSwap(column: HrCipherColumn, id: string, previous: string, next: string): Promise<number> {
  const t = quoted(column.table);
  const c = quoted(column.column);
  return prisma.$executeRaw(Prisma.sql`UPDATE ${t} SET ${c} = ${next} WHERE id = ${id} AND BINARY ${c} = ${previous}`);
}

/* ------------------------------------------------------------------ *
 * The run
 * ------------------------------------------------------------------ */

async function eachPage(
  column: HrCipherColumn,
  batchSize: number,
  filter: VersionFilter | undefined,
  visit: (row: { id: string; value: string }) => Promise<void>
): Promise<void> {
  let afterId = "";
  for (;;) {
    const rows = await page(column, afterId, batchSize, filter);
    for (const row of rows) await visit(row);
    if (rows.length < batchSize) return;
    afterId = rows.at(-1)!.id;
  }
}

async function applyColumn(column: HrCipherColumn, report: HrRekeyColumnReport, ring: HrKeyRing, orgId: string, batchSize: number): Promise<void> {
  const ops = hrCipherOps(column.kind);
  await eachPage(column, batchSize, { notOn: `v${ring.active}` }, async ({ id, value }) => {
    let next: string;
    try {
      next = ops.move(value, { orgId, entity: column.aadEntity, id, field: column.aadField }, ring);
    } catch (error) {
      report.failed += 1;
      listFailure(report.failures, id, error);
      return;
    }
    if (next === value) return; // already active (cannot happen past the filter; never write it back)
    const changed = await compareAndSwap(column, id, value, next);
    if (changed === 1) report.rewritten += 1;
    else report.raced += 1;
  });
}

async function verifyColumn(column: HrCipherColumn, report: HrRekeyColumnReport, ring: HrKeyRing, orgId: string, batchSize: number): Promise<void> {
  const ops = hrCipherOps(column.kind);
  await eachPage(column, batchSize, undefined, async ({ id, value }) => {
    try {
      ops.check(value, { orgId, entity: column.aadEntity, id, field: column.aadField }, ring);
      report.verified += 1;
    } catch (error) {
      report.verifyFailed += 1;
      listFailure(report.verifyFailures, id, error);
    }
  });
}

/** Rows sampled per column by the key check (step 3 of the header). */
const KEY_CHECK_SAMPLE = 5;

/**
 * Step 3 of the header: decrypts up to KEY_CHECK_SAMPLE rows already on the active version, or, when
 * the column has none, up to KEY_CHECK_SAMPLE older rows with their own key. Resolves to the number
 * that failed (0 = this ring opens this column's data). Writes nothing.
 */
async function keyCheckFailures(column: HrCipherColumn, ring: HrKeyRing, orgId: string): Promise<number> {
  const ops = hrCipherOps(column.kind);
  const active = `v${ring.active}`;
  let sample = await page(column, "", KEY_CHECK_SAMPLE, { on: active });
  if (sample.length === 0) sample = await page(column, "", KEY_CHECK_SAMPLE, { notOn: active });
  let failures = 0;
  for (const { id, value } of sample) {
    try {
      ops.check(value, { orgId, entity: column.aadEntity, id, field: column.aadField }, ring);
    } catch {
      failures += 1;
    }
  }
  return failures;
}

/** Step 3 over every column, before ANY column is written: a mismatch leaves the tenant untouched. */
async function keyMismatchRefusal(
  columns: ReadonlyArray<HrCipherColumn>,
  report: HrRekeyReport,
  ring: HrKeyRing,
  orgId: string
): Promise<HrRekeyReport["refused"]> {
  const mismatched: string[] = [];
  for (const [index, column] of columns.entries()) {
    const columnReport = report.columns[index];
    if (columnReport.tableMissing || columnReport.toMove === 0) continue;
    const failures = await keyCheckFailures(column, ring, orgId);
    if (failures > 0) mismatched.push(`${column.table}.${column.column} (${failures} sampled value(s))`);
  }
  if (mismatched.length === 0) return null;
  return {
    code: "HR_REKEY_KEY_MISMATCH",
    message: `This ring's keys do not open existing values in ${mismatched.join(", ")}. Run hr:rekey with the app's own environment (e.g. docker compose exec api ...); nothing was re-keyed in this workspace.`
  };
}

/** Counts one column by version (step 1-2 of the header); tableMissing when the tenant lacks it. */
async function countColumn(column: HrCipherColumn, ring: HrKeyRing): Promise<HrRekeyColumnReport> {
  const report = emptyColumnReport(column);
  if (!(await columnExists(column))) {
    report.tableMissing = true;
    return report;
  }
  const active = `v${ring.active}`;
  const known = new Set(ring.versions().map((version) => `v${version}`));
  for (const [label, n] of await countByVersion(column)) {
    report.byVersion[label] = n;
    if (!known.has(label)) report.unknown += n;
    if (label !== active) report.toMove += n;
  }
  return report;
}

function checkedBatchSize(batchSize: number | undefined): number {
  const size = batchSize ?? DEFAULT_BATCH;
  if (!Number.isInteger(size) || size < 1 || size > MAX_BATCH) {
    throw new Error(`hr:rekey batch size must be a whole number from 1 to ${MAX_BATCH}.`);
  }
  return size;
}

/** Re-keys the CURRENT tenant (tenant context required). See the header for the rules. */
export async function rekeyHrData(opts: HrRekeyOptions): Promise<HrRekeyReport> {
  const ring = opts.ring ?? getHrKeyRing();
  assertHrRingReadyForRekey(ring);
  const columns = opts.columns ?? HR_CIPHER_COLUMNS;
  columns.forEach(assertRegistered);
  const batchSize = checkedBatchSize(opts.batchSize);
  const { orgId, orgSlug } = requireTenantContext();
  const verify = opts.verify ?? false;
  const report: HrRekeyReport = { orgSlug, activeVersion: ring.active, apply: opts.apply, verify, refused: null, columns: [] };

  // Count everything first: a tenant with rows on a version the ring lacks is refused whole.
  // Sequential on purpose: one tenant connection, one column at a time.
  for (const column of columns) report.columns.push(await countColumn(column, ring));

  const unknown = report.columns.reduce((sum, c) => sum + c.unknown, 0);
  if (unknown > 0) {
    report.refused = {
      code: "HR_KEY_VERSION_UNKNOWN",
      message: `${unknown} value(s) are on a key version this ring does not have (or are not HR ciphertext). Put the missing key back in HR_DATA_KEYS; nothing was re-keyed in this workspace.`
    };
    return report;
  }

  if (opts.apply) {
    report.refused = await keyMismatchRefusal(columns, report, ring, orgId);
    if (report.refused) return report;
  }

  for (const [index, column] of columns.entries()) {
    const columnReport = report.columns[index];
    if (columnReport.tableMissing) continue;
    if (opts.apply && columnReport.toMove > 0) await applyColumn(column, columnReport, ring, orgId, batchSize);
    if (verify) await verifyColumn(column, columnReport, ring, orgId, batchSize);
  }
  return report;
}

/** True when the run must exit non-zero: a refusal, a failed row or a failed verification. */
export function hrRekeyReportFailed(report: HrRekeyReport): boolean {
  return report.refused !== null || report.columns.some((c) => c.failed > 0 || c.verifyFailed > 0);
}

/** Rows still not on the active version after this run: `raced` after an apply (failed rows are a
 *  failure of their own), `toMove` on a dry run. */
export function hrRekeyPendingRows(report: HrRekeyReport): number {
  return report.columns.reduce((sum, c) => sum + (report.apply ? c.raced : c.toMove), 0);
}

/**
 * The script's exit code: 1 when any workspace failed or was refused; else 3 when any row is still
 * not on the active version (see hrRekeyPendingRows); 0 only when everything is on the active
 * version. (2, a bad argument, is decided before any report exists.)
 */
export function hrRekeyExitCode(reports: ReadonlyArray<HrRekeyReport>, failedWorkspaces: number): 0 | 1 | 3 {
  if (failedWorkspaces > 0 || reports.some(hrRekeyReportFailed)) return 1;
  return reports.some((report) => hrRekeyPendingRows(report) > 0) ? 3 : 0;
}

/**
 * The control-plane filter for the workspaces the script visits: every one not archived, and archived
 * ones that still have a database row (archiving can be reversed, so their data must move too).
 * A workspace without a database is still listed and skipped by the script.
 */
export const HR_REKEY_ORG_WHERE = Object.freeze({
  OR: [{ status: { not: "ARCHIVED" as const } }, { database: { isNot: null } }]
});

function failureLines(prefix: string, label: string, total: number, list: HrRekeyFailure[]): string[] {
  if (total === 0) return [];
  const lines = list.map((f) => `${prefix}   ${label} row ${f.id}: ${f.code}`);
  if (total > list.length) lines.push(`${prefix}   ... and ${total - list.length} more`);
  return lines;
}

function columnLine(report: HrRekeyReport, c: HrRekeyColumnReport): string {
  const head = `${report.orgSlug} ${c.table}.${c.column}`;
  if (c.tableMissing) return `${head} (no such table or column yet; nothing to do)`;
  const versions = Object.keys(c.byVersion)
    .sort((a, b) => a.localeCompare(b))
    .map((label) => `${label}=${c.byVersion[label]}`);
  const parts = [head, ...(versions.length ? versions : ["empty"])];
  if (report.apply) parts.push(`rewritten=${c.rewritten}`, `raced=${c.raced}`, `failed=${c.failed}`);
  else parts.push(`to-move=${c.toMove}`);
  if (report.verify) parts.push(`verified=${c.verified}`, `verify-failed=${c.verifyFailed}`);
  return parts.join(" ");
}

/** One line per column (`<org> HrChangeRequest.payloadEnc v1=3 v2=10 rewritten=3 failed=0`), then failed ids. */
export function formatHrRekeyReport(report: HrRekeyReport): string[] {
  const lines: string[] = [];
  for (const c of report.columns) {
    lines.push(columnLine(report, c), ...failureLines(report.orgSlug, "failed", c.failed, c.failures), ...failureLines(report.orgSlug, "verify failed", c.verifyFailed, c.verifyFailures));
  }
  if (report.refused) lines.push(`${report.orgSlug} REFUSED ${report.refused.code}: ${report.refused.message}`);
  return lines;
}

/* ------------------------------------------------------------------ *
 * Command line
 * ------------------------------------------------------------------ */

export interface HrRekeyArgs {
  apply: boolean;
  verify: boolean;
  batchSize: number;
  help: boolean;
}

function parseBatchSize(text: string | undefined): number {
  if (text === undefined || !/^\d+$/.test(text) || Number(text) < 1 || Number(text) > MAX_BATCH) {
    throw new Error(`--batch-size must be a whole number from 1 to ${MAX_BATCH}.`);
  }
  return Number(text);
}

/** `--apply`, `--verify`, `--batch-size=<n>` (or `--batch-size <n>`), `--help`. Throws on anything else. */
export function parseHrRekeyArgs(argv: string[]): HrRekeyArgs {
  const args: HrRekeyArgs = { apply: false, verify: false, batchSize: DEFAULT_BATCH, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--apply") args.apply = true;
    else if (arg === "--verify") args.verify = true;
    else if (arg === "--help" || arg === "-h") args.help = true;
    else if (arg.startsWith("--batch-size=")) args.batchSize = parseBatchSize(arg.slice("--batch-size=".length));
    else if (arg === "--batch-size") {
      i += 1;
      args.batchSize = parseBatchSize(argv[i]);
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}
