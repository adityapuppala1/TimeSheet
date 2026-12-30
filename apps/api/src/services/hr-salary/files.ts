/**
 * Files of an approved month, for a person to check and upload: provident fund, State Insurance, professional tax, income tax, the bank list
 * and the journal. The program sends none of them anywhere.
 *
 *   - The figures are the approved ones, checked against their marks, and their sums are those of the run, or there is no file.
 *   - A layout for upload is an approved entry of the platform with its official description (salary-tax/file-formats.ts). Without one only the
 *     list for checking is offered, and it says what it is in its name and its first line.
 *   - Whole bank and identity numbers are for those who may put them in the payroll export today, with a reason, on record.
 *   - The content is stored nowhere. A row says kind, run, fingerprint, hash, who and when.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  HR_SALARY_FILE_LABELS,
  HR_SALARY_FILE_NO_FORMAT,
  HR_SALARY_FILE_NUMBERS,
  HR_SALARY_FILE_WARNING,
  hrSalaryFileFormatSchema,
  hrSalaryFileKinds,
  hrSalaryFileMakeSchema,
  INDIA_STATE_NAMES,
  permissions,
  type HrSalaryFileFormatValues,
  type HrSalaryFileKind,
  type HrSalaryFileMade,
  type HrSalaryFileMake,
  type HrSalaryFileMonths,
  type HrSalaryFileOffer,
  type HrSalaryFilesView,
  type HrSalaryTotals
} from "@timesheet/shared";
import type { Prisma } from "@prisma/client";
import type { PayrollRule } from "../../generated/control-client/index.js";
import { prisma } from "../../config/prisma.js";

import { AppError } from "../../middleware/error.js";
import { getHrKeyRing } from "../../utils/hr-crypto.js";
import { runInBackground } from "../../utils/run-in-background.js";
import { tellRoleHolders } from "../admin-notices.js";
import { hrOrgPersonOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import type { HrProfileCipherField } from "../hr-profile/profile-fields.js";
import { openHrText, sealHrText } from "../hr-support/seal.js";
import { getHrmsSettings } from "../hrms-settings.service.js";
import { payrollMonthLabel } from "../payroll-month-guard.service.js";
import { fileOfScope } from "../salary-tax/file-formats.js";
import { isSalaryApprovedByProfessional, loadFileFormats } from "../salary-tax/platform.js";
import { requireRight } from "./access.js";
import { changedAccounts, wholeNumber } from "./bank-check.js";
import { openSalt } from "./calculate.js";
import { amountText, dayInWords, salaryAudit, salaryAuditMany, salaryInvalid, salaryNotFound, salaryState, salaryTransaction, type SalaryActor, type Tx } from "./core.js";
import { assertSums, checkList, formatted, journalRows, personRows, totalOf, type AboutPerson, type FileRow } from "./file-rows.js";
import { journalOf } from "./journal.js";
import { APPROVED, loadApprovedRun, openApprovedRun, type ApprovedRun, type PaidPerson } from "./outputs.js";
import type { PayslipFile } from "./payslips.js";
import { openCorrection } from "./corrections-shared.js";
import { settlementOf } from "./settlement-facts.js";
import { amountsOf, paidAlready, paymentsOf, type Payment } from "./settlement-parts.js";
import { openStored } from "./result.js";
import { standingOf } from "./run-views.js";
import { loadAccounts } from "./setup.js";

const FILE = "HrSalaryFile";
const SHOWN = 100;
const NAMED = "HR_SALARY_NUMBERS";

/** The same rule as for the payroll export: the right to see HR values, and the workspace's setting for files. null: allowed. */
async function numbersBar(actor: SalaryActor): Promise<string | null> {
  if (!actor.permissions.includes(permissions.HR_SENSITIVE_VIEW)) return "Whole bank and identity numbers need the right to see HR values.";
  return (await getHrmsSettings()).includeBankInPayrollExport ? null : "Whole bank and identity numbers are switched off for payroll files in the HR settings of this workspace.";
}

/* ---------- What is offered ---------- */

