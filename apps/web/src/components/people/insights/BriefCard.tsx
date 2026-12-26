/**
 * "Today in brief" and the reminders. With the briefing on, AI writes from the counts and due dates of this page; without
 * it, or when it fails, the first three facts are said plainly. Nothing is sent until a person presses Send.
 */
import { useMutation, useQuery } from "@tanstack/react-query";
import { Mail, RefreshCw, Sparkles } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import {
  HR_BRIEF_NOTE,
  HR_INSIGHT_FACTS,
  HR_REMINDER_MAX,
  hrInsightFactText,
  hrReminderInputSchema,
  type HrDashboardPeriod,
  type HrInsightFact,
  type HrInsightFactCode,
  type HrReminderInput
} from "@timesheet/shared";
import { HR_INSIGHTS_KEY, hrInsightsApi } from "../../../lib/hr-insights-api";
import { serverMessage } from "../../../lib/payroll";
import { HR_CARD_CLASS } from "../hr-org-ui";
import { HrSheet } from "../ui";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Label } from "../../ui/label";
import { Skeleton } from "../../ui/skeleton";
import { Textarea } from "../../ui/textarea";

export interface ReminderDraft {
  code: HrInsightFactCode;
  text: string;
  people?: number;
}

export function BriefCard({ period, facts, ai, canRemind, onDrafts }: Readonly<{ period: HrDashboardPeriod; facts: HrInsightFact[]; ai: boolean; canRemind: boolean; onDrafts: (drafts: ReminderDraft[]) => void }>) {
  const brief = useQuery({ queryKey: [...HR_INSIGHTS_KEY, "brief", period], queryFn: () => hrInsightsApi.brief(period), enabled: ai, staleTime: Infinity, retry: false, refetchOnWindowFocus: false });
  const drafts = useMutation({ mutationFn: () => hrInsightsApi.reminderDrafts(period), onSuccess: (d) => onDrafts(d.items) });
  const written = ai && brief.data && brief.data.points.length > 0 ? brief.data : null;
  if (!ai && facts.length === 0) return null;
  const points = written
    ? written.points.map((p) => ({ code: p.code, text: p.text, link: p.link }))
    : facts.slice(0, 3).map((f) => ({ code: f.code, text: hrInsightFactText(f), link: f.link }));
  return (
    <section className={HR_CARD_CLASS} aria-label="Today in brief">
      <h2 className="flex flex-wrap items-center gap-2 text-sm font-semibold">
        <Sparkles className="h-4 w-4 text-primary" aria-hidden="true" />
        Today in brief
        {written && <Badge variant="secondary">AI summary</Badge>}
      </h2>
      {ai && brief.isLoading ? (
        <Skeleton className="h-20 w-full" />
      ) : (
        <ul className="grid min-w-0 gap-1">
          {points.map((p) => (
            <li key={p.code} className="flex min-w-0 flex-wrap items-center gap-x-2 text-sm">
              <span className="min-w-0 break-words">{p.text}</span>
              <Link to={p.link} className="focus-ring inline-flex min-h-[44px] items-center text-xs font-medium text-primary underline-offset-4 hover:underline">{HR_INSIGHT_FACTS[p.code].source}</Link>
            </li>
          ))}
          {points.length === 0 && <li className="text-sm text-muted-foreground">Nothing needs attention.</li>}
        </ul>
      )}
      {ai && brief.isError && <p role="status" className="text-xs text-muted-foreground">The summary could not be written just now. These are the plain counts.</p>}
      {written && <p className="text-xs text-muted-foreground">{HR_BRIEF_NOTE}</p>}
      {drafts.isError && <p role="alert" className="text-sm text-destructive">{serverMessage(drafts.error, "No drafts this time. Try again.")}</p>}
      {ai && (
        <div className="flex flex-wrap gap-2">
          {canRemind && (
            <Button className="min-h-[44px]" disabled={drafts.isPending} onClick={() => drafts.mutate()}>
              <Mail className="mr-1.5 h-4 w-4" aria-hidden="true" />
              {drafts.isPending ? "Drafting..." : "Draft reminders"}
            </Button>
          )}
          <Button variant="outline" className="min-h-[44px]" disabled={brief.isFetching} onClick={() => brief.refetch()}>
            <RefreshCw className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Write again
          </Button>
        </div>
      )}
    </section>
  );
}

/** One reminder: edit, then send. A refusal keeps the text. */
function DraftRow({ draft }: Readonly<{ draft: ReminderDraft }>) {
  const [text, setText] = useState(draft.text);
  const send = useMutation({ mutationFn: (body: HrReminderInput) => hrInsightsApi.remind(body) });
  const parsed = hrReminderInputSchema.safeParse({ code: draft.code, text });
  const id = `reminder-${draft.code}`;
  return (
    <div className="grid min-w-0 gap-2 border-b border-border pb-3 last:border-0">
      <Label htmlFor={id}>{HR_INSIGHT_FACTS[draft.code].source}</Label>
      <Textarea id={id} rows={4} maxLength={HR_REMINDER_MAX} value={text} disabled={send.isSuccess} onChange={(e) => setText(e.target.value)} />
      {draft.people !== undefined && <p className="text-xs text-muted-foreground">{`${draft.people} people would get it now.`}</p>}
      {send.isError && <p role="alert" className="text-sm text-destructive">{serverMessage(send.error, "It could not be sent. Try again.")}</p>}
      <div aria-live="polite" className="flex flex-wrap items-center justify-end gap-2">
        {send.data ? (
          <p className="text-sm">{`Sent to ${send.data.people} people.`}</p>
        ) : (
          <Button className="min-h-[44px]" disabled={!parsed.success || send.isPending} onClick={() => parsed.success && send.mutate(parsed.data)}>Send</Button>
        )}
      </div>
    </div>
  );
}

export function ReminderSheet({ drafts, onClose }: Readonly<{ drafts: ReminderDraft[]; onClose: () => void }>) {
  return (
    <HrSheet open onOpenChange={(o) => !o && onClose()} title="Reminders" description="In the app and by mail, to the people who have to act." footer={<Button variant="outline" className="min-h-[44px]" onClick={onClose}>Close</Button>}>
      <div className="grid gap-3">
        {drafts.length === 0 && <p className="text-sm text-muted-foreground">There is nothing to remind anybody about.</p>}
        {drafts.map((d) => <DraftRow key={d.code} draft={d} />)}
      </div>
    </HrSheet>
  );
}
