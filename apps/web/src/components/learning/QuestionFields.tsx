/** The fields of one question: in the bank and in an AI draft. */
import { X } from "lucide-react";
import { useId } from "react";
import { HR_LEARNING_QUESTION_LABELS, hrLearningQuestionKinds, type HrLearningQuestionInput, type HrLearningQuestionKind } from "@timesheet/shared";
import { HrField, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";

export const EMPTY_QUESTION: HrLearningQuestionInput = { topic: "", kind: "SINGLE", text: "", options: [{ text: "", correct: true }, { text: "", correct: false }], explanation: "" };
const TRUE_FALSE = [{ text: "True", correct: true }, { text: "False", correct: false }];

/** Changing the kind keeps what fits it. */
export function withKind(q: HrLearningQuestionInput, kind: HrLearningQuestionKind): HrLearningQuestionInput {
  if (kind === "TRUE_FALSE") return { ...q, kind, options: TRUE_FALSE.map((o) => ({ ...o })) };
  if (kind === "MULTIPLE") return { ...q, kind };
  const first = q.options.findIndex((o) => o.correct);
  return { ...q, kind, options: q.options.map((o, i) => ({ ...o, correct: i === first })) };
}

export function QuestionFields({ value, onChange, errors, prefix = "" }: Readonly<{ value: HrLearningQuestionInput; onChange: (q: HrLearningQuestionInput) => void; errors: Record<string, string>; prefix?: string }>) {
  const name = useId();
  const many = value.kind === "MULTIPLE";
  const set = (patch: Partial<HrLearningQuestionInput>) => onChange({ ...value, ...patch });
  const option = (at: number, patch: Partial<HrLearningQuestionInput["options"][number]>) => set({ options: value.options.map((o, i) => (i === at ? { ...o, ...patch } : o)) });
  const marked = (correct: boolean, i: number, at: number, on: boolean) => {
    if (!many) return i === at;
    return i === at ? on : correct;
  };
  const mark = (at: number, on: boolean) => set({ options: value.options.map((o, i) => ({ ...o, correct: marked(o.correct, i, at, on) })) });
  const optionErrors = [errors[`${prefix}options`], ...value.options.map((_, i) => errors[`${prefix}options.${i}.text`])].filter(Boolean)[0];
  return (
    <>
      <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
        <HrField label="Topic" required error={errors[`${prefix}topic`]}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={80} value={value.topic} onChange={(e) => set({ topic: e.target.value })} />}</HrField>
        <HrField label="Kind" required>
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={value.kind} onChange={(e) => onChange(withKind(value, e.target.value as HrLearningQuestionKind))}>
              {hrLearningQuestionKinds.map((k) => <option key={k} value={k}>{HR_LEARNING_QUESTION_LABELS[k]}</option>)}
            </select>
          )}
        </HrField>
      </div>
      <HrField label="Question" required error={errors[`${prefix}text`]}>{(p) => <Textarea {...p} rows={3} maxLength={1000} value={value.text} onChange={(e) => set({ text: e.target.value })} />}</HrField>
      <fieldset className="grid min-w-0 gap-2">
        <legend className="text-sm font-medium">{many ? "Answers. Tick every right one." : "Answers. Mark the right one."}</legend>
        {value.options.map((o, i) => (
          <div key={i} className="flex min-w-0 items-center gap-1">
            <label className="grid h-[44px] w-[44px] shrink-0 cursor-pointer place-items-center">
              <input type={many ? "checkbox" : "radio"} name={name} className="focus-ring h-4 w-4 accent-primary" checked={o.correct} onChange={(e) => mark(i, e.target.checked)} />
              <span className="sr-only">{`Answer ${i + 1} is right`}</span>
            </label>
            <Input aria-label={`Answer ${i + 1}`} className="min-h-[44px] min-w-0 flex-1" maxLength={500} value={o.text} onChange={(e) => option(i, { text: e.target.value })} />
            {value.kind !== "TRUE_FALSE" && (
              <Button type="button" variant="ghost" className="h-[44px] w-[44px] shrink-0 p-0" aria-label={`Remove answer ${i + 1}`} disabled={value.options.length <= 2} onClick={() => set({ options: value.options.filter((_, at) => at !== i) })}>
                <X className="h-4 w-4" aria-hidden="true" />
              </Button>
            )}
          </div>
        ))}
        {value.kind !== "TRUE_FALSE" && value.options.length < 10 && <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" onClick={() => set({ options: [...value.options, { text: "", correct: false }] })}>Add an answer</Button>}
        {optionErrors && <p role="alert" className="text-sm text-destructive">{optionErrors}</p>}
      </fieldset>
      <HrField label="Explanation" error={errors[`${prefix}explanation`]} help="Optional. Shown with the right answers, after a passed attempt.">{(p) => <Textarea {...p} rows={2} maxLength={1000} value={value.explanation} onChange={(e) => set({ explanation: e.target.value })} />}</HrField>
    </>
  );
}
