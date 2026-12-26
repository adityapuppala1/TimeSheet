/**
 * Upload one HR document. The chosen File, type, date and checkbox live only in this dialog's state and are
 * reset on close. Client checks (size, extension, expiry, masked-copy confirmation) run first; the server is
 * authoritative and its refusals are mapped to fixed messages, shown beside the field they are about.
 * Never sends the file name as a field.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { HR_DOCUMENT_LABEL_MAX, type HrDocumentTypeView, type HrDocumentView } from "@timesheet/shared";
import { typeRulesOf } from "../../lib/hr-document-list";
import { HR_DOCUMENT_ACCEPT, documentErrorMessage, uploadFieldsProblem, uploadFileProblem } from "../../lib/hr-documents";
import { documentsChanged, refreshIfStale } from "../../lib/hr-documents-changed";
import { errorCode } from "../../lib/hr-support";
import { preJoinerServerMessage } from "../../lib/hr-pre-joiners";
import { runInBackground } from "../../lib/run-in-background";
import { hrDocumentsApi, hrPreJoinersApi } from "../../services/hr-api";
import type { HrDocumentOwner } from "./HrDocumentsTab";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { FileDropzone } from "../ui/file-dropzone";
import { Input } from "../ui/input";
import { RequiredMark } from "../ui/form-section";
import { Label } from "../ui/label";
import { toast } from "../ui/toaster";
import { HrDocumentTypeFields } from "./HrDocumentTypeFields";

export interface HrDocumentUploadDialogProps {
  open: boolean;
  owner: HrDocumentOwner;
  mode: "self" | "hr";
  /** Already filtered to the types this viewer may still add. */
  types: HrDocumentTypeView[];
  onClose: () => void;
  /** Only after a successful upload, before onClose. */
  onUploaded?: () => void;
  onCloseFocus: (e: Event) => void;
  /** Upload a new copy of this document. Its type is fixed (no type picker); `types` should hold that type so
   *  its expiry and masked-copy rules apply. */
  replaces?: HrDocumentView | null;
  /** The type chosen on opening ("Not uploaded yet"). */
  initialTypeId?: string;
}

const selectClass = "focus-ring min-h-[44px] w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm";

type Field = "type" | "label" | null;

/** The refusals that are about one field. */
const FIELD_OF_CODE: Record<string, Field> = {
  HR_DOCUMENT_TYPE_ON_FILE: "type",
  HR_DOCUMENT_TYPE_UNAVAILABLE: "type",
  HR_DOCUMENT_LABEL_TAKEN: "label",
  HR_DOCUMENT_LABEL_REQUIRED: "label",
  HR_DOCUMENT_LABEL_NOT_USED: "label"
};

function uploadRefusal(err: unknown, owner: HrDocumentOwner): string {
  const text = documentErrorMessage(err, "Could not upload. Try again.");
  return owner.kind === "preJoiner" ? preJoinerServerMessage(err, text) : text;
}

function dialogTitle(replaces: HrDocumentView | null): string {
  if (!replaces) return "Upload a document";
  const what = replaces.status === "REJECTED" ? "Upload a new copy of" : "New version of";
  return `${what} ${replaces.type.name}`;
}

function FieldProblem({ id, text }: Readonly<{ id: string; text: string | null }>) {
  if (!text) return null;
  return (
    <p id={id} role="alert" className="text-sm text-destructive">
      {text}
    </p>
  );
}

