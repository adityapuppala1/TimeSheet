/** The questions of a survey as somebody answers them. Also the preview HR sees, with everything switched off. */
import { useId, type ReactNode } from "react";
import { HR_SURVEY_RATINGS, HR_SURVEY_TEXT_HINT_ANONYMOUS, HR_SURVEY_TEXT_MAX, type HrSurveyQuestion } from "@timesheet/shared";
import { RequiredMark } from "../ui/form-section";
import { Textarea } from "../ui/textarea";

export type Answered = Record<string, string>;
interface Props {
  questions: readonly HrSurveyQuestion[];
  value: Answered;
  onChange?: (questionId: string, answer: string) => void;
  anonymous: boolean;
  errors?: Record<string, string>;
  /** The number of the first one, when they are shown one at a time. */
  first?: number;
}

export function SurveyQuestions({ questions, value, onChange, anonymous, errors = {}, first = 1 }: Readonly<Props>) {
  return (
    <ol className="grid min-w-0 gap-5">
      {questions.map((q, i) => (
        <li key={q.id} id={`question-${q.id}`} className="min-w-0 scroll-mt-20">
          <Question q={q} number={first + i} value={value[q.id] ?? ""} onChange={onChange && ((answer) => onChange(q.id, answer))} anonymous={anonymous} error={errors[q.id]} />
        </li>
      ))}
    </ol>
  );
}

interface QuestionProps {
  q: HrSurveyQuestion;
  number: number;
  value: string;
  onChange?: (answer: string) => void;
  anonymous: boolean;
  error?: string;
}
function Question(props: Readonly<QuestionProps>) {
  const { q, number, error } = props;
  const id = useId();
  const words = <>{`${number}. ${q.text}`}{q.required && <RequiredMark />}</>;
  const described = error ? `${id}-error` : undefined;
  return (
    <div className="grid min-w-0 gap-2">
      {q.kind === "TEXT" ? (
        <OwnWords {...props} id={id} described={described} label={words} />
      ) : (
        <fieldset className="grid min-w-0 gap-2" aria-describedby={described}>
          <legend className="mb-2 min-w-0 break-words text-sm font-medium">{words}</legend>
          <Choices {...props} name={id} />
        </fieldset>
      )}
      {error && <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{error}</p>}
    </div>
  );
}

function OwnWords({ value, onChange, anonymous, id, described, label }: Readonly<QuestionProps & { id: string; described?: string; label: ReactNode }>) {
  const hints = [described, anonymous && `${id}-hint`].filter(Boolean).join(" ") || undefined;
  return (
    <>
      <label htmlFor={id} className="min-w-0 break-words text-sm font-medium">{label}</label>
      <Textarea id={id} rows={4} maxLength={HR_SURVEY_TEXT_MAX} aria-describedby={hints} disabled={!onChange} value={value} onChange={(e) => onChange?.(e.target.value)} />
      {anonymous && <p id={`${id}-hint`} className="text-xs text-muted-foreground">{HR_SURVEY_TEXT_HINT_ANONYMOUS}</p>}
    </>
  );
}

const choicesOf = (q: HrSurveyQuestion) => (q.kind === "RATING" ? HR_SURVEY_RATINGS.map((n) => ({ id: String(n), text: String(n) })) : q.options);
const PILL = "flex min-h-[44px] min-w-0 cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 text-sm has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:disabled]:cursor-default";

function Choices({ q, value, onChange, name }: Readonly<QuestionProps & { name: string }>) {
  const rating = q.kind === "RATING";
  return (
    <>
      <div className={rating ? "grid max-w-md grid-cols-5 gap-2" : "grid min-w-0 gap-2"}>
        {choicesOf(q).map((c) => (
          <label key={c.id} className={`${PILL} ${rating ? "flex-col justify-center gap-1 px-1" : ""} ${value === c.id ? "border-primary bg-primary/10 font-semibold" : "border-border"}`}>
            <input type="radio" name={name} value={c.id} checked={value === c.id} disabled={!onChange} onChange={() => onChange?.(c.id)} className="h-4 w-4 shrink-0 accent-[hsl(var(--primary))]" />
            <span className="min-w-0 break-words">{c.text}</span>
          </label>
        ))}
      </div>
      {rating && <p className="flex max-w-md justify-between text-xs text-muted-foreground"><span>1: lowest</span><span>5: highest</span></p>}
      {onChange && !q.required && value !== "" && <button type="button" className="focus-ring min-h-[44px] justify-self-start rounded text-sm text-primary hover:underline" onClick={() => onChange("")}>Take my answer away</button>}
    </>
  );
}
