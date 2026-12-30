/** Pure rules and words of the salary screens. No sum of pay is worked out here: every amount is shown as the server sent it. Only what somebody types is added up. */
import {
  HR_SALARY_NOT_CHECKED,
  HR_SALARY_OPTIONAL_POLICIES,
  HR_SALARY_POLICY_LABELS,
  hrSalaryCompareFields,
  hrSalaryPolicies,
  INDIA_STATE_NAMES,
  type HrSalaryCompareField,
  hrSalaryJournalGroups,
  type HrSalaryEntryKind,
  type HrSalaryEntryView,
  type HrSalaryLine,
  type HrSalaryMyAccess,
  type HrSalaryPayLine,
  type HrSalaryPolicy,
  type HrSalaryRunState,
  type HrSalaryRunView,
  type HrSalaryUnusual,
  type HrSalaryWageClass
} from "@timesheet/shared";

/* ---------- Words ---------- */

/** "48250.00" as "₹48,250". The paise show only when there are any. */
export function inr(text: string | null | undefined): string {
  if (text === null || text === undefined || text === "") return "-";
  const paise = /\.(?!0+$)\d+$/.test(text);
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", minimumFractionDigits: paise ? 2 : 0, maximumFractionDigits: 2 }).format(Number(text));
}
/** Two decimals at most, the rupee sign and thousands separators left out. null: not an amount. */
export function typedPaise(text: string): bigint | null {
  const plain = text.replace(/[₹,\s]/g, "");
  const parts = /^(\d{1,11})(?:\.(\d{1,2}))?$/.exec(plain);
  return parts ? BigInt(parts[1]) * 100n + BigInt((parts[2] ?? "").padEnd(2, "0")) : null;
}
/** Exact: whole paise, never a decimal number. */
export const paiseText = (paise: bigint): string => `${paise / 100n}.${String(paise % 100n).padStart(2, "0")}`;

export interface ReturnedPlan {
  lines: Array<{ code: string; amount: string }>;
  /** Paid to the person, and kept by the company. */
  person: bigint;
  company: bigint;
  /** By code: what is wrong with the field. */
  problems: Record<string, string>;
}
/** What was typed about a return, split by whose money it is. An empty field was not given back. */
export function returnedPlan(open: readonly HrSalaryLine[], typed: Readonly<Record<string, string>>): ReturnedPlan {
  const plan: ReturnedPlan = { lines: [], person: 0n, company: 0n, problems: {} };
  for (const l of open) {
    const text = (typed[l.code] ?? "").trim();
    if (text === "") continue;
    const paise = typedPaise(text);
    if (paise === null || paise === 0n) plan.problems[l.code] = "Enter an amount such as 1800 or 1800.50, or leave it empty.";
    else if (paise > typedPaise(l.amount)!) plan.problems[l.code] = `At most ${inr(l.amount)} lies too high here.`;
    else {
      plan.lines.push({ code: l.code, amount: paiseText(paise) });
      if (l.share === "OWN") plan.person += paise;
      else plan.company += paise;
    }
  }
  return plan;
}
/** "2027-03" as "March 2027". */
export const monthName = (month: string): string => new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${month}-01T00:00:00.000Z`));
/** "03" as "March". */
export const monthOnly = (month: string): string => monthName(`2001-${month}`).replace(" 2001", "");
/** "2027-03-07" as "7 Mar 2027". */
export const dayName = (day: string): string => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }).format(new Date(`${day.slice(0, 10)}T00:00:00.000Z`));
export const thisMonth = (now = new Date()): string => `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
export const today = (now = new Date()): string => `${thisMonth(now)}-${String(now.getDate()).padStart(2, "0")}`;
export const people = (n: number): string => `${n} ${n === 1 ? "person" : "people"}`;
export const stateName = (code: string): string => INDIA_STATE_NAMES[code] ?? code;

/* ---------- The notice ---------- */

