/** /app/exit-work/:exitId/handover (mockup screen 2). Nothing moves until somebody presses Hand over. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, Briefcase, CalendarDays, Check, Circle, CircleCheck, ListChecks, Lock, Save, Sparkles, UserCheck, Wand2 } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router";
import {
  type HrOrgPerson,
  HR_HANDOVER_DRAFT_MAX,
  HR_HANDOVER_KIND_LABELS,
  hrHandoverKinds,
  hrHandoverSaveSchema,
  type HrHandoverApplyResult,
  type HrHandoverDraftInput,
  type HrHandoverKind,
  type HrHandoverRow,
  type HrHandoverView
} from "@timesheet/shared";
import { NoteBox, PersonHeader, WorkCard } from "../components/exit-work/exit-ui";
import { HandoverRows } from "../components/exit-work/HandoverRows";
import { errorStatus } from "../components/joining/use-hr-write";
import { HrLoadError } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, HrStatTile, HrTabsList } from "../components/people/ui";
import { Button } from "../components/ui/button";
import { Skeleton } from "../components/ui/skeleton";
import { Tabs, TabsContent, TabsTrigger } from "../components/ui/tabs";
import { toast } from "../components/ui/toaster";
import { daysBetween, exitMessage, leaverLine, monthDay } from "../lib/hr-exit-work";
import { applyItems, canTick, changedRows, chunks, editOf, rowKey, type HandoverEdit, type HandoverEdits } from "../lib/hr-handover";
import { runInBackground } from "../lib/run-in-background";
import { hrExitWorkApi, hrExitWorkKey, hrHandoverKey, refreshExitWork } from "../services/hr-exit-work-api";
import { useAuthStore } from "../store/auth";

export function ExitHandoverPage() {
  const { exitId = "" } = useParams();
  const q = useQuery({ queryKey: hrHandoverKey(exitId), queryFn: () => hrExitWorkApi.handover(exitId), retry: false, refetchOnWindowFocus: false });
  const me = useAuthStore((s) => s.user?.id);
  if (q.isLoading) return <Skeleton className="h-64 w-full" aria-busy="true" aria-label="Loading the handover list" />;
  if (errorStatus(q.error) === 404 || errorStatus(q.error) === 403) {
    return <HrEmptyState icon={Lock} title="We could not find this page" description="It may not exist, or you may not have access to it. Both look the same on purpose." action={<Button asChild variant="outline" className="min-h-[44px]"><Link to="/app/my-work">Go to my work</Link></Button>} />;
  }
  if (!q.data) return <HrLoadError error={q.error} fallback="The handover list could not be loaded. Nothing was changed." onRetry={() => q.refetch()} />;
  return <Handover view={q.data} own={q.data.person.id === me} />;
}

/** The line under the name. HR and managers read the exit too, for the department and the way back. */
function useLeaverFacts(view: HrHandoverView, own: boolean) {
  const work = useQuery({ queryKey: hrExitWorkKey(view.exitId), queryFn: () => hrExitWorkApi.work(view.exitId), retry: false, enabled: !own });
  return {
    line: leaverLine({ ...view, department: work.data?.department }),
    hr: work.data?.hr === true
  };
}

/** The fourth figure: how long is left, or how long ago they left. */
function LastDayTile({ today, lastDay }: Readonly<{ today: string; lastDay: string }>) {
  const left = daysBetween(today, lastDay);
  const icon = <CalendarDays className="h-4 w-4" />;
  if (left < 0) return <HrStatTile label="Days since last day" value={-left} icon={icon} hint={`left on ${monthDay(lastDay)}`} />;
  return <HrStatTile label="Days left" value={left} icon={icon} hint={`last day ${monthDay(lastDay)}${left === 1 ? ", Tomorrow" : ""}`} />;
}

