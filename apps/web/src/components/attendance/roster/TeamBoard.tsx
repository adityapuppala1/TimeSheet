/**
 * The planner's week: unsaved cells are kept here, per team and week, so that moving away or a refusal loses nothing.
 * Save draft keeps them on the server, for the planner only. Publish saves first, then publishes.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, CircleCheck, Copy, Lock, Pencil, Save, TriangleAlert, Users, Users2 } from "lucide-react";
import { useState } from "react";
import { ROSTER_MAX_PEOPLE, rosterAddDays, rosterWarnings, type RosterBoard, type RosterWarning } from "@timesheet/shared";
import { ROSTER_KEY, rosterApi } from "../../../lib/roster-api";
import { refusalCode } from "../../../lib/hr-interviews";
import { serverMessage } from "../../../lib/payroll";
import { runInBackground } from "../../../lib/run-in-background";
import { HrConfirmDialog, HrLoadError, HR_CARD_CLASS } from "../../people/hr-org-ui";
import { HrEmptyState } from "../../people/ui";
import { Badge } from "../../ui/badge";
import { Button } from "../../ui/button";
import { Skeleton } from "../../ui/skeleton";
import { toast } from "../../ui/toaster";
import { BoardGrid, cellDomId } from "./BoardGrid";
import { NeedsSheet, PublishSheet } from "./BoardSheets";
import { applyEdits, cellKey, countDays, dayText, plural, publishChanges, usableEdits, warningText, type CellEdit, type Edits } from "./logic";

type Sheet = "needs" | "publish" | "discard" | "clear" | null;

export interface TeamBoardProps {
  managerId: string;
  week: string;
  /** Unsaved cells of every team and week the planner has touched. */
  store: [Record<string, Edits>, (next: (all: Record<string, Edits>) => Record<string, Edits>) => void];
}

/** The draft cells that put last week's plan on the open days of this week. */
function copiedFrom(before: RosterBoard, board: RosterBoard): CellEdit[] {
  const shifts = new Set(board.shifts.map((s) => s.id));
  return board.people.flatMap((person) => {
    const source = before.people.find((p) => p.id === person.id);
    return person.days.flatMap((day, i): CellEdit[] => {
      const old = source?.days[i];
      if (!old || day.locked) return [];
      const base = { personId: person.id, date: day.date };
      const cell = old.draft ?? (old.published ? { kind: old.published.kind, shiftId: old.published.kind === "SHIFT" ? old.published.shift.id : null } : { kind: "USUAL" as const, shiftId: null });
      // A shift that has been removed since cannot be copied.
      if (cell.kind === "SHIFT" && !shifts.has(cell.shiftId ?? "")) return [];
      return [{ ...base, kind: cell.kind, shiftId: cell.shiftId }];
    });
  });
}