export function HrDocumentUploadDialog({ open, owner, mode, types, onClose, onCloseFocus, replaces = null, initialTypeId = "", onUploaded }: Readonly<HrDocumentUploadDialogProps>) {
  const qc = useQueryClient();
  const [typeId, setTypeId] = useState(initialTypeId);
  const [file, setFile] = useState<File | null>(null);
  const [expiresOn, setExpiresOn] = useState("");
  const [masked, setMasked] = useState(false);
  const [label, setLabel] = useState("");
  const [problem, setProblem] = useState<{ field: Field; text: string } | null>(null);
  const [sending, setSending] = useState(false);
  const firstRef = useRef<HTMLSelectElement>(null);
  const base = useId();
  const picked = types.find((t) => t.id === typeId) ?? null;
  const type = replaces ? typeRulesOf(replaces, types) : picked;
  const fileRef = useRef<HTMLInputElement>(null);
  // Several of one type are told apart by a name; a new version keeps the name it has.
  const needsLabel = !replaces && type?.allowSeveral === true;

  useEffect(() => {
    if (open) setTypeId(initialTypeId);
  }, [open, initialTypeId]);

  const close = () => {
    setTypeId("");
    setFile(null);
    setExpiresOn("");
    setMasked(false);
    setLabel("");
    setProblem(null);
    onClose();
  };
  const refuse = (text: string, field: Field = null) => setProblem({ field, text });

  const inFlight = useRef(false);
  const submit = async () => {
    if (inFlight.current) return;
    if (!type) return refuse("Choose a document type.", "type");
    if (!file) return refuse("Choose a file to upload.");
    const found = uploadFileProblem(file) ?? uploadFieldsProblem(type, { expiresOn, maskedCopyConfirmed: masked, label: needsLabel ? label : undefined });
    if (found) return refuse(found);
    setProblem(null);
    inFlight.current = true;
    setSending(true);
    try {
      const fields = {
        typeId: type.id,
        label: needsLabel ? label.trim() : undefined,
        expiresOn: type.hasExpiry ? expiresOn : undefined,
        maskedCopyConfirmed: type.maskedCopyOnly || undefined
      };
      if (replaces) await hrDocumentsApi.uploadVersion(replaces.id, file, { expiresOn: fields.expiresOn, maskedCopyConfirmed: fields.maskedCopyConfirmed });
      else if (owner.kind === "preJoiner") await hrPreJoinersApi.upload(owner.preJoinerId, file, fields);
      else await hrDocumentsApi.upload(owner.userId, file, fields);
      const done = replaces ? "New version uploaded" : "Uploaded";
      toast.success(mode === "self" && type.requiresVerification ? `${done}. HR will check it.` : `${done}.`);
      await documentsChanged(qc);
      onUploaded?.();
      close();
    } catch (err) {
      refuse(uploadRefusal(err, owner), FIELD_OF_CODE[errorCode(err) ?? ""] ?? null);
      refreshIfStale(qc, err);
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  const id = (k: string) => `${base}-${k}`;
  const at = (field: Field) => (problem?.field === field ? problem.text : null);
  const invalid = (field: Field) => (problem?.field === field ? true : undefined);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !sending && close()}>
      <DialogContent
        className="max-h-[92dvh] min-w-0 overflow-y-auto sm:max-w-md"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (replaces ? fileRef.current : firstRef.current)?.focus();
        }}
        onCloseAutoFocus={onCloseFocus}
      >
        <DialogHeader className="border-b border-border pb-3 pr-8">
          <DialogTitle>{dialogTitle(replaces)}</DialogTitle>
          <DialogDescription>
            {replaces ? "The current file is kept as an older version. " : ""}PDF, PNG, JPEG or WebP, up to 10 MB. Images are compressed when stored.
          </DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            runInBackground(submit());
          }}
        >
          {!replaces && (
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor={id("type")}>
                Document type
                <RequiredMark />
              </Label>
              <select
                ref={firstRef}
                id={id("type")}
                aria-required="true"
                aria-invalid={invalid("type")}
                aria-describedby={at("type") ? id("type-error") : undefined}
                className={selectClass}
                value={typeId}
                onChange={(e) => {
                  setTypeId(e.target.value);
                  setMasked(false);
                  setLabel("");
                  setExpiresOn("");
                  setProblem(null);
                }}
              >
                <option value="">Choose a type</option>
                {types.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
              <FieldProblem id={id("type-error")} text={at("type")} />
              {type?.description && <p className="text-xs text-muted-foreground">{type.description}</p>}
            </div>
          )}
          {needsLabel && (
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor={id("label")}>
                Which one is it?
                <RequiredMark />
              </Label>
              <Input
                id={id("label")}
                aria-required="true"
                aria-invalid={invalid("label")}
                aria-describedby={at("label") ? `${id("label-error")} ${id("label-help")}` : id("label-help")}
                className="min-h-[44px]"
                maxLength={HR_DOCUMENT_LABEL_MAX}
                value={label}
                onChange={(e) => setLabel(e.target.value)}
              />
              <FieldProblem id={id("label-error")} text={at("label")} />
              <p id={id("label-help")} className="text-xs text-muted-foreground">
                For example B.Tech, or the company's name. Don't type ID numbers here.
              </p>
            </div>
          )}
          <HrDocumentTypeFields type={type} idBase={base} masked={masked} onMasked={setMasked} expiresOn={expiresOn} onExpiresOn={setExpiresOn} />
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor={id("file")}>
              File
              <RequiredMark />
            </Label>
            <FileDropzone inputRef={fileRef} id={id("file")} aria-required="true" files={file ? [file] : []} onChange={([next]) => setFile(next ?? null)} maxFiles={1} pickerAccept={HR_DOCUMENT_ACCEPT} disabled={sending} hint="PDF, PNG, JPEG or WebP, up to 10 MB" />
          </div>
          <FieldProblem id={id("error")} text={at(null)} />
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={close}>
              Cancel
            </Button>
            <Button type="submit" className="min-h-[44px]" disabled={sending}>
              {sending ? "Uploading..." : "Upload"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
