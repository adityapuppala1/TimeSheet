/** "Ask about joining": an answer from the company's guides (marked as AI), or a question to a person in HR. */
import { Sparkles } from "lucide-react";
import { useState } from "react";
import { HR_JOINER_QUESTIONS_MAX, hrPublicJoiningAskSchema, hrPublicJoiningQuestionSchema, type HrJoiningAnswer } from "@timesheet/shared";
import { joiningLinkApi } from "../../../services/joining-link-api";
import { HrField, HR_CARD_CLASS } from "../../people/hr-org-ui";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Textarea } from "../../ui/textarea";
import { useHrWrite } from "../use-hr-write";
import type { PortalProps } from "./portal-props";

export function AskCard({ token, data, set }: Readonly<PortalProps>) {
  const guides = data.askFrom.length > 0;
  const [text, setText] = useState("");
  const [answer, setAnswer] = useState<{ question: string; result: HrJoiningAnswer } | null>(null);
  const [toHr, setToHr] = useState(false);
  const [hrText, setHrText] = useState("");
  const ask = useHrWrite<HrJoiningAnswer>("The question could not be answered. Try again, or ask HR.");
  const send = useHrWrite();
  const full = data.questions.length >= HR_JOINER_QUESTIONS_MAX;
  const run = (question: string) => {
    const parsed = hrPublicJoiningAskSchema.safeParse({ text: question });
    if (!parsed.success) return ask.setProblem(parsed.error.issues[0].message);
    setAnswer(null);
    ask.run(() => joiningLinkApi.ask(token, parsed.data.text), (result) => setAnswer({ question: parsed.data.text, result }));
  };
  const sendToHr = () => {
    const parsed = hrPublicJoiningQuestionSchema.safeParse({ text: hrText });
    if (!parsed.success) return send.setProblem(parsed.error.issues[0].message);
    send.run(async () => set(await joiningLinkApi.question(token, parsed.data.text)), () => {
      setHrText("");
      setToHr(false);
    });
  };
  const openHr = () => {
    setHrText(answer?.question ?? text);
    setToHr(true);
  };
  return (
    <section aria-label="Ask about joining" className={HR_CARD_CLASS}>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-base font-semibold">
          {guides && <Sparkles className="h-4 w-4 text-primary" aria-hidden="true" />}
          Ask about joining
        </h2>
        {guides && <Badge variant="outline">AI answer</Badge>}
      </div>
      {guides && (
        <form
          noValidate
          className="flex min-w-0 flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            run(text);
          }}
        >
          <div className="min-w-[12rem] flex-1">
            <HrField label="Your question">{(p) => <Input {...p} className="min-h-[44px]" maxLength={300} value={text} onChange={(e) => setText(e.target.value)} />}</HrField>
          </div>
          <Button type="submit" className="min-h-[44px]" disabled={ask.pending}>{ask.pending ? "Reading..." : "Ask"}</Button>
        </form>
      )}
      {ask.problem && <p role="alert" className="text-sm text-destructive">{ask.problem}</p>}
      {answer && <Answer question={answer.question} result={answer.result} />}
      <div className="flex min-w-0 flex-wrap gap-2">
        {guides && data.office?.hours && (
          <Button variant="outline" className="h-auto min-h-[44px] whitespace-normal" disabled={ask.pending} onClick={() => run("What are the office hours?")}>What are the office hours?</Button>
        )}
        {!toHr && !full && <Button variant="outline" className="min-h-[44px]" onClick={openHr}>Ask a person in HR</Button>}
      </div>
      {toHr && (
        <form
          noValidate
          className="grid min-w-0 gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            sendToHr();
          }}
        >
          <HrField label="Question for HR" help="HR answers on this page and sends you an email.">{(p) => <Textarea {...p} rows={3} maxLength={1000} value={hrText} onChange={(e) => setHrText(e.target.value)} />}</HrField>
          {send.problem && <p role="alert" className="text-sm text-destructive">{send.problem}</p>}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" className="min-h-[44px]" disabled={send.pending}>{send.pending ? "Sending..." : "Send to HR"}</Button>
            <Button type="button" variant="ghost" className="min-h-[44px]" onClick={() => setToHr(false)}>Cancel</Button>
          </div>
        </form>
      )}
      {data.questions.length > 0 && (
        <ul className="grid min-w-0 gap-2" aria-label="Your questions to HR">
          {data.questions.map((q) => (
            <li key={q.id} className="min-w-0 rounded-lg border border-border p-2 text-sm">
              <p className="whitespace-pre-line break-words font-medium">{q.text}</p>
              <p className="whitespace-pre-line break-words text-muted-foreground">{q.answer ? `HR: ${q.answer}` : "Waiting for HR"}</p>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Answer({ question, result }: Readonly<{ question: string; result: HrJoiningAnswer }>) {
  return (
    <div role="status" className="grid min-w-0 gap-1 text-sm">
      <p className="break-words font-semibold">{question}</p>
      <p className="whitespace-pre-line break-words">{result.answer ?? "The guides do not say. Ask a person in HR."}</p>
      {result.answer !== null && result.source && (
        <>
          <p className="text-xs text-muted-foreground">{`From: ${result.source.title}`}</p>
          <blockquote className="border-l-2 border-border pl-2 text-xs text-muted-foreground">{result.source.quote}</blockquote>
          <p className="text-xs text-muted-foreground">A suggestion written by AI. Check with HR if it matters.</p>
        </>
      )}
    </div>
  );
}
