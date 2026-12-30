/** One new dated entry of the set-up. It waits until a second person approves it. The shared schema checks it before it is sent. */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  HR_SALARY_POLICY_LABELS,
  HR_SALARY_SUGGESTED,
  hrSalaryEntryInputSchema,
  hrSalaryRegistrations,
  hrSalaryRoundingModes,
  hrSalaryRoundingUnits,
  hrSalaryStates,
  hrSalaryWageClassesOffered,
  HR_SALARY_IN_KIND_TEXT,
  type HrSalaryEntryInput,
  type HrSalaryEntryKind,
  type HrSalaryPayLine,
  type HrSalaryPolicy
} from "@timesheet/shared";
import { blankPerson, classText, monthOnly, POLICY_ORDER, REGISTRATION_LABELS, ROUNDING_MODE_LABELS, ROUNDING_UNIT_LABELS, stateName, WAGE_CLASS_LABELS, type PersonDraft } from "../../lib/hr-salary";
import { fieldErrors } from "../../lib/hr-organisation";
import { HR_SALARY_KEY, hrSalaryApi } from "../../services/hr-salary-api";
import { HrField, HrSheetForm, HR_SELECT_CLASS } from "../people/hr-org-ui";
import type { PickedPerson } from "../people/PersonPicker";
import { Input } from "../ui/input";
import { AccountsFields, accountsStart, type AccountsDraft } from "./files/AccountsFields";
import { SalaryPerson } from "./SalaryPerson";
import { Check } from "./salary-ui";

type Rounding = { unit: (typeof hrSalaryRoundingUnits)[number]; mode: (typeof hrSalaryRoundingModes)[number] };
const RUPEE: Rounding = { unit: "1", mode: "HALF_UP" };

/** What a policy form starts with: the suggestion where there is one, and otherwise an empty figure that must be typed. */
export function policyStart(policy: HrSalaryPolicy): Record<string, any> {
  const suggested = HR_SALARY_SUGGESTED[policy];
  if (suggested) return structuredClone(suggested);
  const starts: Record<HrSalaryPolicy, Record<string, unknown>> = {
    WORKED_OUT_BY: { by: "PROVIDER" },
    PAY_POLICY: { earningRounding: { unit: "0.01", mode: "HALF_UP" }, loanInterestRounding: RUPEE },
    NET_PAY: { rounding: RUPEE },
    PAY_DAY: { day: "", states: [] },
    LEAVE_ENCASHMENT: { basis: "", monthCountsAs: "", rounding: RUPEE },
    NOTICE_PAY: { basis: "BASIC_AND_DEARNESS", monthCountsAs: "" },
    LOAN_INTEREST: { mostYearlyPercent: "" },
    RUN_CHECKS: { changePercent: "", restPart: "" },
    TAX_DECLARATIONS: { lastChangeDay: "", provenFrom: "" }
  };
  return structuredClone(starts[policy]);
}

/** A state with a shorter pay day of its own; empty text takes it out. */
const withStateDay = (list: ReadonlyArray<{ state: string; day: unknown }>, state: string, text: string) => {
  const others = list.filter((s) => s.state !== state);
  return text.trim() === "" ? others : [...others, { state, day: /^\d+$/.test(text.trim()) ? Number(text) : text }];
};

const whole = (text: string) => (/^\d+$/.test(text.trim()) ? Number(text) : text);

export interface EntrySeed {
  kind: HrSalaryEntryKind;
  policy?: HrSalaryPolicy;
  /** The pay line to give a class. */
  label?: string;
  person?: PickedPerson;
  values?: PersonDraft;
  accounts?: AccountsDraft;
}

