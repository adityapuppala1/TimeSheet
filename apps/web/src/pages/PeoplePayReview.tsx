/** /app/people/pay/reviews/:id (mockup screen 7): budget, lines, and the second person. Managers see their team only. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Clock, Download, IndianRupee, Mail, Upload } from "lucide-react";
import { useId, useState } from "react";
import { Link, useParams } from "react-router";
import { NoteBox, StepRail, Tag, WorkCard } from "../components/exit-work/exit-ui";
import { PayNotFound, Restricted } from "../components/pay/pay-ui";
import { ReviewLines } from "../components/pay/ReviewLines";
import { errorStatus } from "../components/joining/use-hr-write";
import { HrConfirmDialog, HrField, HrLoadError } from "../components/people/hr-org-ui";
import { HrPageHeader } from "../components/people/ui";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Skeleton } from "../components/ui/skeleton";
import { Textarea } from "../components/ui/textarea";
import { toast } from "../components/ui/toaster";
import { useDebouncedValue } from "../hooks/use-debounced-value";
import {
  HR_PAY_ROW_PROBLEM_TEXT,
  hrPayRoundSubmitSchema,
  type HrPayLineFilter,
  type HrPayRoundStatus,
  type HrPayRoundView
} from "@timesheet/shared";
import { monthDay, shortDay } from "../lib/hr-exit-work";
import { budgetLine, eitherName, money } from "../lib/hr-pay";
import { serverMessage } from "../lib/payroll";
import { runInBackground } from "../lib/run-in-background";
import { hrApprovalsApi } from "../services/hr-api";
import { HR_PAY_KEY, PAY_QUERY, hrPayApi } from "../services/hr-pay-api";

const roundKey = (id: string) => [...HR_PAY_KEY, "round", id] as const;
const AT: Record<HrPayRoundStatus, number> = { DRAFT: 0, WAITING: 1, APPLYING: 2, DONE: 4, CANCELLED: -1 };

export function PeoplePayReviewPage() {
  const { id = "" } = useParams();
  const q = useQuery({ queryKey: roundKey(id), queryFn: () => hrPayApi.round(id), ...PAY_QUERY });
  if (q.isLoading) return <Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading the pay review" />;
  if (errorStatus(q.error) === 404 || errorStatus(q.error) === 403) return <PayNotFound />;
  if (!q.data) return <HrLoadError error={q.error} fallback="The pay review could not be loaded." onRetry={() => q.refetch()} />;
  return <Review round={q.data} />;
}

function Budget({ round }: Readonly<{ round: HrPayRoundView }>) {
  const m = round.money!;
  const share = m.budget ? Math.min(100, (m.cost / m.budget) * 100) : 0;
  return (
    <WorkCard title="Budget for a year" badge={<Restricted />}>
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-2">
        <p className="text-2xl font-bold tabular-nums" aria-live="polite">
          {money(m.cost, round.currency)}
          {m.budget !== null && <span className="text-sm font-medium text-muted-foreground">{` of ${money(m.budget, round.currency)}`}</span>}
        </p>
        <Tag tone={m.over ? "destructive" : "success"}>{budgetLine(m, round.currency)}</Tag>
      </div>
      {m.budget !== null && (
        <div aria-hidden="true" className="h-4 rounded-sm bg-muted">
          <div className={`h-4 rounded-sm ${m.over ? "bg-destructive" : "bg-primary"}`} style={{ width: `${share}%` }} />
        </div>
      )}
      <p className="text-xs text-muted-foreground">New pay less old pay, for all raises and promotions. It warns and does not block.</p>
    </WorkCard>
  );
}

function filtersOf(round: HrPayRoundView): Array<{ value: HrPayLineFilter; label: string }> {
  const { counts } = round;
  const all: Array<{ value: HrPayLineFilter; label: string }> = [
    { value: "ALL", label: `All ${round.people}` },
    { value: "OPEN", label: `Not decided ${counts.OPEN}` },
    { value: "RAISE", label: `Raise ${counts.RAISE}` },
    { value: "PROMOTION", label: `Promotion ${counts.PROMOTION}` },
    { value: "NO_CHANGE", label: `No change ${counts.NO_CHANGE}` },
    { value: "PROBLEM", label: `Problems ${counts.problems}` }
  ];
  if (round.status === "DONE") all.push({ value: "LEFT_OUT", label: "Left out" });
  return all;
}

function blockedLine(counts: HrPayRoundView["counts"]): string {
  const parts: string[] = [];
  if (counts.OPEN > 0) parts.push(`${counts.OPEN} ${counts.OPEN === 1 ? "line is" : "lines are"} not decided`);
  if (counts.problems > 0) parts.push(`${counts.problems} ${counts.problems === 1 ? "line has" : "lines have"} a problem`);
  return parts.length ? `${parts.join(", and ")}. This must be settled first.` : "";
}

/** Why it cannot be sent yet, from the counts that every saved line brings; "" when it can. */
export function sendBlock(round: Pick<HrPayRoundView, "counts" | "ownLine" | "kind">): string {
  if (round.ownLine) return "A colleague who is not in this review changes its budget and sends it.";
  const blocked = blockedLine(round.counts);
  if (blocked) return blocked;
  if (round.counts.RAISE + round.counts.PROMOTION > 0) return "";
  return round.kind === "LOAD" ? "No pay was loaded yet, so there is nothing to approve." : "Nobody's pay changes yet, so there is nothing to approve.";
}

