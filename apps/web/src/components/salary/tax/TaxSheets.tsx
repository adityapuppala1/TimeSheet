/** The forms of one claim and of one earlier employer. Each saves the whole declaration with that one line added or changed. */
import { useState } from "react";
import {
  HR_SALARY_HOUSE_RENT_CLAIM,
  HR_SALARY_TAX_CONFIRMED_TEXT,
  hrSalaryDeclarationSchema,
  type HrSalaryClaimOffer,
  type HrSalaryClaimView,
  type HrSalaryMyTax,
  type HrSalaryPreviousView
} from "@timesheet/shared";
import { amountSent, amountTyped, becomesNewLine, CHANGE_COUNTS_TEXT, claimSent, employerSent, offersFor, offerText, taxYearEnd, type ClaimInput, type EmployerInput } from "../../../lib/hr-salary-tax";
import { inr } from "../../../lib/hr-salary";
import { HrField, HrSheetForm, HR_SELECT_CLASS } from "../../people/hr-org-ui";
import { Input } from "../../ui/input";
import { Textarea } from "../../ui/textarea";

interface SheetProps {
  page: HrSalaryMyTax;
  saving: boolean;
  problem: string | null;
  onClose: () => void;
  /** `replaces`: the decided line that this change would turn into a new one. */
  onSave: (claims: ClaimInput[], previous: EmployerInput[], replaces: boolean) => void;
}

/** The schema of the server says what is wrong, by field of the one line being written, and how that line reads once it is sent. */
function readLine(body: unknown, list: "claims" | "previous", at: number) {
  const parsed = hrSalaryDeclarationSchema.safeParse(body);
  if (parsed.success) return { line: parsed.data[list][at], errors: null };
  return { line: null, errors: Object.fromEntries(parsed.error.issues.map((i) => [i.path[0] === list && i.path[1] === at ? i.path.slice(2).join(".") : "form", i.message])) };
}

const blankLandlord = { name: "", pan: "", address: "" };

/** What a change of a checked claim does, in the server's cases. */
function checkedText(claim: HrSalaryClaimView): string {
  const start = "This line has been checked. If you change anything but the note, it becomes a new line";
  if (claim.confirmedOnly || claim.accepted === null || !/[1-9]/.test(claim.accepted)) return `${start} and needs its proof again.`;
  return `${start}. It stays accepted, with no new proof, if you only lower the amount to ${inr(claim.accepted)} or less. Otherwise it needs its proof again.`;
}

export function ClaimSheet({ page, claim, saving, problem, onClose, onSave }: Readonly<SheetProps & { claim: HrSalaryClaimView | null }>) {
  const offered = offersFor(page.offers, page.regime);
  // A claim that is stored stays selectable, also when the rules no longer offer it.
  const choices: Array<Pick<HrSalaryClaimOffer, "code" | "label">> = claim && !offered.some((o) => o.code === claim.code) ? [claim, ...offered] : offered;
  const [code, setCode] = useState(claim?.code ?? "");
  const [amount, setAmount] = useState(claim ? amountTyped(claim.declared) : "");
  const [note, setNote] = useState(claim?.note ?? "");
  const [landlord, setLandlord] = useState(claim?.landlord ? { ...claim.landlord, pan: claim.landlord.pan ?? "" } : blankLandlord);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const offer = page.offers.find((o) => o.code === code);
  const rent = code === HR_SALARY_HOUSE_RENT_CLAIM;
  const submit = () => {
    const line: ClaimInput = { id: claim?.id ?? null, code, amount: amountSent(amount), note: note.trim(), landlord: rent ? { name: landlord.name, pan: landlord.pan.trim() || null, address: landlord.address } : null };
    const claims = page.claims.map(claimSent);
    const next = claim ? claims.map((c) => (c.id === claim.id ? line : c)) : [...claims, line];
    const previous = page.previous.map(employerSent);
    const read = readLine({ year: page.year, seen: page.seen, claims: next, previous }, "claims", claim ? claims.findIndex((c) => c.id === claim.id) : claims.length);
    setErrors(read.errors ?? {});
    if (read.line) onSave(next, previous, claim !== null && becomesNewLine(claim, read.line));
  };
  const help = [offerText(offer, page.regime), offer?.confirmedOnly ? HR_SALARY_TAX_CONFIRMED_TEXT : null].filter(Boolean).join(" ");
  return (
    <HrSheetForm title={claim ? "Change the claim" : "Add a claim"} description={CHANGE_COUNTS_TEXT} action="Save claim" saving={saving} problem={problem ?? errors.form ?? null} onClose={onClose} onSubmit={submit}>
      <HrField label="What you claim" required error={errors.code} help={help || undefined}>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={code} onChange={(e) => setCode(e.target.value)}>
            <option value="">Choose…</option>
            {choices.map((o) => <option key={o.code} value={o.code}>{o.label}</option>)}
          </select>
        )}
      </HrField>
      <HrField label="Amount for the whole tax year, rupees" required error={errors.amount}>
        {(p) => <Input {...p} className="min-h-[44px]" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} />}
      </HrField>
      {rent && (
        <fieldset className="grid min-w-0 gap-3">
          <legend className="mb-1 text-sm font-semibold">Landlord</legend>
          <HrField label="Name of the landlord" required error={errors["landlord.name"]}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={120} autoComplete="off" value={landlord.name} onChange={(e) => setLandlord({ ...landlord, name: e.target.value })} />}</HrField>
          <HrField label="PAN of the landlord" error={errors["landlord.pan"]} help="Leave it empty if you don't have it.">{(p) => <Input {...p} className="min-h-[44px] uppercase" maxLength={10} autoComplete="off" value={landlord.pan} onChange={(e) => setLandlord({ ...landlord, pan: e.target.value })} />}</HrField>
          <HrField label="Address of the home" required error={errors["landlord.address"]}>{(p) => <Textarea {...p} rows={2} maxLength={300} value={landlord.address} onChange={(e) => setLandlord({ ...landlord, address: e.target.value })} />}</HrField>
        </fieldset>
      )}
      <HrField label="Note for whoever checks" error={errors.note}>{(p) => <Textarea {...p} rows={2} maxLength={300} value={note} onChange={(e) => setNote(e.target.value)} />}</HrField>
      {claim && claim.decidedAt !== null && <p className="text-sm">{checkedText(claim)}</p>}
    </HrSheetForm>
  );
}

