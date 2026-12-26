/**
 * Reject or request-purge reason, 3 to 500 characters. Shared by both. The typed reason lives only in this
 * dialog's state and is reset on close. Errors are mapped to fixed messages (never the server's text).
 * A purge goes to the approvals inbox for a second HR approver and cannot be undone once approved.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { HR_DOCUMENT_REASON_MAX, type HrDocumentView } from "@timesheet/shared";
import { documentName } from "../../lib/hr-document-list";
import { documentsChanged, refreshIfStale } from "../../lib/hr-documents-changed";
import { HR_DOCUMENT_REASON_HELP, documentErrorMessage, reasonValid } from "../../lib/hr-documents";
import { runInBackground } from "../../lib/run-in-background";
import { hrDocumentsApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";

export type HrDocumentReasonMode = "reject" | "purge";

export interface HrDocumentReasonDialogProps {
  mode: HrDocumentReasonMode;
  /** null = closed. */
  doc: (Pick<HrDocumentView, "id" | "type"> & { label?: string | null }) | null;
  onClose: () => void;
  onCloseFocus: (e: Event) => void;
}

const TEXT = {
  reject: { title: "Don't accept this document", submit: "Send back", busy: "Sending...", done: "Sent back to the owner.", fail: "Could not send it back. Try again." },
  purge: { title: "Request deletion for good", submit: "Request deletion", busy: "Requesting...", done: "Deletion requested. A second HR approver must approve it.", fail: "Could not request deletion. Try again." }
} as const;

export function HrDocumentReasonDialog({ mode, doc, onClose, onCloseFocus }: Readonly<HrDocumentReasonDialogProps>) {
  const qc = useQueryClient();
  const [reason, setReason] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const base = useId();
  const t = TEXT[mode];

  const close = () => {
    setReason("");
    setProblem(null);
    onClose();
  };

  const inFlight = useRef(false);
  const submit = async () => {
    if (!doc || inFlight.current) return;
    if (!reasonValid(reason)) {
      setProblem(`Give a reason of 3 to ${HR_DOCUMENT_REASON_MAX} characters.`);
      return;
    }
    setProblem(null);
    inFlight.current = true;
    setSending(true);
    try {
      if (mode === "reject") await hrDocumentsApi.reject(doc.id, reason.trim());
      else await hrDocumentsApi.requestPurge(doc.id, reason.trim());
      toast.success(t.done);
      await documentsChanged(qc);
      close();
    } catch (err) {
      setProblem(documentErrorMessage(err, t.fail));
      refreshIfStale(qc, err);
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  const name = doc ? documentName({ type: doc.type, label: doc.label ?? null }) : "This document";
  const helpId = `${base}-help`;
  const errId = `${base}-error`;
  return (
    <Dialog open={doc !== null} onOpenChange={(open) => !open && !sending && close()}>
      <DialogContent
        className="min-w-0 sm:max-w-md"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          ref.current?.focus();
        }}
        onCloseAutoFocus={onCloseFocus}
      >
        <DialogHeader className="border-b border-border pb-3">
          <DialogTitle>{t.title}</DialogTitle>
          <DialogDescription>
            {mode === "purge"
              ? `${name} will be removed for good once a second HR approver agrees. This cannot be undone. Deleted for good means nobody can get it back.`
              : `${name} goes back to its owner with your reason.`}
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            runInBackground(submit());
          }}
        >
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor={`${base}-reason`}>Reason</Label>
            <Textarea
              ref={ref}
              id={`${base}-reason`}
              rows={3}
              maxLength={HR_DOCUMENT_REASON_MAX}
              value={reason}
              aria-describedby={problem ? `${helpId} ${errId}` : helpId}
              aria-invalid={problem ? true : undefined}
              onChange={(e) => setReason(e.target.value)}
            />
            <p id={helpId} className="text-xs text-muted-foreground">
              {HR_DOCUMENT_REASON_HELP}
            </p>
          </div>
          {problem && (
            <p id={errId} role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" variant={mode === "purge" ? "destructive" : "default"} className="min-h-[44px]" disabled={sending}>
              {sending ? t.busy : t.submit}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