/** The words to show while nothing is checked, as the server says them. While its answer is not known the notice shows too: nobody is told by mistake that figures are checked. */
export const noticeText = (answer: { notChecked: string | null } | null | undefined): string | null => (answer?.notChecked === undefined ? HR_SALARY_NOT_CHECKED : answer.notChecked);

/* ---------- Who may open what ---------- */

export const readsRuns = (a: HrSalaryMyAccess | undefined): boolean => Boolean(a && (a.prepare || a.approve || a.view));

/* ---------- The run ---------- */

export const RUN_STEPS = [
  { id: "work", label: "Work out" },
  { id: "send", label: "Send" },
  { id: "approve", label: "Approve" },
  { id: "record", label: "Record payment" }
] as const;
const STEP_OF: Record<HrSalaryRunState, number> = { NEW: 0, CALCULATING: 0, READY: 1, SENT: 2, APPROVED: 3, PAID: 4, DISCARDED: 0 };
export const runStep = (state: HrSalaryRunState): number => STEP_OF[state];

export const RUN_TONE: Record<HrSalaryRunState, "muted" | "info" | "warning" | "success" | "destructive"> = {
  NEW: "muted", CALCULATING: "info", READY: "info", SENT: "warning", APPROVED: "success", PAID: "success", DISCARDED: "muted"
};

/** What comes next and who does it, for the list of months. */
export function nextStep(run: { state: HrSalaryRunState; trial: boolean }, checkedNow = false): { next: string; who: string } {
  switch (run.state) {
    case "NEW":
      return { next: "Work it out", who: "Someone who prepares salary" };
    case "CALCULATING":
      return { next: "Wait until it is worked out", who: "Nobody" };
    case "READY":
      if (run.trial && checkedNow) return { next: "Work it out again: the rules are approved now", who: "Someone who prepares salary" };
      return run.trial ? { next: "Compare the trial", who: "Someone who prepares salary" } : { next: "Send for approval", who: "Someone who prepares salary" };
    case "SENT":
      return { next: "Approve or send back", who: "Someone who approves, not the preparer" };
    case "APPROVED":
      return { next: "Pay outside TimeSphere, then record it", who: "Someone who prepares or approves" };
    default:
      return { next: "Nothing more to do", who: "Nobody" };
  }
}

/** Why the reader, who may approve, has no approve button on a sent run. null: they have one, or approving is not their job. */
export function approveHint(run: Pick<HrSalaryRunView, "state" | "trial" | "notChecked" | "can" | "approveBarred">, access: HrSalaryMyAccess | undefined): string | null {
  // The server knows why this approver can't, and what to do.
  if (run.approveBarred) return run.approveBarred;
  if (run.state !== "SENT" || run.can.approve || !access) return null;
  if (run.trial || run.notChecked !== null) return "A trial can't be approved.";
  if (access.approve) return "You can't approve this run. Somebody else must.";
  return "Somebody who approves salary, and did not prepare this run, approves it next.";
}

export const pollMs = (run: Pick<HrSalaryRunView, "state"> | undefined): number | false => (run?.state === "CALCULATING" ? 2000 : false);
export const progressText = (run: { done: number; total: number }): string => (run.total === 0 ? "Getting the records together." : `${run.done} of ${people(run.total)} worked out.`);

/** An unusual change for which the records give no reason, and nobody has written one. */
/** The server sends amounts as text; this only asks whether there is one. */
export const hasAmount = (text: string): boolean => !/^-?0*(\.0*)?$/.test(text);

export const needsNote = (u: Pick<HrSalaryUnusual, "reasons" | "note">): boolean => u.reasons.length === 0 && !u.note;
export const openNotes = (unusual: readonly HrSalaryUnusual[]): number => unusual.filter(needsNote).length;
/** Those that need a note first, then by name. */
export const sortUnusual = <T extends HrSalaryUnusual>(unusual: readonly T[]): T[] => [...unusual].sort((a, b) => Number(needsNote(b)) - Number(needsNote(a)) || a.name.localeCompare(b.name));
/** A change in the net pay has its reasons looked for; every other flag says by its own label what it is. */
const EXPLAINED: ReadonlySet<string> = new Set(["NET_UP", "NET_DOWN"]);
export const reasonText = (u: Pick<HrSalaryUnusual, "flag" | "reasons">): string => (u.reasons.length === 0 && EXPLAINED.has(u.flag) ? "No reason found." : u.reasons.join(" "));

