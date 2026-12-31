/** Small shared pieces of the salary screens. */
import { useState, type ReactNode } from "react";
import { HR_SALARY_RUN_STATE_LABELS, type HrSalaryAttendanceGap, type HrSalaryDayPart, type HrSalaryRunState } from "@timesheet/shared";
import { dayName, RUN_TONE } from "../../lib/hr-salary";
import { usePhoneFrame } from "../../lib/phone-look";
import { cn } from "../../lib/utils";
import { NoteBox, Tag } from "../exit-work/exit-ui";
import { HrField, HrSheetForm } from "../people/hr-org-ui";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { useCloseGuard } from "./use-close-guard";

/** "Not checked by a payroll professional", on every screen until the approval is recorded. `text` null: it is recorded. */
export function TrialNote({ text }: Readonly<{ text: string | null }>) {
  if (!text) return null;
  return (
    <NoteBox tone="warn" role="status">
      <span className="font-semibold">{text}</span> Treat every figure as a trial run. TimeSphere moves no money and files nothing.
    </NoteBox>
  );
}

/** Beside an approved month whose approval of a professional has ended since. It is no trial, so nothing here warns. */
export const ApprovalEnded = ({ text }: Readonly<{ text: string | null }>) => (text ? <NoteBox>{text}</NoteBox> : null);

const FOLD = 10;
/** A long list shows its first ones, then "Show all". `rows` are its <li>. */
export function FoldList({ label, rows, className }: Readonly<{ label: string; rows: ReactNode[]; className?: string }>) {
  const [open, setOpen] = useState(false);
  const long = rows.length > FOLD;
  return (
    <div className="grid min-w-0 gap-1">
      <ul aria-label={label} className={cn("grid min-w-0", className)}>{long && !open ? rows.slice(0, FOLD) : rows}</ul>
      {long && <Button type="button" variant="ghost" className="min-h-[44px] justify-self-start" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? "Show fewer" : `Show all ${rows.length}`}</Button>}
    </div>
  );
}

const DAY_PART: Record<HrSalaryDayPart, string> = { NONE: "not paid", HALF: "half paid", FULL: "paid in full" };
/** A settlement used other attendance than the locked month: the server's sentences, then day by day where the two can be compared. */
export function AttendanceGap({ gap, of }: Readonly<{ gap: HrSalaryAttendanceGap; of: string }>) {
  return (
    <div className="grid min-w-0 gap-1">
      <NoteBox tone="warn">{gap.text}</NoteBox>
      {gap.days.length > 0 && (
        <FoldList
          label={`Days that differ for ${of}`}
          className="divide-y divide-border px-3 text-sm"
          rows={gap.days.map((d) => <li key={d.day} className="break-words py-1">{`${dayName(d.day)}: ${DAY_PART[d.settled]} by the settlement, ${DAY_PART[d.locked]} in the locked month`}</li>)}
        />
      )}
    </div>
  );
}

export const RunStateTag = ({ state }: Readonly<{ state: HrSalaryRunState }>) => <Tag tone={RUN_TONE[state]}>{HR_SALARY_RUN_STATE_LABELS[state]}</Tag>;

export const Problem = ({ text }: Readonly<{ text: string | null }>) => (text ? <NoteBox tone="warn" role="alert">{text}</NoteBox> : null);

/** Asks for one written reason or note. `optional`: an empty one may be saved (it takes the note back). `guarded`: asks before closing when the text was changed. */
export function ReasonSheet({ title, description, about, label, action, initial = "", optional = false, guarded = false, saving, problem, onClose, onSubmit }: Readonly<{ title: string; description?: string; about?: string; label: string; action: string; initial?: string; optional?: boolean; guarded?: boolean; saving: boolean; problem: string | null; onClose: () => void; onSubmit: (text: string) => void }>) {
  const [text, setText] = useState(initial);
  const [missing, setMissing] = useState(false);
  const guard = useCloseGuard(text, onClose);
  // The phone design's sheet is easily pushed away, so there every typed reason is asked about.
  const asks = usePhoneFrame() || guarded;
  const submit = () => {
    if (!optional && text.trim() === "") return setMissing(true);
    onSubmit(text.trim());
  };
  return (
    <>
      <HrSheetForm title={title} description={description} action={action} saving={saving} problem={problem} onClose={asks ? guard.close : onClose} onSubmit={submit}>
        {about && <p className="break-words text-sm">{about}</p>}
        <HrField label={label} required={!optional} error={missing && text.trim() === "" ? "Write a few words." : undefined}>
          {(p) => <Textarea {...p} maxLength={500} rows={4} value={text} onChange={(e) => setText(e.target.value)} />}
        </HrField>
      </HrSheetForm>
      {guard.dialog}
    </>
  );
}

/** An amount never breaks inside its digits; the label beside it gives way. */
const isAmount = (value: ReactNode) => typeof value === "string" && /^-?₹/.test(value);
/** A label and a value per row. `note`: a small line under the label. */
export function Facts({ rows, label }: Readonly<{ label: string; rows: ReadonlyArray<{ name: string; note?: string; value: ReactNode; strong?: boolean }> }>) {
  return (
    <dl aria-label={label} className="grid min-w-0 divide-y divide-border text-sm">
      {rows.map((r, i) => (
        <div key={`${r.name}-${i}`} className={cn("flex justify-between gap-3 py-2", r.strong && "font-semibold")}>
          <dt className="min-w-0 break-words">
            {r.name}
            {r.note && <span className="block text-xs font-normal text-muted-foreground">{r.note}</span>}
          </dt>
          <dd className={cn("text-right tabular-nums", isAmount(r.value) ? "shrink-0 whitespace-nowrap" : "min-w-0 break-words")}>{r.value}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Check({ label, checked, onChange, disabled }: Readonly<{ label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }>) {
  return (
    <label className="flex min-h-[44px] min-w-0 items-center gap-3 text-sm">
      <input type="checkbox" className="h-5 w-5 shrink-0 accent-primary" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span className="min-w-0 break-words">{label}</span>
    </label>
  );
}
