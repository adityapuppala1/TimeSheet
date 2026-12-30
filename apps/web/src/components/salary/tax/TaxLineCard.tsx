/** One claim or one earlier employer, as its owner and whoever checks it read it: what was declared, what was decided, and beside it the proofs. */
import type { ReactNode, Ref } from "react";
import { HR_SALARY_CLAIM_STATE_LABELS, HR_SALARY_TAX_CONFIRMED_TEXT, type HrSalaryClaimView, type HrSalaryPreviousView } from "@timesheet/shared";
import { dayName, inr } from "../../../lib/hr-salary";
import { CLAIM_TONE } from "../../../lib/hr-salary-tax";
import { cn } from "../../../lib/utils";
import { NoteBox, Tag } from "../../exit-work/exit-ui";
import { Facts } from "../salary-ui";

export const isClaim = (line: HrSalaryClaimView | HrSalaryPreviousView): line is HrSalaryClaimView => "code" in line;
export const lineName = (line: HrSalaryClaimView | HrSalaryPreviousView): string => (isClaim(line) ? line.label : line.employer);

function factsOf(line: HrSalaryClaimView | HrSalaryPreviousView) {
  if (!isClaim(line)) {
    return [
      { name: "Worked there", value: `${dayName(line.from)} to ${dayName(line.to)}` },
      { name: "Taxable salary there", value: inr(line.taxable) },
      { name: "Professional tax taken", value: inr(line.professionalTax) },
      { name: "Income tax taken", value: inr(line.taxDeducted) }
    ];
  }
  return [{ name: "Declared for the year", value: inr(line.declared) }, ...acceptedFacts(line)];
}

/** An accepted amount of nothing is a refusal, also while a new proof waits. */
function acceptedFacts({ state, accepted }: HrSalaryClaimView) {
  if (accepted === null) return [];
  const waits = state === "WAITING";
  if (Number(accepted) === 0) return [{ name: waits ? "Before, until decided again" : "Decision", value: "Not accepted", strong: true }];
  return [{ name: waits ? "Accepted before, counts until decided again" : "Accepted", value: inr(accepted), strong: true }];
}

/** `label`: what the card is called where two cards have the same name. `stacked`: half as wide, so the proofs go below. */
export function TaxLineCard({ line, hint, proofs, actions, cardRef, label, stacked = false }: Readonly<{ line: HrSalaryClaimView | HrSalaryPreviousView; hint?: string | null; proofs: ReactNode; actions?: ReactNode; cardRef?: Ref<HTMLLIElement>; label?: string; stacked?: boolean }>) {
  const name = lineName(line);
  const reasonTitle = line.state === "REFUSED" ? "Why it was refused" : "Why";
  return (
    <li ref={cardRef} tabIndex={-1} aria-label={label ?? name} className="focus-ring grid min-w-0 gap-3 rounded-lg border border-border p-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h3 className="min-w-0 break-words text-sm font-semibold">{name}</h3>
        <Tag tone={CLAIM_TONE[line.state]}>{HR_SALARY_CLAIM_STATE_LABELS[line.state]}</Tag>
      </div>
      <div className={cn("grid min-w-0 items-start gap-3", !stacked && "lg:grid-cols-2")}>
        <div className="grid min-w-0 gap-2">
          <Facts label={`Figures of ${name}`} rows={factsOf(line)} />
          {isClaim(line) && line.landlord && <p className="break-words text-sm"><span className="font-medium">Landlord:</span> {[line.landlord.name, line.landlord.pan, line.landlord.address].filter(Boolean).join(", ")}</p>}
          {isClaim(line) && line.note && <p className="break-words text-sm"><span className="font-medium">Note:</span> {line.note}</p>}
          {line.reason && <p className="break-words text-sm"><span className="font-medium">{`${reasonTitle}:`}</span> {line.reason}</p>}
          {line.waits && <NoteBox>{line.waits}</NoteBox>}
          {!isClaim(line) && line.changeRefused && <NoteBox tone="warn"><span className="font-semibold">HR didn't accept the last change:</span> {line.changeRefused}</NoteBox>}
          {line.confirmedBy && <p className="break-words text-xs text-muted-foreground">{`Amount confirmed by ${line.confirmedBy}.`}</p>}
          {isClaim(line) && line.confirmedOnly && <NoteBox>{HR_SALARY_TAX_CONFIRMED_TEXT}</NoteBox>}
          {hint && <p className="break-words text-xs text-muted-foreground">{hint}</p>}
        </div>
        <div className="grid min-w-0 content-start gap-2">{proofs}</div>
      </div>
      {actions && <div className="flex flex-wrap gap-2">{actions}</div>}
    </li>
  );
}
