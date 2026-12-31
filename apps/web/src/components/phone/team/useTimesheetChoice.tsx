/**
 * What a person has started on My approvals on a phone: the ticks, the reason typed for several, a waiting identity check
 * and the open entry. The page holds it, so that turning the phone (another layout) loses none of it.
 */
import { useState } from "react";
import type { ApprovalRow } from "../../../lib/my-approvals";
import { stillShown } from "../../../lib/review-marks";
import { TimesheetEntryDialog } from "../../TimesheetEntryDialog";
import { useBulkTimesheetDecision } from "../../useBulkTimesheetDecision";
import type { TimesheetDecisionState } from "../../useTimesheetDecision";

export const timesheetId = (row: ApprovalRow) => row.key.slice("timesheet-".length);

export function useTimesheetChoice(rows: readonly ApprovalRow[], timesheet: TimesheetDecisionState, phone: boolean) {
  const [entry, setEntry] = useState<string | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const selected = stillShown(picked, rows.filter((r) => r.type === "timesheet").map(timesheetId));
  const bulk = useBulkTimesheetDecision(selected, () => setPicked(new Set()));
  const close = () => setEntry(null);

  const dialogs = (
    <>
      {(phone || entry !== null) && (
        <TimesheetEntryDialog
          entryId={entry}
          onClose={close}
          onApprove={(e) => {
            close();
            timesheet.requestApprove(e);
          }}
          onReject={(e) => {
            close();
            timesheet.requestReject(e);
          }}
        />
      )}
      {bulk.dialogs}
    </>
  );

  return {
    selected,
    toggle: (id: string) => {
      const next = new Set(selected);
      if (!next.delete(id)) next.add(id);
      setPicked(next);
    },
    select: (ids: string[]) => setPicked(new Set(ids)),
    approve: () => bulk.approve([...selected]),
    reject: bulk.reject,
    pending: bulk.pending,
    openEntry: setEntry,
    dialogs
  };
}

export type TimesheetChoice = ReturnType<typeof useTimesheetChoice>;
