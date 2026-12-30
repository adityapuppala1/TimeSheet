/**
 * What an authority gave back, line by line. It offers what still lies too high; a line left empty was not given back. Two sums that look
 * alike go to different places, so they stand apart, and a second step says who gets what before anything is recorded.
 */
import { useState } from "react";
import { hrSalaryCorrectionReturnedSchema, type HrSalaryCorrectionView } from "@timesheet/shared";
import { fieldErrors } from "../../lib/hr-organisation";
import { inr, monthName, paiseText, returnedPlan } from "../../lib/hr-salary";
import { HrField, HrSheetForm } from "../people/hr-org-ui";
import { Input } from "../ui/input";
import { Facts } from "./salary-ui";

export interface ReturnedBody {
  version: number;
  lines: Array<{ code: string; amount: string }>;
  note: string;
}

function AmountBack({ line, value, error, onChange }: Readonly<{ line: HrSalaryCorrectionView["stillTooHigh"][number]; value: string; error: string | undefined; onChange: (code: string, value: string) => void }>) {
  return (
    <HrField label={line.label} help={`Up to ${inr(line.amount)}. Empty: not given back.`} error={error}>
      {(p) => <Input {...p} inputMode="decimal" autoComplete="off" className="min-h-[44px]" value={value} onChange={(e) => onChange(line.code, e.target.value)} />}
    </HrField>
  );
}

export function ReturnedSheet({ row, saving, problem, onClose, onSubmit }: Readonly<{ row: HrSalaryCorrectionView; saving: boolean; problem: string | null; onClose: () => void; onSubmit: (body: ReturnedBody) => void }>) {
  const [amounts, setAmounts] = useState<Record<string, string>>(() => Object.fromEntries(row.stillTooHigh.map((l) => [l.code, l.amount])));
  const [note, setNote] = useState("");
  const [tried, setTried] = useState<string | null>(null);
  const [noNote, setNoNote] = useState(false);
  const [asking, setAsking] = useState<ReturnedBody | null>(null);
  const name = row.person?.name ?? "Former user";
  const plan = returnedPlan(row.stillTooHigh, amounts);
  const own = row.stillTooHigh.filter((l) => l.share === "OWN");
  const company = row.stillTooHigh.filter((l) => l.share !== "OWN");

  const check = () => {
    setNoNote(note.trim() === "");
    if (Object.keys(plan.problems).length > 0) return setTried("Check the amounts.");
    const parsed = hrSalaryCorrectionReturnedSchema.safeParse({ version: row.version, lines: plan.lines, note });
    if (parsed.success) {
      setTried(null);
      return setAsking(parsed.data);
    }
    // The missing note is said beside its field.
    const found = fieldErrors(parsed.error.issues);
    setTried(found.lines ?? (found.note ? null : "Check the fields."));
  };
  const summary = [
    { name: `To ${name}, with the next approved run`, value: inr(paiseText(plan.person)), strong: true },
    { name: "To the company", value: inr(paiseText(plan.company)) }
  ];

  if (asking) {
    const chosen = new Map(asking.lines.map((l) => [l.code, l.amount]));
    return (
      <HrSheetForm key="confirm" title="Record this?" description={`${name}, ${monthName(row.forMonth)}. It can't be taken back afterwards.`} action="Yes, record it" saving={saving} problem={problem} onClose={() => setAsking(null)} onSubmit={() => onSubmit(asking)}>
        <p className="text-sm font-medium">Who gets what</p>
        <Facts label="Who gets what" rows={summary} />
        <p className="text-sm font-medium">What was given back</p>
        <Facts label="What was given back" rows={row.stillTooHigh.filter((l) => chosen.has(l.code)).map((l) => ({ name: l.label, value: inr(chosen.get(l.code)!) }))} />
        <p className="break-words text-sm text-muted-foreground">{`How you know: ${asking.note}`}</p>
      </HrSheetForm>
    );
  }
  const enter = (code: string, value: string) => setAmounts({ ...amounts, [code]: value });
  const fields = (lines: typeof own) => lines.map((l) => <AmountBack key={l.code} line={l} value={amounts[l.code] ?? ""} error={plan.problems[l.code]} onChange={enter} />);
  return (
    <HrSheetForm key="amounts" title="Record what was given back" description={`${name}, ${monthName(row.forMonth)}. Enter what the authority has returned.`} action="Check and record" saving={saving} problem={tried ?? problem} onClose={onClose} onSubmit={check}>
      {own.length > 0 && (
        <fieldset className="grid min-w-0 gap-3 rounded-lg border border-border p-3">
          <legend className="px-1 text-sm font-semibold">{`Own share of ${name}`}</legend>
          <p className="text-xs text-muted-foreground">{`Taken from their pay, so it is paid back to ${name} with the next approved run.`}</p>
          {fields(own)}
        </fieldset>
      )}
      {company.length > 0 && (
        <fieldset className="grid min-w-0 gap-3 rounded-lg border border-border p-3">
          <legend className="px-1 text-sm font-semibold">Employer's share</legend>
          <p className="text-xs text-muted-foreground">{`The company's money. Nothing of it is paid to ${name}.`}</p>
          {fields(company)}
        </fieldset>
      )}
      <div role="status" className="grid min-w-0 gap-1">
        <p className="text-sm font-medium">Who gets what</p>
        <Facts label="Who gets what" rows={summary} />
      </div>
      <HrField label="How you know, for example the reference of the refund" required error={noNote && note.trim() === "" ? "Say how you know." : undefined}>
        {(p) => <Input {...p} className="min-h-[44px]" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
      </HrField>
    </HrSheetForm>
  );
}
