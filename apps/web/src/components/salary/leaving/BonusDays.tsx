/**
 * Somebody who was paid for days that attendance has no record of: how long they worked is not known, and nobody loses a bonus because of
 * it. A person enters the days worked, or takes the recorded ones on purpose, with the reason. Days from when attendance was switched off can be
 * counted for everybody at once.
 */
import { useState } from "react";
import { hrSalaryBonusDecideSchema, type HrSalaryBonusDecisions, type HrSalaryBonusView } from "@timesheet/shared";
import { monthName, people } from "../../../lib/hr-salary";
import { NoteBox, WorkCard } from "../../exit-work/exit-ui";
import { HrField, HrSheetForm } from "../../people/hr-org-ui";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Textarea } from "../../ui/textarea";
import { Facts, FoldList, ReasonSheet } from "../salary-ui";
import { useCloseGuard } from "../use-close-guard";
import { Refusal } from "./shared";

type Days = NonNullable<HrSalaryBonusView["days"]>[number];
const undecided = (view: HrSalaryBonusView): Days[] => (view.days ?? []).filter((p) => p.decided === null && p.counted === undefined);
function decidedText(p: Days): string {
  if (p.notUsed) return `${p.name}: days worked ${p.recorded}, from attendance. The decision (${p.decided}) is not used`;
  if (p.decided !== null) return `${p.name}: days worked ${p.decided}`;
  return p.counted === undefined ? `${p.name}: not decided` : `${p.name}: days worked ${p.counted}, by the decision for everybody`;
}
function recordText(p: Days): string {
  const dayOff = p.workedOnDayOff ? ` Worked on weekly offs or holidays: ${p.workedOnDayOff}.` : "";
  const missing = p.missingMonths?.length ? ` Paid, but not in the locked attendance: ${p.missingMonths.map(monthName).join(", ")}.` : "";
  return `Days in attendance: ${p.recorded}. Paid without a record: ${p.withoutRecord}.${dayOff}${missing}`;
}
/** What a decision about somebody's days rests on, as it is on the screen. */
export const factsOf = (p: Days) => ({ recorded: p.recorded, withoutRecord: p.withoutRecord, ...(p.workedOnDayOff ? { workedOnDayOff: p.workedOnDayOff } : {}) });
const SEEN_BY_ANOTHER = "You are one of them. You may decide it all the same, because it names nobody. Another person approves the year and sees this decision.";

/** What the decision for everybody covers now, for whoever prepares and whoever approves. */
export function BonusEverybodyNote({ view }: Readonly<{ view: HrSalaryBonusView }>) {
  const { covers = 0, you = false } = view.everybody ?? {};
  if (!view.decisions?.everybody || view.counts.DAYS_UNKNOWN + covers === 0) return null;
  return <NoteBox>{`The decision for everybody about days from when attendance was switched off covers ${people(covers)}.${you && covers > 0 ? " You are one of them, and another person approves the year." : ""}`}</NoteBox>;
}

/** On the page of the year: who waits for a decision about their days. */
export function BonusDaysCard({ view, onDecide, onEverybody }: Readonly<{ view: HrSalaryBonusView; onDecide: () => void; onEverybody: () => void }>) {
  const waiting = undecided(view);
  const many = view.counts.DAYS_UNKNOWN;
  const byAll = view.everybody?.waiting ?? 0;
  if (many === 0) return null;
  return (
    <WorkCard title="Days worked not known">
      <NoteBox tone="warn">
        <span className="font-semibold">{`${people(many)}: how many days they worked is not known.`}</span> They were paid, attendance records too few days for the bonus, and other days could make up for it. The year can't be approved until somebody has decided them.
      </NoteBox>
      {view.thirdNeeded && <NoteBox tone="warn">{view.thirdNeeded}</NoteBox>}
      <FoldList label="People whose days worked are not known" className="divide-y divide-border text-sm" rows={waiting.map((p) => <li key={p.userId} className="min-w-0 break-words py-2"><span className="font-medium">{p.name}</span><span className="block text-xs text-muted-foreground">{recordText(p)}</span></li>)} />
      {waiting.length < many && <p className="text-sm">{`You are one of them. Somebody else has to decide your days${byAll > 0 && view.everybody?.you ? ", unless the decision for everybody settles them" : ""}.`}</p>}
      {view.can.decide && view.decisions && byAll > 0 && <p className="text-sm">{`For ${people(byAll)} the days from when attendance was switched off are enough. One decision can count those days as worked for everybody at once.`}</p>}
      {view.can.decide && view.decisions && (
        <div className="flex flex-wrap gap-2">
          {byAll > 0 && <Button className="min-h-[44px]" onClick={onEverybody}>Count the days for everybody</Button>}
          {waiting.length > 0 && <Button variant={byAll > 0 ? "outline" : "default"} className="min-h-[44px]" onClick={onDecide}>Decide the days worked</Button>}
        </div>
      )}
    </WorkCard>
  );
}

