/**
 * A quiz: its start page, one question at a time, and the result. What is right is never here before the server sends it. Answers are kept
 * in memory and saved on each change; a lost connection keeps them and sends them again (lib/hr-learning createAnswerSaver). Finishing waits for
 * the connection too, and says so. While somebody answers, the "Can't reach the server" overlay stays away (lib/buddy/outage.ts).
 */
import { CircleCheck, CircleX } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import type { HrLearningAnswers, HrLearningAttemptResult, HrLearningOpenAttempt, HrLearningQuizState } from "@timesheet/shared";
import { useOffline, useOutage } from "../../lib/buddy/outage";
import { answersLeft, canRetry, clockText, createAnswerSaver, sendAfterLeaving, takeBack, type AnswerSaver, type SaveState } from "../../lib/hr-learning";
import { serverMessage } from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import { hrLearningApi, type HrLearningAttemptAnswer } from "../../services/hr-learning-api";
import { HrProblem } from "../hiring/HrConflict";
import { Facts } from "../joining/joining-ui";
import { useHrWrite } from "../joining/use-hr-write";
import { HrConfirmDialog } from "../people/hr-org-ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

const attemptsText = (n: number | null) => (n === null ? "As many as you like" : String(n));

export function QuizView({ lessonId, quiz, running, onChanged }: Readonly<{ lessonId: string; quiz: HrLearningQuizState; running: boolean; onChanged: () => void }>) {
  const [attempt, setAttempt] = useState<HrLearningOpenAttempt | null>(null);
  const [result, setResult] = useState<HrLearningAttemptResult | null>(null);
  const start = useHrWrite<HrLearningOpenAttempt>("The quiz could not be started. Try again.");
  const look = useHrWrite<HrLearningAttemptAnswer>("The result could not be loaded. Try again.");
  const show = (answer: HrLearningAttemptAnswer) => {
    setAttempt(answer.open);
    setResult(answer.result);
  };
  const finished = (r: HrLearningAttemptResult) => {
    setAttempt(null);
    setResult(r);
    // The course beside it counts this lesson from now on.
    onChanged();
  };
  const back = () => {
    setResult(null);
    onChanged();
  };
  const passed = quiz.results.some((r) => r.passed);
  if (attempt) return <Attempt key={attempt.id} attempt={attempt} onResult={finished} />;
  if (result) return <Result result={result} onBack={back} />;
  return (
    <div className="grid min-w-0 gap-3">
      <Facts
        rows={[
          ["Questions", String(quiz.questions)],
          ["To pass", `${quiz.passPercent}% right`],
          ["Attempts left", passed ? "You have passed" : attemptsText(quiz.attemptsLeft)],
          ["Time", quiz.timeLimitMinutes === null ? "No limit" : `${quiz.timeLimitMinutes} minutes`]
        ]}
      />
      {running && !passed && (
        <>
          {quiz.timeLimitMinutes !== null && !quiz.openAttemptId && <p className="text-sm text-muted-foreground">The time starts when you start, and runs on if you leave the page.</p>}
          {quiz.attemptsLeft === 0 && !quiz.openAttemptId ? (
            <p className="text-sm">No attempt is left. Ask HR if you need another one.</p>
          ) : (
            <Button className="min-h-[44px] justify-self-start" disabled={start.pending} onClick={() => start.run(() => hrLearningApi.startQuiz(lessonId), (a) => setAttempt(a))}>{quiz.openAttemptId ? "Go on with your attempt" : "Start the quiz"}</Button>
          )}
        </>
      )}
      <HrProblem text={start.problem} onReload={onChanged} />
      {quiz.results.length > 0 && (
        <section aria-label="Your attempts" className="grid min-w-0 gap-1">
          <h3 className="text-sm font-semibold">Your attempts</h3>
          <ul className="grid min-w-0 divide-y divide-border">
            {quiz.results.map((r) => (
              <li key={r.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-1">
                <span className="text-sm tabular-nums">{`Attempt ${r.number}: ${r.scorePercent}%`}</span>
                <span className="flex items-center gap-2">
                  <Badge variant={r.passed ? "success" : "muted"}>{r.passed ? "Passed" : "Not passed"}</Badge>
                  <Button variant="ghost" className="min-h-[44px]" aria-label={`See attempt ${r.number}`} disabled={look.pending} onClick={() => look.run(() => hrLearningApi.attempt(r.id), show)}>See</Button>
                </span>
              </li>
            ))}
          </ul>
          <HrProblem text={look.problem} />
        </section>
      )}
    </div>
  );
}

const RETRY_MS = 5000;
/** After the time: the server still takes what was saved for half a minute, so the result is asked for after that. */
const SETTLE_MS = 35_000;
const SAVE_TEXT: Record<SaveState, string> = { saved: "Your answers are saved.", saving: "Saving...", waiting: "Not saved yet. Your answers are kept here and sent when the connection is back.", refused: "" };
/** `timed`: the server ends it by its own clock. */
const offlineText = (finishing: boolean, timed: boolean): string =>
  `${finishing ? "Not sent yet. Your answers are kept here, and the quiz is finished by itself when the connection is back." : "You're offline. Go on: your answers are kept here and sent when the connection is back."}${timed ? " The time runs on, and what arrives after it doesn't count." : ""}`;

function Attempt({ attempt, onResult }: Readonly<{ attempt: HrLearningOpenAttempt; onResult: (r: HrLearningAttemptResult) => void }>) {
  const [answers, setAnswers] = useState<HrLearningAnswers>(() => answersLeft(attempt.id) ?? attempt.answers);
  const [index, setIndex] = useState(0);
  const [save, setSave] = useState<{ state: SaveState; why: string }>({ state: "saved", why: "" });
  const [asking, setAsking] = useState(false);
  const latest = useRef(answers);
  const done = useRef(onResult);
  done.current = onResult;
  const over = useRef(false);
  const settle = (r: HrLearningAttemptResult) => {
    if (over.current) return;
    over.current = true;
    saver.current?.stop();
    done.current(r);
  };
  const saver = useRef<AnswerSaver<HrLearningAttemptAnswer> | null>(null);
  /** Finish was pressed and the server has not answered. */
  const [finishing, setFinishing] = useState(false);
  const finishNow = useRef(false);
  const [stuck, setStuck] = useState(false);
  const wantFinish = (on: boolean) => {
    finishNow.current = on;
    setFinishing(on);
    if (!on) setStuck(false);
  };
  const sendAgain = useRef<() => void>(() => undefined);
  const offline = useOffline();
  useEffect(() => {
    useOutage.setState({ quizOpen: true });
    return () => useOutage.setState({ quizOpen: false });
  }, []);
  useEffect(() => {
    const hooks = {
      state: (state: SaveState, error?: unknown) => setSave({ state, why: state === "refused" ? serverMessage(error, "Your answers could not be saved. Reload the quiz.") : "" }),
      answered: (answer: HrLearningAttemptAnswer) => answer.result && settle(answer.result)
    };
    const kept = takeBack<HrLearningAttemptAnswer>(attempt.id);
    kept?.listen(hooks);
    const made = kept ?? createAnswerSaver<HrLearningAttemptAnswer>((all) => hrLearningApi.saveAnswers(attempt.id, all), hooks);
    saver.current = made;
    const again = () => (finishNow.current ? sendAgain.current() : runInBackground(made.flush()));
    if (kept) again();
    const timer = setInterval(again, RETRY_MS);
    const warn = (e: BeforeUnloadEvent) => {
      if (made.unsaved() || finishNow.current) e.preventDefault();
    };
    window.addEventListener("online", again);
    window.addEventListener("beforeunload", warn);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", again);
      window.removeEventListener("beforeunload", warn);
      if (over.current) return;
      made.listen({ state: () => undefined, answered: () => undefined });
      sendAfterLeaving(attempt.id, made, latest.current);
    };
  }, [attempt.id]);

  const finish = useHrWrite<HrLearningAttemptAnswer | null>("Could not send your answers. They are kept here: try again.");
  const sending = useRef(false);
  const send = () => {
    setAsking(false);
    wantFinish(true);
    // A double click, or the last try is still on its way. The server answers a second one with the same result, and scores nothing twice.
    if (sending.current) return;
    sending.current = true;
    finish.run(
      async () => {
        try {
          // After whatever is on its way, so an older set never arrives last.
          await saver.current?.flush();
          // Taken back meanwhile, or the save itself brought the result.
          if (!finishNow.current || over.current) return null;
          return await hrLearningApi.finishAttempt(attempt.id, latest.current);
        } catch (error) {
          if (!canRetry(error)) {
            wantFinish(false);
            throw error;
          }
          // Again in a few seconds, or as soon as the browser is online.
          setStuck(true);
          return null;
        } finally {
          sending.current = false;
        }
      },
      (answer) => answer?.result && settle(answer.result)
    );
  };
  sendAgain.current = send;
  const waits = finishing && (stuck || offline);

  const choose = (questionId: string, optionIds: string[]) => {
    const all = [...latest.current.filter((a) => a.questionId !== questionId), { questionId, optionIds }];
    latest.current = all;
    setAnswers(all);
    runInBackground(saver.current!.change(all));
  };

  const timeUp = useTimeLeft(attempt.endsAt);
  useEffect(() => {
    if (!timeUp.over) return;
    const timer = setTimeout(() => {
      runInBackground(hrLearningApi.attempt(attempt.id).then((answer) => answer.result && settle(answer.result)));
    }, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [timeUp.over, attempt.id]);

  const question = attempt.questions[index]!;
  const chosen = answers.find((a) => a.questionId === question.id)?.optionIds ?? [];
  const answered = attempt.questions.filter((q) => (answers.find((a) => a.questionId === q.id)?.optionIds.length ?? 0) > 0).length;
  const open = attempt.questions.length - answered;
  const many = question.kind === "MULTIPLE";
  const pick = (optionId: string, on: boolean) => {
    if (!many) return choose(question.id, [optionId]);
    choose(question.id, on ? [...chosen, optionId] : chosen.filter((x) => x !== optionId));
  };
  const press = () => {
    if (waits) return wantFinish(false);
    if (finishing) return;
    if (open > 0 && !timeUp.over) setAsking(true);
    else send();
  };
  let finishText = finishing ? "Sending..." : "Finish";
  if (waits) finishText = "Don't finish yet";
  const name = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const moved = useRef(false);
  const go = (to: number) => {
    moved.current = true;
    setIndex(to);
  };
  useEffect(() => {
    if (moved.current) heading.current?.focus();
  }, [index]);

  return (
    <div className="grid min-w-0 gap-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 text-sm">
        <p className="text-muted-foreground">{`Question ${index + 1} of ${attempt.questions.length} · ${answered} answered`}</p>
        {timeUp.text && <p className="font-medium tabular-nums">{timeUp.over ? "Time is up" : `Time left ${timeUp.text}`}</p>}
      </div>
      <p role="status" className="sr-only">{timeUp.announce}</p>
      <h3 ref={heading} tabIndex={-1} id={`${name}-q`} className="focus-ring break-words rounded text-base font-semibold">{question.text}</h3>
      <div role="group" aria-labelledby={`${name}-q`} className="grid min-w-0 gap-2">
        {many && <p className="text-xs text-muted-foreground">Choose every answer that is right.</p>}
        {question.options.map((o) => (
          <label key={o.id} className="flex min-h-[44px] min-w-0 cursor-pointer items-center gap-3 rounded-lg border border-border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-primary/5">
            <input
              type={many ? "checkbox" : "radio"}
              name={name}
              className="focus-ring h-4 w-4 shrink-0 accent-primary"
              checked={chosen.includes(o.id)}
              onChange={(e) => pick(o.id, e.target.checked)}
            />
            <span className="min-w-0 break-words">{o.text}</span>
          </label>
        ))}
      </div>
      <p role="status" className={`text-xs ${waits || offline || save.state === "waiting" ? "font-medium text-warning-ink" : "text-muted-foreground"}`}>{waits || offline ? offlineText(waits, attempt.endsAt !== null) : SAVE_TEXT[save.state]}</p>
      {save.state === "refused" && <p role="alert" className="text-sm text-destructive">{save.why}</p>}
      <HrProblem text={finish.problem} />
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <Button variant="outline" className="min-h-[44px]" disabled={index === 0} onClick={() => go(index - 1)}>Previous</Button>
        {index < attempt.questions.length - 1 && <Button variant="outline" className="min-h-[44px]" onClick={() => go(index + 1)}>Next</Button>}
        {/* One button that is never disabled, so the keyboard focus stays on it. */}
        <Button variant={waits ? "outline" : "default"} className="min-h-[44px]" aria-disabled={finishing && !waits ? true : undefined} onClick={press}>{finishText}</Button>
      </div>
      <HrConfirmDialog open={asking} title="Finish the quiz?" body={open === 1 ? "1 question has no answer and counts as wrong." : `${open} questions have no answer and count as wrong.`} action="Finish" onConfirm={send} onClose={() => setAsking(false)} />
    </div>
  );
}

/** Said aloud at three moments, not every second. */
function warning(left: number): string {
  if (left <= 0) return "Time is up.";
  if (left <= 60_000) return "Less than a minute left.";
  return left <= 300_000 ? "Less than five minutes left." : "";
}

/** The browser's clock only shows the time. Whether it is over is the server's to say. */
function useTimeLeft(endsAt: string | null): { text: string; over: boolean; announce: string } {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!endsAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [endsAt]);
  if (!endsAt) return { text: "", over: false, announce: "" };
  const left = new Date(endsAt).getTime() - now;
  return { text: clockText(left), over: left <= 0, announce: warning(left) };
}

function Result({ result, onBack }: Readonly<{ result: HrLearningAttemptResult; onBack: () => void }>) {
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <div className="grid min-w-0 gap-3">
      <div className={`grid min-w-0 gap-1 rounded-lg border p-3 ${result.passed ? "border-success/50 bg-success/10" : "border-warning/50 bg-warning/10"}`}>
        <h3 ref={heading} tabIndex={-1} className="focus-ring rounded text-base font-semibold">{result.passed ? "Passed" : "Not passed"}</h3>
        <p className="text-sm">{`You had ${result.scorePercent}% right. ${result.passPercent}% is needed.`}</p>
        {result.late && <p className="text-sm">The time ran out. What was saved in time counted.</p>}
        {result.courseDone && <p className="text-sm font-medium">You have finished the course.</p>}
        {!result.passed && result.attemptsLeft !== null && <p className="text-sm">{result.attemptsLeft === 0 ? "No attempt is left. Ask HR if you need another one." : `Attempts left: ${result.attemptsLeft}.`}</p>}
      </div>
      {result.review && <Review review={result.review} passed={result.passed} />}
      <Button variant="outline" className="min-h-[44px] justify-self-start" onClick={onBack}>Back to the quiz</Button>
    </div>
  );
}

