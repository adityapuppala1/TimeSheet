/**
 * One checklist task, shared by My work ("mine") and the HR run page ("hr"). Presentational: the parent owns the
 * dialogs and the requests, and passes `busy` so every button is disabled while a request is in flight.
 * Plain text only. A document requirement is words (the state), never a link or a file name (S6).
 */
import type { HrChecklistKind, HrChecklistTaskView, HrPersonRef } from "@timesheet/shared";
import { useId, useState } from "react";
import { documentStateLabel, dueLabel, kindLabel, ownerLabel, taskStatusLabel, type DueTone } from "../../lib/hr-checklists";
import type { ChecklistRowAction } from "../../lib/use-checklist-actions";
import { formatDate } from "../../lib/format";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

const TONE_VARIANT: Record<DueTone, "muted" | "warning" | "destructive" | "success"> = { neutral: "muted", warning: "warning", danger: "destructive", success: "success" };
const LONG_DESCRIPTION = 140;

export interface HrChecklistTaskRowProps {
  task: HrChecklistTaskView;
  mode: "mine" | "hr";
  /** "mine": who the task is for. */
  subject?: HrPersonRef;
  kind?: HrChecklistKind;
  busy: boolean;
  /** Onboarding is switched off: no action buttons. */
  readOnly?: boolean;
  onAction: (action: ChecklistRowAction, task: HrChecklistTaskView) => void;
  /** "hr": a node for the document link, by person (the parent builds it). */
  documentLink?: React.ReactNode;
}

export function HrChecklistTaskRow({ task, mode, subject, kind, busy, readOnly = false, onAction, documentLink }: Readonly<HrChecklistTaskRowProps>) {
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const due = dueLabel(task);
  const long = (task.description?.length ?? 0) > LONG_DESCRIPTION;
  const act = (label: string, action: ChecklistRowAction, variant: "default" | "outline" = "outline") => (
    <Button key={action} type="button" size="sm" variant={variant} className="min-h-[44px]" aria-describedby={titleId} disabled={busy} onClick={() => onAction(action, task)}>
      {label}
    </Button>
  );
  // R8: a document task cannot be marked done until its document is checked, so the button is hidden and the row says why.
  const waitingForDocument = task.documentRequirement !== null && task.documentRequirement.state !== "verified" && task.can.complete;
  const buttons = readOnly ? [] : [
    task.can.complete && !waitingForDocument && act("Mark done", "complete", "default"),
    task.can.block && act("Mark blocked", "block"),
    task.can.unblock && act("Unblock", "unblock"),
    mode === "hr" && task.can.skip && act("Skip", "skip"),
    mode === "hr" && task.can.reopen && act("Reopen", "reopen"),
    mode === "hr" && task.can.edit && task.ownerRole !== "EMPLOYEE" && act("Change owner", "assign"),
    mode === "hr" && task.can.edit && act("Change due date", "due")
  ].filter(Boolean);

  return (
    <li className={`grid min-w-0 gap-2 rounded-xl border border-border p-3 shadow-xs transition-colors hover:border-primary/35 focus-within:border-primary/35 ${task.status === "DONE" ? "bg-primary/5" : "bg-card"}`}>
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <p id={titleId} className="min-w-0 break-words text-sm font-medium">{task.title}</p>
        <div className="flex flex-wrap items-center gap-1.5">
          {mode === "hr" && task.status !== "DONE" && <Badge variant="outline">{taskStatusLabel(task.status)}</Badge>}
          <Badge variant={TONE_VARIANT[due.tone]}>{due.text}</Badge>
        </div>
      </div>
      {mode === "mine" && subject && kind && (
        <p className="break-words text-xs text-muted-foreground">
          For {subject.name} · {kindLabel(kind)}
        </p>
      )}
      {mode === "hr" && <p className="break-words text-xs text-muted-foreground">Owner: {ownerLabel(task)}</p>}
      {task.description && (
        <div className="min-w-0">
          <p className={`whitespace-pre-line break-words text-sm text-muted-foreground ${open ? "" : "line-clamp-2"}`}>{task.description}</p>
          {long && (
            <button type="button" className="min-h-[44px] text-xs text-primary underline-offset-2 hover:underline" aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? "Show less" : "Show more"}
            </button>
          )}
        </div>
      )}
      {task.documentRequirement && (
        <p className="break-words text-xs text-muted-foreground">
          Document: {task.documentRequirement.typeName}: {documentStateLabel(task.documentRequirement.state)}
          {documentLink && <span className="ml-2">{documentLink}</span>}
        </p>
      )}
      {waitingForDocument && !readOnly && <p className="break-words text-xs text-muted-foreground">You can mark this done once the document has been checked by HR.</p>}
      {mode === "hr" && task.note && <p className="whitespace-pre-line break-words text-xs text-muted-foreground">Note: {task.note}</p>}
      {mode === "hr" && task.doneAt && task.doneBy && (
        <p className="break-words text-xs text-muted-foreground">
          Done by {task.doneBy.name} on {formatDate(task.doneAt)}
        </p>
      )}
      {buttons.length > 0 && <div className="flex flex-wrap gap-2">{buttons}</div>}
    </li>
  );
}
