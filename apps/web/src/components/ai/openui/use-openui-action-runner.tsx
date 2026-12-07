/**
 * Runs a generated button's action for Ask AI (OpenUI step 4).
 *
 * Order of checks: workspace flag on -> action in the allowlist (lib/openui-actions.ts) with a
 * well-formed typed target -> for anything that writes, the person confirms in a dialog that says
 * what will happen -> the ONE mapped endpoint, whose own guards (auth, permission, data scope,
 * tenant) decide. Anything that fails a check is ignored and logged, never "best-effort" run.
 */
import { useRef, useState, type ReactNode } from "react";
import { useNavigate } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import { askAiApi, timesheetApi } from "../../../services/api";
import { leaveApi } from "../../../services/leave-api";
import { SubjectFacts, canConfirm, loadSubject, type SubjectState } from "./confirm-subject";
import { runInBackground } from "../../../lib/run-in-background";
import { resolveOpenUiAction, type OpenUiPlan } from "../../../lib/openui-actions";
import { toast } from "../../ui/toaster";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle
} from "../../ui/alert-dialog";
import { Label } from "../../ui/label";
import { Textarea } from "../../ui/textarea";
import type { OpenUiActionEvent } from "./action-context";

// React escapes this; it is the server's own message, not model text.
const serverMessage = (err: unknown, fallback: string): string => {
  const msg = (err as { response?: { data?: { message?: unknown } } })?.response?.data?.message;
  return typeof msg === "string" ? msg : fallback;
};

type MutatePlan = Extract<OpenUiPlan, { kind: "mutate" }>;

/** Logged, not shown verbatim: the action name is model text, so it is clipped and stripped. */
function logIgnored(reason: string, event: { action: unknown }) {
  const name = typeof event.action === "string" ? event.action.replace(/[^\w-]/g, "").slice(0, 40) : typeof event.action;
  console.warn(`[openui] ignored action (${reason}):`, name);
}

export function useOpenUiActionRunner(enabled: boolean): { onAction: (event: OpenUiActionEvent) => void; dialog: ReactNode } {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [pending, setPending] = useState<MutatePlan | null>(null);
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [subject, setSubject] = useState<SubjectState | null>(null);
  // Guards against a slow load for an earlier dialog landing in a later one.
  const loadSeq = useRef(0);

  const onAction = (event: OpenUiActionEvent) => {
    if (!enabled) {
      logIgnored("flag off", event);
      toast.info("Buttons in generated layouts are switched off for this workspace.");
      return;
    }
    const plan = resolveOpenUiAction(event);
    if (!plan) {
      logIgnored("not allowlisted or bad target", event);
      toast.info("That button cannot run here.");
      return;
    }
    if (plan.kind === "navigate") {
      // Constant in-app paths only (see lib/openui-actions.ts), so this cannot leave the app.
      void navigate(plan.path);
      return;
    }
    if (plan.kind === "refresh") {
      runInBackground(qc.invalidateQueries());
      return;
    }
    setNote("");
    setPending(plan);
    setSubject({ status: "loading" });
    const seq = ++loadSeq.current;
    runInBackground(
      loadSubject(plan.subject, { timesheet: timesheetApi.get, leave: leaveApi.inboxItem }).then((state) => {
        if (seq === loadSeq.current) setSubject(state);
      })
    );
  };

  const confirm = async () => {
    if (!pending || !canConfirm(subject, busy)) return;
    if (pending.noteLabel && !note.trim()) {
      toast.error(`${pending.noteLabel} is required`);
      return;
    }
    setBusy(true);
    try {
      await askAiApi.runOpenUiAction(pending.build(note.trim()));
      toast.success("Done");
      setPending(null);
      runInBackground(qc.invalidateQueries());
    } catch (err) {
      toast.error("Could not do that", { description: serverMessage(err, "Try again from the page itself.") });
    } finally {
      setBusy(false);
    }
  };

  const dialog = (
    <AlertDialog open={pending !== null} onOpenChange={(open) => { if (!open && !busy) setPending(null); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{pending?.title}</AlertDialogTitle>
          <AlertDialogDescription>{pending?.description}</AlertDialogDescription>
        </AlertDialogHeader>
        {subject ? <SubjectFacts state={subject} /> : null}
        {pending?.noteLabel && subject?.status !== "error" ? (
          <div className="grid gap-1.5">
            <Label htmlFor="openui-action-note">{pending.noteLabel}</Label>
            <Textarea id="openui-action-note" value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} />
          </div>
        ) : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={!canConfirm(subject, busy)}
            className={pending?.destructive ? "bg-destructive text-destructive-foreground hover:bg-destructive/90" : undefined}
            onClick={(e) => {
              e.preventDefault();
              void confirm();
            }}
          >
            {pending?.confirmLabel}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  return { onAction, dialog };
}