const ACCOUNTS_STOP = { none: "The accounts of the journal are not approved in the set-up for this month.", waiting: "Other accounts of the journal wait for approval by a second person." };
async function accountsStop(month: string): Promise<string | null> {
  const accounts = await loadAccounts(prisma, month);
  if (accounts === null) return ACCOUNTS_STOP.none;
  return accounts === "WAITING" ? ACCOUNTS_STOP.waiting : null;
}
/** The reasons of a file, as they are sealed together. */
interface Reasons {
  numbers: string;
  accounts: string | null;
}
const reasonsOf = (row: { id: string; reasonEnc?: string | null }): Reasons => {
  const text = openHrText(FILE, row.id, "reason", row.reasonEnc ?? null);
  return text === null ? { numbers: "", accounts: null } : (JSON.parse(text) as Reasons);
};
function paidWarning({ state, paidOn }: Pick<ApprovedRun, "state" | "paidOn">): string | null {
  if (state !== "PAID") return null;
  const on = paidOn === null ? "" : ` on ${dayInWords(paidOn)}`;
  return `This month is recorded as paid${on}. Whoever uploads a bank list of it now may pay everybody twice.`;
}
const valuesOf = (rule: PayrollRule): HrSalaryFileFormatValues => hrSalaryFileFormatSchema.parse(rule.values);

/** Months and nothing of what is in them. */
export async function listSalaryFileMonths(actor: SalaryActor): Promise<HrSalaryFileMonths> {
  await requireRight(actor, "files");
  const runs = await prisma.hrSalaryRun.findMany({ where: { state: APPROVED }, orderBy: [{ month: "desc" }, { kind: "asc" }, { id: "asc" }], select: { id: true, month: true, state: true, paidOn: true } });
  const whose = new Map((await prisma.hrSalarySettlement.findMany({ where: { id: { in: runs.map((r) => r.id) } }, select: { id: true, userId: true } })).map((s) => [s.id, s.userId]));
  const people = await loadHrOrgPeople(prisma, [...whose.values()]);
  const personOf = (id: string) => (whose.has(id) ? (hrOrgPersonOf(people, whose.get(id)!)?.name ?? "Former user") : null);
  return { items: runs.map((r) => ({ runId: r.id, month: r.month, state: r.state === "PAID" ? "PAID" : "APPROVED", paidOn: r.paidOn, person: personOf(r.id) })) };
}
const NO_MONEY = 0n;
/**
 * Who is to be paid and has no bank account on record. An approved layout refuses them by name, and the list for checking marks them; here
 * it is said before anybody makes either. Only their results are opened.
 */