/* ---------- Side by side with the provider ---------- */

export const COMPARE_LABELS: Record<HrSalaryCompareField, string> = {
  GROSS: "Gross", NET_PAY: "Net pay", PF_EMPLOYEE: "PF", ESI_EMPLOYEE: "ESI", PROFESSIONAL_TAX: "Professional tax", WELFARE_FUND_EMPLOYEE: "Welfare fund", INCOME_TAX: "Income tax"
};
const plainHead = (text: string): string => text.toLowerCase().replace(/[^a-z]/g, "");
const HEADS = new Map<string, HrSalaryCompareField | "person">([
  ...["person", "email", "employeeid", "employeecode", "empid", "empcode"].map((h): [string, "person"] => [h, "person"]),
  ...hrSalaryCompareFields.flatMap((f): Array<[string, HrSalaryCompareField]> => [[plainHead(f), f], [plainHead(COMPARE_LABELS[f]), f]])
]);
export interface CompareFile {
  rows: Array<{ person: string; values: Record<string, string> }>;
  /** What stops it, in words. Empty: the rows can be sent. */
  problems: string[];
}
/** The rows of a provider's CSV (already split). Thousands separators and the rupee sign are taken out; nothing is added up. */
export function compareRows(table: readonly string[][]): CompareFile {
  const [head = [], ...body] = table.filter((r) => r.some((c) => c.trim() !== ""));
  const columns = head.map((h) => HEADS.get(plainHead(h)));
  const problems: string[] = [];
  if (!columns.includes("person")) problems.push("The file needs a column named Email or Employee ID.");
  if (!columns.some((c) => c && c !== "person")) problems.push(`The file needs at least one of these columns: ${Object.values(COMPARE_LABELS).join(", ")}.`);
  const rows: CompareFile["rows"] = [];
  body.forEach((cells, i) => {
    const values: Record<string, string> = {};
    let person = "";
    columns.forEach((column, at) => {
      const cell = (cells[at] ?? "").trim();
      if (!column || cell === "") return;
      if (column === "person") person ||= cell;
      else {
        const amount = cell.replace(/[₹,\s]/g, "");
        if (/^\d{1,11}(\.\d{1,2})?$/.test(amount)) values[column] = amount;
        else problems.push(`Line ${i + 2}: "${cell}" is not an amount.`);
      }
    });
    if (person) rows.push({ person, values });
    else problems.push(`Line ${i + 2} names nobody.`);
  });
  if (problems.length === 0 && rows.length === 0) problems.push("The file has no rows.");
  if (rows.length > 5000) problems.push("Compare up to 5,000 rows at a time.");
  return { rows, problems: problems.slice(0, 5) };
}

/* ---------- Set-up ---------- */

