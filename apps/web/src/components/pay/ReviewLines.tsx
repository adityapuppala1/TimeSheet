/** The lines of one pay review: a decision, a raise in percent and the new total. A line is saved when it is complete. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Percent, Save } from "lucide-react";
import { useEffect, useRef, useState, type ComponentProps } from "react";
import { Link } from "react-router";
import { PersonAvatar } from "../attendance/attendance-ui";
import { Tag } from "../exit-work/exit-ui";
import { HrLoadError, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { Pager } from "../../pages/ExitWork";
import {
  HR_PAY_DECISION_LABELS,
  HR_PAY_PAGE_SIZE,
  HR_PAY_ROW_PROBLEM_TEXT,
  hrPayBulkSchema,
  hrPayDecisions,
  hrPayProposalSchema,
  hrRaisePay,
  type HrPayDecision,
  type HrPayLineFilter,
  type HrPayLineSaved,
  type HrPayProposalInput,
  type HrPayRoundLine,
  type HrPayRoundLines,
  type HrPayRoundView
} from "@timesheet/shared";
import { monthDay } from "../../lib/hr-exit-work";
import { money, raiseHundredths } from "../../lib/hr-pay";
import { serverMessage } from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import { HR_ORG_KEY, hrOrgApi } from "../../services/hr-org-api";
import { HR_PAY_KEY, PAY_QUERY, hrPayApi } from "../../services/hr-pay-api";
import { RTable, type Column } from "./pay-ui";

/**
 * The percent of one line, saved when the field is left. A field that is taken away while somebody types in it (a tablet is turned, and the
 * table becomes cards) gets no blur: it is saved then as well, or the screen would show a raise the server does not have.
 */
function RaiseField({ onLeave, onChange, ...props }: Readonly<{ onLeave: () => void } & ComponentProps<typeof Input>>) {
  const typing = useRef(false);
  const leave = useRef(onLeave);
  useEffect(() => {
    leave.current = onLeave;
  });
  useEffect(
    () => () => {
      if (typing.current) leave.current();
    },
    []
  );
  const left = () => {
    typing.current = false;
    onLeave();
  };
  return (
    <Input
      {...props}
      onChange={(e) => {
        typing.current = true;
        onChange?.(e);
      }}
      onBlur={left}
      onKeyDown={(e) => e.key === "Enter" && left()}
    />
  );
}

interface Draft {
  decision: HrPayDecision;
  percent: string;
  designationId: string;
}

const percentOf = (l: HrPayRoundLine) => (l.change === null || l.change <= 0 ? "" : String(l.change / 100));
const savedDraft = (l: HrPayRoundLine): Draft => ({ decision: l.decision, percent: percentOf(l), designationId: l.newDesignation?.id ?? "" });
const raises = (d: HrPayDecision) => d === "RAISE" || d === "PROMOTION";

/** The pay a draft stands for. An untouched percent keeps the stored parts, which need not have grown evenly. */
function draftPay(line: HrPayRoundLine, draft: Draft) {
  if (line.pay && draft.percent === percentOf(line)) return line.pay;
  const hundredths = raiseHundredths(draft.percent);
  return hundredths === null || !line.current ? null : hrRaisePay(line.current.pay, hundredths);
}

/** null while something is still to be chosen: nothing is sent. */
export function proposalOf(line: HrPayRoundLine, draft: Draft): HrPayProposalInput | null {
  const pay = raises(draft.decision) ? draftPay(line, draft) : null;
  const parsed = hrPayProposalSchema.safeParse({ seen: line.seen, decision: draft.decision, pay, designationId: draft.decision === "PROMOTION" ? draft.designationId || null : null, note: line.note });
  return parsed.success ? parsed.data : null;
}

/** Only a manager is sent such a line: what starts later is not shown before its day. */
const hiddenText = (round: HrPayRoundView) => (round.status === "DRAFT" || round.status === "WAITING" ? "HR decides this line." : `Shown from ${monthDay(round.effectiveFrom)}.`);