export function SetupEntryForm({ seed, month, payLines, saving, problem, onClose, onSave }: Readonly<{ seed: EntrySeed; month: string; payLines: readonly HrSalaryPayLine[]; saving: boolean; problem: string | null; onClose: () => void; onSave: (entry: HrSalaryEntryInput) => void }>) {
  const [fromMonth, setFromMonth] = useState(month);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [policy, setPolicy] = useState<HrSalaryPolicy>(seed.policy ?? "WORKED_OUT_BY");
  const [values, setValues] = useState<Record<string, any>>(() => policyStart(seed.policy ?? "WORKED_OUT_BY"));
  const [part, setPart] = useState({ label: seed.label ?? "", wageClass: "", taxable: true, professionalTax: true });
  const [site, setSite] = useState({ siteId: "", state: "", stateInsuranceCovered: true });
  const [reg, setReg] = useState({ registration: "PF", state: "", company: "", number: "" });
  const [person, setPerson] = useState<PickedPerson | null>(seed.person ?? null);
  const [facts, setFacts] = useState<PersonDraft>(seed.values ?? blankPerson());

  const [accounts, setAccounts] = useState<AccountsDraft>(seed.accounts ?? accountsStart());

  const body = (): unknown => {
    const kind = seed.kind;
    if (kind === "POLICY") return { kind, policy, fromMonth, values };
    if (kind === "PART") return { kind, label: part.label, fromMonth, values: { wageClass: part.wageClass, taxable: part.taxable, professionalTax: part.professionalTax } };
    if (kind === "SITE") return { kind, siteId: site.siteId, fromMonth, values: { state: site.state, stateInsuranceCovered: site.stateInsuranceCovered } };
    if (kind === "REGISTRATION") return { kind, registration: reg.registration, state: reg.state || null, fromMonth, values: { company: reg.company, number: reg.number } };
    if (kind === "ACCOUNTS") return { kind, fromMonth, values: accounts };
    return { kind, userId: person?.id ?? "", fromMonth, values: facts };
  };
  const submit = () => {
    const parsed = hrSalaryEntryInputSchema.safeParse(body());
    // Older entries have none, so the schema lets it be left out. A new one has to say it: a settlement stops without it.
    if (seed.kind === "POLICY" && policy === "LEAVE_ENCASHMENT" && !values.basis) return setErrors({ "values.basis": "Choose what a day of unused leave is worth." });
    if (parsed.success) {
      setErrors({});
      return onSave(parsed.data);
    }
    // A union reports each branch; the one of this kind says what is wrong.
    const issues = parsed.error.issues.flatMap((i) => ("errors" in i && Array.isArray(i.errors) ? (i.errors.flat() as typeof parsed.error.issues) : [i]));
    const found = fieldErrors(issues);
    setErrors(found);
  };
  const first = Object.entries(errors).find(([k]) => k !== "kind" && k !== "policy");
  const titles: Record<HrSalaryEntryKind, string> = { POLICY: "Company rule", PART: "Class of a pay line", SITE: "State of a work site", REGISTRATION: "Registration number", PERSON: "Facts of a person", ACCOUNTS: "Accounts of the journal" };
  return (
    <HrSheetForm title={titles[seed.kind]} description="A second person approves it. Until then whatever depends on it waits." action="Send for approval" saving={saving} problem={problem ?? (first ? `Check the form: ${first[1]}` : null)} onClose={onClose} onSubmit={submit}>
      <HrField label="In force from" required error={errors.fromMonth}>{(p) => <Input {...p} type="month" className="min-h-[44px]" value={fromMonth} onChange={(e) => setFromMonth(e.target.value)} />}</HrField>
      {seed.kind === "POLICY" && (
        <>
          <HrField label="Rule">
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} value={policy} onChange={(e) => { const next = e.target.value as HrSalaryPolicy; setPolicy(next); setValues(policyStart(next)); setErrors({}); }}>
                {POLICY_ORDER.map((k) => <option key={k} value={k}>{HR_SALARY_POLICY_LABELS[k]}</option>)}
              </select>
            )}
          </HrField>
          <PolicyFields policy={policy} values={values} onChange={setValues} errors={errors} payLines={payLines} />
        </>
      )}
      {seed.kind === "PART" && (
        <>
          <HrField label="Name of the pay line" required error={errors.label} help="As it is written in pay records.">
            {(p) => (
              <>
                <Input {...p} className="min-h-[44px]" maxLength={60} list="salary-parts" value={part.label} onChange={(e) => setPart({ ...part, label: e.target.value })} />
                <datalist id="salary-parts">{payLines.map((l) => <option key={l.name} value={l.name}>{classText(l)}</option>)}</datalist>
              </>
            )}
          </HrField>
          <HrField label="Class for wages" required error={errors["values.wageClass"] && "Choose a class."} help={HR_SALARY_IN_KIND_TEXT}>
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} value={part.wageClass} onChange={(e) => setPart({ ...part, wageClass: e.target.value })}>
                <option value="">Choose…</option>
                {hrSalaryWageClassesOffered.map((c) => <option key={c} value={c}>{WAGE_CLASS_LABELS[c]}</option>)}
              </select>
            )}
          </HrField>
          <Check label="Income tax is worked out on it" checked={part.taxable} onChange={(taxable) => setPart({ ...part, taxable })} />
          <Check label="Counts for professional tax" checked={part.professionalTax} onChange={(professionalTax) => setPart({ ...part, professionalTax })} />
        </>
      )}
      {seed.kind === "SITE" && <SiteFields month={fromMonth} site={site} onChange={setSite} errors={errors} />}
      {seed.kind === "REGISTRATION" && (
        <>
          <HrField label="Which number" required>
            {(p) => <select {...p} className={HR_SELECT_CLASS} value={reg.registration} onChange={(e) => setReg({ ...reg, registration: e.target.value })}>{hrSalaryRegistrations.map((r) => <option key={r} value={r}>{REGISTRATION_LABELS[r]}</option>)}</select>}
          </HrField>
          <StateSelect label="State" empty="The whole country" value={reg.state} onChange={(state) => setReg({ ...reg, state })} error={errors.state} />
          <HrField label="Company" required error={errors["values.company"]}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={120} value={reg.company} onChange={(e) => setReg({ ...reg, company: e.target.value })} />}</HrField>
          <HrField label="Number" required error={errors["values.number"]} help="Stored sealed.">{(p) => <Input {...p} className="min-h-[44px]" autoComplete="off" maxLength={40} value={reg.number} onChange={(e) => setReg({ ...reg, number: e.target.value })} />}</HrField>
        </>
      )}
      {seed.kind === "ACCOUNTS" && <AccountsFields value={accounts} onChange={setAccounts} errors={errors} />}
      {seed.kind === "PERSON" && (
        <>
          {seed.person ? <p className="text-sm font-medium">{seed.person.name}</p> : <SalaryPerson value={person} onChange={setPerson} error={errors.userId && "Choose a person."} />}
          <PersonFields d={facts} onChange={setFacts} errors={errors} />
        </>
      )}
    </HrSheetForm>
  );
}