async function withoutAccount(run: ApprovedRun): Promise<NonNullable<HrSalaryFileOffer["noAccount"]> | null> {
  const calcId = run.calcId ?? "";
  const ids = (await prisma.hrSalaryResult.findMany({ where: { calcId, state: "OK", erasedAt: null }, select: { userId: true } })).map((r) => r.userId);
  const have = new Set((await prisma.employeeProfile.findMany({ where: { userId: { in: ids }, bankAccountEnc: { not: null } }, select: { userId: true } })).map((p) => p.userId));
  const rows = await prisma.hrSalaryResult.findMany({ where: { calcId, state: "OK", erasedAt: null, userId: { in: ids.filter((id) => !have.has(id)) } }, omit: { inputEnc: false, resultEnc: false } });
  const open = rows.flatMap((r) => {
    const netPay = openStored(r)?.result.netPay ?? NO_MONEY;
    return netPay > NO_MONEY ? [{ userId: r.userId, netPay }] : [];
  });
  if (open.length === 0) return null;
  const names = await loadHrOrgPeople(prisma, open.map((p) => p.userId));
  const people = open.map(({ userId }) => ({ userId, name: hrOrgPersonOf(names, userId)?.name ?? "Former user" })).sort((a, b) => a.name.localeCompare(b.name) || a.userId.localeCompare(b.userId));
  return { people, total: amountText(open.reduce((t, p) => t + p.netPay, NO_MONEY)) };
}
/** Of a final settlement, its two payments. null: a month. Under the lock of the run they are what holds now. */
const paymentsNow = async (db: Tx, run: ApprovedRun): Promise<Payment[] | null> => (run.kind === "SETTLEMENT" ? paymentsOf(await settlementOf(db, run.id), await amountsOf(db, run)) : null);
export async function getSalaryFiles(actor: SalaryActor, runId: string): Promise<HrSalaryFilesView> {
  await requireRight(actor, "files");
  const run = await loadApprovedRun(runId);
  const [{ formats, stopped }, bar, journal, approvedNow, made] = await Promise.all([
    loadFileFormats(hrToday().toISOString().slice(0, 10)),
    numbersBar(actor),
    accountsStop(run.month),
    isSalaryApprovedByProfessional(),
    prisma.hrSalaryFile.findMany({ where: { runId: run.id }, omit: { reasonEnc: false }, orderBy: [{ createdAt: "desc" }, { id: "asc" }], take: SHOWN })
  ]);
  const totals = JSON.parse(openHrText("HrSalaryRun", run.id, "totals", run.totalsEnc) ?? "null") as HrSalaryTotals | null;
  if (totals === null) throw salaryState("The totals of this month are missing.");
  const [people, payments, noAccount] = [await loadHrOrgPeople(prisma, made.map((m) => m.madeById)), await paymentsNow(prisma, run), await withoutAccount(run)];
  const offer = (kind: HrSalaryFileKind): HrSalaryFileOffer => {
    const mine = formats.filter((f) => fileOfScope(f.scope) === kind);
    const waits = [...stopped].some((scope) => fileOfScope(scope) === kind);
    const noFormat = waits ? "A format of this file waits for approval on the platform, so it can't be used now." : HR_SALARY_FILE_NO_FORMAT;
    return {
      kind,
      label: HR_SALARY_FILE_LABELS[kind],
      total: kind === "JOURNAL" ? totals.netPay : amountText(totalOf(kind, totals)),
      formats: mine.map((f) => ({ id: f.id, name: valuesOf(f).name, state: f.scope.startsWith("IN-") ? f.scope : null, from: f.fromDay, source: { title: f.sourceTitle, reference: f.sourceReference, issuedOn: f.sourceIssuedOn, address: f.sourceAddress } })),
      noFormat: mine.length > 0 ? null : noFormat,
      numbers: HR_SALARY_FILE_NUMBERS[kind],
      numbersBarred: HR_SALARY_FILE_NUMBERS[kind] === null ? null : bar,
      stopped: kind === "JOURNAL" ? journal : null,
      ...(kind === "BANK" ? { noAccount } : {})
    };
  };
  return {
    runId: run.id,
    month: run.month,
    state: run.state === "PAID" ? "PAID" : "APPROVED",
    paidOn: run.paidOn,
    paidWarning: payments === null ? paidWarning(run) : null,
    payments: payments && payments.map((p) => ({ part: p.part, amount: amountText(p.amount ?? 0n), dueOn: p.dueOn, paidOn: p.paidOn, paidWarning: paidAlready(p) })),
    ...standingOf(run, approvedNow),
    warning: HR_SALARY_FILE_WARNING,
    offers: hrSalaryFileKinds.map(offer),
    made: made.map((m): HrSalaryFileMade => ({
      id: m.id,
      kind: m.kind as HrSalaryFileKind,
      part: m.part as HrSalaryFileMade["part"],
      formatName: m.formatName,
      numbers: m.numbers,
      reason: reasonsOf(m).numbers,
      accountsReason: reasonsOf(m).accounts,
      afterPayment: m.afterPayment,
      rows: m.rowCount,
      fingerprint: m.fingerprint,
      sha256: m.sha256,
      madeBy: hrOrgPersonOf(people, m.madeById),
      madeAt: m.createdAt.toISOString()
    }))
  };
}

/* ---------- Making one ---------- */

const PROFILE = { userId: true, uanEnc: true, uanLast4: true, esiEnc: true, esiLast4: true, panEnc: true, panLast4: true, bankAccountEnc: true, bankAccountLast4: true, bankIfsc: true, bankName: true, accountHolderName: true } as const;
type Profiles = Map<string, Prisma.EmployeeProfileGetPayload<{ select: typeof PROFILE }>>;
/** Read once for a file: the accounts that are compared are the very ones that are written. */
const loadProfiles = async (ids: readonly string[]): Promise<Profiles> => new Map((await prisma.employeeProfile.findMany({ where: { userId: { in: [...ids] } }, select: PROFILE })).map((p) => [p.userId, p]));
const masked = (last4: string | null): string | null => (last4 === null ? null : `****${last4}`);

