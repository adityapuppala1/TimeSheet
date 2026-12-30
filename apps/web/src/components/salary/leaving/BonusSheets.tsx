/** What people decide about a bonus year, all at once, and the same for one person from their line. */
import { useState } from "react";
import { hrSalaryBonusDecideSchema, hrSalaryStates, type HrSalaryBonusDecisions, type HrSalaryBonusView } from "@timesheet/shared";
import { fieldErrors } from "../../../lib/hr-organisation";
import { stateName } from "../../../lib/hr-salary";
import { HrField, HrSheetForm, HR_SELECT_CLASS } from "../../people/hr-org-ui";
import type { PickedPerson } from "../../people/PersonPicker";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Textarea } from "../../ui/textarea";
import { SalaryPerson } from "../SalaryPerson";
import { useCloseGuard } from "../use-close-guard";
import { factsOf } from "./BonusDays";
import { Refusal } from "./shared";
import { nameOf, type Names } from "./words";

type Treated = HrSalaryBonusDecisions["people"][number];
const kindOf = (t: Treated) => {
  if (t.leftOut) return "OUT";
  return t.days ? "DAYS" : "WAGE";
};
const takeOffAnswer = (takeOff: boolean | undefined) => {
  if (takeOff === undefined) return "";
  return takeOff ? "YES" : "NO";
};

