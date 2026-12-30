/**
 * HRMS phase 7 (plan 7 D6, D7, D9, D10): People > Payroll's files. The provider export, the corrections file and the
 * attendance register, each a CSV for one month.
 *
 * WHERE THE FIGURES COME FROM (payrollMonthSource). A LOCKED month answers from its snapshot (the current version, or
 * an older one by number), so re-exporting it gives the same bytes for the same profile. An open month is computed live
 * with the mode's options (payroll-options.ts). A month being locked (LOCKED, no snapshot yet) is 409
 * PAYROLL_MONTH_LOCKING: never live figures for it. Exports are plain reads: no locks, no transaction (D15).
 *
 * NUMBERS (D7): payroll-columns.ts writes every number (at most 2 decimals, no exponent, no thousands separator, never
 * "-0"); a corrections delta is computed in integer units and is the only negative number.
 *
 * COLUMNS (D9): provider-profiles.ts. The HR columns come from the rows themselves (`row.hr`, built into the report and
 * so into a snapshot); a month built without them has those cells empty.
 *
 * CORRECTIONS (D6): only for a locked version N with an earlier snapshot (the newest version below N): the rows that
 * differ between them (payroll-diff.ts#diffPayrollRows), with "Change" (Added, Removed, Changed) first and a
 * "<column> change" delta for every numeric column. Otherwise 422 HR_PAYROLL_NO_PREVIOUS_VERSION.
 *
 * BANK AND PAN (D10) ARE DECRYPTED HERE AND NOWHERE ELSE, NEVER STORED. Only when the caller asked (`withBank`, which
 * the route allows only with the workspace setting and hr:sensitive:view), from EmployeeProfile with the phase 2 AAD,
 * at render time, straight into the response body. Never in a snapshot, a cache, a log, an audit row or an error
 * message. A person with no profile or no bank details gets empty cells; a value that cannot be decrypted refuses the
 * whole file (503 HR_PAYROLL_BANK_UNREADABLE, fixed copy): a blank account in a payroll file would go unnoticed.
 *
 * PAY (programme phase 8 D24): with `withPay`, hr-pay/export-columns.ts adds its columns after these, from the pay records and at render time
 * only: never in a snapshot, a diff or a corrections file (422). Its own audit row: hr.payroll_pay_exported.
 *
 * BENEFITS: with `withBenefits`, hr-benefits/payroll.ts adds four columns after those, under the same terms as pay: hr.payroll_benefits_exported.
 *
 * EVERY DOWNLOAD IS AUDITED (D16), with ids, the month, the version, counts, codes and the sha256 of the bytes sent;
 * never a name or a figure:
 *   - hr.payroll_exported { month, version, profile, rows, corrections, exportSha256 } (the register: { month, version,
 *     file: "register", rows, exportSha256 });
 *   - plus, with bank, hr.payroll_sensitive_exported { month, version, profile, rows } (a PII access) and an in-app
 *     notice to every other hr:approve holder: "<name> exported bank details for <Month yyyy>." (the out-of-band guard of
 *     spec 3.2), sent after the response is built, through runInBackground, logged by user id and code only.
 *
 * FILES: UTF-8 with a BOM, CRLF, every cell through csvCell (formula-injection safe), named
 * payroll-<month>-<profile>[-v<n>][-corrections].csv (payroll-register-<month>[-v<n>].csv). No name or id in a file name.
 */
import { createHash } from "node:crypto";
import { permissions, type HrPayrollColumnKey, type HrPayrollProfile } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { requireTenantContext } from "../../config/tenant-context.js";
import { AppError } from "../../middleware/error.js";
import { CSV_EOL, UTF8_BOM, csvCell } from "../../utils/csv.js";
import { errorCodeOf } from "../../utils/error-code.js";
import { decryptHrField, getHrKeyRing, type HrKeyRing } from "../../utils/hr-crypto.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { audit } from "../audit.service.js";
import { eligibleCheckerIds } from "../hr-change/hr-change.service.js";
import { getHrmsSettings } from "../hrms-settings.service.js";
import type { HrActor } from "../hr-change/registry.js";
import { profileAad } from "../hr-profile/profile-fields.js";
import { dispatchNotification } from "../notify.service.js";
import { computePayrollMonth, monthRange, payrollRegisterCsv, type PayrollRegister, type PayrollReport, type PayrollRow } from "../payroll-export.service.js";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import { assertPayExportAllowed, payColumnsFor } from "../hr-pay/export-columns.js";
import { assertBenefitExportAllowed, benefitColumnsFor } from "../hr-benefits/payroll.js";
import { payrollModeOf, type PayrollMode } from "./payroll-access.js";
import { payrollColumnUnit, payrollDeltaCell, payrollRowCells, type PayrollBankCells } from "./payroll-columns.js";
import { diffPayrollRows, type HrPayrollDiffKind } from "./payroll-diff.js";
import { payrollComputeOptions, type PayrollComputeOptions } from "./payroll-options.js";
import { profileHeaders, providerProfile } from "./provider-profiles.js";

