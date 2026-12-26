/** Screening questions on a job. A person reads the answers: nothing is filtered or rejected on one. */
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useRef } from "react";
import { hrQuestionTypes, type HrQuestionType, type HrScreeningQuestion } from "@timesheet/shared";
import { moveItem, newItemId } from "../../lib/hr-hiring";
import { HrField, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";

const TYPE_LABELS: Record<HrQuestionType, string> = { TEXT: "Text", YES_NO: "Yes or no", NUMBER: "Number", CHOICE: "Pick one" };

export function HrQuestionEditor({ value, onChange, errors }: Readonly<{ value: HrScreeningQuestion[]; onChange: (next: HrScreeningQuestion[]) => void; errors: Record<string, string> }>) {
  const addRef = useRef<HTMLButtonElement>(null);
  const patch = (index: number, change: Partial<HrScreeningQuestion>) => onChange(value.map((q, i) => (i === index ? { ...q, ...change } : q)));
  return (
    <fieldset className="grid min-w-0 gap-3">
      <legend className="mb-2 text-sm font-semibold">Questions for applicants</legend>
      <p className="text-xs text-muted-foreground">Optional, up to 10. A person reads the answers; nobody is filtered out on one.</p>
      {value.map((q, i) => (
        <div key={q.id} className="grid min-w-0 gap-3 rounded-lg border border-border p-3 sm:grid-cols-2">
          <div className="min-w-0 sm:col-span-2">
            <HrField label={`Question ${i + 1}`} required error={errors[`questions.${i}.label`]}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={200} value={q.label} onChange={(e) => patch(i, { label: e.target.value })} />}</HrField>
          </div>
          <HrField label="Answer type">
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} value={q.type} onChange={(e) => patch(i, { type: e.target.value as HrQuestionType })}>
                {hrQuestionTypes.map((t) => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}
              </select>
            )}
          </HrField>
          <div className="flex min-h-[44px] items-center gap-3 self-end">
            <Checkbox id={`hr-q-required-${q.id}`} checked={q.required} onCheckedChange={(v) => patch(i, { required: v === true })} />
            <Label htmlFor={`hr-q-required-${q.id}`}>Must be answered</Label>
          </div>
          {q.type === "CHOICE" && (
            <div className="min-w-0 sm:col-span-2">
              <HrField label="Choices, one per line" required error={errors[`questions.${i}.options`]}>
                {(p) => <Textarea {...p} rows={3} value={q.options.join("\n")} onChange={(e) => patch(i, { options: e.target.value.split("\n") })} />}
              </HrField>
            </div>
          )}
          <div className="flex min-w-0 flex-wrap justify-end gap-1 sm:col-span-2">
            <Button type="button" variant="ghost" className="min-h-[44px] min-w-[44px]" aria-label={`Move question ${i + 1} up`} disabled={i === 0} onClick={() => onChange(moveItem(value, i, -1))}><ArrowUp className="h-4 w-4" aria-hidden="true" /></Button>
            <Button type="button" variant="ghost" className="min-h-[44px] min-w-[44px]" aria-label={`Move question ${i + 1} down`} disabled={i === value.length - 1} onClick={() => onChange(moveItem(value, i, 1))}><ArrowDown className="h-4 w-4" aria-hidden="true" /></Button>
            <Button
              type="button"
              variant="ghost"
              className="min-h-[44px] min-w-[44px]"
              aria-label={`Remove question ${i + 1}`}
              onClick={() => {
                onChange(value.filter((_, at) => at !== i));
                setTimeout(() => addRef.current?.focus(), 0);
              }}
            >
              <Trash2 className="h-4 w-4" aria-hidden="true" />
            </Button>
          </div>
        </div>
      ))}
      {errors.questions && <p role="alert" className="text-sm text-destructive">{errors.questions}</p>}
      <Button ref={addRef} type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={value.length >= 10} onClick={() => onChange([...value, { id: newItemId(), label: "", type: "TEXT", required: false, options: [] }])}>
        <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
        Add a question
      </Button>
    </fieldset>
  );
}