/** One decision that names nobody. It rests on the attendance as it was when this opened. */
export function BonusEverybodySheet({ view, decisions, saving, problem, onClose, onSave }: Readonly<{ view: HrSalaryBonusView; decisions: HrSalaryBonusDecisions; saving: boolean; problem: string | null; onClose: () => void; onSave: (seen: number, decisions: HrSalaryBonusDecisions) => void }>) {
  const [{ seen, was, everybody }] = useState({ seen: view.seen, was: decisions, everybody: view.everybody });
  if (!everybody) return null;
  const about = [`It settles the days of ${people(everybody.waiting)}.`, ...(everybody.you ? [SEEN_BY_ANOTHER] : []), "Absent days from while attendance was on are not counted, and a decision about one person comes first."].join(" ");
  return (
    <ReasonSheet
      guarded
      title="Count the days for everybody"
      description="Paid days from when attendance was switched off count as days worked, for everybody. Saving clears the figures until the year is worked out again."
      about={about}
      label="Why these days count as worked"
      action="Count these days"
      saving={saving}
      problem={problem}
      onClose={onClose}
      onSubmit={(note) => onSave(seen, { ...was, everybody: { countUntracked: true, mark: everybody.mark, note } })}
    />
  );
}

/** Before the approval: whose days rest on a person's word and not on attendance. */
export function BonusDaysDecided({ view }: Readonly<{ view: HrSalaryBonusView }>) {
  const all = view.days ?? [];
  if (all.length === 0 && view.counts.DAYS_UNKNOWN === 0) return null;
  const decided = all.filter((p) => p.decided !== null);
  const counted = all.filter((p) => p.counted !== undefined);
  const waiting = undecided(view);
  return (
    <section className="grid min-w-0 gap-1">
      <h3 className="text-sm font-semibold">Days worked that attendance can't tell</h3>
      <Facts label="Days worked that attendance can't tell" rows={[{ name: "Decided by a person", value: people(decided.length) }, ...(view.everybody?.covers ? [{ name: "By the decision for everybody", value: people(view.everybody.covers) }] : []), { name: "Not decided", value: people(view.counts.DAYS_UNKNOWN) }]} />
      <FoldList
        label="People whose days worked attendance can't tell"
        className="divide-y divide-border text-sm"
        rows={[...waiting, ...decided, ...counted].map((p) => <li key={p.userId} className="min-w-0 break-words py-2"><span className="font-medium">{decidedText(p)}</span><span className="block text-xs text-muted-foreground">{recordText(p)}</span></li>)}
      />
    </section>
  );
}

/** So many are asked about at once; the rest comes when the year was worked out again. */
const AT_ONCE = 50;
type Answer = { worked: string; note: string };
const EMPTY: Answer = { worked: "", note: "" };