export function TeamBoard({ managerId, week, store }: Readonly<TeamBoardProps>) {
  const qc = useQueryClient();
  const key = [...ROSTER_KEY, "board", managerId, week];
  const query = useQuery({ queryKey: key, queryFn: () => rosterApi.board(managerId, week), retry: false, refetchOnWindowFocus: false });
  const [all, setAll] = store;
  const slot = `${managerId}|${week}`;
  const edits = all[slot] ?? {};
  const [sheet, setSheet] = useState<Sheet>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [stale, setStale] = useState(false);
  const [told, setTold] = useState<string | null>(null);

  const setEdits = (next: (e: Edits) => Edits) => setAll((a) => ({ ...a, [slot]: next(a[slot] ?? {}) }));
  const edit = (cells: CellEdit[]) => {
    setTold(null);
    setEdits((e) => ({ ...e, ...Object.fromEntries(cells.map((c) => [cellKey(c.personId, c.date), c])) }));
  };
  const accept = (board: RosterBoard) => {
    qc.setQueryData(key, board);
    setEdits(() => ({}));
    setProblem(null);
    setStale(false);
    runInBackground(qc.invalidateQueries({ queryKey: [...ROSTER_KEY, "teams"] }));
  };
  const refused = (err: unknown) => {
    if (refusalCode(err) === "ROSTER_CHANGED") setStale(true);
    setProblem(serverMessage(err, "Could not save. Try again."));
  };

  /** Saves the unsaved cells, if any, and answers the board as it then is. */
  const saveFirst = async (board: RosterBoard): Promise<RosterBoard> => {
    const cells = usableEdits(board, edits);
    if (cells.length === 0) return board;
    const saved = await rosterApi.saveDraft({ managerId, weekStart: week, version: board.version, cells });
    accept(saved);
    return saved;
  };
  const save = useMutation({ mutationFn: saveFirst, onSuccess: () => toast.success("Draft saved"), onError: refused });
  const publish = useMutation({
    mutationFn: async (board: RosterBoard) => {
      const names = publishChanges(applyEdits(board, edits)).map((c) => c.name);
      const saved = await saveFirst(board);
      return { board: await rosterApi.publish({ managerId, weekStart: week, version: saved.version }), names };
    },
    onSuccess: ({ board, names }) => {
      accept(board);
      setSheet(null);
      setTold(toldText(names));
    },
    onError: refused
  });
  const discard = useMutation({
    mutationFn: (board: RosterBoard) => (board.hasDraft ? rosterApi.discard({ managerId, weekStart: week, version: board.version }) : Promise.resolve(board)),
    onSuccess: accept,
    onError: refused
  });
  const clear = useMutation({ mutationFn: (board: RosterBoard) => rosterApi.clear({ managerId, weekStart: week, version: board.version }), onSuccess: accept, onError: refused });
  const copy = useMutation({
    mutationFn: () => rosterApi.board(managerId, rosterAddDays(week, -7)),
    onSuccess: (before) => query.data && edit(copiedFrom(before, query.data)),
    onError: (err: unknown) => toast.error("Could not copy last week", { description: serverMessage(err, "Try again.") })
  });

  if (query.isLoading) return <Skeleton className="h-96 w-full" />;
  if (query.isError && !query.data) {
    if (refusalCode(query.error) === "ROSTER_TEAM_NOT_FOUND") return <HrEmptyState icon={Users2} title="This team was not found" description="It may have moved, or you may not have access to it." />;
    return <HrLoadError error={query.error} fallback="The roster could not be loaded." onRetry={() => query.refetch()} />;
  }
  const board = query.data!;
  if (board.people.length === 0) return <HrEmptyState icon={Users2} title="Nobody reports to you" description="A roster is planned by a manager for the people who report to them." />;

  const shown = applyEdits(board, edits);
  const warnings = rosterWarnings(shown);
  const changes = publishChanges(shown);
  const unsaved = usableEdits(board, edits).length > 0;
  const busy = save.isPending || publish.isPending || discard.isPending || clear.isPending;
  const loadNew = () => {
    setStale(false);
    setProblem(null);
    runInBackground(query.refetch());
  };
  const locked = board.people.some((p) => p.days.some((d) => d.locked));

  return (
    <div className="grid min-w-0 gap-4">
      {board.tooLarge && (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-lg border border-border px-3 py-2">
          <p className="min-w-0 break-words text-sm">This team has more than {ROSTER_MAX_PEOPLE} people, so its week can be read and cleared, but not planned.</p>
          {board.can.clear && <Button variant="outline" className="min-h-[44px]" disabled={busy} onClick={() => setSheet("clear")}>Clear this week</Button>}
        </div>
      )}
      {board.can.edit && (
        <div className="flex min-w-0 flex-wrap items-center justify-end gap-2">
          <Button variant="outline" className="min-h-[44px]" disabled={copy.isPending || busy} onClick={() => copy.mutate()}>
            <Copy className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Copy last week
          </Button>
          <Button variant="outline" className="min-h-[44px]" onClick={() => setSheet("needs")}>
            <Users className="mr-1.5 h-4 w-4" aria-hidden="true" />
            People needed
          </Button>
          {(board.hasDraft || unsaved) && (
            <Button variant="ghost" className="min-h-[44px]" disabled={busy} onClick={() => setSheet("discard")}>Discard draft</Button>
          )}
          {board.can.clear && board.published && (
            <Button variant="ghost" className="min-h-[44px]" disabled={busy} onClick={() => setSheet("clear")}>Clear this week</Button>
          )}
          <Button variant="outline" className="min-h-[44px]" disabled={!unsaved || busy} onClick={() => save.mutate(board)}>
            <Save className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Save draft
          </Button>
          {(board.can.publish || unsaved) && (
            <Button
              className="min-h-[44px]"
              disabled={changes.length === 0 || busy}
              onClick={() => {
                setProblem(null);
                setSheet("publish");
              }}
            >
              <Check className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Publish
            </Button>
          )}
        </div>
      )}
      {told !== null && (
        <p role="status" className="flex items-start gap-2 rounded-lg border border-success/40 bg-success/10 px-3 py-2 text-sm">
          <CircleCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden="true" />
          <span className="min-w-0 break-words">{told ? `Published. ${told}` : "Published."}</span>
        </p>
      )}
      {problem && sheet !== "publish" && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 p-3">
          <p role="alert" className="min-w-0 break-words text-sm text-destructive">{stale ? `${problem} Your unsaved changes are kept.` : problem}</p>
          {stale && <Button variant="outline" className="min-h-[44px]" onClick={loadNew}>Load the new version</Button>}
        </div>
      )}
      <p className="flex items-start gap-2 rounded-lg border border-border bg-primary/5 px-3 py-2 text-sm" aria-live="polite">
        <Pencil className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        <span className="min-w-0 break-words">
          <strong>{changes.length ? `${plural(countDays(changes), "day")} of ${plural(changes.length, "person", "people")} changed, not published` : "Nothing to publish"}</strong>
          {". Your team sees only what you publish. Days up to today cannot be changed."}
        </span>
      </p>
      {locked && (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Lock className="h-3 w-3 shrink-0" aria-hidden="true" />
          Today and earlier cannot be changed here. Use an attendance correction for a day that has passed.
        </p>
      )}
      <BoardGrid board={shown} warnings={warnings} onEdit={edit} />
      <Warnings board={shown} warnings={warnings} />
      {sheet === "needs" && <NeedsSheet board={board} onClose={() => setSheet(null)} onSaved={() => runInBackground(query.refetch())} />}
      {sheet === "publish" && <PublishSheet board={shown} warnings={warnings.length} saving={publish.isPending} problem={problem} onClose={() => setSheet(null)} onPublish={() => publish.mutate(board)} />}
      <HrConfirmDialog
        open={sheet === "discard"}
        title="Discard the draft?"
        body="The changes that are not published are removed. The published week stays as it is."
        action="Discard"
        onConfirm={() => {
          setSheet(null);
          discard.mutate(board);
        }}
        onClose={() => setSheet(null)}
      />
      <HrConfirmDialog
        open={sheet === "clear"}
        title="Clear this week?"
        body="The published days to come are removed for the whole team, and their usual shifts count again. The people are told."
        action="Clear"
        onConfirm={() => {
          setSheet(null);
          clear.mutate(board);
        }}
        onClose={() => setSheet(null)}
      />
    </div>
  );
}