/** Only what this kind of file shows is opened. */
async function aboutPeople(kind: HrSalaryFileKind, ids: readonly string[], numbers: boolean, profile: Profiles): Promise<Map<string, AboutPerson>> {
  const users = await prisma.user.findMany({ where: { id: { in: [...ids] } }, select: { id: true, name: true, employeeCode: true } });
  const ring = numbers ? getHrKeyRing() : null;
  const numberOf = (wanted: HrSalaryFileKind, userId: string, sealed: string | null | undefined, last4: string | null | undefined, field: HrProfileCipherField) => {
    if (kind !== wanted) return null;
    return ring === null ? masked(last4 ?? null) : wholeNumber(sealed ?? null, userId, field, ring);
  };
  const user = new Map(users.map((u) => [u.id, u]));
  return new Map(ids.map((id): [string, AboutPerson] => {
    const p = profile.get(id);
    const bank = kind === "BANK" && numbers;
    return [id, {
      name: user.get(id)?.name ?? "Former user",
      code: user.get(id)?.employeeCode ?? "",
      uan: numberOf("PF", id, p?.uanEnc, p?.uanLast4, "uan"),
      esi: numberOf("ESI", id, p?.esiEnc, p?.esiLast4, "esi"),
      pan: numberOf("INCOME_TAX", id, p?.panEnc, p?.panLast4, "pan"),
      account: numberOf("BANK", id, p?.bankAccountEnc, p?.bankAccountLast4, "bankAccount"),
      ifsc: bank ? (p?.bankIfsc ?? null) : null,
      bank: bank ? (p?.bankName ?? null) : null,
      holder: bank ? (p?.accountHolderName ?? null) : null
    }];
  }));
}

/**
 * A correction of professional tax goes to the state it was worked out for, which the correction itself keeps. When the month was paid for
 * one state and worked out again for another, the difference is part of both and belongs to neither: a person has to decide, not a file.
 */
async function statesOfCorrections(runId: string, people: readonly PaidPerson[]): Promise<(userId: string, month: string) => string> {
  const any = people.some((p) => p.result.deductions.some((d) => d.code.startsWith("PROFESSIONAL_TAX_")));
  const rows = any ? await prisma.hrSalaryCorrection.findMany({ where: { inRunId: runId, state: "PAID" }, omit: { detailsEnc: false } }) : [];
  const states = new Map(rows.map((r) => [`${r.userId}|${r.forMonth}`, openCorrection(r)?.states]));
  return (userId, month) => {
    const [before, now] = states.get(`${userId}|${month}`) ?? [null, null];
    const start = `Professional tax of ${payrollMonthLabel(month)} was corrected for somebody in this month`;
    if (before === null || now === null) throw salaryState(`${start}, and it isn't recorded for which state. No file is made from a guess: put this tax right by hand, with a payroll professional.`);
    if (before !== now) throw salaryState(`${start}, and their state changed from ${stateName(before)} to ${stateName(now)} since the month was paid. One difference can't be put into the file of either state: put this tax right by hand, with a payroll professional.`);
    return now;
  };
}
const stateName = (code: string): string => INDIA_STATE_NAMES[code] ?? code;

