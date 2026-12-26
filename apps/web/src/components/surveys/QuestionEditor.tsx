/** The questions while HR writes them: kind, words, choices, order. The caller holds the list. */
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { useId } from "react";
import { HR_SURVEY_MAX_OPTIONS, HR_SURVEY_MAX_QUESTIONS, HR_SURVEY_QUESTION_KIND_LABELS, hrSurveyQuestionKinds, type HrSurveyQuestion, type HrSurveyQuestionKind } from "@timesheet/shared";
import { HrField, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

let made = 0;
/** Only has to differ inside one survey. */
const newId = () => {
  made += 1;
  return `n${Date.now().toString(36)}-${made}`;
};
const newOption = () => ({ id: newId(), text: "" });
export const newQuestion = (kind: HrSurveyQuestionKind = "RATING"): HrSurveyQuestion => ({ id: newId(), kind, text: "", required: true, options: kind === "CHOICE" ? [newOption(), newOption()] : [] });

function moved<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  return item === undefined ? next : [...next.slice(0, to), item, ...next.slice(to)];
}

interface Props {
  questions: HrSurveyQuestion[];
  onChange: (questions: HrSurveyQuestion[]) => void;
  errors: Record<string, string>;
}
export function QuestionEditor({ questions, onChange, errors }: Readonly<Props>) {
  const change = (i: number, patch: Partial<HrSurveyQuestion>) => onChange(questions.map((q, n) => (n === i ? { ...q, ...patch } : q)));
  return (
    <section aria-label="Questions" className="grid min-w-0 gap-3">
      <h3 className="text-sm font-semibold">Questions</h3>
      <ol className="grid min-w-0 gap-3">
        {questions.map((q, i) => (
          <li key={q.id} className="min-w-0">
            <Question
              q={q}
              at={i}
              last={i === questions.length - 1}
              alone={questions.length === 1}
              errors={errors}
              onChange={(patch) => change(i, patch)}
              onMove={(to) => onChange(moved(questions, i, to))}
              onRemove={() => onChange(questions.filter((_, n) => n !== i))}
            />
          </li>
        ))}
      </ol>
      {errors.questions && <p role="alert" className="text-sm text-destructive">{errors.questions}</p>}
      <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={questions.length >= HR_SURVEY_MAX_QUESTIONS} onClick={() => onChange([...questions, newQuestion()])}>
        <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
        Add a question
      </Button>
      <p className="text-xs text-muted-foreground">{`${questions.length} of ${HR_SURVEY_MAX_QUESTIONS}. Short surveys get more answers.`}</p>
    </section>
  );
}

interface QuestionProps {
  q: HrSurveyQuestion;
  at: number;
  last: boolean;
  alone: boolean;
  errors: Record<string, string>;
  onChange: (patch: Partial<HrSurveyQuestion>) => void;
  onMove: (to: number) => void;
  onRemove: () => void;
}
function Question({ q, at, last, alone, errors, onChange, onMove, onRemove }: Readonly<QuestionProps>) {
  const required = useId();
  const name = `question ${at + 1}`;
  const pick = (kind: HrSurveyQuestionKind) => onChange({ kind, options: newQuestion(kind).options });
  return (
    <fieldset className="grid min-w-0 gap-3 rounded-lg border border-border p-3">
      <legend className="px-1 text-xs font-medium text-muted-foreground">{`Question ${at + 1}`}</legend>
      <HrField label="Question" required error={errors[`questions.${at}.text`]}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={300} value={q.text} onChange={(e) => onChange({ text: e.target.value })} />}</HrField>
      <HrField label="Answer">
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={q.kind} onChange={(e) => pick(e.target.value as HrSurveyQuestionKind)}>
            {hrSurveyQuestionKinds.map((k) => <option key={k} value={k}>{HR_SURVEY_QUESTION_KIND_LABELS[k]}</option>)}
          </select>
        )}
      </HrField>
      {q.kind === "CHOICE" && <Options q={q} at={at} errors={errors} onChange={(options) => onChange({ options })} />}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <div className="flex min-h-[44px] items-center gap-3">
          <Checkbox id={required} checked={q.required} onCheckedChange={(v) => onChange({ required: v === true })} />
          <Label htmlFor={required} className="py-3 font-normal">Must be answered</Label>
        </div>
        <div className="flex gap-1">
          <Button type="button" variant="ghost" size="icon" className="h-[44px] w-[44px]" aria-label={`Move ${name} up`} disabled={at === 0} onClick={() => onMove(at - 1)}><ArrowUp className="h-4 w-4" aria-hidden="true" /></Button>
          <Button type="button" variant="ghost" size="icon" className="h-[44px] w-[44px]" aria-label={`Move ${name} down`} disabled={last} onClick={() => onMove(at + 1)}><ArrowDown className="h-4 w-4" aria-hidden="true" /></Button>
          <Button type="button" variant="ghost" size="icon" className="h-[44px] w-[44px]" aria-label={`Remove ${name}`} disabled={alone} onClick={onRemove}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
        </div>
      </div>
    </fieldset>
  );
}

function Options({ q, at, errors, onChange }: Readonly<{ q: HrSurveyQuestion; at: number; errors: Record<string, string>; onChange: (options: HrSurveyQuestion["options"]) => void }>) {
  const error = errors[`questions.${at}.options`];
  return (
    <div className="grid min-w-0 gap-2">
      <ul className="grid min-w-0 gap-2">
        {q.options.map((o, i) => {
          const wrong = errors[`questions.${at}.options.${i}.text`];
          return (
            <li key={o.id} className="grid min-w-0 gap-1">
              <div className="flex min-w-0 items-center gap-2">
                <Input className="min-h-[44px] min-w-0 flex-1" maxLength={120} aria-label={`Choice ${i + 1} of question ${at + 1}`} aria-invalid={wrong ? true : undefined} placeholder={`Choice ${i + 1}`} value={o.text} onChange={(e) => onChange(q.options.map((x) => (x.id === o.id ? { ...x, text: e.target.value } : x)))} />
                <Button type="button" variant="ghost" size="icon" className="h-[44px] w-[44px] shrink-0" aria-label={`Remove choice ${i + 1} of question ${at + 1}`} disabled={q.options.length <= 2} onClick={() => onChange(q.options.filter((x) => x.id !== o.id))}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
              </div>
              {wrong && <p role="alert" className="text-sm text-destructive">{wrong}</p>}
            </li>
          );
        })}
      </ul>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <Button type="button" variant="ghost" className="min-h-[44px] justify-self-start" disabled={q.options.length >= HR_SURVEY_MAX_OPTIONS} onClick={() => onChange([...q.options, newOption()])}><Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />Add a choice</Button>
    </div>
  );
}
