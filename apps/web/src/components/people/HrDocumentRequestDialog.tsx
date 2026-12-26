/**
 * The owner asks HR to replace or remove a document. HR decides; the current document stays until then.
 * The file, reason and ticks live only in this dialog's state. Refusals are fixed messages.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { HR_DOCUMENT_REASON_MAX, type HrDocumentChangeAction, type HrDocumentTypeView, type HrDocumentView } from "@timesheet/shared";
import { documentName, typeRulesOf } from "../../lib/hr-document-list";
import { documentsChanged, statusOf } from "../../lib/hr-documents-changed";
import { errorCode } from "../../lib/hr-support";
import { HR_DOCUMENT_ACCEPT, HR_DOCUMENT_REASON_HELP, documentErrorMessage, reasonValid, uploadFieldsProblem, uploadFileProblem } from "../../lib/hr-documents";
import { runInBackground } from "../../lib/run-in-background";
import { hrDocumentsApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { FileDropzone } from "../ui/file-dropzone";
import { RequiredMark } from "../ui/form-section";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { HrDocumentTypeFields } from "./HrDocumentTypeFields";

export interface HrDocumentRequest {
  action: HrDocumentChangeAction;
  doc: HrDocumentView;
}

export interface HrDocumentRequestDialogProps {
  /** null = closed. */
  request: HrDocumentRequest | null;
  types: HrDocumentTypeView[];
  onClose: () => void;
  onCloseFocus: (e: Event) => void;
}

const TEXT = {
  REPLACE: { title: "Ask to replace", text: "HR decides. Your current document stays on file until they do.", submit: "Send to HR" },
  REMOVE: { title: "Ask to remove", text: "HR decides. This document stays on file until they do.", submit: "Ask HR to remove it" }
} as const;

export function HrDocumentRequestDialog({ request, types, onClose, onCloseFocus }: Readonly<HrDocumentRequestDialogProps>) {
  // Held here so the dialog's X, Escape and overlay can't close it while the request is on its way.
  const [sending, setSending] = useState(false);
  return (
    <Dialog open={request !== null} onOpenChange={(open) => !open && !sending && onClose()}>
      {request && <RequestForm key={`${request.action}:${request.doc.id}`} request={request} types={types} onClose={onClose} onCloseFocus={onCloseFocus} sending={sending} onSending={setSending} />}
    </Dialog>
  );
}

interface Draft {
  file: File | null;
  reason: string;
  expiresOn: string;
  masked: boolean;
}

/** What is wrong with the form before it is sent, or null. */
function draftProblem(action: HrDocumentChangeAction, type: HrDocumentTypeView, draft: Draft): string | null {
  if (action === "REPLACE") {
    if (!draft.file) return "Choose a file to upload.";
    const found = uploadFileProblem(draft.file) ?? uploadFieldsProblem(type, { expiresOn: draft.expiresOn, maskedCopyConfirmed: draft.masked });
    if (found) return found;
  }
  return reasonValid(draft.reason) ? null : `Give a reason of 3 to ${HR_DOCUMENT_REASON_MAX} characters.`;
}

async function send(action: HrDocumentChangeAction, documentId: string, type: HrDocumentTypeView, draft: Draft): Promise<void> {
  const reason = draft.reason.trim();
  if (action === "REMOVE" || !draft.file) {
    await hrDocumentsApi.requestRemoval(documentId, reason);
    return;
  }
  await hrDocumentsApi.requestReplace(documentId, draft.file, {
    reason,
    expiresOn: type.hasExpiry ? draft.expiresOn : undefined,
    maskedCopyConfirmed: type.maskedCopyOnly || undefined
  });
}

/** Refusals that mean the document moved on while the dialog was open. */
const STALE_CODES = new Set(["HR_DOCUMENT_DECIDED", "HR_BEFORE_CHANGED", "HR_DOCUMENT_FORBIDDEN"]);

function refusalText(err: unknown): string {
  if (STALE_CODES.has(errorCode(err) ?? "")) return "This document has changed since you opened it. Check it and ask again.";
  return documentErrorMessage(err, "Could not send your request. Try again.");
}

type RequestFormProps = Omit<HrDocumentRequestDialogProps, "request"> & { request: HrDocumentRequest; sending: boolean; onSending: (sending: boolean) => void };

function RequestForm({ request, types, onClose, onCloseFocus, sending, onSending }: Readonly<RequestFormProps>) {
  const qc = useQueryClient();
  const [draft, setDraft] = useState<Draft>({ file: null, reason: "", expiresOn: "", masked: false });
  const change = (part: Partial<Draft>) => setDraft((d) => ({ ...d, ...part }));
  const [problem, setProblem] = useState<string | null>(null);
  const inFlight = useRef(false);
  // A reply that lands after this form has gone must not close whatever is open by then.
  const open = useRef(true);
  useEffect(() => {
    open.current = true;
    return () => {
      open.current = false;
    };
  }, []);
  const base = useId();
  const { action, doc } = request;
  const type = typeRulesOf(doc, types);
  const t = TEXT[action];

  const submit = async () => {
    if (inFlight.current) return;
    const found = draftProblem(action, type, draft);
    setProblem(found);
    if (found) return;
    inFlight.current = true;
    onSending(true);
    try {
      await send(action, doc.id, type, draft);
      toast.success("Sent to HR. Your document stays as it is until they decide.");
      await documentsChanged(qc);
      if (open.current) onClose();
    } catch (err) {
      setProblem(refusalText(err));
      if ([403, 404, 409].includes(statusOf(err) ?? 0)) runInBackground(documentsChanged(qc));
    } finally {
      inFlight.current = false;
      onSending(false);
    }
  };

  return (
    <DialogContent className="max-h-[92dvh] min-w-0 overflow-y-auto sm:max-w-md" onCloseAutoFocus={onCloseFocus}>
      <DialogHeader className="border-b border-border pb-3 pr-8">
        <DialogTitle className="min-w-0 break-words">{`${t.title}: ${documentName(doc)}`}</DialogTitle>
        <DialogDescription>{t.text}</DialogDescription>
      </DialogHeader>
      <form
        className="grid min-w-0 gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          runInBackground(submit());
        }}
      >
        {action === "REPLACE" && (
          <>
            <HrDocumentTypeFields type={type} idBase={base} masked={draft.masked} onMasked={(masked) => change({ masked })} expiresOn={draft.expiresOn} onExpiresOn={(expiresOn) => change({ expiresOn })} />
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor={`${base}-file`}>
                New file
                <RequiredMark />
              </Label>
              <FileDropzone id={`${base}-file`} aria-required="true" files={draft.file ? [draft.file] : []} onChange={([next]) => change({ file: next ?? null })} maxFiles={1} pickerAccept={HR_DOCUMENT_ACCEPT} disabled={sending} hint="PDF, PNG, JPEG or WebP, up to 10 MB" />
            </div>
          </>
        )}
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${base}-reason`}>
            Reason
            <RequiredMark />
          </Label>
          <Textarea id={`${base}-reason`} rows={3} aria-required="true" aria-describedby={`${base}-help`} maxLength={HR_DOCUMENT_REASON_MAX} value={draft.reason} onChange={(e) => change({ reason: e.target.value })} />
          <p id={`${base}-help`} className="text-xs text-muted-foreground">
            {HR_DOCUMENT_REASON_HELP}
          </p>
        </div>
        {problem && (
          <p role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        )}
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" className="min-h-[44px]" disabled={sending}>
            {sending ? "Sending..." : t.submit}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