type Part = HrSalaryFileMake["part"];
async function journalOfRun(run: ApprovedRun, people: readonly PaidPerson[]): Promise<FileRow[]> {
  const accounts = await loadAccounts(prisma, run.month);
  if (accounts === null) throw salaryState(ACCOUNTS_STOP.none);
  if (accounts === "WAITING") throw salaryState(ACCOUNTS_STOP.waiting);
  return journalRows(run.month, journalOf(run.month, people.map((p) => p.result), accounts));
}
/** `changed`: whose account the actor has confirmed. */
async function rowsOf(actor: SalaryActor, kind: HrSalaryFileKind, run: ApprovedRun, { numbers, accounts: confirmed, part }: Pick<HrSalaryFileMake, "numbers" | "accounts" | "part">): Promise<{ rows: FileRow[]; changed: string[] }> {
  const { people, totals } = await openApprovedRun(run);
  let rows: FileRow[];
  let changed: string[] = [];
  if (kind === "JOURNAL") {
    rows = await journalOfRun(run, people);
  } else {
    const stateIn = kind === "PROFESSIONAL_TAX" ? await statesOfCorrections(run.id, people) : () => "";
    const ids = people.map((p) => p.userId);
    const profiles = await loadProfiles(ids);
    const about = await aboutPeople(kind, ids, numbers, profiles);
    if (kind === "BANK") changed = changedAccounts(actor, openSalt(run), people, profiles, (id) => about.get(id)!.name, confirmed);
    rows = personRows(kind, people, about, stateIn);
  }
  // Of everybody, before a format takes one state out of it.
  assertSums(kind, rows, totals);
  // Of the one person's list, only then: the part that is paid now.
  const amount = part === null ? null : ((await paymentsNow(prisma, run))!.find((p) => p.part === part)!.amount ?? 0n);
  return { rows: amount === null ? rows : rows.map((r) => ({ ...r, NET_PAY: amount })).filter(() => amount > 0n), changed };
}
/** The bank list of a settlement is for one of its two payments, and nothing else has parts. */
function assertPart(kind: HrSalaryFileKind, run: ApprovedRun, part: Part): void {
  const wanted = kind === "BANK" && run.kind === "SETTLEMENT";
  if (wanted && part === null) throw salaryInvalid("Choose which payment the list is for: the wages or the gratuity.");
  if (!wanted && part !== null) throw salaryInvalid("Only the bank list of a final settlement has two payments.");
}
/** A bank list of what is paid already is asked for a second time. Everything else may be made whenever it is needed. true: it was paid. */
async function assertNotPaid(db: Tx, kind: HrSalaryFileKind, run: ApprovedRun, part: Part, confirmed: boolean): Promise<boolean> {
  const payment = (await paymentsNow(db, run))?.find((p) => p.part === part);
  const paid = payment ? paidAlready(payment) : paidWarning(run);
  const warning = kind === "BANK" ? paid : null;
  if (warning !== null && !confirmed) throw new AppError(409, `${warning} Confirm it if you need the list all the same.`, { code: "HR_SALARY_PAID_ALREADY" });
  return paid !== null;
}
/** The approved format, or null for the list for checking. */
async function chosenFormat(kind: HrSalaryFileKind, id: string | null): Promise<{ rule: PayrollRule; values: HrSalaryFileFormatValues } | null> {
  if (id === null) return null;
  const { formats } = await loadFileFormats(hrToday().toISOString().slice(0, 10));
  const rule = formats.find((f) => f.id === id && fileOfScope(f.scope) === kind);
  if (!rule) throw salaryState("This format is not approved any more. Load the page again.");
  return { rule, values: valuesOf(rule) };
}
const SECRET = new Set(["UAN", "ESI_NUMBER", "PAN", "BANK_ACCOUNT", "BANK_IFSC", "BANK_NAME", "ACCOUNT_HOLDER"]);
/** The number of a settlement is in its name: two people can leave in one month. */
const fileName = (kind: HrSalaryFileKind, run: ApprovedRun, part: Part, format: HrSalaryFileFormatValues | null, state: string | null): string => {
  const settlement = run.kind === "SETTLEMENT" ? ["settlement", run.id.slice(0, 8)] : [];
  const what = [...settlement, kind.toLowerCase().replaceAll("_", "-"), ...(part === null ? [] : [part.toLowerCase()])].join("-");
  const { month } = run;
  if (format === null) return `FOR-CHECKING-not-official-${what}-${month}.csv`;
  return `${[what, month, ...(state === null ? [] : [state])].join("-")}.${format.extension}`;
};