function approvalStep(round: HrPayRoundView) {
  if (round.approvedAt) return { id: "waiting", label: "Approved", hint: shortDay(round.approvedAt) };
  return { id: "waiting", label: "Waiting for approval", hint: round.waiting ? `Since ${monthDay(round.waiting.since)}` : undefined };
}

function Review({ round }: Readonly<{ round: HrPayRoundView }>) {
  // A manager is sent no money at all: that is how the page knows. Somebody in the review gets none either, and is told why.
  const team = round.money === null && !round.ownLine;
  const [filter, setFilter] = useState<HrPayLineFilter>("ALL");
  const [search, setSearch] = useState("");
  const q = useDebouncedValue(search.trim(), 250);
  const [problem, setProblem] = useState<string | null>(null);
  const exportLines = async () => {
    setProblem(null);
    try {
      await hrPayApi.exportLines(round.id);
    } catch (e) {
      setProblem(serverMessage(e, "Could not download the file. Try again."));
    }
  };
  const departments = round.departments.length > 0 ? round.departments.map((d) => d.name).join(", ") : "All departments";
  const description = [departments, `${round.people} ${round.people === 1 ? "person" : "people"}`, `from ${monthDay(round.effectiveFrom)} ${round.effectiveFrom.slice(0, 4)}`, round.cycle && `${round.cycle.name} ratings`].filter(Boolean).join(" · ");
  return (
    <div className="grid min-w-0 gap-4">
      <HrPageHeader
        title={round.name}
        icon={IndianRupee}
        description={team && round.proposeBy ? `Propose for your own team by ${monthDay(round.proposeBy)}.` : description}
        actions={
          <>
            {!team && <Restricted />}
            {round.can.load && (
              <Button asChild variant="outline" className="min-h-[44px]">
                <Link to={`/app/people/pay/load/${encodeURIComponent(round.id)}`}><Upload className="h-4 w-4" aria-hidden="true" />Load a file</Link>
              </Button>
            )}
            {round.can.export && (
              <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(exportLines())}>
                <Download className="h-4 w-4" aria-hidden="true" />
                Export
              </Button>
            )}
          </>
        }
      />
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      {team && <NoteBox>Your proposals go to HR. HR can change any line.</NoteBox>}
      {round.ownLine && (
        <NoteBox>
          <span className="font-semibold">You are in this pay review yourself.</span> The budget and the totals are hidden, because your own raise could be worked out from them. Your line is not listed or counted here. You can still decide the other lines.
        </NoteBox>
      )}
      {!team && round.status !== "CANCELLED" && (
        <StepRail
          label="Progress of the pay review"
          current={AT[round.status]}
          steps={[
            { id: "draft", label: "Being prepared" },
            approvalStep(round),
            { id: "applying", label: "Being applied" },
            { id: "done", label: "Done", hint: `From ${monthDay(round.effectiveFrom)}` }
          ]}
        />
      )}
      {round.status === "CANCELLED" && <NoteBox tone="warn">This pay review was cancelled. Nothing was changed by it.</NoteBox>}
      {round.overBudgetNote && round.status !== "DRAFT" && <NoteBox tone="warn"><span className="font-semibold">Over budget, because:</span> {round.overBudgetNote}</NoteBox>}
      {round.waiting && <Waiting round={round} />}
      {round.status === "DONE" && <Done round={round} />}
      {round.money && <Budget round={round} />}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <div role="group" aria-label="Show lines" className="flex min-w-0 flex-wrap gap-1 rounded-lg bg-muted p-1">
          {filtersOf(round).map((f) => (
            <button key={f.value} type="button" aria-pressed={filter === f.value} onClick={() => setFilter(f.value)} className={`focus-ring min-h-[44px] rounded-md px-3 text-sm font-medium ${filter === f.value ? "bg-card shadow-xs" : "text-muted-foreground"}`}>
              {f.label}
            </button>
          ))}
        </div>
        <Input type="search" autoComplete="off" className="min-h-[44px] w-full sm:w-56" aria-label="Search people" placeholder="Search people" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <ReviewLines key={`${filter}:${q}`} round={round} filter={filter} search={q} team={team} />
      {!team && round.status === "DRAFT" && <Send round={round} />}
    </div>
  );
}