export function BonusDaysSheet({ view, decisions, saving, problem, onClose, onSave }: Readonly<{ view: HrSalaryBonusView; decisions: HrSalaryBonusDecisions; saving: boolean; problem: string | null; onClose: () => void; onSave: (seen: number, decisions: HrSalaryBonusDecisions) => void }>) {
  // As it was when this opened: what changed since is refused by the server instead of being overwritten unread.
  const [{ seen, was, all }] = useState({ seen: view.seen, was: decisions, all: undecided(view) });
  const asked = all.slice(0, AT_ONCE);
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [shared, setShared] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const guard = useCloseGuard([answers, shared], onClose);
  const answerOf = (userId: string) => answers[userId] ?? EMPTY;
  const set = (userId: string, patch: Partial<Answer>) => setAnswers((now) => ({ ...now, [userId]: { ...(now[userId] ?? EMPTY), ...patch } }));
  const submit = () => {
    const given = asked.filter((p) => answerOf(p.userId).worked.trim() !== "");
    const ids = new Set(given.map((p) => p.userId));
    const kept = was.people.filter((p) => !ids.has(p.userId));
    const added = given.map((p) => {
      const mine = answerOf(p.userId);
      const minimumWage = was.people.find((x) => x.userId === p.userId)?.minimumWage ?? null;
      return { userId: p.userId, leftOut: false, minimumWage, days: { worked: Number(mine.worked.trim()), ...factsOf(p) }, note: mine.note.trim() || shared.trim() };
    });
    const parsed = hrSalaryBonusDecideSchema.safeParse({ seen, decisions: { ...was, people: [...kept, ...added] } });
    if (parsed.success && added.length > 0) {
      setErrors({});
      return onSave(seen, parsed.data.decisions);
    }
    const found: Record<string, string> = added.length === 0 ? { all: "Enter the days worked of at least one person." } : {};
    for (const issue of parsed.error?.issues ?? []) {
      const [, , at, field] = issue.path;
      const who = typeof at === "number" ? added[at - kept.length]?.userId : undefined;
      const part = field === "note" ? "note" : "worked";
      found[who ? `${who}.${part}` : "all"] ??= issue.message;
    }
    setErrors(found);
    window.setTimeout(() => document.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(), 0);
  };
  const marked = Object.keys(errors).filter((k) => k !== "all").length;
  return (
    <>
      <HrSheetForm title="Decide the days worked" description="They were paid, and attendance records too few days for the bonus. Whoever you leave empty waits on. Saving clears the figures until the year is worked out again." action="Save the days" saving={saving} problem={null} onClose={guard.close} onSubmit={submit}>
        {(errors.all || marked > 0) && <p role="alert" className="text-sm text-destructive">{errors.all ?? `${marked} ${marked === 1 ? "answer needs" : "answers need"} a look. Each is marked below.`}</p>}
        <NoteBox>The program counts days at work and on paid leave. Whether work on weekly offs and holidays counts, and what else does, is a question for a payroll professional.</NoteBox>
        <HrField label="How the days were found, for everybody without words of their own">{(p) => <Textarea {...p} maxLength={500} rows={2} value={shared} onChange={(e) => setShared(e.target.value)} />}</HrField>
        {all.length > asked.length && <p className="text-sm">{`The first ${asked.length} of ${all.length} people are here. The others come once these are saved and the year is worked out again.`}</p>}
        {asked.map((p) => (
          <fieldset key={p.userId} className="grid min-w-0 gap-2 rounded-lg border border-border p-3">
            <legend className="break-words px-1 text-sm font-medium">{p.name}</legend>
            <p className="text-sm text-muted-foreground">{recordText(p)}</p>
            <HrField label="Days worked in the year" error={errors[`${p.userId}.worked`]}>{(a) => <Input {...a} className="min-h-[44px]" inputMode="decimal" autoComplete="off" value={answerOf(p.userId).worked} onChange={(e) => set(p.userId, { worked: e.target.value })} />}</HrField>
            <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" aria-label={`Use the days in attendance (${p.recorded}) for ${p.name}`} onClick={() => set(p.userId, { worked: String(p.recorded) })}>{`Use the days in attendance (${p.recorded})`}</Button>
            <HrField label="How their days were found" error={errors[`${p.userId}.note`]}>{(a) => <Textarea {...a} maxLength={500} rows={2} value={answerOf(p.userId).note} onChange={(e) => set(p.userId, { note: e.target.value })} />}</HrField>
          </fieldset>
        ))}
        <Refusal text={problem} />
      </HrSheetForm>
      {guard.dialog}
    </>
  );
}
