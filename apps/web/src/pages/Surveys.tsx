/** /app/surveys: the surveys open for me. What I answer is sent once and can't be read back, not by me either. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ClipboardList } from "lucide-react";
import { useState } from "react";
import { PhoneSurveySteps } from "../components/phone/self/PhoneSurveySteps";
import { usePhoneFrame } from "../lib/phone-look";
import { useSearchParams } from "react-router";
import { hrSurveyProblems, type HrMySurvey, type HrMySurveys, type HrSurveyAnswerItem } from "@timesheet/shared";
import { PlainText } from "../components/announcements/PlainText";
import { MediaGallery } from "../components/rich/MediaGallery";
import { TagFilter } from "../components/rich/TagFilter";
import { Thumb } from "../components/rich/Thumb";
import { HrProblem } from "../components/hiring/HrConflict";
import { Load } from "../components/joining/joining-ui";
import { useHrWrite } from "../components/joining/use-hr-write";
import { HrConfirmDialog, HR_CARD_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, revealProps } from "../components/people/ui";
import { PromiseBadge, SurveyPromise } from "../components/surveys/SurveyPromise";
import { SurveyQuestions, type Answered } from "../components/surveys/SurveyQuestions";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { toast } from "../components/ui/toaster";
import { longDateTime } from "../lib/local-moment";
import { runInBackground } from "../lib/run-in-background";
import { HR_MY_SURVEYS_KEY, hrSurveysApi } from "../services/hr-surveys-api";

const waitingText = (n: number) => (n === 1 ? "1 survey waits for your answer." : `${n} surveys wait for your answer.`);
const summary = (mine: HrMySurveys | undefined) => (mine?.waiting ? waitingText(mine.waiting) : "Short questions from HR.");

export function SurveysPage() {
  const q = useQuery({ queryKey: HR_MY_SURVEYS_KEY, queryFn: hrSurveysApi.mine, retry: false });
  const [params, setParams] = useSearchParams();
  const tag = params.get("tag");
  const tagged = useQuery({ queryKey: [...HR_MY_SURVEYS_KEY, "tag", tag], queryFn: () => hrSurveysApi.mineTagged(tag!), enabled: tag !== null, retry: false });
  // Sending answers refreshes the whole list, so the newest of each one is there.
  const shownOf = (all: HrMySurveys) => (tag === null ? all.items : (tagged.data?.items ?? []).map((i) => all.items.find((s) => s.id === i.id) ?? i));
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Surveys" icon={ClipboardList} description={summary(q.data)} />
      <Load q={q} fallback="The surveys could not be loaded.">
        {(mine) =>
          mine.items.length === 0 ? (
            <HrEmptyState title="No survey is open" description="When HR asks you something, it shows here until it closes." />
          ) : (
            <div className="mx-auto grid w-full min-w-0 max-w-3xl gap-3">
              {tag !== null && <TagFilter tag={tag} onClear={() => setParams({}, { replace: true })} />}
              {tag !== null && tagged.data?.items.length === 0 && <HrEmptyState title="No survey with this hashtag" description="Remove the filter to see all of them." />}
              {tag !== null && tagged.isError && <p role="alert" className="text-sm text-destructive">The filtered list could not be loaded.</p>}
              <ul className="grid min-w-0 gap-3">
                {shownOf(mine).map((s, i) => (
                  <li key={s.id} {...revealProps(i, "min-w-0")}><Survey s={s} startOpen={s.id === params.get("open") || mine.items.length === 1} /></li>
                ))}
              </ul>
            </div>
          )
        }
      </Load>
    </div>
  );
}

function Survey({ s, startOpen }: Readonly<{ s: HrMySurvey; startOpen: boolean }>) {
  const [open, setOpen] = useState(startOpen);
  const title = `survey-${s.id}`;
  return (
    <article className={HR_CARD_CLASS} aria-labelledby={title}>
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        {(s.answered || !open) && <Thumb media={s.media} />}
        <div className="grid min-w-0 flex-1 gap-0.5">
          <h2 id={title} className="break-words text-base font-semibold">{s.title}</h2>
          <p className="text-xs text-muted-foreground">{`Open until ${longDateTime(s.closesAt)}`}</p>
        </div>
        <span className="flex flex-wrap gap-1.5"><PromiseBadge anonymous={s.anonymous} />{s.answered && <Badge variant="success">Answered</Badge>}</span>
      </div>
      {s.answered && <p className="flex items-start gap-1.5 text-sm text-muted-foreground"><CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />Thank you. Your answers are in and can't be changed.</p>}
      {!s.answered && !open && <Button className="min-h-[44px] justify-self-start" onClick={() => setOpen(true)}>Answer</Button>}
      {!s.answered && open && <AnswerForm s={s} />}
    </article>
  );
}

const itemsOf = (s: HrMySurvey, value: Answered): HrSurveyAnswerItem[] =>
  s.questions.map((q) => ({ questionId: q.id, value: q.kind === "TEXT" ? null : value[q.id] || null, text: q.kind === "TEXT" ? (value[q.id] ?? "").trim() : "" }));

function AnswerForm({ s }: Readonly<{ s: HrMySurvey }>) {
  const qc = useQueryClient();
  const [value, setValue] = useState<Answered>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [asking, setAsking] = useState(false);
  const phone = usePhoneFrame();
  const [at, setAt] = useState(0);
  const send = useHrWrite<HrMySurveys>("Your answers were not sent. Try again.");
  const reload = () => runInBackground(qc.invalidateQueries({ queryKey: HR_MY_SURVEYS_KEY }));
  const change = (id: string, answer: string) => setValue((now) => ({ ...now, [id]: answer }));
  const check = () => {
    const problems = hrSurveyProblems(s.questions, itemsOf(s, value));
    setErrors(Object.fromEntries(problems.map((p) => [p.questionId, p.message])));
    const first = problems[0];
    if (first && phone) return setAt(s.questions.findIndex((q) => q.id === first.questionId));
    if (first) return document.getElementById(`question-${first.questionId}`)?.scrollIntoView?.({ block: "center" });
    setAsking(true);
  };
  const go = () => {
    setAsking(false);
    send.run(() => hrSurveysApi.answer(s.id, { anonymous: s.anonymous, answers: itemsOf(s, value) }), (next) => {
      qc.setQueryData(HR_MY_SURVEYS_KEY, next);
      toast.success("Thank you. Your answers are in.");
    });
  };
  return (
    <form
      noValidate
      autoComplete="off"
      aria-label={s.title}
      className="grid min-w-0 gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!phone || at >= s.questions.length - 1) check();
      }}
    >
      {/* On a phone they stand above the first question and do not come back with every one. */}
      {(!phone || at === 0) && <MediaGallery media={s.media} />}
      {s.intro && <PlainText text={s.intro} rich={{ people: s.people, tagHref: (t) => `/app/surveys?tag=${encodeURIComponent(t)}` }} />}
      <SurveyPromise anonymous={s.anonymous} />
      {phone ? (
        <PhoneSurveySteps total={s.questions.length} at={at} onAt={setAt} problem={<HrProblem text={send.problem} onReload={send.conflict ? reload : undefined} />} sending={send.pending} onSend={check}>
          <SurveyQuestions questions={s.questions.slice(at, at + 1)} first={at + 1} value={value} anonymous={s.anonymous} errors={errors} onChange={change} />
        </PhoneSurveySteps>
      ) : (
        <>
          <SurveyQuestions questions={s.questions} value={value} anonymous={s.anonymous} errors={errors} onChange={change} />
          <HrProblem text={send.problem} onReload={send.conflict ? reload : undefined} />
          <Button type="submit" className="min-h-[44px] justify-self-start" disabled={send.pending}>{send.pending ? "Sending..." : "Send my answers"}</Button>
        </>
      )}
      <HrConfirmDialog open={asking} title="Send your answers?" body={s.anonymous ? "You can't change them or read them again afterwards: the app does not know which ones are yours." : "You can't change them afterwards. HR sees your name next to them."} action="Send" onConfirm={go} onClose={() => setAsking(false)} />
    </form>
  );
}