function LineResult({ line, round }: Readonly<{ line: HrPayRoundLine; round: HrPayRoundView }>) {
  if (line.hidden) return <span className="text-muted-foreground">{hiddenText(round)}</span>;
  if (line.applied) {
    const promoted = line.decision === "PROMOTION" && line.newDesignation;
    return (
      <>
        <Tag tone="success">Applied</Tag>
        {promoted && <p className="text-xs">{`Designation set to ${line.newDesignation?.name}. Check the position.`}</p>}
      </>
    );
  }
  if (line.decision === "NO_CHANGE") return <Tag tone="muted">No change</Tag>;
  return (
    <>
      <Tag tone="warning">Left out</Tag>
      {line.problem && <p className="text-xs">{HR_PAY_ROW_PROBLEM_TEXT[line.problem]}</p>}
    </>
  );
}
const resultColumn = (round: HrPayRoundView): Column<HrPayRoundLine> => ({ head: "Result", cell: (l) => <LineResult line={l} round={round} /> });

function PayNow({ line }: Readonly<{ line: HrPayRoundLine }>) {
  if (line.current) return <span className="tabular-nums">{money(line.current.total, line.current.pay.currency)}</span>;
  return <span className="text-muted-foreground">{line.hidden ? "-" : "No pay record"}</span>;
}