const LOG_TAG = "hr-payroll-export";

/* ------------------------------------------------------------------ *
 * Where a month's figures come from
 * ------------------------------------------------------------------ */

export interface PayrollMonthSource {
  report: PayrollReport;
  register: PayrollRegister;
  /** The snapshot's version when the figures are locked; null for live figures. */
  version: number | null;
  /** The stored register CSV of a locked version (byte for byte); null when live. */
  registerCsv: string | null;
}

type SnapshotRow = { version: number; report: string; registerCsv: string };

const SNAPSHOT_SELECT = { version: true, report: true, registerCsv: true } as const;

const snapshotDamaged = () => new AppError(500, "The locked payroll snapshot can't be read.", { code: "HR_PAYROLL_SNAPSHOT_UNREADABLE" });

/** The stored { report, register } of a snapshot, checked for the shape every reader relies on. */
function parseSnapshot(snap: SnapshotRow): Omit<PayrollMonthSource, "version" | "registerCsv"> {
  let stored: unknown;
  try {
    stored = JSON.parse(snap.report);
  } catch {
    throw snapshotDamaged();
  }
  const s = stored as { report?: PayrollReport; register?: PayrollRegister } | null;
  if (!s?.report || !Array.isArray(s.report.rows) || !Array.isArray(s.report.leaveTypes) || !s.register || !Array.isArray(s.register.rows)) throw snapshotDamaged();
  return { report: s.report, register: s.register };
}

/** The current locked snapshot of a month, or null while it is open. LOCKED with no snapshot: 409 (a lock is being taken). */
async function currentSnapshot(month: string): Promise<SnapshotRow | null> {
  const lock = await prisma.payrollMonthLock.findUnique({ where: { month }, select: { status: true, snapshotId: true } });
  if (lock?.status !== "LOCKED") return null;
  if (!lock.snapshotId) throw new AppError(409, `${payrollMonthLabel(month)} is being locked. Try again in a moment.`, { code: "PAYROLL_MONTH_LOCKING" });
  const snap = await prisma.payrollMonthSnapshot.findUnique({ where: { id: lock.snapshotId }, select: SNAPSHOT_SELECT });
  if (!snap) throw snapshotDamaged();
  return snap;
}

async function snapshotAt(month: string, version: number): Promise<SnapshotRow | null> {
  return prisma.payrollMonthSnapshot.findFirst({ where: { month, version }, select: SNAPSHOT_SELECT });
}

/**
 * The figures of a month: a locked version (`version`, or the current lock), else live with `compute`. A version that
 * does not exist is 404 HR_PAYROLL_VERSION_NOT_FOUND.
 */
export async function payrollMonthSource(
  month: string,
  opts: { version?: number | null; compute: PayrollComputeOptions; now?: Date }
): Promise<PayrollMonthSource> {
  monthRange(month);
  const snap = typeof opts.version === "number" ? await snapshotAt(month, opts.version) : await currentSnapshot(month);
  if (snap) return { ...parseSnapshot(snap), version: snap.version, registerCsv: snap.registerCsv };
  if (typeof opts.version === "number") throw new AppError(404, "That locked version of this month doesn't exist.", { code: "HR_PAYROLL_VERSION_NOT_FOUND" });
  const { report, register } = await computePayrollMonth(month, { now: opts.now, ...opts.compute });
  return { report, register, version: null, registerCsv: null };
}

