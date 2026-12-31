/**
 * WHAT: /app/reviews/:entryId. One person in one cycle: goals, self review and manager review, and what HR may do.
 * The person, the reviewer and HR open the same page; the server's null parts and `can` flags decide what is on it.
 */
import { useQueryClient } from "@tanstack/react-query";
import { MoreHorizontal, Star } from "lucide-react";
import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useParams, useSearchParams } from "react-router";
import { HR_PERF_ENTRY_STATE_LABELS, HR_PERF_HR_ACTION_LABELS, type HrPerfEntryView, type HrPerfReopenPart } from "@timesheet/shared";
import { HrGoalSheet } from "../components/performance/HrGoalSheet";
import { HrManagerReview } from "../components/performance/HrManagerReview";
import { PerfCard, PerfLink, PerfNotFound, PerfRefreshFailed, PerfSteps, useAction } from "../components/performance/HrPerfParts";
import { EntryTraining } from "../components/training/EntryTraining";
import { PerfTextDialog } from "../components/performance/PerfDialogs";
import { HrSelfReview } from "../components/performance/HrSelfReview";
import { usePerfEntry } from "../components/performance/use-entry";
import { HrLoadError } from "../components/people/hr-org-ui";
import { HrPageHeader, HrTabsList } from "../components/people/ui";
import { SlotFoot } from "../components/phone/hire/HireActs";
import { usePhoneFrame } from "../lib/phone-look";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../components/ui/dropdown-menu";
import { Skeleton } from "../components/ui/skeleton";
import { Tabs, TabsContent, TabsTrigger } from "../components/ui/tabs";
import { Textarea } from "../components/ui/textarea";
import { toast } from "../components/ui/toaster";
import { entrySteps, errorCode } from "../lib/hr-perf";
import { longDay } from "../lib/hr-requisitions";
import { hrPerfApi, refreshPerf } from "../services/hr-perf-api";

type Tab = "goals" | "self" | "review";
type EntryProps = Readonly<{ entry: HrPerfEntryView; onEntry: (next: HrPerfEntryView) => void; reload: () => unknown }>;

export function PerfEntryPage() {
  const { entryId = "" } = useParams();
  const { query, generation, onEntry, reload } = usePerfEntry(entryId);
  const entry = query.data;
  return (
    <div className="grid min-w-0 gap-4">
      {!entry && <HrPageHeader title="Review" icon={Star} />}
      {query.isLoading && <Skeleton className="h-96 w-full" />}
      {query.isError && !entry && <HrLoadError error={query.error} fallback="The review could not be loaded." onRetry={() => query.refetch()} />}
      {query.isError && entry && <PerfRefreshFailed onRetry={() => query.refetch()} />}
      {entry === null && <PerfNotFound />}
      {entry && <Entry key={`${entry.id}:${generation}`} entry={entry} onEntry={onEntry} reload={reload} />}
    </div>
  );
}

function firstTab(entry: HrPerfEntryView): Tab {
  if (entry.as === "SELF" && entry.can.editSelf) return "self";
  if (entry.as !== "SELF" && entry.sheet?.status !== "SUBMITTED" && (entry.can.editReview || entry.review)) return "review";
  if (entry.result) return "review";
  return entry.cycle.phases.GOALS ? "goals" : "review";
}