function StateSelect({ label, value, onChange, empty, error }: Readonly<{ label: string; value: string; onChange: (v: string) => void; empty: string; error?: string }>) {
  return (
    <HrField label={label} error={error}>
      {(p) => (
        <select {...p} className={HR_SELECT_CLASS} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">{empty}</option>
          {hrSalaryStates.map((s) => <option key={s} value={s}>{stateName(s)}</option>)}
        </select>
      )}
    </HrField>
  );
}

type Site = { siteId: string; state: string; stateInsuranceCovered: boolean };
function SiteFields({ month, site, onChange, errors }: Readonly<{ month: string; site: Site; onChange: (s: Site) => void; errors: Record<string, string> }>) {
  const sites = useQuery({ queryKey: [...HR_SALARY_KEY, "sites", month], queryFn: () => hrSalaryApi.sites(month), enabled: month !== "", placeholderData: keepPreviousData, retry: false });
  return (
    <>
      {sites.isError ? (
        <p role="alert" className="rounded-md border border-destructive/30 p-3 text-sm">The work sites could not be loaded. Close this form and try again.</p>
      ) : (
        <HrField label="Work site" required error={errors.siteId && "Choose a site."} help={sites.data?.items.length === 0 ? "There is no work site yet. Add one in Workspace Settings > Attendance." : undefined}>
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={site.siteId} onChange={(e) => onChange({ ...site, siteId: e.target.value })}>
              <option value="">{sites.isLoading ? "Loading…" : "Choose…"}</option>
              {sites.data?.items.map((s) => <option key={s.id} value={s.id}>{s.state ? `${s.name} (now ${stateName(s.state)})` : `${s.name} (no state yet)`}</option>)}
            </select>
          )}
        </HrField>
      )}
      <StateSelect label="State" empty="Choose…" value={site.state} onChange={(state) => onChange({ ...site, state })} error={errors["values.state"]} />
      <Check label="State Insurance applies at this site" checked={site.stateInsuranceCovered} onChange={(stateInsuranceCovered) => onChange({ ...site, stateInsuranceCovered })} />
    </>
  );
}