function toldText(names: string[]): string {
  if (names.length === 0) return "";
  const verb = names.length === 1 ? "was" : "were";
  return `${names.join(", ")} ${verb} told.`;
}

function Warnings({ board, warnings }: Readonly<{ board: RosterBoard; warnings: RosterWarning[] }>) {
  const show = (w: RosterWarning) => {
    const cell = document.getElementById(cellDomId(w.personId!, w.date));
    cell?.focus();
    cell?.scrollIntoView?.({ block: "center" });
  };
  return (
    <section className={HR_CARD_CLASS} aria-label="Warnings">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Warnings</h2>
        <Badge variant={warnings.length ? "warning" : "secondary"}>{warnings.length}</Badge>
      </div>
      <p className="text-xs text-muted-foreground">Fixed rules, not AI. They never stop you.</p>
      {warnings.length === 0 && <p className="text-sm">No warnings for this week.</p>}
      <ul className="grid min-w-0" aria-live="polite">
        {warnings.map((w) => (
          <li key={`${w.code}-${w.date}-${w.personId ?? w.shiftId}`} className="flex min-w-0 flex-wrap items-center gap-3 border-b border-border py-2 last:border-0">
            <TriangleAlert className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
            <div className="min-w-0 flex-1">
              <p className="break-words text-sm font-medium">{warningText(w, board)}</p>
              <p className="text-xs text-muted-foreground">{dayText(w.date)}</p>
            </div>
            {w.personId && (
              <Button variant="outline" className="min-h-[44px]" aria-label={`Show ${warningText(w, board)}, ${dayText(w.date)}`} onClick={() => show(w)}>Show</Button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
