/** Pure helpers for My HR profile (plan 2 Task 7). Validation reuses the shared schemas so the web and the API refuse the same input with the same fixed text. */
import { hrSensitiveChangeSchema, type HrAddress, type HrProfileUpdate, type HrProfileView, type HrSensitiveChange } from "@timesheet/shared";

export const HR_PROFILE_TABS: ReadonlyArray<{ id: "personal" | "contact" | "bank-ids" | "documents" | "policies"; label: string }> = [
  { id: "personal", label: "Personal" },
  { id: "contact", label: "Contact" },
  { id: "bank-ids", label: "Bank & IDs" },
  { id: "documents", label: "Documents" },
  { id: "policies", label: "Policies" }
];

export const HR_REASON_MIN = 3;
export const HR_REASON_MAX = 500;
export const HR_REVEAL_TTL_MS = 60_000;
export const HR_REQUEST_SENT = "Sent for approval. You'll get a notice when it is decided.";
export const HR_MODULE_OFF_BANNER = "People (HR) is switched off, so your HR profile is read-only.";

/** The same person, whatever the case of either id (the server compares canonical ids, 1b B1). False when signed out. */
export function isSelf(userId: string, selfId: string | undefined): boolean {
  return selfId !== undefined && selfId !== "" && userId.toLowerCase() === selfId.toLowerCase();
}

const blank = (s: string | null | undefined) => (s ?? "").trim();

/** Compare addresses ignoring blank-vs-null and surrounding spaces. */
function addressKey(a: HrAddress | null | undefined): string {
  if (!a) return "null";
  return JSON.stringify([blank(a.line1), blank(a.line2), blank(a.city), blank(a.state), blank(a.postalCode), blank(a.country)]);
}

function contactsKey(list: HrProfileUpdate["emergencyContacts"] | null | undefined): string {
  return JSON.stringify((list ?? []).map((c) => [blank(c.name), blank(c.relationship), blank(c.phone)]));
}

/** Only the keys whose value differs from what the view holds ([] and null contacts are equal). */
export function profileUpdateDiff(view: HrProfileView, form: HrProfileUpdate): HrProfileUpdate {
  const out: Record<string, unknown> = {};
  const changed = (key: keyof HrProfileUpdate, same: boolean, next: unknown) => {
    if (key in form && !same) out[key] = next;
  };
  const text = (a: string | null | undefined, b: string | null | undefined) => blank(a) === blank(b);
  const plain = (a: unknown, b: unknown) => (a ?? null) === (b ?? null);
  changed("personalEmail", text(form.personalEmail, view.personalEmail), form.personalEmail ?? null);
  changed("currentAddress", addressKey(form.currentAddress) === addressKey(view.currentAddress), form.currentAddress ?? null);
  changed("permanentAddress", addressKey(form.permanentAddress) === addressKey(view.permanentAddress), form.permanentAddress ?? null);
  changed("emergencyContacts", contactsKey(form.emergencyContacts) === contactsKey(view.emergencyContacts), form.emergencyContacts ?? []);
  changed("bloodGroup", plain(form.bloodGroup, view.bloodGroup), form.bloodGroup ?? null);
  changed("maritalStatus", plain(form.maritalStatus, view.maritalStatus), form.maritalStatus ?? null);
  changed("nationality", text(form.nationality, view.nationality), form.nationality ?? null);
  changed("noticePeriodDays", plain(form.noticePeriodDays, view.noticePeriodDays), form.noticePeriodDays ?? null);
  return out as HrProfileUpdate;
}

/** The first fixed message from the shared schema, or null when the change is valid. Never echoes the input. */
export function sensitiveInputProblem(change: HrSensitiveChange): string | null {
  const parsed = hrSensitiveChangeSchema.safeParse(change);
  return parsed.success ? null : (parsed.error.issues[0]?.message ?? "Check the value and try again.");
}

export function bankConfirmProblem(account: string, confirm: string): string | null {
  const strip = (s: string) => s.replace(/[\s-]/g, "");
  return strip(account) === strip(confirm) ? null : "The account numbers don't match.";
}

export function reasonProblem(reason: string): string | null {
  const n = reason.trim().length;
  if (n < HR_REASON_MIN) return `Give a reason of at least ${HR_REASON_MIN} characters.`;
  if (n > HR_REASON_MAX) return `The reason must be at most ${HR_REASON_MAX} characters.`;
  return null;
}

export const EMPTY_ADDRESS: HrAddress = { line1: "", line2: null, city: "", state: null, postalCode: null, country: "" };

/** A form address with no line 1 and no city is "no address". */
export function addressOrNull(a: HrAddress): HrAddress | null {
  return blank(a.line1) === "" && blank(a.city) === "" ? null : a;
}

export interface ProfileCompleteness {
  done: number;
  total: number;
  /** Plain labels of what is still empty, in the order a person would fill them. */
  missing: string[];
}

/** How much of the HR record is filled, from the view the page already has. Sensitive values count when a masked value exists. Pure. */
export function profileCompleteness(view: HrProfileView): ProfileCompleteness {
  const checks: Array<[string, boolean]> = [
    ["Personal email", view.personalEmail !== null],
    ["Current address", view.currentAddress !== null],
    ["Permanent address", view.permanentAddress !== null],
    ["Emergency contact", view.emergencyContacts.length > 0],
    ["Blood group", view.bloodGroup !== null],
    ["Marital status", view.maritalStatus !== null],
    ["Nationality", view.nationality !== null],
    ["Legal name", view.sensitive.legalName.masked !== null],
    ["Date of birth", view.sensitive.dateOfBirth.masked !== null],
    ["PAN", view.sensitive.pan.masked !== null],
    ["Aadhaar", view.sensitive.aadhaarLast4.masked !== null],
    ["UAN", view.sensitive.uan.masked !== null],
    ["Bank account", view.sensitive.bank.masked !== null]
  ];
  return { done: checks.filter(([, ok]) => ok).length, total: checks.length, missing: checks.filter(([, ok]) => !ok).map(([label]) => label) };
}

/** How many sensitive-field requests are waiting, per tab that holds the field. Pure. */
export function pendingByTab(view: HrProfileView): Partial<Record<(typeof HR_PROFILE_TABS)[number]["id"], number>> {
  const s = view.sensitive;
  const personal = Number(s.legalName.pending) + Number(s.dateOfBirth.pending);
  const bank = Number(s.pan.pending) + Number(s.aadhaarLast4.pending) + Number(s.uan.pending) + Number(s.bank.pending);
  return { ...(personal > 0 && { personal }), ...(bank > 0 && { "bank-ids": bank }) };
}

/** "3 years 2 months", "5 months", "New this month"; null without a join date or for a future one. Pure. */
export function tenureLabel(joinDate: string | null, now: Date): string | null {
  if (!joinDate) return null;
  const j = new Date(`${joinDate.slice(0, 10)}T00:00:00Z`);
  if (Number.isNaN(j.getTime()) || j > now) return null;
  const months = (now.getUTCFullYear() - j.getUTCFullYear()) * 12 + now.getUTCMonth() - j.getUTCMonth() - (now.getUTCDate() < j.getUTCDate() ? 1 : 0);
  if (months < 1) return "New this month";
  const y = Math.floor(months / 12);
  const m = months % 12;
  const part = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  return [y > 0 && part(y, "year"), m > 0 && part(m, "month")].filter(Boolean).join(" ");
}