/* ------------------------------------------------------------------ *
 * Bank and PAN (D10): decrypted here and nowhere else
 * ------------------------------------------------------------------ */

const bankUnreadable = () => new AppError(503, "Bank details for some people can't be read right now. Try again later.", { code: "HR_PAYROLL_BANK_UNREADABLE" });

function decryptOrRefuse(payload: string, orgId: string, userId: string, field: "bankAccount" | "pan", ring: HrKeyRing): string {
  try {
    return decryptHrField(payload, profileAad(orgId, userId, field), ring);
  } catch {
    // Never the cause: its message is not ours to repeat.
    throw bankUnreadable();
  }
}

/** The five D10 cells per person, for the rows of one file. Held only while the file is built. */
async function bankCellsFor(userIds: readonly string[]): Promise<Map<string, PayrollBankCells>> {
  const out = new Map<string, PayrollBankCells>();
  if (userIds.length === 0) return out;
  const orgId = requireTenantContext().orgId;
  const rows = await prisma.employeeProfile.findMany({
    where: { userId: { in: [...userIds] } },
    select: { userId: true, bankAccountEnc: true, bankIfsc: true, bankName: true, accountHolderName: true, panEnc: true }
  });
  let ring: HrKeyRing | null = null;
  const ringOf = () => (ring ??= getHrKeyRing());
  for (const r of rows) {
    out.set(r.userId, {
      bankAccountNumber: r.bankAccountEnc ? decryptOrRefuse(r.bankAccountEnc, orgId, r.userId, "bankAccount", ringOf()) : null,
      bankIfsc: r.bankIfsc ?? null,
      bankName: r.bankName ?? null,
      accountHolderName: r.accountHolderName ?? null,
      pan: r.panEnc ? decryptOrRefuse(r.panEnc, orgId, r.userId, "pan", ringOf()) : null
    });
  }
  return out;
}

/* ------------------------------------------------------------------ *
 * The files
 * ------------------------------------------------------------------ */

export interface PayrollCsvInput {
  month: string;
  profile: HrPayrollProfile;
  withBank: boolean;
  corrections: boolean;
  /** Programme phase 8 D24: the pay columns after the existing ones. Without it the file is byte for byte the one without pay. */
  withPay?: boolean;
  /** Approved benefit amounts, after the pay columns. */
  withBenefits?: boolean;
  /** A locked version to export; null is the current lock (or live figures while the month is open). */
  version: number | null;
  actor: HrActor;
  /** Read once per request by the caller (payrollModeOf); read here when absent. */
  mode?: PayrollMode;
  now?: Date;
}

export interface PayrollCsvFile {
  filename: string;
  body: string;
  /** sha256 of the UTF-8 bytes of `body`, exactly as sent (spec 3.9). */
  sha256: string;
  /** Data rows in the file. */
  rows: number;
  /** The locked version the figures come from; null for live figures. */
  version: number | null;
}

const line = (cells: readonly unknown[]) => cells.map(csvCell).join(",");
const fileOf = (lines: readonly string[]) => UTF8_BOM + lines.join(CSV_EOL) + CSV_EOL;
const sha256Of = (body: string) => createHash("sha256").update(Buffer.from(body, "utf8")).digest("hex");

function fileName(parts: readonly string[]): string {
  return `${parts.join("-")}.csv`;
}

const CHANGE_LABEL: Record<HrPayrollDiffKind, string> = { ADDED: "Added", REMOVED: "Removed", CHANGED: "Changed" };

/** Both versions' leave types, the newer one's order first, so a type added or retired still has its column. */
function headerFacts(after: PayrollReport, before: PayrollReport): Pick<PayrollReport, "leaveTypes" | "overtime" | "rules"> {
  const codes = new Set(after.leaveTypes.map((t) => t.code));
  return {
    leaveTypes: [...after.leaveTypes, ...before.leaveTypes.filter((t) => !codes.has(t.code))],
    overtime: after.overtime ?? before.overtime,
    rules: { ...after.rules, lateMarks: Boolean(after.rules.lateMarks || before.rules.lateMarks) }
  };
}

