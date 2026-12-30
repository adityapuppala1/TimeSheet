/**
 * Invented people, a locked month, agreed pay and an approved set-up for the salary tests, on a real `<db>_test` database. The rules are
 * the EXAMPLE rules of the engine's tests, written into the test's own control database as approved ones. They are not legal advice.
 */
import { randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import { controlPrisma } from "../../src/config/control-prisma.js";
import { sealHrText } from "../../src/services/hr-support/seal.js";
import { snapshotHash } from "../../src/services/payroll-lock.service.js";
import { ENGINE_VERSION } from "../../src/services/salary-tax/engine/index.js";
import { EXAMPLE_RULES } from "../fixtures/payroll-example-rules.js";

export const SALARY_TABLES = ["hrSalaryBonusLine", "hrSalaryBonusYear", "hrSalarySettlement", "hrSalaryFile", "hrSalaryProof", "hrSalaryClaim", "hrSalaryPreviousIncome", "hrSalaryTaxChoice", "hrSalaryDeclaration", "hrSalaryGiveUp", "hrSalaryMovement", "hrSalaryItem", "hrSalaryCorrection", "hrSalaryNote", "hrSalaryResult", "hrSalaryRun", "hrSalaryEntry", "hrSalarySettings"] as const;
export const COMPANY_KINDS = new Set<string>(["PAY_POLICY", "NET_PAY", "LEAVE_ENCASHMENT"]);
const PROFESSIONAL = { professionalName: "Test Professional", professionalQualification: "None, a test", professionalOn: "2026-04-01" };

export async function clearRules(): Promise<void> {
  await controlPrisma.payrollRule.deleteMany({});
  await controlPrisma.payrollPlatform.deleteMany({});
}
/** The example rules as approved entries, and the overall approval unless `trial`. */
export async function seedRules({ trial = false } = {}): Promise<void> {
  await clearRules();
  await controlPrisma.payrollRule.createMany({
    data: EXAMPLE_RULES.filter((r) => !COMPANY_KINDS.has(r.kind)).map((r) => ({ id: r.id, kind: r.kind, scope: r.scope, fromDay: r.from, toDay: r.to, values: r.values as object, sourceTitle: r.source.title, sourceReference: r.source.reference, sourceIssuedOn: r.source.issuedOn, sourceAddress: r.source.address, standing: "NOT_CONFIRMED", note: "", state: "APPROVED", enteredById: "p-1", enteredByLabel: "one", writerIds: ["p-1"], approvedById: "p-2", approvedByLabel: "two", approvedAt: new Date("2026-04-01"), ...PROFESSIONAL }))
  });
  await controlPrisma.payrollPlatform.create({ data: { id: "default", enabled: true, ...(trial ? {} : { ...PROFESSIONAL, approvedEngineVersion: ENGINE_VERSION, approvedById: "p-1" }) } });
}

export const daysOf = (month: string): string[] => {
  const last = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 0)).getUTCDate();
  return Array.from({ length: last }, (_, i) => `${month}-${String(i + 1).padStart(2, "0")}`);
};
export interface SeedRow {
  userId: string;
  /** What the month counted, where it is another than 22 days at work. */
  counts?: Partial<Record<"present" | "paidLeave" | "absent" | "untracked" | "workedOnDayOff", number>>;
  /** Days without pay, by date. */
  absent?: string[];
  joinDate?: string;
  lastWorkingDate?: string | null;
}
/** The other columns of the provider's files. */
const NO_FIGURES = { workingDays: 22, holidays: 0, present: 22, leave: {}, paidLeave: 0, unpaidLeave: 0, compOffTaken: 0, compOffEarned: 0, loggedHours: 0, leaveYearClosed: false, department: null, designation: null, weeklyOffs: 8, leaveDays: 0, notYetDue: 0, untracked: 0, halfDays: 0, workedOnDayOff: 0, unexplainedDays: 0, autoClosedDays: 0 };
/** A month sent by one person and locked by another. Called again it is reopened and locked as the next version. */
export async function lockMonth(db: PrismaClient, month: string, rows: readonly SeedRow[], over: { preparedById?: string | null; absentIsUnpaid?: boolean } = {}): Promise<void> {
  const days = daysOf(month);
  const made = rows.map(({ userId, counts = {}, absent = [], joinDate = "2020-01-01", lastWorkingDate = null }) => {
    const codes = days.map((d) => (d < joinDate || (lastWorkingDate !== null && d > lastWorkingDate) ? "NA" : absent.includes(d) ? "A" : "P"));
    const notApplicable = codes.filter((c) => c === "NA").length;
    return { row: { userId, name: "", email: "", employeeCode: null, ...NO_FIGURES, absent: absent.length, joinDate, calendarDays: days.length, notApplicable, lossOfPayDays: absent.length, hr: { status: "ACTIVE", lastWorkingDate, wfhDays: 0 }, ...counts }, codes };
  });
  const report = JSON.stringify({ report: { month, leaveTypes: [], rules: { absentIsUnpaid: over.absentIsUnpaid ?? true }, rows: made.map((m) => m.row) }, register: { month, days, rows: made.map((m) => ({ userId: m.row.userId, codes: m.codes })) } });
  const version = (await db.payrollMonthSnapshot.count({ where: { month } })) + 1;
  const at = new Date();
  const id = randomUUID();
  await db.payrollMonthSnapshot.create({ data: { id, month, version, report, summaryCsv: "", registerCsv: "", contentHash: snapshotHash(report, "", ""), rowCount: rows.length, lockedById: "locker", lockedAt: at, preparedById: over.preparedById === undefined ? "sender" : over.preparedById } });
  const lock = { status: "LOCKED" as const, version, snapshotId: id, lockedById: "locker", lockedAt: at };
  await db.payrollMonthLock.upsert({ where: { month }, create: { month, ...lock }, update: lock });
}