function RoundingFields({ name, value, onChange }: Readonly<{ name: string; value: Rounding; onChange: (r: Rounding) => void }>) {
  return (
    <fieldset className="grid min-w-0 gap-2 sm:grid-cols-2">
      <legend className="mb-1 text-sm font-semibold">{name}</legend>
      <HrField label={`${name}: to`}>{(p) => <select {...p} className={HR_SELECT_CLASS} value={value.unit} onChange={(e) => onChange({ ...value, unit: e.target.value as Rounding["unit"] })}>{hrSalaryRoundingUnits.map((u) => <option key={u} value={u}>{ROUNDING_UNIT_LABELS[u]}</option>)}</select>}</HrField>
      <HrField label={`${name}: how`}>{(p) => <select {...p} className={HR_SELECT_CLASS} value={value.mode} onChange={(e) => onChange({ ...value, mode: e.target.value as Rounding["mode"] })}>{hrSalaryRoundingModes.map((m) => <option key={m} value={m}>{ROUNDING_MODE_LABELS[m]}</option>)}</select>}</HrField>
    </fieldset>
  );
}

const twoDigits = (n: number) => String(n).padStart(2, "0");
/** April first, as the tax year runs. */
const TAX_MONTHS = Array.from({ length: 12 }, (_, i) => twoDigits(((i + 3) % 12) + 1));
/** A day every year has, so never 29 February. */
const daysIn = (month: string) => (month === "02" ? 28 : new Date(Date.UTC(2001, Number(month || "1"), 0)).getUTCDate());

/** The company chooses both: nothing about these days is law, so nothing is suggested. */
function TaxDaysFields({ values, onChange, errors }: Readonly<{ values: Record<string, any>; onChange: (patch: Record<string, unknown>) => void; errors: Record<string, string> }>) {
  const [month = "", day = ""] = String(values.lastChangeDay).split("-");
  const setLast = (m: string, d: string) => {
    const kept = d && Number(d) > daysIn(m) ? "" : d;
    onChange({ lastChangeDay: m || kept ? `${m}-${kept}` : "" });
  };
  const months = (id: { id: string }, value: string, onMonth: (m: string) => void) => (
    <select {...id} className={HR_SELECT_CLASS} value={value} onChange={(e) => onMonth(e.target.value)}>
      <option value="">Choose…</option>
      {TAX_MONTHS.map((m) => <option key={m} value={m}>{monthOnly(m)}</option>)}
    </select>
  );
  return (
    <>
      <fieldset className="grid min-w-0 gap-2 sm:grid-cols-2">
        <legend className="mb-1 text-sm font-semibold">Last day for changes</legend>
        <HrField label="Month of the last day" required error={errors["values.lastChangeDay"] && "Choose a month and a day."}>{(p) => months(p, month, (m) => setLast(m, day))}</HrField>
        <HrField label="Day" required>
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={day} onChange={(e) => setLast(month, e.target.value)}>
              <option value="">Choose…</option>
              {Array.from({ length: daysIn(month) }, (_, i) => twoDigits(i + 1)).map((d) => <option key={d} value={d}>{Number(d)}</option>)}
            </select>
          )}
        </HrField>
      </fieldset>
      <p className="text-xs text-muted-foreground">After it nobody changes their regime or claims for the tax year. Your company chooses the day; no law sets it.</p>
      <HrField label="Only accepted claims count from the salary of" required error={errors["values.provenFrom"] && "Choose a month."} help="Before it, claims count as declared until somebody checks them.">
        {(p) => months(p, values.provenFrom, (provenFrom) => onChange({ provenFrom }))}
      </HrField>
    </>
  );
}