/** D6: the corrections lines between the previous locked version and this one. */
async function correctionsLines(month: string, current: PayrollMonthSource, input: PayrollCsvInput): Promise<{ lines: string[]; rows: number }> {
  const noPrevious = () => new AppError(422, "Corrections need a month that was locked at least twice.", { code: "HR_PAYROLL_NO_PREVIOUS_VERSION" });
  if (current.version === null) throw noPrevious();
  const previous = await prisma.payrollMonthSnapshot.findFirst({ where: { month, version: { lt: current.version } }, orderBy: { version: "desc" }, select: SNAPSHOT_SELECT });
  if (!previous) throw noPrevious();
  const before = parseSnapshot(previous).report;
  const after = current.report;
  const heads = profileHeaders(input.profile, headerFacts(after, before), input.withBank);
  const keys = heads.map((h) => h.key);
  const numeric = heads.filter((h) => payrollColumnUnit(h.key) !== "text");
  const diffs = diffPayrollRows(before.rows, after.rows);
  const beforeBy = new Map(before.rows.map((r) => [r.userId, r]));
  const afterBy = new Map(after.rows.map((r) => [r.userId, r]));
  const bank = input.withBank ? await bankCellsFor(diffs.map((x) => x.userId)) : null;
  const lines = [line(["Change", ...heads.map((h) => h.header), ...numeric.map((h) => `${h.header} change`)])];
  for (const diff of diffs) {
    const was = beforeBy.get(diff.userId) ?? null;
    const now = afterBy.get(diff.userId) ?? null;
    const shown = (now ?? was) as PayrollRow;
    lines.push(line([CHANGE_LABEL[diff.kind], ...payrollRowCells(shown, keys, bank?.get(diff.userId) ?? null), ...numeric.map((h) => payrollDeltaCell(was, now, h.key))]));
  }
  return { lines, rows: diffs.length };
}

/** The provider file's lines for the figures as they are. */
async function inputsLines(source: PayrollMonthSource, input: PayrollCsvInput): Promise<{ lines: string[]; rows: number }> {
  const heads = profileHeaders(input.profile, source.report, input.withBank);
  const keys: HrPayrollColumnKey[] = heads.map((h) => h.key);
  const bank = input.withBank ? await bankCellsFor(source.report.rows.map((r) => r.userId)) : null;
  const pay = input.withPay ? await payColumnsFor(input.month, source.report.rows.map((r) => r.userId), input.actor.id) : null;
  const benefits = input.withBenefits ? await benefitColumnsFor(input.month, source.report.rows.map((r) => r.userId)) : null;
  const lines = [line([...heads.map((h) => h.header), ...(pay?.heads ?? []), ...(benefits?.heads ?? [])])];
  for (const r of source.report.rows) lines.push(line([...payrollRowCells(r, keys, bank?.get(r.userId) ?? null), ...(pay?.cellsOf(r.userId) ?? []), ...(benefits?.cellsOf(r.userId) ?? [])]));
  return { lines, rows: source.report.rows.length };
}

export const payWithCorrections = () => new AppError(422, "Pay cannot go into a file of corrections. Export them apart.", { code: "HR_PAYROLL_PAY_CORRECTIONS" });
export const benefitsWithCorrections = () => new AppError(422, "Benefits cannot go into a file of corrections. Export them apart.", { code: "HR_PAYROLL_BENEFITS_CORRECTIONS" });

/** D9, D6, D10: the provider export (or its corrections file) for one month. Reads only; audits nothing. */
export async function renderPayrollCsv(input: PayrollCsvInput): Promise<PayrollCsvFile> {
  monthRange(input.month);
  providerProfile(input.profile);
  if (input.withPay && input.corrections) throw payWithCorrections();
  if (input.withBenefits && input.corrections) throw benefitsWithCorrections();
  const mode = input.mode ?? (await payrollModeOf());
  const source = await payrollMonthSource(input.month, { version: input.version, compute: payrollComputeOptions(mode), now: input.now });
  const built = input.corrections ? await correctionsLines(input.month, source, input) : await inputsLines(source, input);
  const body = fileOf(built.lines);
  const name = ["payroll", input.month, input.profile.toLowerCase()];
  if (source.version !== null) name.push(`v${source.version}`);
  if (input.corrections) name.push("corrections");
  return { filename: fileName(name), body, sha256: sha256Of(body), rows: built.rows, version: source.version };
}

