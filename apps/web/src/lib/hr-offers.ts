/**
 * Pure rules for offers (HRMS programme phase 4): the form, its checks while typing, the letter preview values and the
 * steps. The server repeats every check; a failed one warns and never stops an offer.
 */
import {
  hrOfferCreateSchema,
  hrPayBasic,
  hrPayTotal,
  type HrOfferCheck,
  type HrOfferCreateInput,
  type HrOfferPay,
  type HrOfferStatus,
  type HrOfferView,
  type HrPayCurrency,
  type HrPayRange
} from "@timesheet/shared";
import { payText } from "./hr-pay-text";
import { fieldErrors } from "./hr-organisation";

export const OFFER_STATUS_VARIANTS: Record<HrOfferStatus, "muted" | "info" | "warning" | "success" | "destructive" | "secondary"> = {
  DRAFT: "muted",
  PENDING: "info",
  APPROVED: "warning",
  SENT: "warning",
  ACCEPTED: "success",
  DECLINED: "destructive",
  EXPIRED: "destructive",
  WITHDRAWN: "secondary"
};

export interface PayLineDraft {
  label: string;
  amount: string;
  basic: boolean;
}

export interface OfferDraft {
  letterName: string;
  designation: string;
  gradeId: string;
  joiningDate: string;
  siteId: string;
  manager: { id: string; name: string } | null;
  employmentType: string;
  contractEndsOn: string;
  expiresOn: string;
  currency: HrPayCurrency;
  lines: PayLineDraft[];
  letter: string;
}

export const wholeAmount = (text: string) => {
  const t = text.replaceAll(",", "").replaceAll(" ", "");
  return /^\d+$/.test(t) ? Number(t) : -1;
};

export const payOf = (d: Pick<OfferDraft, "currency" | "lines">): HrOfferPay => ({ currency: d.currency, lines: d.lines.map((l) => ({ label: l.label, basic: l.basic, amount: wholeAmount(l.amount) })) });

/** The total of what can be read so far. */
export const draftTotal = (d: Pick<OfferDraft, "currency" | "lines">) => hrPayTotal({ lines: payOf(d).lines.map((l) => ({ ...l, amount: Math.max(0, l.amount) })) });

export function parseOffer(d: OfferDraft): { input: HrOfferCreateInput | null; errors: Record<string, string> } {
  const fixedTerm = d.employmentType === "CONTRACT" || d.employmentType === "INTERN";
  const parsed = hrOfferCreateSchema.safeParse({
    letterName: d.letterName,
    designation: d.designation,
    gradeId: d.gradeId || null,
    joiningDate: d.joiningDate,
    siteId: d.siteId || null,
    managerId: d.manager?.id ?? "",
    employmentType: d.employmentType,
    contractEndsOn: fixedTerm && d.contractEndsOn ? d.contractEndsOn : null,
    expiresOn: d.expiresOn,
    pay: payOf(d),
    letter: d.letter
  });
  if (parsed.success) return { input: parsed.data, errors: {} };
  return { input: null, errors: fieldErrors(parsed.error.issues) };
}

/** The two rules that can be shown while typing, in the server's words. */
export function liveChecks(d: Pick<OfferDraft, "currency" | "lines">, minBasicPercent: number, budget: HrPayRange | null): HrOfferCheck[] {
  const total = draftTotal(d);
  if (total <= 0) return [];
  const checks: HrOfferCheck[] = [];
  if (minBasicPercent > 0) {
    const { percent, ok } = hrPayBasic({ lines: payOf(d).lines.map((l) => ({ ...l, amount: Math.max(0, l.amount) })) }, minBasicPercent);
    const verdict = ok ? "meets your setting" : `is less than the ${minBasicPercent}% in your settings`;
    checks.push({ kind: "BASIC_SHARE", ok, text: `Basic pay is ${percent}% of the total, which ${verdict}.` });
  }
  if (budget && budget.currency === d.currency) {
    const ok = total >= budget.min && total <= budget.max;
    const where = ok ? "inside" : "outside";
    checks.push({ kind: "BUDGET", ok, text: `The total is ${where} the budget range, ${payText(budget.min, budget.currency)} to ${payText(budget.max, budget.currency)}.` });
  }
  return checks;
}

/** The fields the server names when the letter cannot be printed, and where the form shows each. */
const PDF_FIELDS: Array<[named: string, field: string]> = [["the candidate's name", "letterName"], ["the designation", "designation"], ["the names of the pay lines", "pay.lines"], ["the letter", "letter"]];
export const WRITE_INR = "The PDF cannot print the rupee sign: write INR instead.";

/** 422 HR_OFFER_LETTER_TEXT: the sentence to show, and the field it belongs to (null: somewhere else). */
export function letterTextRefusal(message: string): { field: string | null; text: string } {
  const found = PDF_FIELDS.find(([named]) => message.endsWith(`: ${named}.`));
  return { field: found?.[1] ?? null, text: `${message} ${WRITE_INR}` };
}

export interface OfferStep {
  name: string;
  note: string;
  state: "done" | "current" | "upcoming";
}

const ENDED: Partial<Record<HrOfferStatus, string>> = { DECLINED: "Declined", EXPIRED: "Expired", WITHDRAWN: "Withdrawn" };

/** Prepared, Approved, Sent, Accepted, Onboarding, with the day each happened. */
export function offerSteps(offer: HrOfferView, day: (iso: string) => string): OfferStep[] {
  const at = (kind: string) => offer.history.find((h) => h.kind === kind && h.version === offer.version)?.at;
  const created = offer.history.find((h) => h.kind === "CREATED")?.at;
  const approved = at("APPROVED");
  const reached = { DRAFT: 0, PENDING: 1, APPROVED: 2, SENT: 3, ACCEPTED: 4, DECLINED: 3, EXPIRED: 3, WITHDRAWN: 0 }[offer.status];
  const names = ["Prepared", offer.approvalNeeded ? "Approved" : "Ready", "Sent", "Accepted", "Onboarding"];
  const waiting = offer.status === "SENT" ? "Waiting" : "";
  const answered = offer.answeredAt ? day(offer.answeredAt) : waiting;
  const notes = [created ? day(created) : "", approved ? day(approved) : "", offer.sentAt ? day(offer.sentAt) : "", answered, offer.joiner?.status === "JOINED" ? "Joined" : ""];
  const ended = ENDED[offer.status];
  if (ended) {
    names[3] = ended;
    if (offer.status === "EXPIRED") notes[3] = day(`${offer.expiresOn}T12:00:00Z`);
  }
  return names.map((name, i) => {
    let state: OfferStep["state"] = "upcoming";
    if (i < reached) state = "done";
    else if (i === reached) state = "current";
    return { name, note: notes[i], state };
  });
}