function PolicyFields({ policy, values, onChange, errors, payLines }: Readonly<{ policy: HrSalaryPolicy; values: Record<string, any>; onChange: (v: Record<string, any>) => void; errors: Record<string, string>; payLines: readonly HrSalaryPayLine[] }>) {
  const set = (patch: Record<string, unknown>) => onChange({ ...values, ...patch });
  const number = (key: string, label: string, help?: string) => (
    <HrField label={label} required error={errors[`values.${key}`]} help={help}>
      {(p) => <Input {...p} className="min-h-[44px]" inputMode="numeric" value={String(values[key] ?? "")} onChange={(e) => set({ [key]: whole(e.target.value) })} />}
    </HrField>
  );
  switch (policy) {
    case "WORKED_OUT_BY":
      return (
        <HrField label="Who works out the salary" help="One or the other for a month, never both.">
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={values.by} onChange={(e) => set({ by: e.target.value })}>
              <option value="PROVIDER">The payroll provider</option>
              <option value="OWN">TimeSphere (trial until checked)</option>
            </select>
          )}
        </HrField>
      );
    case "PAY_POLICY":
      return (
        <>
          <RoundingFields name="Each line of pay" value={values.earningRounding} onChange={(earningRounding) => set({ earningRounding })} />
          <RoundingFields name="Loan interest" value={values.loanInterestRounding} onChange={(loanInterestRounding) => set({ loanInterestRounding })} />
        </>
      );
    case "NET_PAY":
      return <RoundingFields name="Net pay" value={values.rounding} onChange={(rounding) => set({ rounding })} />;
    case "PAY_DAY":
      return (
        <>
          <HrField
            label="Paid in"
            help={values.paidIn === "SAME_MONTH" ? "The salary of March is paid in March, in the same tax year." : "The salary of March is paid in April, in the next tax year. An approved legal rule must say which year its tax belongs to before February and March can be worked out."}
          >
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} value={values.paidIn ?? "NEXT_MONTH"} onChange={(e) => set({ paidIn: e.target.value })}>
                <option value="NEXT_MONTH">The next month</option>
                <option value="SAME_MONTH">The same month</option>
              </select>
            )}
          </HrField>
          {number("day", values.paidIn === "SAME_MONTH" ? "Day of the same month" : "Day of the next month", "1 to 28.")}
          {hrSalaryStates.map((state) => (
            <HrField key={state} label={`Shorter day in ${stateName(state)}`} help="Empty: the day above.">
              {(p) => (
                <Input
                  {...p}
                  className="min-h-[44px]"
                  inputMode="numeric"
                  value={String(values.states.find((s: { state: string }) => s.state === state)?.day ?? "")}
                  onChange={(e) => set({ states: withStateDay(values.states, state, e.target.value) })}
                />
              )}
            </HrField>
          ))}
        </>
      );
    case "LEAVE_ENCASHMENT":
      return (
        <>
          <HrField label="A day of leave is worked out on" required error={errors["values.basis"]}>
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} value={values.basis ?? ""} onChange={(e) => set({ basis: e.target.value })}>
                <option value="">Choose…</option>
                <option value="BASIC_AND_DEARNESS">Basic and dearness pay</option>
                <option value="GROSS">Gross pay</option>
              </select>
            )}
          </HrField>
          {number("monthCountsAs", "A month counts as, days")}
          <RoundingFields name="The amount" value={values.rounding} onChange={(rounding) => set({ rounding })} />
        </>
      );
    case "NOTICE_PAY":
      return (
        <>
          <HrField label="Worked out on">{(p) => <select {...p} className={HR_SELECT_CLASS} value={values.basis} onChange={(e) => set({ basis: e.target.value })}><option value="BASIC_AND_DEARNESS">Basic and dearness pay</option><option value="GROSS">Gross pay</option></select>}</HrField>
          {number("monthCountsAs", "A month counts as, days")}
        </>
      );
    case "LOAN_INTEREST":
      return (
        <HrField label="Highest interest a year, percent" required error={errors["values.mostYearlyPercent"]} help="0: loans without interest only.">
          {(p) => <Input {...p} className="min-h-[44px]" inputMode="decimal" value={values.mostYearlyPercent} onChange={(e) => set({ mostYearlyPercent: e.target.value })} />}
        </HrField>
      );
    case "RUN_CHECKS":
      return (
        <>
          {number("changePercent", "List net pay that changes by more than, percent")}
          <HrField label="Pay line that takes the rounding difference" required error={errors["values.restPart"]} help="When a yearly figure does not divide by twelve.">
            {(p) => (
              <>
                <Input {...p} className="min-h-[44px]" maxLength={60} list="salary-rest" value={values.restPart} onChange={(e) => set({ restPart: e.target.value })} />
                <datalist id="salary-rest">{payLines.map((l) => <option key={l.name} value={l.name}>{classText(l)}</option>)}</datalist>
              </>
            )}
          </HrField>
        </>
      );
    case "TAX_DECLARATIONS":
      return <TaxDaysFields values={values} onChange={set} errors={errors} />;
  }
}