const provenanceOf = (actor: HrActor) => (actor.ip ? { ipAddress: actor.ip } : undefined);

/**
 * D10, defence in depth (final review NIT): the route already refuses bank=1 without the workspace setting AND
 * hr:sensitive:view; this re-checks both here, before anything is decrypted, so a future caller cannot skip the gate.
 */
async function assertBankExportAllowed(actor: HrActor): Promise<void> {
  const allowed = actor.permissions.includes(permissions.HR_SENSITIVE_VIEW) && (await getHrmsSettings()).includeBankInPayrollExport;
  if (!allowed) throw new AppError(403, "Exporting bank details needs the workspace setting and sensitive-field access.", { code: "HR_PAYROLL_BANK_FORBIDDEN" });
}

/** renderPayrollCsv, audited (D16); with bank, the PII access audit and the other checkers' notice (D10). */
export async function exportPayrollCsv(actor: HrActor, input: PayrollCsvInput): Promise<PayrollCsvFile> {
  if (input.withBank) await assertBankExportAllowed(actor);
  // Defence in depth, like the line above: the route has asked already.
  if (input.withPay) await assertPayExportAllowed(actor);
  if (input.withBenefits) await assertBenefitExportAllowed(actor);
  const out = await renderPayrollCsv(input);
  await audit(
    actor.id,
    "hr.payroll_exported",
    "PayrollReport",
    input.month,
    { month: input.month, version: out.version, profile: input.profile, rows: out.rows, corrections: input.corrections, exportSha256: out.sha256 },
    provenanceOf(actor)
  );
  if (input.withBank) {
    await audit(actor.id, "hr.payroll_sensitive_exported", "PayrollReport", input.month, { month: input.month, version: out.version, profile: input.profile, rows: out.rows }, provenanceOf(actor));
    runInBackground(tellCheckersOfBankExport(actor.id, input.month), LOG_TAG);
  }
  if (input.withPay) await audit(actor.id, "hr.payroll_pay_exported", "PayrollReport", input.month, { month: input.month, version: out.version, profile: input.profile, rows: out.rows }, provenanceOf(actor));
  if (input.withBenefits) await audit(actor.id, "hr.payroll_benefits_exported", "PayrollReport", input.month, { month: input.month, version: out.version, profile: input.profile, rows: out.rows }, provenanceOf(actor));
  return out;
}

/** D10: every other hr:approve holder hears that bank details left the system. In-app only; logged by code only. */
async function tellCheckersOfBankExport(actorId: string, month: string): Promise<void> {
  const [who, checkers] = await Promise.all([prisma.user.findUnique({ where: { id: actorId }, select: { name: true } }), eligibleCheckerIds([actorId])]);
  const name = who?.name?.trim() || "Someone";
  const body = `${name} exported bank details for ${payrollMonthLabel(month)}.`;
  for (const userId of [...new Set([...checkers.regular, ...checkers.superAdmins])]) {
    try {
      await dispatchNotification({ userId, category: "hr.payroll", title: "Bank details exported", body, link: `/app/people/payroll/${month}`, metadata: { month } });
    } catch (error) {
      console.error(`[${LOG_TAG}] bank export notice to ${userId} failed: ${errorCodeOf(error)}`);
    }
  }
}

/** The attendance register (muster roll) through the HR gate: a locked version's stored bytes, else built live. */
export async function exportRegisterCsv(actor: HrActor, month: string, opts: { mode?: PayrollMode; now?: Date } = {}): Promise<PayrollCsvFile> {
  monthRange(month);
  const mode = opts.mode ?? (await payrollModeOf());
  const source = await payrollMonthSource(month, { compute: payrollComputeOptions(mode), now: opts.now });
  const body = source.registerCsv ?? payrollRegisterCsv(source.register, source.report);
  const name = ["payroll-register", month];
  if (source.version !== null) name.push(`v${source.version}`);
  const out = { filename: fileName(name), body, sha256: sha256Of(body), rows: source.register.rows.length, version: source.version };
  await audit(actor.id, "hr.payroll_exported", "PayrollReport", month, { month, version: out.version, file: "register", rows: out.rows, exportSha256: out.sha256 }, provenanceOf(actor));
  return out;
}