export function BonusDecisionsSheet({ view, names, onName, saving, problem, onClose, onSave }: Readonly<{ view: HrSalaryBonusView; names: Names; onName: (userId: string, name: string) => void; saving: boolean; problem: string | null; onClose: () => void; onSave: (seen: number, decisions: HrSalaryBonusDecisions) => void }>) {
  const [seen] = useState(view.seen);
  const was = view.decisions;
  const [percent, setPercent] = useState(was?.percent ?? "");
  const [percentNote, setPercentNote] = useState(was?.percentNote ?? "");
  const [wages, setWages] = useState<Record<string, string>>(() => Object.fromEntries((was?.minimumWages ?? []).map((w) => [w.state, w.amount])));
  const [wagesNote, setWagesNote] = useState(was?.minimumWagesNote ?? "");
  const [takeOff, setTakeOff] = useState(() => takeOffAnswer(was?.paidDuringYear.takeOff));
  const [takeNote, setTakeNote] = useState(was?.paidDuringYear.note ?? "");
  const [payMonth, setPayMonth] = useState(was?.payMonth ?? "");
  const [treated, setTreated] = useState<Treated[]>(was?.people ?? []);
  // As it is typed. The recorded days beside it are what the decision is about.
  const [worked, setWorked] = useState<Record<string, string>>(() => Object.fromEntries((was?.people ?? []).flatMap((p) => (p.days ? [[p.userId, String(p.days.worked)]] : []))));
  const recorded = new Map([...(was?.people ?? []).flatMap((p): Array<[string, Omit<NonNullable<Treated["days"]>, "worked">]> => (p.days ? [[p.userId, p.days]] : [])), ...(view.days ?? []).map((p): [string, ReturnType<typeof factsOf>] => [p.userId, factsOf(p)])]);
  const [everybody, setEverybody] = useState(was?.everybody ?? null);
  const [picked, setPicked] = useState<PickedPerson | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const guard = useCloseGuard([percent, percentNote, wages, wagesNote, takeOff, takeNote, payMonth, treated, worked, everybody], onClose);
  const states = [...new Set<string>([...hrSalaryStates, ...Object.keys(wages)])];
  const submit = () => {
    const decisions = {
      percent: percent.trim() === "" ? null : percent.trim(),
      percentNote,
      minimumWages: states.flatMap((state) => (wages[state]?.trim() ? [{ state, amount: wages[state].trim() }] : [])),
      minimumWagesNote: wagesNote,
      paidDuringYear: { takeOff: takeOff === "YES", note: takeNote },
      people: treated.map((t) => (t.days ? { ...t, minimumWage: t.minimumWage?.trim() || null, days: { ...t.days, worked: worked[t.userId]?.trim() ? Number(worked[t.userId]) : Number.NaN } } : t)),
      ...(everybody ? { everybody } : {}),
      payMonth
    };
    const parsed = hrSalaryBonusDecideSchema.safeParse({ seen, decisions });
    if (parsed.success && takeOff !== "") {
      setErrors({});
      return onSave(seen, parsed.data.decisions);
    }
    const found = parsed.success ? {} : fieldErrors(parsed.error.issues.map((i) => ({ path: i.path.slice(1), message: i.message })));
    setErrors({ ...found, ...(takeOff === "" ? { "paidDuringYear.takeOff": "Choose an answer." } : {}) });
    window.setTimeout(() => document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);
  };
  const add = () => {
    if (!picked || treated.some((t) => t.userId === picked.id)) return;
    onName(picked.id, picked.name);
    setTreated([...treated, { userId: picked.id, leftOut: true, minimumWage: null, note: "" }]);
    setPicked(null);
  };
  const change = (userId: string, patch: Partial<Treated>) => setTreated(treated.map((t) => (t.userId === userId ? { ...t, ...patch } : t)));
  const note = (label: string, value: string, onValue: (v: string) => void, path: string, required = true) => (
    <HrField label={label} required={required} error={errors[path]}>{(p) => <Textarea {...p} maxLength={500} rows={2} value={value} onChange={(e) => onValue(e.target.value)} />}</HrField>
  );
  const treat = (userId: string, kind: string) => {
    if (kind === "OUT") return change(userId, { leftOut: true, minimumWage: null, days: null });
    if (kind === "WAGE") return change(userId, { leftOut: false, minimumWage: "", days: null });
    return change(userId, { leftOut: false, minimumWage: null, days: { recorded: 0, ...recorded.get(userId), worked: 0 } });
  };
  const count = Object.keys(errors).length;
  const listError = errors.minimumWages ?? errors.people;
  const listTail = listError ? ` ${listError}` : "";
  return (
    <>
      <HrSheetForm title="Decisions about this bonus" description="People decide these. Saving them clears the figures until the year is worked out again." action="Save decisions" saving={saving} problem={null} onClose={guard.close} onSubmit={submit}>
        {count > 0 && <p role="alert" className="text-sm text-destructive">{`${count} ${count === 1 ? "answer needs" : "answers need"} a look. Each is marked below.${listTail}`}</p>}
        <HrField label="Percent" error={errors.percent} help="Empty: the least the approved rule asks for. A percent outside the rule's limits is refused.">
          {(p) => <Input {...p} className="min-h-[44px]" inputMode="decimal" value={percent} onChange={(e) => setPercent(e.target.value)} />}
        </HrField>
        {note("Which decision the percent rests on", percentNote, setPercentNote, "percentNote")}
        <fieldset className="grid min-w-0 gap-3">
          <legend className="mb-1 text-sm font-semibold">Minimum wages for a month</legend>
          <p className="text-xs text-muted-foreground">One figure for the whole year. Needed only where wages lie above the amount the bonus is worked out on.</p>
          {states.map((state, i) => (
            <HrField key={state} label={`${stateName(state)}, rupees`} error={errors[`minimumWages.${i}.amount`]}>
              {(p) => <Input {...p} className="min-h-[44px]" inputMode="decimal" value={wages[state] ?? ""} onChange={(e) => setWages({ ...wages, [state]: e.target.value })} />}
            </HrField>
          ))}
          {note("Where the minimum wages come from", wagesNote, setWagesNote, "minimumWagesNote", Object.values(wages).some((v) => v.trim() !== ""))}
        </fieldset>
        <HrField label="Take off a bonus that was paid during the year" required error={errors["paidDuringYear.takeOff"]}>
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={takeOff} onChange={(e) => setTakeOff(e.target.value)}>
              <option value="">Choose…</option>
              <option value="YES">Yes, take it off</option>
              <option value="NO">No</option>
            </select>
          )}
        </HrField>
        {note("Why it is taken off or not", takeNote, setTakeNote, "paidDuringYear.note")}
        <HrField label="Salary run that pays it" required error={errors.payMonth}>{(p) => <Input {...p} type="month" className="min-h-[44px]" value={payMonth} onChange={(e) => setPayMonth(e.target.value)} />}</HrField>
        {was?.everybody && (
          <HrField label="Days from when attendance was switched off" help="Paid days, for everybody. A decision about one person comes first.">
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} value={everybody ? "COUNT" : "NOT"} onChange={(e) => setEverybody(e.target.value === "COUNT" ? (was.everybody ?? null) : null)}>
                <option value="COUNT">Count as worked</option>
                <option value="NOT">Decide them person by person</option>
              </select>
            )}
          </HrField>
        )}
        {everybody && note("Why these days count as worked", everybody.note, (v) => setEverybody({ ...everybody, note: v }), "everybody.note")}
        <fieldset className="grid min-w-0 gap-3">
          <legend className="mb-1 text-sm font-semibold">People treated differently</legend>
          {treated.length === 0 && <p className="text-sm text-muted-foreground">Nobody.</p>}
          {treated.map((t, i) => (
            <div key={t.userId} className="grid min-w-0 gap-2 rounded-lg border border-border p-3">
              <p className="break-words text-sm font-medium">{nameOf(names, t.userId)}</p>
              <HrField label="What is different" error={errors[`people.${i}.leftOut`]}>
                {(p) => (
                  <select {...p} className={HR_SELECT_CLASS} value={kindOf(t)} onChange={(e) => treat(t.userId, e.target.value)}>
                    <option value="OUT">Gets no bonus</option>
                    <option value="WAGE">Has another minimum wage</option>
                    {recorded.has(t.userId) && <option value="DAYS">Days worked, by a person</option>}
                  </select>
                )}
              </HrField>
              {t.days && <HrField label="Days worked in the year" required help={`Days in attendance: ${t.days.recorded}.`} error={errors[`people.${i}.days.worked`]}>{(p) => <Input {...p} className="min-h-[44px]" inputMode="decimal" value={worked[t.userId] ?? ""} onChange={(e) => setWorked({ ...worked, [t.userId]: e.target.value })} />}</HrField>}
              {!t.leftOut && <HrField label={t.days ? "Another minimum wage for a month, rupees, if they have one" : "Their minimum wage for a month, rupees"} required={!t.days} error={errors[`people.${i}.minimumWage`]}>{(p) => <Input {...p} className="min-h-[44px]" inputMode="decimal" value={t.minimumWage ?? ""} onChange={(e) => change(t.userId, { minimumWage: e.target.value })} />}</HrField>}
              {note("Why", t.note, (v) => change(t.userId, { note: v }), `people.${i}.note`)}
              <Button type="button" variant="ghost" className="min-h-[44px] justify-self-start" aria-label={`Remove from this list: ${nameOf(names, t.userId)}`} onClick={() => setTreated(treated.filter((x) => x.userId !== t.userId))}>Remove from this list</Button>
            </div>
          ))}
          <SalaryPerson label="Add somebody" required={false} value={picked} onChange={setPicked} />
          <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={!picked} onClick={add}>Add to the list</Button>
        </fieldset>
        <Refusal text={problem} />
      </HrSheetForm>
      {guard.dialog}
    </>
  );
}