function Entry({ entry, onEntry, reload }: EntryProps) {
  const [params, setParams] = useSearchParams();
  const tabs: Array<{ value: Tab; label: string }> = [
    ...(entry.cycle.phases.GOALS ? [{ value: "goals" as const, label: "Goals" }] : []),
    ...(entry.cycle.phases.SELF ? [{ value: "self" as const, label: "Self review" }] : []),
    { value: "review", label: "Manager review" }
  ];
  const [initial] = useState(() => firstTab(entry));
  const tab = tabs.find((t) => t.value === params.get("tab"))?.value ?? initial;
  const [visited, setVisited] = useState<ReadonlySet<Tab>>(() => new Set([tab]));
  if (!visited.has(tab)) setVisited(new Set([...visited, tab]));
  const title = entry.as === "SELF" ? "My review" : `Review: ${entry.person.name}`;
  const description = [entry.cycle.name, entry.designation, `Due ${longDay(entry.cycle.phases.REVIEW.dueOn)}`].filter(Boolean).join(" · ");
  const hr = <HrActions entry={entry} onEntry={onEntry} reload={reload} />;
  // The open tab's own buttons sit in the page header, as on the mockup.
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const phone = usePhoneFrame();
  const target = <div ref={setSlot} className="contents" />;
  const into = (value: Tab) => (actions: ReactNode) => (value === tab && slot ? createPortal(actions, slot) : null);
  const open = (next: string) => {
    const q = new URLSearchParams(params);
    q.set("tab", next);
    setParams(q, { replace: true });
  };
  return (
    <>
      <HrPageHeader
        title={title}
        icon={Star}
        description={description}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {!phone && target}
            {hr}
          </div>
        }
      />
      <PerfSteps steps={entrySteps(entry)} />
      {entry.state !== "ACTIVE" && <p><Badge variant="secondary">{HR_PERF_ENTRY_STATE_LABELS[entry.state]}</Badge></p>}
      {entry.goalsLeftOut && <p className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm">Goals are left out of the score.</p>}
      {entry.result && <ResultCard entry={entry} onEntry={onEntry} reload={reload} />}
      <Tabs value={tab} onValueChange={open} className="grid min-w-0 gap-4">
        <HrTabsList className="h-auto w-full flex-wrap justify-start sm:w-fit">
          {tabs.map((t) => <TabsTrigger key={t.value} value={t.value} className="min-h-[44px]">{t.label}</TabsTrigger>)}
        </HrTabsList>
        {tabs.map((t) => (
          // Kept mounted once seen, so switching never throws away text.
          <TabsContent key={t.value} value={t.value} forceMount hidden={t.value !== tab} className="mt-0 min-w-0">
            {visited.has(t.value) && t.value === "goals" && (entry.sheet || entry.can.editGoals ? <HrGoalSheet key={`${entry.sheet?.status}:${entry.can.editGoals}`} entry={entry} onEntry={onEntry} reload={reload} header={into("goals")} /> : <p className="text-sm text-muted-foreground">The goals have not been sent yet.</p>)}
            {visited.has(t.value) && t.value === "self" && <HrSelfReview key={`${entry.self?.status === "SUBMITTED"}:${entry.can.editSelf}`} entry={entry} onEntry={onEntry} reload={reload} header={into("self")} />}
            {visited.has(t.value) && t.value === "review" && <HrManagerReview key={`${entry.review?.status === "SUBMITTED"}:${entry.can.editReview}`} entry={entry} onEntry={onEntry} reload={reload} header={into("review")} />}
          </TabsContent>
        ))}
      </Tabs>
      <EntryTraining entryId={entry.id} />
      {entry.ratingChanges.length > 0 && (
        <PerfCard title="Rating changes">
          <ul className="grid gap-1 text-sm">
            {entry.ratingChanges.map((c) => <li key={c.at} className="break-words">{[longDay(c.at), c.by?.name, `${c.from} to ${c.to}`, c.reason].filter(Boolean).join(" · ")}</li>)}
          </ul>
        </PerfCard>
      )}
      {entry.hrNotes && entry.hrNotes.length > 0 && (
        <PerfCard title="What HR did">
          <ul className="grid gap-1 text-sm">
            {entry.hrNotes.map((n) => <li key={n.at} className="break-words">{[longDay(n.at), HR_PERF_HR_ACTION_LABELS[n.what], n.by?.name, n.reason].filter(Boolean).join(" · ")}</li>)}
          </ul>
        </PerfCard>
      )}
      {phone && <SlotFoot>{target}</SlotFoot>}
    </>
  );
}

function readLine(at: string, comment: string): string {
  const read = `Read on ${longDay(at)}.`;
  return comment ? `${read} “${comment}”` : read;
}

