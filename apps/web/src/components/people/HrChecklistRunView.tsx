/**
 * One checklist run for HR: the header, the tasks in order (HrChecklistTaskRow, "hr" mode), and the dialogs the row
 * actions open. Writes are hidden with onboarding off and on your own checklist (the API refuses OWN_RUN). A document
 * requirement links to the person's Documents tab, never to a document (S6).
 */
import { useState } from "react";
import { Link } from "react-router";
import type { HrChecklistRunView as RunView, HrChecklistTaskView } from "@timesheet/shared";
import { HR_CHECKLIST_NOTE_HELP, checklistKindOffBanner, checklistKindOn, checklistServerMessage, noteValid, progressLabel, runDateLabel, runStatusLabel, runTitle } from "../../lib/hr-checklists";
import { hrExpiryDay } from "../../lib/hr-documents";
import { checklistRunMonth } from "../../lib/hr-payroll";
import { subjectDocumentsPath } from "../../lib/hr-pre-joiners";
import { useHrmsStatus } from "../../lib/use-hrms";
import { useChecklistTaskActions, type ChecklistNoteMode, type ChecklistRowAction } from "../../lib/use-checklist-actions";
import { usePhoneFrame } from "../../lib/phone-look";
import { PhoneSteps } from "../phone/people/PhoneSteps";
import { runInBackground } from "../../lib/run-in-background";
import { hrChecklistsApi } from "../../services/hr-api";
import { useAuthStore } from "../../store/auth";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { HrChecklistAssignDialog } from "./HrChecklistAssignDialog";
import { HrChecklistDueDialog } from "./HrChecklistDueDialog";
import { HrChecklistNoteDialog } from "./HrChecklistNoteDialog";
import { HrChecklistSubject } from "./HrChecklistSubject";
import { HrChecklistTaskRow } from "./HrChecklistTaskRow";
import { ChecklistActionLink } from "../joining/ChecklistActionLink";
import { HrProgressBar } from "./HrProgressRing";

const NOTE_ACTION = { done: "complete", block: "block", skip: "skip" } as const;
const RUN_BADGE = { OPEN: "default", DONE: "success", CANCELLED: "muted" } as const;

