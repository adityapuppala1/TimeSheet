/** In the set-up: the two pay lines that no pay record names, so the list of lines does not offer them. */
import { HR_SALARY_BONUS_PART, HR_SALARY_NOTICE_PART, type HrSalaryEntryView } from "@timesheet/shared";
import { monthName, WAGE_CLASS_LABELS } from "../../../lib/hr-salary";
import { Button } from "../../ui/button";

const LINES = [
  { name: HR_SALARY_NOTICE_PART, when: "Needed when a final settlement pays notice." },
  { name: HR_SALARY_BONUS_PART, when: `Needed to pay the statutory bonus. Its class has to be "${WAGE_CLASS_LABELS.BONUS_BY_LAW}".` }
] as const;

export function LeavingPayLines({ entries, month, onAdd }: Readonly<{ entries: readonly HrSalaryEntryView[]; month: string; onAdd: (label: string) => void }>) {
  const state = (name: string) => {
    const mine = entries.filter((e) => e.kind === "PART" && e.name === name);
    const approved = mine.filter((e) => e.state === "APPROVED" && e.fromMonth <= month).sort((a, b) => b.fromMonth.localeCompare(a.fromMonth))[0];
    const waits = mine.some((e) => e.state === "WAITING");
    if (approved?.values) return { text: `Class: ${WAGE_CLASS_LABELS[(approved.values as { wageClass: keyof typeof WAGE_CLASS_LABELS }).wageClass]}`, add: false };
    return waits ? { text: "A class waits for a second person", add: false } : { text: `No class for ${monthName(month)}`, add: true };
  };
  return (
    <div className="grid min-w-0 gap-1">
      <p className="text-sm font-semibold">For final settlements and the statutory bonus</p>
      <ul aria-label="Pay lines for settlements and bonus" className="grid min-w-0 divide-y divide-border">
        {LINES.map((l) => {
          const now = state(l.name);
          return (
            <li key={l.name} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2 text-sm">
              <span className="min-w-0 break-words">
                <span className="font-medium">{l.name}</span>
                <span className="block text-xs text-muted-foreground">{`${now.text}. ${l.when}`}</span>
              </span>
              {now.add && <Button variant="outline" className="min-h-[44px]" aria-label={`Give it a class: ${l.name}`} onClick={() => onAdd(l.name)}>Give it a class</Button>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