function assertNumbersAsked(format: Awaited<ReturnType<typeof chosenFormat>>, numbers: boolean): void {
  if (!numbers && format?.values.columns.some((c) => c.field !== null && SECRET.has(c.field))) throw new AppError(422, "This format needs the whole numbers. Ask for them with a reason.", { code: NAMED });
}
function reasonsGiven(input: HrSalaryFileMake, numbers: boolean, changed: readonly string[]): Reasons | null {
  if (!numbers && changed.length === 0) return null;
  return { numbers: numbers ? input.reason : "", accounts: changed.length > 0 ? input.accounts!.reason : null };
}
/** Reads only: an approved month never changes. The same month gives the same bytes, so asking twice does no harm but a second line. */
export async function makeSalaryFile(actor: SalaryActor, runId: string, kindText: string, body: unknown): Promise<PayslipFile> {
  await requireRight(actor, "files");
  const kind = hrSalaryFileKinds.find((k) => k === kindText);
  if (kind === undefined) throw salaryNotFound();
  const input = hrSalaryFileMakeSchema.parse(body);
  const numbers = input.numbers && HR_SALARY_FILE_NUMBERS[kind] !== null;
  if (numbers) {
    const bar = await numbersBar(actor);
    if (bar !== null) throw new AppError(403, bar, { code: NAMED });
  }
  const run = await loadApprovedRun(runId);
  assertPart(kind, run, input.part);
  await assertNotPaid(prisma, kind, run, input.part, input.afterPayment);
  const format = await chosenFormat(kind, input.format);
  assertNumbersAsked(format, numbers);
  const { rows: all, changed } = await rowsOf(actor, kind, run, { ...input, numbers });
  const state = format?.rule.scope.startsWith("IN-") ? format.rule.scope : null;
  const rows = state === null ? all : all.filter((r) => r.STATE === state);
  if (rows.length === 0) throw salaryState("There is nothing to put into this file.");
  const { notChecked, approvalEnded } = standingOf(run, await isSalaryApprovedByProfessional());
  const text = format ? formatted(format.values, rows) : checkList(kind, rows, [notChecked, approvalEnded].filter((t) => t !== null));
  const bytes = Buffer.from(text, "utf8");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const id = randomUUID();
  const reasons = reasonsGiven(input, numbers, changed);
  await salaryTransaction(async (tx) => {
    // Somebody may be recording the payment right now: this waits for them and asks again.
    const [now] = await tx.$queryRaw<Array<{ state: string; paidOn: string | null }>>`SELECT state, paidOn FROM \`HrSalaryRun\` WHERE id = ${run.id} FOR UPDATE`;
    const afterPayment = await assertNotPaid(tx, kind, { ...run, ...now }, input.part, input.afterPayment);
    await tx.hrSalaryFile.create({ data: { id, runId: run.id, month: run.month, kind, part: input.part, formatId: format?.rule.id ?? null, formatName: format?.values.name ?? null, numbers, reasonEnc: reasons === null ? null : sealHrText(FILE, id, "reason", JSON.stringify(reasons)), afterPayment, rowCount: rows.length, fingerprint: run.fingerprint ?? "", sha256, madeById: actor.id }, select: { id: true } });
    const meta = { month: run.month, file: kind, formatId: format?.rule.id ?? null, rows: rows.length, exportSha256: sha256, afterPayment };
    await salaryAudit(tx, actor, "file_made", FILE, id, { ...meta, numbers });
    if (numbers) await salaryAudit(tx, actor, "file_numbers", FILE, id, meta);
    // One line about each person, without the number.
    await salaryAuditMany(tx, actor, "file_account_confirmed", "User", changed.map((userId) => ({ id: userId })), (p) => ({ subjectUserId: p.id, month: run.month, runId: run.id, fileId: id }));
  });
  if (numbers) runInBackground(tellNumbers(actor, run.month, kind), "hr-salary notice");
  return { bytes, mime: format?.values.extension === "txt" ? "text/plain; charset=utf-8" : "text/csv; charset=utf-8", name: fileName(kind, run, input.part, format?.values ?? null, state) };
}
/** Whole numbers never leave in silence. */
async function tellNumbers(actor: SalaryActor, month: string, kind: HrSalaryFileKind): Promise<void> {
  const name = (await prisma.user.findUnique({ where: { id: actor.id }, select: { name: true } }))?.name ?? "Somebody";
  await tellRoleHolders(["SUPER_ADMIN"], actor.id, { title: `${name} made a salary file with whole bank or identity numbers`, body: `${HR_SALARY_FILE_LABELS[kind]}, ${payrollMonthLabel(month)}. If you didn't expect this, ask why.`, link: "/app/people/salary" });
}