export const WAGE_CLASS_LABELS: Record<HrSalaryWageClass, string> = {
  BASIC: "Basic pay", DEARNESS: "Dearness allowance", RETAINING: "Retaining allowance", COUNTED: "Other pay that counts as wages", BONUS_BY_LAW: "Bonus required by law", AMENITY: "Amenity or facility",
  CONVEYANCE: "Conveyance", SPECIAL_EXPENSES: "Special expenses", HOUSE_RENT: "House rent allowance", AWARD: "Award", OVERTIME: "Overtime", COMMISSION: "Commission", EXIT_PAYMENT: "Payment on leaving", IN_KIND: "Pay in kind", OUTSIDE: "Outside wages"
};
/** What the class of a pay line is, or why there is none that counts. */
export function classText(line: Pick<HrSalaryPayLine, "wageClass" | "waits">): string {
  const now = line.wageClass ? `Class: ${WAGE_CLASS_LABELS[line.wageClass]}` : "No class yet";
  return line.waits ? `${now}; a class waits for a second person` : now;
}
export const RECOVERY_LABELS: Record<string, string> = {
  ABSENCE: "Absence", DAMAGE_OR_LOSS: "Damage or loss", ACCOMMODATION: "Accommodation", AMENITY: "Amenity", ADVANCE: "Advance", OVERPAYMENT: "Paid too much", LOAN: "Loan", COURT_ORDER: "Court order", COOPERATIVE_SOCIETY: "Cooperative society", UNION_FEE: "Union fee", AUTHORISED_IN_WRITING: "Authorised in writing"
};
export const REGISTRATION_LABELS: Record<string, string> = { PF: "Provident fund", ESI: "State Insurance", PROFESSIONAL_TAX: "Professional tax", WELFARE_FUND: "Welfare fund", PAN: "PAN", TAN: "TAN" };
export const ROUNDING_UNIT_LABELS = { "0.01": "To the paisa", "1": "To the rupee", "10": "To 10 rupees" } as const;
export const ROUNDING_MODE_LABELS = { HALF_UP: "Half goes up", UP: "Always up", DOWN: "Always down" } as const;
export const ENTRY_STATE_LABELS = { WAITING: "Waiting for a second person", APPROVED: "Approved", REJECTED: "Rejected", WITHDRAWN: "Withdrawn", REPLACED: "Replaced" } as const;
export const POLICY_ORDER = Object.keys(hrSalaryPolicies) as HrSalaryPolicy[];

type Rounding = { unit: keyof typeof ROUNDING_UNIT_LABELS; mode: keyof typeof ROUNDING_MODE_LABELS };
const roundingText = (r: Rounding) => `${ROUNDING_UNIT_LABELS[r.unit]?.toLowerCase()}, ${ROUNDING_MODE_LABELS[r.mode]?.toLowerCase()}`;
const yes = (b: boolean) => (b ? "yes" : "no");

/** Entries from before final settlements have no basis. */
const leaveBasis = (basis: string | undefined) => {
  if (!basis) return "";
  return basis === "GROSS" ? "On gross pay; " : "On basic and dearness pay; ";
};

const POLICY_WORDS: Record<HrSalaryPolicy, (v: any) => string> = {
  WORKED_OUT_BY: (v) => (v.by === "OWN" ? "Worked out here" : "Worked out by the payroll provider"),
  PAY_POLICY: (v) => `Pay rounded ${roundingText(v.earningRounding)}; loan interest ${roundingText(v.loanInterestRounding)}`,
  NET_PAY: (v) => `Net pay rounded ${roundingText(v.rounding)}`,
  PAY_DAY: (v) => [`Day ${v.day} of the ${v.paidIn === "SAME_MONTH" ? "same" : "next"} month`, ...v.states.map((s: { state: string; day: number }) => `${stateName(s.state)}: day ${s.day}`)].join("; "),
  LEAVE_ENCASHMENT: (v) => `${leaveBasis(v.basis)}A month counts as ${v.monthCountsAs} days; rounded ${roundingText(v.rounding)}`,
  NOTICE_PAY: (v) => `On ${v.basis === "GROSS" ? "gross pay" : "basic and dearness pay"}; a month counts as ${v.monthCountsAs} days`,
  LOAN_INTEREST: (v) => `Up to ${v.mostYearlyPercent}% a year`,
  RUN_CHECKS: (v) => `Flag net pay changes above ${v.changePercent}%; rounding difference goes to "${v.restPart}"`,
  TAX_DECLARATIONS: (v) => `Changes until ${Number(v.lastChangeDay.slice(3))} ${monthOnly(v.lastChangeDay.slice(0, 2))}; only accepted claims count from ${monthOnly(v.provenFrom)}`
};