export function ReviewLines({ round, filter, search, team }: Readonly<{ round: HrPayRoundView; filter: HrPayLineFilter; search: string; team: boolean }>) {
  const qc = useQueryClient();
  const [page, setPage] = useState(1);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [problems, setProblems] = useState<Record<string, string>>({});
  const [percent, setPercent] = useState("");
  const [percentError, setPercentError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = [...HR_PAY_KEY, "lines", round.id, filter, search, page] as const;
  const list = useQuery({ queryKey: key, queryFn: () => hrPayApi.lines(round.id, { filter, page, ...(search ? { q: search } : {}) }), ...PAY_QUERY });
  const promoting = round.can.lines;
  const org = useQuery({ queryKey: HR_ORG_KEY, queryFn: hrOrgApi.get, enabled: promoting, retry: false });
  const designations = org.data?.designations.filter((d) => !d.archived) ?? [];
  if (list.isLoading) return <Skeleton className="h-48 w-full" aria-busy="true" aria-label="Loading the lines" />;
  if (!list.data) return <HrLoadError error={list.error} fallback="The lines could not be loaded." onRetry={() => list.refetch()} />;
  const { items, total } = list.data;
  const draftOf = (l: HrPayRoundLine) => drafts[l.id] ?? savedDraft(l);

  const took = (saved: HrPayLineSaved) => {
    qc.setQueryData<HrPayRoundLines>(key, (now) => now && { ...now, items: now.items.map((l) => (l.id === saved.line.id ? saved.line : l)) });
    tookRound(saved.round);
    setDrafts((all) => Object.fromEntries(Object.entries(all).filter(([id]) => id !== saved.line.id)));
  };
  const tookRound = (saved: HrPayLineSaved["round"]) => qc.setQueryData<HrPayRoundView>([...HR_PAY_KEY, "round", round.id], (now) => now && { ...now, ...saved });
  /** A refusal keeps the choice on screen and reads the line again for its new version. */
  const send = async (line: HrPayRoundLine, write: () => Promise<HrPayLineSaved>): Promise<boolean> => {
    setProblems((all) => ({ ...all, [line.id]: "" }));
    try {
      took(await write());
      return true;
    } catch (e) {
      setProblems((all) => ({ ...all, [line.id]: serverMessage(e, "This line was not saved. Try again.") }));
      runInBackground(qc.invalidateQueries({ queryKey: key }));
      return false;
    }
  };
  const save = async (line: HrPayRoundLine, draft: Draft) => {
    const body = proposalOf(line, draft);
    if (!body || JSON.stringify(draft) === JSON.stringify(savedDraft(line))) return;
    await send(line, () => hrPayApi.saveLine(round.id, line.id, body));
  };
  const change = (line: HrPayRoundLine, patch: Partial<Draft>, now: boolean) => {
    const draft = { ...draftOf(line), ...patch };
    setDrafts((all) => ({ ...all, [line.id]: draft }));
    if (now) runInBackground(save(line, draft));
  };
  /** All of the review's undecided lines at once, on every page of the list. */
  const raiseUndecided = async () => {
    const hundredths = raiseHundredths(percent);
    if (hundredths === null) return setPercentError("Enter a percent above 0, with two decimals at most.");
    const parsed = hrPayBulkSchema.safeParse({ kind: "RAISE_OPEN", hundredths });
    if (!parsed.success) return setPercentError(parsed.error.issues[0].message);
    setPercentError(null);
    setBusy(true);
    try {
      const { saved, skipped, round: next } = await hrPayApi.saveLines(round.id, parsed.data);
      tookRound(next);
      const raised = new Set(items.filter((l) => l.decision === "OPEN").map((l) => l.id));
      setDrafts((all) => Object.fromEntries(Object.entries(all).filter(([id]) => !raised.has(id))));
      await qc.invalidateQueries({ queryKey: [...HR_PAY_KEY, "lines", round.id] });
      toast.success(`${saved} ${saved === 1 ? "line" : "lines"} raised.`, skipped > 0 ? { description: skipped === 1 ? "1 line could not be raised and is left as it is." : `${skipped} lines could not be raised and are left as they are.` } : undefined);
    } catch (e) {
      setPercentError(serverMessage(e, "Nothing was raised. Try again."));
    } finally {
      setBusy(false);
    }
  };
  const saveAll = async () => {
    for (const line of items) if (drafts[line.id]) await save(line, drafts[line.id]);
    toast.success("Saved.");
  };

  const columns: Column<HrPayRoundLine>[] = [
    {
      head: "Person",
      cell: (l) => (
        <span className="flex items-center gap-2 max-md:justify-end">
          <PersonAvatar name={l.person.name} avatarUrl={l.person.avatarUrl} className="h-8 w-8" />
          <span className="min-w-0 text-left">
            <span className="block font-medium">{l.person.name}</span>
            <span className="block break-words text-xs text-muted-foreground">{[l.designation, l.employeeCode].filter(Boolean).join(" · ")}</span>
          </span>
        </span>
      )
    },
    { head: "Now a year", right: true, cell: (l) => <PayNow line={l} /> },
    {
      head: "Rating",
      cell: (l) => (
        <>
          {l.rating ?? "-"}
          {l.promotionSuggested && <p className="text-xs text-muted-foreground">Promotion suggested</p>}
        </>
      )
    },
    {
      head: "Decision",
      cell: (l) => {
        if (l.hidden) return <span className="text-muted-foreground">{hiddenText(round)}</span>;
        const draft = draftOf(l);
        if (l.problem && !l.can.edit) {
          return (
            <>
              <Tag tone="warning">Problem</Tag>
              <p className="text-xs">{HR_PAY_ROW_PROBLEM_TEXT[l.problem]}</p>
            </>
          );
        }
        return (
          <div className="grid gap-1">
            {l.can.edit ? (
              <select className={HR_SELECT_CLASS} aria-label={`Decision for ${l.person.name}`} value={draft.decision} onChange={(e) => change(l, { decision: e.target.value as HrPayDecision }, true)}>
                {hrPayDecisions.map((d) => <option key={d} value={d}>{HR_PAY_DECISION_LABELS[d]}</option>)}
              </select>
            ) : (
              <span>{HR_PAY_DECISION_LABELS[l.decision]}</span>
            )}
            {l.can.edit && draft.decision === "PROMOTION" && (
              <select className={HR_SELECT_CLASS} aria-label={`New designation for ${l.person.name}`} value={draft.designationId} onChange={(e) => change(l, { designationId: e.target.value }, true)}>
                <option value="">Choose the new designation</option>
                {designations.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            )}
            {!l.can.edit && l.newDesignation && <p className="text-xs text-muted-foreground">{`New: ${l.newDesignation.name}`}</p>}
            {l.problem && <p className="text-xs text-warning-ink">{HR_PAY_ROW_PROBLEM_TEXT[l.problem]}</p>}
            {l.basicOk === false && <p className="text-xs text-warning-ink">Basic pay is under your share.</p>}
            {l.can.refresh && (
              <Button variant="outline" className="min-h-[44px]" aria-label={`Refresh the line of ${l.person.name}`} onClick={() => runInBackground(send(l, () => hrPayApi.refreshLine(round.id, l.id, l.seen)))}>
                Refresh
              </Button>
            )}
            {problems[l.id] && <p role="alert" className="text-xs text-destructive">{problems[l.id]}</p>}
          </div>
        );
      }
    },
    {
      head: "Raise %",
      right: true,
      cell: (l) => {
        const draft = draftOf(l);
        if (!l.can.edit) return percentOf(l);
        return (
          <RaiseField
            className="ml-auto min-h-[44px] w-24 text-right"
            inputMode="decimal"
            autoComplete="off"
            aria-label={`Raise percent for ${l.person.name}`}
            disabled={!raises(draft.decision) && draft.decision !== "OPEN"}
            value={draft.percent}
            onChange={(e) => change(l, { percent: e.target.value, decision: draft.decision === "OPEN" ? "RAISE" : draft.decision }, false)}
            onLeave={() => runInBackground(save(l, draftOf(l)))}
          />
        );
      }
    },
    {
      head: "New a year",
      right: true,
      cell: (l) => {
        const draft = draftOf(l);
        const pay = raises(draft.decision) ? draftPay(l, draft) : null;
        if (pay) return <span className="font-semibold tabular-nums">{money(pay.lines.reduce((n, x) => n + x.amount, 0), pay.currency)}</span>;
        if (draft.decision === "NO_CHANGE" && l.current) return <span className="font-semibold tabular-nums">{money(l.current.total, l.current.pay.currency)}</span>;
        // Adding a record is for HR; a manager would only find a page that is not there.
        if (!l.current && !team) return <Button asChild variant="outline" className="min-h-[44px]"><Link to={`/app/people/pay/${encodeURIComponent(l.person.id)}`} aria-label={`Add pay for ${l.person.name}`}>Add pay</Link></Button>;
        return "-";
      }
    }
  ];

  const shown = round.status === "DONE" ? [columns[0], resultColumn(round)] : columns;
  return (
    <div className="grid min-w-0 gap-3">
      {!team && round.can.lines && round.kind === "REVIEW" && (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Input className="min-h-[44px] w-28 text-right" inputMode="decimal" autoComplete="off" aria-label="Raise undecided by percent" value={percent} onChange={(e) => setPercent(e.target.value)} />
          <Button variant="outline" className="min-h-[44px]" disabled={busy} onClick={() => runInBackground(raiseUndecided())}>
            <Percent className="h-4 w-4" aria-hidden="true" />
            Raise undecided by this %
          </Button>
          {percentError && <p role="alert" className="text-sm text-destructive">{percentError}</p>}
        </div>
      )}
      <section aria-label={team ? "My team" : "People in this review"} className="min-w-0 rounded-xl border border-border bg-card p-3 shadow-xs">
        {team && <h2 className="text-base font-semibold">My team</h2>}
        {items.length === 0 ? <p className="text-sm text-muted-foreground">No lines match.</p> : <RTable label="Pay review lines" columns={shown} rows={items} keyOf={(l) => l.id} all />}
      </section>
      {team && (
        <div>
          <Button className="min-h-[44px]" onClick={() => runInBackground(saveAll())}>
            <Save className="h-4 w-4" aria-hidden="true" />
            Save proposals
          </Button>
        </div>
      )}
      {total > HR_PAY_PAGE_SIZE && <Pager page={page} total={total} size={HR_PAY_PAGE_SIZE} onPage={setPage} />}
    </div>
  );
}