function ResultCard({ entry, onEntry, reload }: EntryProps) {
  const qc = useQueryClient();
  const result = entry.result!;
  const [comment, setComment] = useState("");
  const [changed, setChanged] = useState(false);
  const action = useAction();
  // The time the shown result was published goes with it, so nobody marks as read a result they have not seen.
  const acknowledge = async () => {
    setChanged(false);
    try {
      return await hrPerfApi.act(entry.id, "acknowledge", { comment: comment.trim(), publishedAt: result.publishedAt });
    } catch (error) {
      if (errorCode(error) !== "HR_PERF_CHANGED") throw error;
      setChanged(true);
      refreshPerf(qc);
      return null;
    }
  };
  return (
    <PerfCard title={entry.as === "SELF" ? "Your result" : "Result"}>
      <p className="text-3xl font-extrabold tabular-nums">{`${result.finalRating} · ${result.finalLabel}`}</p>
      <p className="text-xs text-muted-foreground">{`Published ${longDay(result.publishedAt)}`}</p>
      {result.adjusted && <p className="text-sm">The rating was changed in calibration.</p>}
      {result.acknowledgedAt && <p className="break-words text-sm">{readLine(result.acknowledgedAt, result.acknowledgementComment)}</p>}
      {entry.can.acknowledge && (
        <div className="grid gap-2">
          <label className="grid gap-1 text-sm font-medium">
            Comment (optional)
            <Textarea rows={3} maxLength={2000} value={comment} onChange={(e) => setComment(e.target.value)} />
          </label>
          <Button
            type="button"
            className="min-h-[44px] justify-self-start"
            disabled={action.busy}
            onClick={() =>
              action.run(acknowledge, (next) => {
                if (!next) return;
                onEntry(next);
                refreshPerf(qc);
              })
            }
          >
            I have read this
          </Button>
          <p className="text-xs text-muted-foreground">It means you have read it, not that you agree.</p>
          {changed && <p role="alert" className="text-sm text-destructive">This result has changed. Read the new one, then mark it as read.</p>}
          {action.problem && <p role="alert" className="text-sm text-destructive">{action.problem}</p>}
          {action.stale && <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" onClick={() => reload()}>Load the latest</Button>}
        </div>
      )}
    </PerfCard>
  );
}

interface Reasoned {
  path: "reopen" | "leave-out" | "leave-goals-out" | "withdraw-result";
  title: string;
  action: string;
  part?: HrPerfReopenPart;
}
const REOPEN_WORDS: Record<HrPerfReopenPart, string> = { GOALS: "Reopen the goal sheet", SELF: "Reopen the self review", REVIEW: "Return the manager review" };

function HrActions({ entry, onEntry, reload }: EntryProps) {
  const qc = useQueryClient();
  const [asking, setAsking] = useState<Reasoned | null>(null);
  const action = useAction();
  const items: Reasoned[] = [
    ...entry.can.reopen.map((part) => ({ path: "reopen" as const, part, title: REOPEN_WORDS[part], action: "Reopen" })),
    ...(entry.can.leaveGoalsOut ? [{ path: "leave-goals-out" as const, title: "Leave goals out of the score", action: "Leave goals out" }] : []),
    ...(entry.can.leaveOut ? [{ path: "leave-out" as const, title: "Leave out of the cycle", action: "Leave out" }] : []),
    ...(entry.can.withdrawResult ? [{ path: "withdraw-result" as const, title: "Take the result back", action: "Take back" }] : [])
  ];
  const plan = new URLSearchParams({ person: entry.person.id, name: entry.person.name });
  if (items.length === 0 && !entry.can.startPlan) return null;
  return (
    <>
      {entry.can.startPlan && <PerfLink to={`/app/people/performance/plans?${plan.toString()}`}>Start an improvement plan</PerfLink>}
      {items.length > 0 && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" variant="outline" className="min-h-[44px]" aria-label="More actions">
              <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
              <span className="ml-1.5">More</span>
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {items.map((item) => <DropdownMenuItem key={item.title} className="min-h-[44px]" onSelect={() => { action.clear(); setAsking(item); }}>{item.title}</DropdownMenuItem>)}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {asking && (
        <PerfTextDialog
          title={asking.title}
          label="Reason"
          action={asking.action}
          busy={action.busy}
          problem={action.problem}
          onClose={() => setAsking(null)}
          onSubmit={(reason) =>
            action.run(
              () => hrPerfApi.act(entry.id, asking.path, { version: entry.version, reason, ...(asking.part ? { part: asking.part } : {}) }),
              (next) => {
                toast.success("Saved");
                setAsking(null);
                onEntry(next);
                refreshPerf(qc);
              }
            )
          }
        >
          {action.stale && <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => { setAsking(null); reload(); }}>Load the latest</Button>}
        </PerfTextDialog>
      )}
    </>
  );
}