function Handover({ view, own }: Readonly<{ view: HrHandoverView; own: boolean }>) {
  const qc = useQueryClient();
  const facts = useLeaverFacts(view, own);
  const [edits, setEdits] = useState<HandoverEdits>({});
  const [names, setNames] = useState<Record<string, string>>({});
  const [chosen, setChosen] = useState<ReadonlySet<string>>(new Set());
  const [drafted, setDrafted] = useState<ReadonlySet<string>>(new Set());
  const [source, setSource] = useState("");
  const [failed, setFailed] = useState<HrHandoverApplyResult["failed"]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<HrHandoverKind>(() => hrHandoverKinds.find((k) => view.rows.some((r) => r.kind === k)) ?? "TICKET");
  const rows = view.rows;
  const changed = changedRows(rows, edits);
  const toHand = applyItems(rows.map((r) => ({ ...r, can: { ...r.can, apply: canTick(r, edits, view.can.apply) }, newOwner: newOwnerOf(r, edits), seen: r.seen || (edits[rowKey(r)] ? 1 : 0) })), chosen).length;
  const left = rows.some((r) => r.state === "OPEN" || r.state === "PLANNED");

  const onEdit = (row: HrHandoverRow, edit: HandoverEdit, person?: HrOrgPerson) => {
    if (person) setNames((all) => ({ ...all, [person.id]: person.name }));
    setEdits((all) => ({ ...all, [rowKey(row)]: edit }));
  };
  const onChoose = (row: HrHandoverRow, on: boolean) =>
    setChosen((all) => {
      const next = new Set(all);
      if (on) next.add(rowKey(row));
      else next.delete(rowKey(row));
      return next;
    });
  const suggest = () => {
    const next = { ...edits };
    for (const row of rows) if (row.suggested && row.can.plan && !row.why && !editOf(row, edits).newOwnerId) next[rowKey(row)] = { ...editOf(row, edits), newOwnerId: row.suggested.id };
    setEdits(next);
  };

  /** Saves what was changed; null when it was refused, with what was typed kept. */
  const saveChanges = async (): Promise<HrHandoverView | null> => {
    let latest = view;
    for (const items of chunks(changed)) {
      const parsed = hrHandoverSaveSchema.safeParse({ items });
      if (!parsed.success) {
        setProblem(parsed.error.issues[0].message);
        return null;
      }
      latest = await hrExitWorkApi.saveHandover(view.exitId, parsed.data);
    }
    return latest;
  };
  const act = async (work: () => Promise<void>) => {
    setBusy(true);
    setProblem(null);
    try {
      await work();
      refreshExitWork(qc);
    } catch (e) {
      setProblem(exitMessage(e));
      runInBackground(qc.invalidateQueries({ queryKey: hrHandoverKey(view.exitId) }));
    } finally {
      setBusy(false);
    }
  };
  const save = () =>
    act(async () => {
      const next = await saveChanges();
      if (!next) return;
      qc.setQueryData(hrHandoverKey(view.exitId), next);
      setEdits({});
      setDrafted(new Set());
      toast.success(own ? "Saved. Your manager can now hand over." : "Plan saved.");
    });
  const handOver = () =>
    act(async () => {
      const saved = await saveChanges();
      if (!saved) return;
      const items = applyItems(saved.rows, chosen);
      if (items.length === 0) return setProblem("Choose a new owner for the selected lines first.");
      const result = await hrExitWorkApi.apply(view.exitId, { items });
      qc.setQueryData(hrHandoverKey(view.exitId), result.view);
      setFailed(result.failed);
      setEdits({});
      setDrafted(new Set());
      setChosen(new Set(result.failed.map(rowKey)));
      if (result.done > 0) toast.success(`${result.done} ${result.done === 1 ? "line" : "lines"} handed over.`);
    });
  const draft = () =>
    act(async () => {
      const wanted = rows.filter((r) => (r.kind === "TICKET" || r.kind === "PROJECT") && r.can.plan && !editOf(r, edits).note && r.title !== null);
      if (wanted.length === 0) return setProblem("Every ticket and project you can open already has a note.");
      const items = wanted.slice(0, HR_HANDOVER_DRAFT_MAX).map((r) => ({ kind: r.kind, itemId: r.itemId })) as HrHandoverDraftInput["items"];
      const result = await hrExitWorkApi.draft(view.exitId, { items });
      const next = { ...edits };
      const marked = new Set(drafted);
      for (const note of result.notes) {
        const row = rows.find((r) => r.kind === note.kind && r.itemId === note.itemId);
        if (!row) continue;
        next[rowKey(row)] = { ...editOf(row, edits), note: note.note };
        marked.add(rowKey(row));
      }
      setEdits(next);
      setDrafted(marked);
      setSource(result.source);
    });
  const discard = () => {
    const next = { ...edits };
    for (const row of rows) if (drafted.has(rowKey(row))) next[rowKey(row)] = { ...editOf(row, edits), note: row.note };
    setEdits(next);
    setDrafted(new Set());
  };

  const header = (
    <HrPageHeader
      title={own ? "My handover list" : `Handover: ${view.person.name}`}
      icon={ListChecks}
      description={own ? "Suggest who takes over; your manager moves the work." : "Choose a new owner for each open item. Nothing moves until you press Hand over."}
    />
  );
  if (!left) {
    return (
      <div className="grid min-w-0 gap-5">
        {header}
        <PersonHeader person={view.person} line={facts.line} />
        <HrEmptyState icon={CircleCheck} title="Nothing is left to hand over" description={`${view.person.name} has no open tickets, projects, team members or approvals.`} action={facts.hr ? <Button asChild className="min-h-[44px]"><Link to={`/app/people/exits/${encodeURIComponent(view.exitId)}`}>Back to the exit</Link></Button> : undefined} />
      </div>
    );
  }
  return (
    <div className="grid min-w-0 gap-4">
      {header}
      {failed.length > 0 && (
        <NoteBox tone="warn" role="alert">
          <p className="font-semibold">{`${failed.length} ${failed.length === 1 ? "line was" : "lines were"} not handed over.`}</p>
          <ul>
            {failed.map((f) => {
              const row = rows.find((r) => rowKey(r) === rowKey(f));
              return <li key={rowKey(f)}>{`${row?.code ?? row?.title ?? HR_HANDOVER_KIND_LABELS[f.kind]}: ${f.message}`}</li>;
            })}
          </ul>
        </NoteBox>
      )}
      <PersonHeader person={view.person} line={facts.line}>
        <div className="grid min-w-0 grid-cols-2 gap-3 lg:grid-cols-4">
          <HrStatTile label="No new owner" value={view.counts.open} icon={<Circle className="h-4 w-4" />} hint="still open" />
          <HrStatTile label="New owner chosen" value={view.counts.planned} icon={<UserCheck className="h-4 w-4" />} hint="saved, not moved yet" />
          <HrStatTile label="Handed over" value={view.counts.done} icon={<Check className="h-4 w-4" />} hint="already moved" />
          <LastDayTile today={view.today} lastDay={view.lastWorkingDate} />
        </div>
      </PersonHeader>
      <Tabs value={tab} onValueChange={(v) => setTab(v as HrHandoverKind)}>
        <HrTabsList className="h-auto w-full flex-wrap justify-start">
          {hrHandoverKinds.map((k) => (
            <TabsTrigger key={k} value={k} className="min-h-[44px]">
              {`${HR_HANDOVER_KIND_LABELS[k]} ${rows.filter((r) => r.kind === k).length}${view.more.includes(k) ? "+" : ""}`}
            </TabsTrigger>
          ))}
        </HrTabsList>
        <div className="my-3 flex min-w-0 flex-wrap gap-2">
          {view.can.plan && (
            <Button variant="outline" className="min-h-[44px]" disabled={busy} onClick={suggest}>
              <Wand2 className="h-4 w-4" aria-hidden="true" />
              Use suggested
            </Button>
          )}
          {view.can.draft && (
            <Button variant="outline" className="min-h-[44px]" disabled={busy} onClick={() => runInBackground(draft())}>
              <Sparkles className="h-4 w-4" aria-hidden="true" />
              Draft notes
            </Button>
          )}
          {view.can.apply && (
            <Button className="min-h-[44px]" disabled={busy || toHand === 0} onClick={() => runInBackground(handOver())}>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
              {`Hand over ${toHand} selected`}
            </Button>
          )}
          {view.can.plan && (!view.can.apply || changed.length > 0) && (
            <Button variant={view.can.apply ? "outline" : "default"} className="min-h-[44px]" disabled={busy || changed.length === 0} onClick={() => runInBackground(save())}>
              <Save className="h-4 w-4" aria-hidden="true" />
              {own ? "Save my plan" : "Save plan"}
            </Button>
          )}
        </div>
        {problem && <p role="alert" className="mb-3 text-sm text-destructive">{problem}</p>}
        {drafted.size > 0 && (
          <div className="mb-3">
            <NoteBox>
              <p>{`${drafted.size} ${drafted.size === 1 ? "note" : "notes"} drafted by AI. Each is marked “AI draft” under its line. Read and edit them, then save.`}</p>
              <p className="text-xs text-muted-foreground">{`${source} It does not choose the new owner.`}</p>
              <Button variant="outline" className="mt-2 min-h-[44px]" onClick={discard}>Discard drafts</Button>
            </NoteBox>
          </div>
        )}
        <TabsContent value={tab}>
          <WorkCard title={HR_HANDOVER_KIND_LABELS[tab]}>
            {rows.some((r) => r.kind === tab) ? (
              <HandoverRows exitId={view.exitId} mayApply={view.can.apply} rows={rows.filter((r) => r.kind === tab)} edits={edits} names={names} chosen={chosen} drafted={drafted} onEdit={onEdit} onChoose={onChoose} />
            ) : (
              <p className="text-sm text-muted-foreground">Nothing open here.</p>
            )}
            {view.more.includes(tab) && <p className="text-xs text-muted-foreground">There are more than are listed. Hand some over to see the rest.</p>}
          </WorkCard>
        </TabsContent>
      </Tabs>
      {view.namedIn.length > 0 && (
        <WorkCard title="Also named in">
          <ul className="grid min-w-0 divide-y divide-border">
            {view.namedIn.map((n) => (
              <li key={`${n.label}:${n.link ?? ""}`} className="flex min-w-0 flex-wrap items-center justify-between gap-2 py-2">
                <span className="flex min-w-0 items-center gap-2 text-sm">
                  <Briefcase className="h-4 w-4 shrink-0" aria-hidden="true" />
                  <span className="break-words">{n.label}</span>
                </span>
                {n.link && (
                  <Button asChild variant="outline" className="min-h-[44px]">
                    <Link to={n.link} aria-label={`Open ${n.label}`}>Open</Link>
                  </Button>
                )}
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">These are changed where they live.</p>
        </WorkCard>
      )}
    </div>
  );
}

/** What the row would hand to, with the choice on screen: it is saved before anything moves. */
function newOwnerOf(row: HrHandoverRow, edits: HandoverEdits): HrOrgPerson | null {
  const id = editOf(row, edits).newOwnerId;
  return id ? { id, name: "", avatarUrl: null, active: true } : null;
}