function Waiting({ round }: Readonly<{ round: HrPayRoundView }>) {
  const qc = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const withdraw = async () => {
    setProblem(null);
    try {
      await hrApprovalsApi.cancel(round.waiting!.requestId);
      toast.success("Withdrawn.");
      await qc.invalidateQueries({ queryKey: HR_PAY_KEY });
    } catch (e) {
      setProblem(serverMessage(e, "It could not be withdrawn. Try again."));
    }
  };
  return (
    <WorkCard title={round.approvers.length > 0 ? `Waiting for ${eitherName(round.approvers)}` : "Waiting for approval"}>
      <p className="flex items-center gap-2 text-sm">
        <Clock className="h-4 w-4 shrink-0" aria-hidden="true" />
        {[round.waiting!.by ? `Sent by ${round.waiting!.by.name}` : "Sent", "lines cannot be changed now"].join(" · ")}
      </p>
      <p className="text-xs text-muted-foreground">If approving is refused because a record changed: withdraw, refresh the line, and send it again.</p>
      {round.can.withdraw && (
        <div>
          <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(withdraw())}>Withdraw</Button>
        </div>
      )}
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
    </WorkCard>
  );
}

const lineProblem = (problem: keyof typeof HR_PAY_ROW_PROBLEM_TEXT | null) => (problem === null ? "not applied." : HR_PAY_ROW_PROBLEM_TEXT[problem]);

/** Who was left out and why; the results of every line are in the table below. */
function Done({ round }: Readonly<{ round: HrPayRoundView }>) {
  const left = useQuery({ queryKey: [...HR_PAY_KEY, "lines", round.id, "LEFT_OUT", "", 1], queryFn: () => hrPayApi.lines(round.id, { filter: "LEFT_OUT", page: 1 }), ...PAY_QUERY });
  if (!left.data || left.data.total === 0) return null;
  const { items, total } = left.data;
  return (
    <NoteBox tone="warn">
      <p className="font-semibold">{`${total} ${total === 1 ? "line was" : "lines were"} left out.`}</p>
      <ul>
        {items.slice(0, 5).map((l) => <li key={l.id}>{`${l.person.name}: ${lineProblem(l.problem)}`}</li>)}
      </ul>
    </NoteBox>
  );
}