const emptyOpening = () => ({ upTo: "", taxable: "", professionalTax: "0", taxDeducted: "0", stateInsuranceInPeriod: false });

function PersonFields({ d, onChange, errors }: Readonly<{ d: PersonDraft; onChange: (d: PersonDraft) => void; errors: Record<string, string> }>) {
  const set = (patch: Partial<PersonDraft>) => onChange({ ...d, ...patch });
  const pf = (patch: Partial<PersonDraft["providentFund"]>) => set({ providentFund: { ...d.providentFund, ...patch } });
  const esi = (patch: Partial<PersonDraft["stateInsurance"]>) => set({ stateInsurance: { ...d.stateInsurance, ...patch } });
  const text = (label: string, value: string, onText: (v: string) => void, error?: string, help?: string) => (
    <HrField label={label} error={error} help={help}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={200} value={value} onChange={(e) => onText(e.target.value)} />}</HrField>
  );
  const date = (label: string, value: string | null, onDate: (v: string | null) => void, help?: string) => (
    <HrField label={label} help={help}>{(p) => <Input {...p} type="date" className="min-h-[44px]" value={value ?? ""} onChange={(e) => onDate(e.target.value || null)} />}</HrField>
  );
  const opening = d.opening;
  return (
    <>
      <StateSelect label="Own state" empty="The state of the work site" value={d.state ?? ""} onChange={(v) => set({ state: v || null })} />
      {text("Tax group", d.taxGroup, (taxGroup) => set({ taxGroup }), errors["values.taxGroup"], "ANY, or a group the state's professional tax names, for example WOMEN.")}
      <Check label="Lives in India in the sense of the tax law" checked={d.resident} onChange={(resident) => set({ resident })} />
      <fieldset className="grid min-w-0 gap-3">
        <legend className="mb-1 text-sm font-semibold">Provident fund</legend>
        {date("Member from", d.providentFund.memberFrom, (memberFrom) => pf({ memberFrom }), "Empty: not a member.")}
        {date("In the pension scheme from", d.providentFund.pensionFrom, (pensionFrom) => pf({ pensionFrom }))}
        {!d.providentFund.memberFrom && text("Why not a member", d.providentFund.notMemberReason, (notMemberReason) => pf({ notMemberReason }), errors["values.providentFund.notMemberReason"], "Needed when there is no first day of membership.")}
        {!d.providentFund.pensionFrom && text("Why not in the pension scheme", d.providentFund.notInPensionReason, (notInPensionReason) => pf({ notInPensionReason }))}
        <Check label="Own share on full wages" checked={d.providentFund.employeeOnFullWages} onChange={(employeeOnFullWages) => pf({ employeeOnFullWages })} />
        <Check label="Employer's share on full wages" checked={d.providentFund.employerOnFullWages} onChange={(employerOnFullWages) => pf({ employerOnFullWages })} />
        <Check label="Has a pension on higher wages (not supported: stops the person)" checked={d.providentFund.higherPension} onChange={(higherPension) => pf({ higherPension })} />
      </fieldset>
      <fieldset className="grid min-w-0 gap-3">
        <legend className="mb-1 text-sm font-semibold">State Insurance</legend>
        <HrField label="Covered">{(p) => <select {...p} className={HR_SELECT_CLASS} value={d.stateInsurance.covered} onChange={(e) => esi({ covered: e.target.value as "YES" })}><option value="BY_SITE">As the work site says</option><option value="YES">Yes</option><option value="NO">No</option></select>}</HrField>
        <Check label="Person with a disability" checked={d.stateInsurance.disabled} onChange={(disabled) => esi({ disabled })} />
        <Check label="Employer's share is waived" checked={d.stateInsurance.employerShareWaived} onChange={(employerShareWaived) => esi({ employerShareWaived })} />
      </fieldset>
      {text("Why exempt from professional tax", d.professionalTaxExemptReason, (professionalTaxExemptReason) => set({ professionalTaxExemptReason }), undefined, "Empty: not exempt.")}
      {text("Why exempt from the welfare fund", d.welfareFundExemptReason, (welfareFundExemptReason) => set({ welfareFundExemptReason }), undefined, "Empty: not exempt.")}
      <fieldset className="grid min-w-0 gap-3">
        <legend className="mb-1 text-sm font-semibold">Paid earlier in this tax year</legend>
        <p className="text-xs text-muted-foreground">The tax year begins with April. Where the legal rule follows the day of payment, it begins with the salary of March.</p>
        <Check label="The company paid this person earlier in the tax year, before TimeSphere worked it out" checked={opening !== null} onChange={(on) => set({ opening: on ? emptyOpening() : null })} />
        {opening && (
          <>
            <HrField label="Figures up to and including" required error={errors["values.opening.upTo"]}>{(p) => <Input {...p} type="month" className="min-h-[44px]" value={opening.upTo} onChange={(e) => set({ opening: { ...opening, upTo: e.target.value } })} />}</HrField>
            {(["taxable", "professionalTax", "taxDeducted"] as const).map((key) => (
              <HrField key={key} label={{ taxable: "Taxable pay, rupees", professionalTax: "Professional tax paid, rupees", taxDeducted: "Income tax taken, rupees" }[key]} required error={errors[`values.opening.${key}`]}>
                {(p) => <Input {...p} className="min-h-[44px]" inputMode="decimal" value={opening[key]} onChange={(e) => set({ opening: { ...opening, [key]: e.target.value.trim() } })} />}
              </HrField>
            ))}
            <Check label="Was insured in the current State Insurance period" checked={opening.stateInsuranceInPeriod} onChange={(stateInsuranceInPeriod) => set({ opening: { ...opening, stateInsuranceInPeriod } })} />
          </>
        )}
      </fieldset>
    </>
  );
}
