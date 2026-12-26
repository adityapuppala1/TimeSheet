/** "Ask about these figures": shown only when the server says questions are on for this page. Nothing is stored. */
import { useMutation } from "@tanstack/react-query";
import { ArrowRight, Sparkles } from "lucide-react";
import { useId, useState } from "react";
import { Link } from "react-router";
import { HR_ASK_NOTE, hrAskInputSchema, type HrAskInput } from "@timesheet/shared";
import { hrInsightsApi } from "../../../lib/hr-insights-api";
import { serverMessage } from "../../../lib/payroll";
import { HR_CARD_CLASS } from "../hr-org-ui";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";

export function AskCard({ about }: Readonly<{ about: Omit<HrAskInput, "question"> }>) {
  const id = useId();
  const [question, setQuestion] = useState("");
  const ask = useMutation({ mutationFn: (body: HrAskInput) => hrInsightsApi.ask(body) });
  const parsed = hrAskInputSchema.safeParse({ ...about, question });
  return (
    <section className={HR_CARD_CLASS} aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`} className="flex flex-wrap items-center gap-2 text-sm font-semibold">
        <Sparkles className="h-4 w-4 text-primary" aria-hidden="true" />
        Ask about these figures
        <Badge variant="secondary">AI answer</Badge>
      </h2>
      <form
        className="flex min-w-0 gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (parsed.success && !ask.isPending) ask.mutate(parsed.data);
        }}
      >
        <Input aria-label="Your question" className="min-h-[44px] min-w-0" maxLength={300} value={question} onChange={(e) => setQuestion(e.target.value)} />
        <Button type="submit" className="min-h-[44px] min-w-[44px]" aria-label="Ask" disabled={!parsed.success || ask.isPending}>
          <ArrowRight className="h-4 w-4" aria-hidden="true" />
        </Button>
      </form>
      <div aria-live="polite" className="grid gap-1">
        {ask.isPending && <p className="text-sm text-muted-foreground">Reading the figures...</p>}
        {ask.data && <p className="break-words text-sm">{ask.data.answer}</p>}
        {ask.data && ask.data.sources.length > 0 && (
          <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
            {ask.data.sources.map((s) =>
              s.link ? (
                <Link key={s.label} to={s.link} className="focus-ring inline-flex min-h-[44px] items-center text-primary underline-offset-4 hover:underline">{s.label}</Link>
              ) : (
                <span key={s.label} className="inline-flex min-h-[44px] items-center">{s.label}</span>
              )
            )}
          </p>
        )}
        {ask.isError && <p role="alert" className="text-sm text-destructive">{serverMessage(ask.error, "No answer this time. Try again.")}</p>}
      </div>
      <p className="text-xs text-muted-foreground">{HR_ASK_NOTE}</p>
    </section>
  );
}