/** What an entry states, one short line each. A person's own entry has no values for them. */
export function entryLines(entry: Pick<HrSalaryEntryView, "kind" | "subject" | "values">): string[] {
  const v = entry.values as any;
  if (!v) return ["Hidden: your own facts."];
  switch (entry.kind) {
    case "POLICY":
      return [POLICY_WORDS[entry.subject as HrSalaryPolicy]?.(v) ?? ""];
    case "PART":
      return [`${WAGE_CLASS_LABELS[v.wageClass as HrSalaryWageClass]}; taxable: ${yes(v.taxable)}; counts for professional tax: ${yes(v.professionalTax)}`];
    case "SITE":
      return [`${stateName(v.state)}; State Insurance applies: ${yes(v.stateInsuranceCovered)}`];
    case "REGISTRATION":
      return [`${v.company}, number ${v.number}`];
    case "PERSON":
      return personLines(v);
    case "ACCOUNTS":
      return Object.entries(hrSalaryJournalGroups).flatMap(([group, { label }]) => (v[group] ? [`${label}: ${v[group]}`] : []));
  }
}
function memberText(pf: any): string {
  if (!pf.memberFrom) return `Not a PF member${pf.notMemberReason ? ": " + pf.notMemberReason : ""}`;
  const pension = pf.pensionFrom ? ", pension from " + dayName(pf.pensionFrom) : "";
  return `PF member from ${dayName(pf.memberFrom)}${pension}`;
}
function personLines(v: any): string[] {
  const pf = v.providentFund;
  const covered = { BY_SITE: "follows the work site", YES: "yes", NO: "no" }[v.stateInsurance.covered as "YES"];
  return [
    `State: ${v.state ? stateName(v.state) : "of the work site"}; tax group: ${v.taxGroup}; resident: ${yes(v.resident)}`,
    memberText(pf),
    `State Insurance: ${covered}${v.stateInsurance.disabled ? ", disabled person" : ""}`,
    ...(v.professionalTaxExemptReason ? [`Exempt from professional tax: ${v.professionalTaxExemptReason}`] : []),
    ...(v.welfareFundExemptReason ? [`Exempt from welfare fund: ${v.welfareFundExemptReason}`] : []),
    ...(v.opening ? [`Paid before, up to ${monthName(v.opening.upTo)}: taxable ${inr(v.opening.taxable)}, tax ${inr(v.opening.taxDeducted)}, professional tax ${inr(v.opening.professionalTax)}`] : [])
  ];
}

export const entryTitle = (e: Pick<HrSalaryEntryView, "kind" | "name">): string => (e.kind === "REGISTRATION" ? (REGISTRATION_LABELS[e.name] ?? e.name) : e.name);

