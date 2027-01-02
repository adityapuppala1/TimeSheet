/**
 * Approving several plain requests together on Waiting for me: the ticks, one confirmation that names the count, and one
 * call after another to each request's own decision route. What went through and what did not is listed by name.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { APPROVAL_TYPE_LABELS, selectable, type ApprovalRow } from "../lib/my-approvals";
import { serverMessage } from "../lib/payroll";
import { buzz } from "../lib/phone-motion";
import { runInBackground } from "../lib/run-in-background";
import { Button } from "./ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog";

interface Outcome {
  done: string[];
  failed: Array<{ label: string; why: string }>;
}

const labelOf = (row: ApprovalRow) => `${row.name}: ${APPROVAL_TYPE_LABELS[row.type].toLowerCase()}, ${row.subject}`;
const requests = (n: number) => `${n} ${n === 1 ? "request" : "requests"}`;

export function useBatchApproval(rows: readonly ApprovalRow[]) {
  const qc = useQueryClient();
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [asking, setAsking] = useState(false);
  const [running, setRunning] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const open = rows.filter(selectable);
  // A row that has gone, or has since been flagged, drops out of the selection by itself.
  const chosen = open.filter((r) => picked.has(r.key));
  // A refetch took everything that was ticked: the question goes too, so it cannot come back with the next tick.
  if (asking && !running && chosen.length === 0) setAsking(false);

  const approveAll = async () => {
    const list = chosen;
    const result: Outcome = { done: [], failed: [] };
    setRunning(true);
    for (const row of list) {
      try {
        await row.batch!.run("APPROVE");
        result.done.push(labelOf(row));
      } catch (err) {
        result.failed.push({ label: labelOf(row), why: serverMessage(err, "It could not be recorded.") });
      }
    }
    const refresh = new Map(list.flatMap((r) => r.batch!.refresh).map((key) => [JSON.stringify(key), key]));
    for (const queryKey of refresh.values()) runInBackground(qc.invalidateQueries({ queryKey }));
    setRunning(false);
    setAsking(false);
    setPicked(new Set());
    setOutcome(result);
    if (result.failed.length === 0) buzz("approved");
  };

  const dialogs = (
    <>
      {asking && chosen.length > 0 && (
        <Dialog open onOpenChange={(o) => !o && !running && setAsking(false)}>
          <DialogContent className="w-[min(95vw,520px)] max-w-none">
            <DialogHeader>
              <DialogTitle>{`Approve ${requests(chosen.length)}?`}</DialogTitle>
              <DialogDescription>Each one is approved in turn, and each person is told.</DialogDescription>
            </DialogHeader>
            <ul className="max-h-[40vh] overflow-y-auto text-sm" aria-label="Requests to approve">
              {chosen.map((r) => <li key={r.key} className="break-words py-1">{labelOf(r)}</li>)}
            </ul>
            <DialogFooter className="gap-2">
              <Button variant="outline" className="min-h-[44px]" disabled={running} onClick={() => setAsking(false)}>Cancel</Button>
              <Button className="min-h-[44px]" disabled={running} onClick={() => runInBackground(approveAll())}>{running ? "Approving..." : `Approve ${chosen.length}`}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {outcome && (
        <Dialog open onOpenChange={(o) => !o && setOutcome(null)}>
          <DialogContent className="w-[min(95vw,520px)] max-w-none">
            <DialogHeader>
              <DialogTitle>{outcome.failed.length === 0 ? `${requests(outcome.done.length)} approved` : `${outcome.done.length} approved, ${outcome.failed.length} not`}</DialogTitle>
              <DialogDescription>{outcome.failed.length === 0 ? "All of them were recorded." : "What was not approved is still waiting."}</DialogDescription>
            </DialogHeader>
            <div className="grid max-h-[50vh] gap-3 overflow-y-auto text-sm">
              {outcome.failed.length > 0 && (
                <ul aria-label="Not approved" className="grid gap-1">
                  {outcome.failed.map((f) => <li key={f.label} className="break-words text-destructive">{`Not approved: ${f.label}. ${f.why}`}</li>)}
                </ul>
              )}
              {outcome.done.length > 0 && (
                <ul aria-label="Approved" className="grid gap-1">
                  {outcome.done.map((label) => <li key={label} className="break-words">{`Approved: ${label}`}</li>)}
                </ul>
              )}
            </div>
            <DialogFooter>
              <Button className="min-h-[44px]" onClick={() => setOutcome(null)}>Done</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
    </>
  );

  return {
    /** The keys of the rows that may be ticked. */
    open: new Set(open.map((r) => r.key)),
    selected: new Set(chosen.map((r) => r.key)),
    toggle: (key: string) => {
      const next = new Set(chosen.map((r) => r.key));
      if (!next.delete(key)) next.add(key);
      setPicked(next);
    },
    selectAll: () => setPicked(new Set(open.map((r) => r.key))),
    clear: () => setPicked(new Set()),
    approve: () => setAsking(true),
    running,
    dialogs
  };
}

export type BatchApproval = ReturnType<typeof useBatchApproval>;