export function HrChecklistRunView({ run, bare = false }: Readonly<{ run: RunView; /** Without the card about whose it is, where the page has said that. */ bare?: boolean }>) {
  const phone = usePhoneFrame();
  const status = useHrmsStatus();
  const selfId = useAuthStore((s) => s.user?.id);
  const month = checklistRunMonth(run.subject);
  const writable = checklistKindOn(status, run.kind) && selfId !== run.subject.id;
  const { run: act, busyTaskId, refresh } = useChecklistTaskActions();
  const [note, setNote] = useState<{ mode: ChecklistNoteMode; task: HrChecklistTaskView } | null>(null);
  const [assign, setAssign] = useState<HrChecklistTaskView | null>(null);
  const [due, setDue] = useState<HrChecklistTaskView | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const onAction = (action: ChecklistRowAction, task: HrChecklistTaskView) => {
    if (action === "complete") setNote({ mode: "done", task });
    else if (action === "block") setNote({ mode: "block", task });
    else if (action === "skip") setNote({ mode: "skip", task });
    else if (action === "assign") setAssign(task);
    else if (action === "due") setDue(task);
    else runInBackground(act(action, task.id).then((failure) => failure && toast.error(failure)));
  };

  const submitNote = async (text: string): Promise<string | null> => {
    if (!note) return null;
    const action = NOTE_ACTION[note.mode];
    return act(action, note.task.id, text || undefined);
  };

  const docsLink = (
    <Link to={subjectDocumentsPath(run.subject)} className="focus-ring inline-flex min-h-[44px] items-center rounded text-primary underline-offset-2 hover:underline">
      Open their documents
    </Link>
  );

  const row = (t: HrChecklistTaskView) => (
    <HrChecklistTaskRow key={t.id} task={t} mode="hr" busy={busyTaskId !== null} readOnly={!writable} onAction={onAction} documentLink={t.documentRequirement ? docsLink : undefined} actionLink={t.action ? <ChecklistActionLink action={t.action} subject={run.subject} mode="hr" /> : undefined} />
  );

  return (
    <div className="grid min-w-0 gap-4">
      {!bare && (
      <section aria-label="Checklist" className="grid min-w-0 gap-2 rounded-xl border border-border bg-card p-4 shadow-xs motion-safe:animate-fade-in">
        <div className="flex min-w-0 items-center gap-3">
          <HrChecklistSubject subject={run.subject} className="h-10 w-10" linkClassName="text-base font-semibold" />
        </div>
        <p className="text-sm">{runTitle(run.kind)}</p>
        <p className="break-words text-xs text-muted-foreground">{`${run.templateName} · version ${run.templateVersion}`}</p>
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <Badge variant={RUN_BADGE[run.status]}>{runStatusLabel(run.status)}</Badge>
          {month === null && <span>{`${runDateLabel(run.kind, run.subject)} ${hrExpiryDay(run.anchorDate)}`}</span>}
          <span>{progressLabel(run.progress)}</span>
        </div>
        <HrProgressBar fraction={run.progress.done / run.progress.total} />
        {run.status === "CANCELLED" && run.cancelReason && <p className="whitespace-pre-line break-words text-sm">{`Cancelled: ${run.cancelReason}`}</p>}
        {!checklistKindOn(status, run.kind) && status && <p className="text-sm text-muted-foreground">{checklistKindOffBanner(run.kind)}</p>}
        {writable && run.can.cancel && run.status === "OPEN" && (
          <div>
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setCancelling(true)}>
              Cancel checklist
            </Button>
          </div>
        )}
      </section>
      )}
      {phone ? (
        <PhoneSteps run={run} render={row} />
      ) : (
        <ul className="grid min-w-0 gap-2" aria-label="Tasks">
          {run.tasks.map(row)}
        </ul>
      )}
      <HrChecklistNoteDialog mode={note?.mode ?? null} taskTitle={note?.task.title ?? ""} onClose={() => setNote(null)} onSubmit={submitNote} />
      <HrChecklistAssignDialog task={assign} subjectId={run.subject.id} onClose={() => setAssign(null)} onSaved={refresh} />
      <HrChecklistDueDialog task={due} anchorDate={run.anchorDate} onClose={() => setDue(null)} onSaved={refresh} />
      <CancelDialog open={cancelling} runId={run.id} onClose={() => setCancelling(false)} onDone={refresh} />
    </div>
  );
}

function CancelDialog({ open, runId, onClose, onDone }: Readonly<{ open: boolean; runId: string; onClose: () => void; onDone: () => Promise<void> }>) {
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const close = () => {
    setReason("");
    setProblem(null);
    onClose();
  };
  const submit = async () => {
    if (sending) return;
    if (!noteValid(reason)) {
      setProblem("Enter a reason of 3 to 500 characters.");
      return;
    }
    setSending(true);
    setProblem(null);
    try {
      await hrChecklistsApi.cancel(runId, reason.trim());
      toast.success("Checklist cancelled.");
      await onDone();
      close();
    } catch (err) {
      setProblem(checklistServerMessage(err, "Could not cancel the checklist. Try again."));
    } finally {
      setSending(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !sending && close()}>
      <DialogContent className="min-w-0 sm:max-w-md">
        <DialogHeader className="border-b border-border pb-3">
          <DialogTitle>Cancel checklist</DialogTitle>
          <DialogDescription>Open tasks stop being anyone&apos;s work.</DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            runInBackground(submit());
          }}
        >
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor="hr-checklist-cancel-reason">Reason</Label>
            <Textarea id="hr-checklist-cancel-reason" rows={3} maxLength={500} required value={reason} aria-describedby="hr-checklist-cancel-help" onChange={(e) => setReason(e.target.value)} />
            <p id="hr-checklist-cancel-help" className="text-xs text-muted-foreground">
              {HR_CHECKLIST_NOTE_HELP}
            </p>
          </div>
          {problem && (
            <p role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={close}>
              Keep it
            </Button>
            <Button type="submit" variant="destructive" className="min-h-[44px]" disabled={sending}>
              {sending ? "Cancelling..." : "Cancel checklist"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