/** `correct` and `explanation` can be null: then each question says only whether it was right. `own`: the reader answered. */
export function Review({ review, passed, own = true }: Readonly<{ review: NonNullable<HrLearningAttemptResult["review"]>; passed: boolean; own?: boolean }>) {
  const hidden = review.some((q) => q.correct === null);
  return (
    <section aria-label="Answers" className="grid min-w-0 gap-3">
      {hidden && own && !passed && <p className="text-sm text-muted-foreground">You'll see the correct answers when you have passed.</p>}
      <ol className="grid min-w-0 gap-3">
        {review.map((q, i) => (
          <li key={q.id} className="grid min-w-0 gap-1.5 rounded-lg border border-border p-3">
            <div className="flex min-w-0 items-start gap-2">
              {q.right ? <CircleCheck className="mt-0.5 h-4 w-4 shrink-0 text-success-ink" aria-hidden="true" /> : <CircleX className="mt-0.5 h-4 w-4 shrink-0 text-destructive-ink" aria-hidden="true" />}
              <p className="min-w-0 break-words text-sm font-medium">{`${i + 1}. ${q.text}`}</p>
              <span className="ml-auto shrink-0 text-xs font-medium">{q.right ? "Right" : "Wrong"}</span>
            </div>
            <ul className="grid min-w-0 gap-1">
              {q.options.map((o) => {
                const picked = q.chosen.includes(o.id);
                const isRight = q.correct?.includes(o.id) ?? false;
                const theirs = own ? "Your answer" : "Chosen";
                const marks = [picked ? theirs : null, isRight ? "Correct" : null].filter(Boolean).join(" · ");
                let tint = picked ? "bg-muted" : "";
                if (isRight) tint = "bg-success/10";
                return (
                  <li key={o.id} className={`flex min-w-0 flex-wrap justify-between gap-2 rounded px-2 py-1 text-sm ${tint}`}>
                    <span className="min-w-0 break-words">{o.text}</span>
                    {marks && <span className="text-xs text-muted-foreground">{marks}</span>}
                  </li>
                );
              })}
            </ul>
            {q.explanation && <p className="break-words text-sm text-muted-foreground">{q.explanation}</p>}
          </li>
        ))}
      </ol>
    </section>
  );
}