const waitsText = (n: number): string | null => {
  if (n === 0) return null;
  return n === 1 ? "1 entry waits for a second person." : `${n} entries wait for a second person.`;
};
export type SetupStepState = "DONE" | "TODO" | "WAITING" | "OPTIONAL";
export interface SetupStep {
  id: "POLICY" | "PART" | "SITE" | "REGISTRATION" | "PERSON" | "ACCOUNTS";
  kind: HrSalaryEntryKind;
  title: string;
  state: SetupStepState;
  detail: string;
}
/** The set-up as a list of steps, from what the server sends. "Done" says only what is known: that entries are approved. */
export function setupSteps(view: { entries: readonly HrSalaryEntryView[]; missing: readonly string[]; peopleWithoutTotal: number; month: string }): SetupStep[] {
  const counting = view.entries.filter((e) => e.fromMonth <= view.month);
  const step = (kind: HrSalaryEntryKind, title: string, todo: string, done: (n: number) => string): SetupStep => {
    const waiting = view.entries.filter((e) => e.kind === kind && e.state === "WAITING").length;
    const approved = new Set(counting.filter((e) => e.kind === kind && e.state === "APPROVED").map((e) => e.subject)).size;
    let state: SetupStepState = approved > 0 ? "DONE" : "TODO";
    if (waiting > 0) state = "WAITING";
    const detail = waitsText(waiting) ?? (approved > 0 ? done(approved) : todo);
    return { id: kind as SetupStep["id"], kind, title, state, detail };
  };
  // What is optional never makes the set-up look unfinished: it is named, and not counted.
  const required = POLICY_ORDER.filter((p) => !HR_SALARY_OPTIONAL_POLICIES.has(p));
  const unset = missingPolicies(view.entries, view.month);
  const optional = unset.filter((p) => !required.includes(p)).map((p) => HR_SALARY_POLICY_LABELS[p]);
  const without = optional.length > 0 ? ` Optional and not set: ${optional.join(", ")}.` : "";
  const rules = step("POLICY", "Company rules", "Nothing is approved yet.", () => `${required.filter((p) => !unset.includes(p)).length} of ${required.length} approved.${without}`);
  if (view.missing.length > 0 && rules.state !== "WAITING") Object.assign(rules, { state: "TODO", detail: `${view.missing.length} still missing for ${monthName(view.month)}.` });
  const persons: SetupStep = (() => {
    const waiting = view.entries.filter((e) => e.kind === "PERSON" && e.state === "WAITING").length;
    const base = { id: "PERSON" as const, kind: "PERSON" as const, title: "People" };
    if (waiting > 0) return { ...base, state: "WAITING", detail: waitsText(waiting)! };
    return view.peopleWithoutTotal > 0 ? { ...base, state: "TODO", detail: `${people(view.peopleWithoutTotal)} without an entry.` } : { ...base, state: "DONE", detail: "Every employee has an entry." };
  })();
  return [
    rules,
    step("PART", "Pay lines", "Give every pay line a class.", (n) => `${n} ${n === 1 ? "line has" : "lines have"} a class.`),
    step("SITE", "Work sites", "Say which state each site is in.", (n) => `${n} ${n === 1 ? "site" : "sites"} set.`),
    step("REGISTRATION", "Registrations", "Enter the PF, ESI, tax and PAN numbers.", (n) => `${n} entered.`),
    persons
  ];
}
/** The accounts of the journal: no run needs them, so they are no step of the set-up and never make it look unfinished. */
export function accountsStep(entries: readonly HrSalaryEntryView[], month: string): SetupStep {
  const mine = entries.filter((e) => e.kind === "ACCOUNTS");
  const waiting = mine.filter((e) => e.state === "WAITING").length;
  const approved = mine.some((e) => e.state === "APPROVED" && e.fromMonth <= month);
  let state: SetupStepState = approved ? "DONE" : "OPTIONAL";
  if (waiting > 0) state = "WAITING";
  return { id: "ACCOUNTS", kind: "ACCOUNTS", title: "Accounts of the journal", state, detail: waitsText(waiting) ?? (approved ? "Approved." : "Only the journal needs them.") };
}
/** Entries the reader wrote that another person refused, while nothing has taken their place. They stay in sight, with the reason. */
export const refusedOfMine = (entries: readonly HrSalaryEntryView[], self: string | undefined): HrSalaryEntryView[] =>
  entries.filter((e) => e.state === "REJECTED" && self !== undefined && e.proposedBy?.id === self && !entries.some((o) => o.kind === e.kind && o.subject === e.subject && o.proposedAt > e.proposedAt));

/** The policies the month still has no approved entry for, in form order. */
export const missingPolicies = (entries: readonly HrSalaryEntryView[], month: string): HrSalaryPolicy[] =>
  POLICY_ORDER.filter((p) => !entries.some((e) => e.kind === "POLICY" && e.subject === p && e.state === "APPROVED" && e.fromMonth <= month));

/** A new person's entry. Nothing is claimed that the form doesn't show. */
export const blankPerson = () => ({
  state: null as string | null,
  taxGroup: "ANY",
  professionalTaxExemptReason: "",
  welfareFundExemptReason: "",
  providentFund: { memberFrom: null as string | null, pensionFrom: null as string | null, notMemberReason: "", notInPensionReason: "", employeeOnFullWages: false, employerOnFullWages: false, higherPension: false },
  stateInsurance: { covered: "BY_SITE" as "BY_SITE" | "YES" | "NO", disabled: false, employerShareWaived: false },
  resident: true,
  opening: null as { upTo: string; taxable: string; professionalTax: string; taxDeducted: string; stateInsuranceInPeriod: boolean } | null
});
export type PersonDraft = ReturnType<typeof blankPerson>;