const MONEY = [
  ["taxable", "Taxable salary there this tax year, before the standard deduction, rupees"],
  ["professionalTax", "Professional tax taken there, rupees"],
  ["taxDeducted", "Income tax taken there, rupees"]
] as const;

export function EmployerSheet({ page, employer, saving, problem, onClose, onSave }: Readonly<SheetProps & { employer: HrSalaryPreviousView | null }>) {
  const [draft, setDraft] = useState({
    employer: employer?.employer ?? "",
    from: employer?.from ?? "",
    to: employer?.to ?? "",
    taxable: employer ? amountTyped(employer.taxable) : "",
    professionalTax: employer ? amountTyped(employer.professionalTax) : "0",
    taxDeducted: employer ? amountTyped(employer.taxDeducted) : "0"
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (patch: Partial<typeof draft>) => setDraft({ ...draft, ...patch });
  const submit = () => {
    const line: EmployerInput = { id: employer?.id ?? null, employer: draft.employer, from: draft.from, to: draft.to, taxable: amountSent(draft.taxable), professionalTax: amountSent(draft.professionalTax), taxDeducted: amountSent(draft.taxDeducted) };
    const claims = page.claims.map(claimSent);
    const previous = page.previous.map(employerSent);
    const next = employer ? previous.map((p) => (p.id === employer.id ? line : p)) : [...previous, line];
    const read = readLine({ year: page.year, seen: page.seen, claims, previous: next }, "previous", employer ? previous.findIndex((p) => p.id === employer.id) : previous.length);
    setErrors(read.errors ?? {});
    if (read.line) onSave(claims, next, employer !== null && becomesNewLine(employer, read.line));
  };
  // Where the tax follows the day of payment, the year begins with the salary of March. The server knows which applies and refuses the rest.
  const date = (key: "from" | "to", label: string) => (
    <HrField label={label} required error={errors[key]} help="Inside this tax year. It begins on 1 March where the tax follows the day of payment.">
      {(p) => <Input {...p} type="date" className="min-h-[44px]" min={`${page.year.slice(0, 4)}-03-01`} max={taxYearEnd(page.year)} value={draft[key]} onChange={(e) => set({ [key]: e.target.value })} />}
    </HrField>
  );
  return (
    <HrSheetForm title={employer ? "Change the earlier employer" : "Add an earlier employer"} description="Take the figures from that employer's salary statement, and upload it as proof after saving." action="Save employer" saving={saving} problem={problem ?? errors.form ?? null} onClose={onClose} onSubmit={submit}>
      <HrField label="Employer" required error={errors.employer}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={120} autoComplete="off" value={draft.employer} onChange={(e) => set({ employer: e.target.value })} />}</HrField>
      {date("from", "First day there")}
      {date("to", "Last day there")}
      {employer && employer.decidedAt !== null && <p className="text-sm">HR has checked these figures. If you change them, they count until HR has decided about your change, and the new line needs its proof.</p>}
      {MONEY.map(([key, label]) => (
        <HrField key={key} label={label} required error={errors[key]}>{(p) => <Input {...p} className="min-h-[44px]" inputMode="decimal" autoComplete="off" value={draft[key]} onChange={(e) => set({ [key]: e.target.value })} />}</HrField>
      ))}
    </HrSheetForm>
  );
}

