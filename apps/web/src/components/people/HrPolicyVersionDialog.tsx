/**
 * Upload a new version of a policy. The chosen File and the note live only in this dialog's state (never a query cache).
 * Client checks run first (size, extension, hidden characters); the server is authoritative and its refusals map to fixed
 * messages (storage full or none included).
 */
import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { HR_DOCUMENT_MAX_BYTES, HR_POLICY_TEXT_MAX } from "@timesheet/shared";
import { HR_DOCUMENT_ACCEPT, uploadFileProblem } from "../../lib/hr-documents";
import { HR_POLICY_REASK_LINE, hiddenTextProblem, policyErrorMessage } from "../../lib/hr-policies";
import { runInBackground } from "../../lib/run-in-background";
import { hrPoliciesApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { toast } from "../ui/toaster";

export interface HrPolicyVersionDialogProps {
  /** null = closed. */
  policyId: string | null;
  onClose: () => void;
  onCloseFocus: (e: Event) => void;
}

export function HrPolicyVersionDialog({ policyId, onClose, onCloseFocus }: Readonly<HrPolicyVersionDialogProps>) {
  const qc = useQueryClient();
  const base = useId();
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);

  const close = () => {
    setFile(null);
    setNote("");
    setProblem(null);
    onClose();
  };

  const submit = async () => {
    if (inFlight.current || !policyId) return;
    if (!file) {
      setProblem("Choose a file to upload.");
      return;
    }
    const found = uploadFileProblem(file) ?? hiddenTextProblem(note) ?? (note.trim().length > HR_POLICY_TEXT_MAX ? `Enter a change note of at most ${HR_POLICY_TEXT_MAX} characters.` : null);
    if (found) {
      setProblem(found);
      return;
    }
    setProblem(null);
    inFlight.current = true;
    setSending(true);
    try {
      await hrPoliciesApi.publishVersion(policyId, file, note);
      toast.success("New version published.");
      await qc.invalidateQueries({ queryKey: ["hr", "policies"] });
      close();
    } catch (err) {
      setProblem(policyErrorMessage(err, "Could not upload. Try again."));
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  return (
    <Dialog open={policyId !== null} onOpenChange={(o) => !o && !sending && close()}>
      <DialogContent className="min-w-0 sm:max-w-md" onCloseAutoFocus={onCloseFocus}>
        <DialogHeader>
          <DialogTitle>Upload a new version</DialogTitle>
          <DialogDescription>{`PDF, PNG, JPEG or WebP, up to ${HR_DOCUMENT_MAX_BYTES / (1024 * 1024)} MB.`}</DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            runInBackground(submit());
          }}
        >
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor={`${base}-file`}>File</Label>
            <input id={`${base}-file`} type="file" accept={HR_DOCUMENT_ACCEPT} className="focus-ring min-h-[44px] w-full min-w-0 rounded-md border border-input bg-background px-3 py-2 text-sm file:mr-3 file:rounded-md file:border-0 file:bg-primary/10 file:px-3 file:py-1 file:text-primary" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </div>
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor={`${base}-note`}>Change note (optional)</Label>
            <Input id={`${base}-note`} value={note} maxLength={HR_POLICY_TEXT_MAX} aria-describedby={`${base}-note-help`} onChange={(e) => setNote(e.target.value)} />
            <p id={`${base}-note-help`} className="text-xs text-muted-foreground">
              Don&apos;t type personal details here.
            </p>
          </div>
          <p className="text-sm">{HR_POLICY_REASK_LINE}</p>
          {problem && (
            <p role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={close}>
              Not yet
            </Button>
            <Button type="submit" className="min-h-[44px]" disabled={sending}>
              {sending ? "Uploading..." : "Publish version"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
