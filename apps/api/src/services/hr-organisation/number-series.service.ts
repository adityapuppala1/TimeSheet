/**
 * Automatic employee codes (programme phase 1 D5). Routes: hr-organisation.controller.ts; the preview: hr-pre-joiners.controller.ts;
 * the one place that takes a code: "Convert to employee" (pre-joiner-convert.ts), through takeHrEmployeeCodeTx.
 *
 * The number moves inside the conversion's transaction with the series row locked FOR UPDATE, so two conversions never get the same
 * code and one that rolls back uses none. Codes already in use (deleted accounts included) are skipped, up to MAX_BATCHES batches.
 */
import type { Prisma } from "@prisma/client";
import {
  hrNumberSeriesInputSchema,
  hrOrgTextKey,
  hrSeriesScopes,
  permissions,
  type HrNextEmployeeCode,
  type HrNumberSeriesInput,
  type HrNumberSeriesView,
  type HrSeriesScope
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { auditTx } from "../audit.service.js";
import { hrPreJoinerNotFound } from "../hr-pre-joiners/pre-joiner-lock.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { applicableHrSeries, hrCodeCandidates, hrCodeYearStem, hrLateYearCandidate, isHrLateYear, type HrCodeCandidate, type HrSeriesRow } from "./code-rules.js";
import { hrOrgBusy, hrOrgTransaction, ipOf, type HrOrgActor } from "./org-shared.js";

type Tx = Prisma.TransactionClient;

const BATCH = 50;
const MAX_BATCHES = 20;

const DEFAULTS: HrNumberSeriesInput = { enabled: false, prefix: "EMP", separator: "-", yearMode: "NONE", includeDepartment: false, digits: 4, nextNumber: 1, resetYearly: false };

/** The numbers from here on are used up, or the digits are. */
const noFreeCode = () => new AppError(409, "The next employee codes are all in use. Change the next number or the digits in the numbering settings.", { code: "HR_CODE_IN_USE_RANGE" });
const scopeNotFound = () => new AppError(404, "This numbering was not found.", { code: "HR_ORG_NOT_FOUND" });
const joinDateInvalid = () => new AppError(422, "Enter a real joining date.", { code: "HR_ORG_INVALID" });

type StoredSeries = HrSeriesRow & { updatedAt: Date };
const SELECT = { scope: true, enabled: true, prefix: true, separator: true, yearMode: true, includeDepartment: true, digits: true, nextNumber: true, resetYearly: true, counterYear: true, updatedAt: true } as const;

/** The columns are plain text; only saveHrNumberSeries writes them, from the parsed input. */
const seriesIn = async (db: Tx): Promise<StoredSeries[]> => (await db.hrNumberSeries.findMany({ select: SELECT })) as StoredSeries[];

function viewOf(scope: HrSeriesScope, row: StoredSeries | undefined): HrNumberSeriesView {
  if (!row) return { scope, ...DEFAULTS, counterYear: null, updatedAt: null };
  return { ...row, scope, updatedAt: row.updatedAt.toISOString() };
}

export async function listHrNumberSeries(): Promise<{ items: HrNumberSeriesView[] }> {
  const rows = await seriesIn(prisma);
  return { items: hrSeriesScopes.map((scope) => viewOf(scope, rows.find((r) => r.scope === scope))) };
}

export async function saveHrNumberSeries(actor: HrOrgActor, scopeParam: string, body: unknown): Promise<HrNumberSeriesView> {
  const scope = hrSeriesScopes.find((s) => s === scopeParam);
  if (!scope) throw scopeNotFound();
  const { loadedNextNumber, ...input } = hrNumberSeriesInputSchema.parse(body);
  await assertHrmsModuleEnabled("core");
  const row = await hrOrgTransaction(async (tx) => {
    await tx.$queryRaw`SELECT scope FROM \`HrNumberSeries\` WHERE scope = ${scope} FOR UPDATE`;
    const current = (await seriesIn(tx)).find((r) => r.scope === scope);
    // HR left the number alone: keep the live counter, which may have moved since the form loaded.
    if (current && input.nextNumber === loadedNextNumber) input.nextNumber = current.nextNumber;
    const changed = (Object.keys(input) as (keyof typeof input)[]).filter((k) => !current || input[k] !== current[k]);
    if (current && changed.length === 0) return current;
    // A number HR sets belongs to the next joiner's year, whichever that is, so the year is forgotten with it.
    const keepsYear = input.resetYearly && current !== undefined && !changed.includes("nextNumber");
    const data = { ...input, counterYear: keepsYear ? current.counterYear : null, updatedById: actor.id };
    const saved = current
      ? await tx.hrNumberSeries.update({ where: { scope }, data, select: SELECT })
      : await tx.hrNumberSeries.create({ data: { scope, ...data }, select: SELECT });
    await auditTx(tx, actor.id, "hr.number_series_updated", "HrNumberSeries", scope, { changed }, ipOf(actor));
    return saved as StoredSeries;
  });
  return viewOf(scope, row);
}

/* ------------------------------------------------------------------ *
 * The next code
 * ------------------------------------------------------------------ */

export interface HrCodeSubject {
  employmentType: string | null;
  department: string | null;
  /** YYYY-MM-DD, already checked. */
  joinDate: string;
}

export async function hrCodesAreAutomatic(db: Tx, employmentType: string | null): Promise<boolean> {
  return applicableHrSeries(await seriesIn(db), employmentType) !== null;
}

/** The code of the department that owns this text, archived or not. */
async function departmentCodeOf(db: Tx, text: string | null): Promise<string | null> {
  const textKey = hrOrgTextKey(text);
  if (textKey === "") return null;
  const owner = await db.hrOrgText.findFirst({ where: { kind: "DEPARTMENT", textKey }, select: { targetId: true } });
  if (!owner) return null;
  return (await db.hrDepartment.findUnique({ where: { id: owner.targetId }, select: { code: true } }))?.code ?? null;
}

/** As User.employeeCode compares: its collation ignores case, accents and trailing spaces. */
const folded = (code: string) => code.normalize("NFKD").replace(/\p{M}/gu, "").trim().toLowerCase();

async function firstFreeCode(db: Tx, series: HrSeriesRow, subject: HrCodeSubject): Promise<HrCodeCandidate | null> {
  const input = { joinYear: Number(subject.joinDate.slice(0, 4)), departmentCode: series.includeDepartment ? await departmentCodeOf(db, subject.department) : null };
  if (isHrLateYear(series, input.joinYear)) {
    const rows = await db.user.findMany({ where: { employeeCode: { startsWith: hrCodeYearStem(series, input.joinYear) } }, select: { employeeCode: true } });
    return hrLateYearCandidate(series, input, rows.map((r) => r.employeeCode ?? ""));
  }
  for (let batch = 0; batch < MAX_BATCHES; batch++) {
    const candidates = hrCodeCandidates(series, input, batch * BATCH, BATCH);
    if (candidates.length === 0) return null;
    const rows = await db.user.findMany({ where: { employeeCode: { in: candidates.map((c) => c.code) } }, select: { employeeCode: true } });
    const used = new Set(rows.map((r) => folded(r.employeeCode ?? "")));
    const free = candidates.find((c) => !used.has(folded(c.code)));
    if (free) return free;
  }
  return null;
}

/**
 * Takes the next code inside the caller's transaction. The series lock is held until that transaction ends, so call it as late as
 * possible. A series switched off, or replaced by another one, since the caller looked is 409 HR_REQUEST_BUSY.
 */
export async function takeHrEmployeeCodeTx(tx: Tx, subject: HrCodeSubject): Promise<string> {
  const scope = applicableHrSeries(await seriesIn(tx), subject.employmentType)?.scope;
  if (!scope) throw hrOrgBusy();
  await tx.$queryRaw`SELECT scope FROM \`HrNumberSeries\` WHERE scope = ${scope} FOR UPDATE`;
  const series = applicableHrSeries(await seriesIn(tx), subject.employmentType);
  if (series?.scope !== scope) throw hrOrgBusy();
  const next = await firstFreeCode(tx, series, subject);
  if (!next) throw noFreeCode();
  if (isHrLateYear(series, Number(subject.joinDate.slice(0, 4)))) return next.code;
  await tx.hrNumberSeries.update({
    where: { scope },
    // updatedAt stays the last time someone saved the settings.
    data: { nextNumber: next.number + 1, counterYear: next.counterYear, updatedAt: series.updatedAt },
    select: { scope: true }
  });
  return next.code;
}

function checkedDay(value: unknown): string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw joinDateInvalid();
  const day = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(day.getTime()) || day.toISOString().slice(0, 10) !== value) throw joinDateInvalid();
  return value;
}

/** What conversion would do for this pre-joiner now. Nothing is reserved. `preview` is null when no code is free. */
export async function getHrNextEmployeeCode(actor: { permissions: readonly string[] }, preJoinerId: string, joinDateParam: unknown): Promise<HrNextEmployeeCode> {
  const joinDate = checkedDay(joinDateParam);
  const row = await prisma.hrPreJoiner.findUnique({ where: { id: preJoinerId }, select: { employmentType: true, department: true } });
  if (!row) throw hrPreJoinerNotFound();
  const series = applicableHrSeries(await seriesIn(prisma), row.employmentType);
  if (!series) return { automatic: false, preview: null, canOverride: false };
  const next = await firstFreeCode(prisma, series, { ...row, joinDate });
  return { automatic: true, preview: next?.code ?? null, canOverride: actor.permissions.includes(permissions.HR_CONFIG) };
}