function Send({ round }: Readonly<{ round: HrPayRoundView }>) {
  const qc = useQueryClient();
  const [note, setNote] = useState(round.overBudgetNote);
  const [noteError, setNoteError] = useState<string>();
  const [problem, setProblem] = useState<string | null>(null);
  const [cancel, setCancel] = useState(false);
  const [busy, setBusy] = useState(false);
  const why = useId();
  const over = round.money?.over === true;
  const run = async (work: () => Promise<HrPayRoundView>, done: string) => {
    setProblem(null);
    setBusy(true);
    try {
      qc.setQueryData(roundKey(round.id), await work());
      toast.success(done);
    } catch (e) {
      setProblem(serverMessage(e, "That did not go through. Try again."));
      runInBackground(qc.invalidateQueries({ queryKey: roundKey(round.id) }));
    } finally {
      setBusy(false);
    }
  };
  const submit = () => {
    if (over && !note.trim()) return setNoteError("Say why it is over the budget.");
    const parsed = hrPayRoundSubmitSchema.safeParse({ seen: round.seen, overBudgetNote: over ? note : "" });
    if (!parsed.success) return setNoteError(parsed.error.issues[0].message);
    setNoteError(undefined);
    runInBackground(run(() => hrPayApi.submit(round.id, parsed.data), "Sent for approval."));
  };
  const blocked = sendBlock(round);
  const askable = round.can.ask && round.counts.OPEN > 0;
  return (
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-2">
      <WorkCard title="Send for approval">
        {over && (
          <HrField label="Why is it over the budget?" required help="The approver reads this first." error={noteError}>
            {(p) => <Textarea {...p} rows={3} maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
          </HrField>
        )}
        {blocked && <p id={why} className="text-sm text-muted-foreground">{blocked}</p>}
        {round.askedAt && <p className="text-xs text-muted-foreground">{`The managers were asked on ${monthDay(round.askedAt)}.`}</p>}
        {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
        <div className="flex flex-wrap gap-2">
          <Button className="min-h-[44px]" disabled={busy || blocked !== ""} aria-describedby={blocked ? why : undefined} onClick={submit}>
            <ArrowRight className="h-4 w-4" aria-hidden="true" />
            Send for approval
          </Button>
          {askable && (
            <Button variant="outline" className="min-h-[44px]" disabled={busy} onClick={() => runInBackground(run(() => hrPayApi.ask(round.id, round.seen), "Managers were asked."))}>
              <Mail className="h-4 w-4" aria-hidden="true" />
              Ask the managers
            </Button>
          )}
          {round.can.cancel && (
            <Button variant="outline" className="min-h-[44px] text-destructive" disabled={busy} onClick={() => setCancel(true)}>Cancel review</Button>
          )}
        </div>
      </WorkCard>
      <WorkCard title="Who will approve">
        <ol className="grid gap-3 text-sm">
          <li><p className="font-semibold">{round.approvers.length > 0 ? eitherName(round.approvers) : "Nobody can approve it as it is now"}</p><p className="text-xs text-muted-foreground">Not anyone in this review, who prepared it, or who wrote a line in it.</p></li>
          <li><p className="font-semibold">{`Applied from ${monthDay(round.effectiveFrom)}`}</p><p className="text-xs text-muted-foreground">A line is left out if the person left or their pay changed meanwhile.</p></li>
        </ol>
      </WorkCard>
      <HrConfirmDialog
        open={cancel}
        title="Cancel this pay review?"
        body="Its proposals will not be applied."
        action="Cancel review"
        onClose={() => setCancel(false)}
        onConfirm={() => {
          setCancel(false);
          runInBackground(run(() => hrPayApi.cancel(round.id, round.seen), "Pay review cancelled."));
        }}
      />
    </div>
  );
}