/** Yearly amounts by pay line. Inside a tenant context: it seals. */
export const payRecord = (userId: string, effectiveFrom: string, lines: Record<string, number>, approvedAt = new Date("2026-01-01")) => {
  const id = randomUUID();
  const pay = { currency: "INR", lines: Object.entries(lines).map(([label, amount]) => ({ label, amount, basic: label === "Basic" })) };
  return { id, userId, effectiveFrom: new Date(effectiveFrom), liveKey: `${userId}:${effectiveFrom}`, payEnc: sealHrText("HrPayRecord", id, "pay", JSON.stringify(pay)), noteEnc: null, reason: "ANNUAL_REVIEW", source: "TYPED", requestId: `r-${id}`, preparedById: "x", approvedById: "y", approvedAt };
};

const PAISA = { unit: "0.01", mode: "HALF_UP" };
const RUPEE = { unit: "1", mode: "HALF_UP" };
export const FROM = "2026-04";
const policy = (name: string, values: object, fromMonth = FROM) => ({ kind: "POLICY", policy: name, fromMonth, values });
const part = (label: string, wageClass: string) => ({ kind: "PART", label, fromMonth: FROM, values: { wageClass, taxable: true, professionalTax: true } });
export const COMPANY_ENTRIES = [
  policy("WORKED_OUT_BY", { by: "OWN" }),
  policy("PAY_POLICY", { earningRounding: PAISA, loanInterestRounding: RUPEE }),
  policy("NET_PAY", { rounding: RUPEE }),
  policy("PAY_DAY", { day: 7, states: [{ state: "IN-TG", day: 5 }] }),
  policy("LEAVE_ENCASHMENT", { monthCountsAs: 30, rounding: RUPEE }),
  policy("NOTICE_PAY", { basis: "GROSS", monthCountsAs: 30 }),
  policy("LOAN_INTEREST", { mostYearlyPercent: "12" }),
  policy("RUN_CHECKS", { changePercent: 20, restPart: "Special" }),
  part("Basic", "BASIC"),
  part("House rent", "HOUSE_RENT"),
  part("Special", "COUNTED"),
  part("Bonus", "BONUS_BY_LAW")
];
export const personValues = (over: object = {}) => ({
  state: "IN-KA",
  taxGroup: "ANY",
  professionalTaxExemptReason: "",
  welfareFundExemptReason: "",
  providentFund: { memberFrom: "2020-01-01", pensionFrom: "2020-01-01", notMemberReason: "", notInPensionReason: "", employeeOnFullWages: false, employerOnFullWages: false, higherPension: false },
  stateInsurance: { covered: "NO", disabled: false, employerShareWaived: false },
  resident: true,
  opening: null,
  ...over
});
export const personEntry = (userId: string, over: object = {}, fromMonth = FROM) => ({ kind: "PERSON", userId, fromMonth, values: personValues(over) });
