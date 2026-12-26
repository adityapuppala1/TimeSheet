/** "Start joining checklist": pick an active onboarding template the caller may start, then open the new run. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { useNavigate } from "react-router";
import type { HrChecklistKind } from "@timesheet/shared";
import { checklistServerMessage } from "../../lib/hr-checklists";
import { runInBackground } from "../../lib/run-in-background";
import { hrChecklistsApi, hrChecklistTemplatesKey } from "../../services/hr-api";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Label } from "../ui/label";
import { REQUIRED_LABEL_CLASS } from "../ui/form-section";
import { toast } from "../ui/toaster";

export interface HrChecklistStartDialogProps {
  open: boolean;
  /** Who the checklist is for: a user, or (phase 4b) a pre-joiner, whose due dates count from the planned join date. */
  subject: { kind: "user"; userId: string } | { kind: "preJoiner"; preJoinerId: string };
  name: string;
  /** Which kind to start: Joining (default) or Exit. */
  kind?: HrChecklistKind;
  onClose: () => void;
}

function subjectDescription(subject: HrChecklistStartDialogProps["subject"], name: string): string {
  if (subject.kind === "preJoiner") return `Due dates count from ${name}'s planned join date. Tasks for ${name} wait in HR's Unassigned list until they join.`;
  return `Due dates count from ${name}'s join date. You can change any of them later.`;
}

export function HrChecklistStartDialog({ open, subject, name, kind = "ONBOARDING", onClose }: Readonly<HrChecklistStartDialogProps>) {
  const base = useId();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const [chosen, setChosen] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  const templates = useQuery({ queryKey: hrChecklistTemplatesKey(kind, false), queryFn: () => hrChecklistsApi.templates(kind, false), enabled: open, retry: false });
  const startable = (templates.data ?? []).filter((t) => t.can.start && !t.archived && t.kind === kind);
  const templateId = startable.some((t) => t.id === chosen) ? chosen : (startable[0]?.id ?? "");

  const close = () => {
    setProblem(null);
    onClose();
  };

  const submit = async () => {
    if (!templateId || inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setProblem(null);
    try {
      const run = subject.kind === "preJoiner" ? await hrChecklistsApi.start({ templateId, preJoinerId: subject.preJoinerId }) : await hrChecklistsApi.start(templateId, subject.userId);
      toast.success("Checklist started.");
      await qc.invalidateQueries({ queryKey: ["hr", "checklists"] });
      if (subject.kind === "preJoiner") await qc.invalidateQueries({ queryKey: ["hr", "pre-joiners"] });
      close();
      await navigate(`/app/people/checklists/${encodeURIComponent(run.id)}`);
    } catch (err) {
      setProblem(checklistServerMessage(err, "Could not start the checklist. Try again."));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  const errId = `${base}-error`;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !sending && close()}>
      <DialogContent className="min-w-0 sm:max-w-md">
        <DialogHeader className="border-b border-border pb-3">
          <DialogTitle>{kind === "OFFBOARDING" ? "Start exit checklist" : "Start joining checklist"}</DialogTitle>
          <DialogDescription className="break-words">
            {kind === "OFFBOARDING"
              ? `Due dates count from ${name}'s last working day. You can change any of them later.`
              : subjectDescription(subject, name)}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            runInBackground(submit());
          }}
        >
          {templates.isLoading && <p className="text-sm text-muted-foreground">Loading templates...</p>}
          {templates.isError && <p role="alert" className="text-sm text-destructive">Could not load the templates. Try again.</p>}
          {templates.data && startable.length === 0 && <p className="text-sm text-muted-foreground">There is no checklist template you can start.</p>}
          {startable.length > 0 && (
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor={`${base}-template`} className={REQUIRED_LABEL_CLASS}>Checklist template</Label>
              <select
                id={`${base}-template`}
                aria-required="true"
                className="focus-ring min-h-[44px] w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm"
                value={templateId}
                aria-describedby={problem ? errId : undefined}
                onChange={(e) => setChosen(e.target.value)}
              >
                {startable.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </div>
          )}
          {problem && (
            <p id={errId} role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" className="min-h-[44px]" disabled={sending || !templateId}>
              {sending ? "Starting..." : "Start checklist"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
