/**
 * Upload one HR document. The chosen File, type, date and checkbox live only in this dialog's state and are
 * reset on close. Client checks (size, extension, expiry, masked-copy confirmation) run first; the server is
 * authoritative and its refusals are mapped to fixed messages. Never sends the file name as a field.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import type { HrDocumentTypeView, HrDocumentView } from "@timesheet/shared";
import { HR_DOCUMENT_ACCEPT, HR_DOCUMENT_MASK_CHECK_LABEL, documentErrorMessage, uploadFieldsProblem, uploadFileProblem } from "../../lib/hr-documents";
import { preJoinerServerMessage } from "../../lib/hr-pre-joiners";
import { runInBackground } from "../../lib/run-in-background";
import { hrDocumentsApi, hrPreJoinersApi } from "../../services/hr-api";
import type { HrDocumentOwner } from "./HrDocumentsTab";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { RequiredMark } from "../ui/form-section";
import { Label } from "../ui/label";
import { toast } from "../ui/toaster";

export interface HrDocumentUploadDialogProps {
  open: boolean;
  owner: HrDocumentOwner;
  mode: "self" | "hr";
  /** Already filtered to the types this viewer may upload. */
  types: HrDocumentTypeView[];
  onClose: () => void;
  onCloseFocus: (e: Event) => void;
  /** Round 3: upload a new version of this document. Its type is fixed (no type picker); `types` should hold that type so
   *  its expiry and masked-copy rules apply. */
  replaces?: HrDocumentView | null;
}

const selectClass = "focus-ring min-h-[44px] w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm";

export function HrDocumentUploadDialog({ open, owner, mode, types, onClose, onCloseFocus, replaces = null }: Readonly<HrDocumentUploadDialogProps>) {
  const qc = useQueryClient();
  const [typeId, setTypeId] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [expiresOn, setExpiresOn] = useState("");
  const [masked, setMasked] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const firstRef = useRef<HTMLSelectElement>(null);
  const base = useId();
  const type = types.find((t) => t.id === (replaces ? replaces.type.id : typeId)) ?? (replaces ? versionTypeFallback(replaces) : null);
  const fileRef = useRef<HTMLInputElement>(null);

  const close = () => {
    setTypeId("");
    setFile(null);
    setExpiresOn("");
    setMasked(false);
    setProblem(null);
    onClose();
  };

  const inFlight = useRef(false);
  const submit = async () => {
    if (inFlight.current) return;
    if (!type) {
      setProblem("Choose a document type.");
      return;
    }
    if (!file) {
      setProblem("Choose a file to upload.");
      return;
    }
    const found = uploadFileProblem(file) ?? uploadFieldsProblem(type, { expiresOn, maskedCopyConfirmed: masked });
    if (found) {
      setProblem(found);
      return;
    }
    setProblem(null);
    inFlight.current = true;
    setSending(true);
    try {
      const fields = {
        typeId: type.id,
        ...(type.hasExpiry ? { expiresOn } : {}),
        ...(type.maskedCopyOnly ? { maskedCopyConfirmed: true } : {})
      };
      if (replaces) await hrDocumentsApi.uploadVersion(replaces.id, file, { expiresOn: fields.expiresOn, maskedCopyConfirmed: fields.maskedCopyConfirmed });
      else if (owner.kind === "preJoiner") await hrPreJoinersApi.upload(owner.preJoinerId, file, fields);
      else await hrDocumentsApi.upload(owner.userId, file, fields);
      const done = replaces ? "New version uploaded" : "Uploaded";
      toast.success(mode === "self" && type.requiresVerification ? `${done}. HR will check it.` : `${done}.`);
      await qc.invalidateQueries({ queryKey: ["hr", "documents"] });
      if (owner.kind === "preJoiner") await qc.invalidateQueries({ queryKey: ["hr", "pre-joiners"] });
      close();
    } catch (err) {
      {
      const base = documentErrorMessage(err, "Could not upload. Try again.");
      setProblem(owner.kind === "preJoiner" ? preJoinerServerMessage(err, base) : base);
      }
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  const id = (k: string) => `${base}-${k}`;
  const errId = id("error");
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !sending && close()}>
      <DialogContent
        className="min-w-0 sm:max-w-md"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (replaces ? fileRef.current : firstRef.current)?.focus();
        }}
        onCloseAutoFocus={onCloseFocus}
      >
        <DialogHeader className="border-b border-border pb-3">
          <DialogTitle>{replaces ? `New version of ${replaces.type.name}` : "Upload a document"}</DialogTitle>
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
            <Label htmlFor={id("type")}>Document type<RequiredMark /></Label>
            <select
              ref={firstRef}
              id={id("type")}
              aria-required="true"
              className={selectClass}
              value={typeId}
              onChange={(e) => {
                setTypeId(e.target.value);
                setMasked(false);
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
            {type?.description && <p className="text-xs text-muted-foreground">{type.description}</p>}
          </div>
          )}
          {type?.uploadNotice && (
            <p role={type.maskedCopyOnly ? "alert" : undefined} className={type.maskedCopyOnly ? "rounded-md border border-warning/40 bg-warning/10 p-3 text-sm" : "text-xs text-muted-foreground"}>
              {type.uploadNotice}
            </p>
          )}
          {type?.maskedCopyOnly && (
            <div className="flex min-h-[44px] items-start gap-2">
              <Checkbox id={id("mask")} className="mt-0.5" checked={masked} onCheckedChange={(v) => setMasked(v === true)} />
              <Label htmlFor={id("mask")} className="leading-snug">
                {HR_DOCUMENT_MASK_CHECK_LABEL}
              </Label>
            </div>
          )}
          {type?.hasExpiry && (
            <div className="grid min-w-0 gap-1.5">
              <Label htmlFor={id("expiry")}>Expiry date</Label>
              <Input id={id("expiry")} type="date" className="min-h-[44px]" value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} />
            </div>
          )}
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor={id("file")}>File<RequiredMark /></Label>
            <Input ref={fileRef} id={id("file")} type="file" aria-required="true" accept={HR_DOCUMENT_ACCEPT} className="min-h-[44px] min-w-0" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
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
            <Button type="submit" className="min-h-[44px]" disabled={sending}>
              {sending ? "Uploading..." : "Upload"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** When the type list does not hold the document's type (archived since, say): its rules as the document view knows them. */
function versionTypeFallback(doc: HrDocumentView): HrDocumentTypeView {
  return {
    id: doc.type.id,
    name: doc.type.name,
    category: doc.type.category,
    restricted: doc.type.restricted,
    maskedCopyOnly: doc.type.maskedCopyOnly,
    hasExpiry: doc.expiresOn !== null,
    requiresVerification: doc.status !== "NOT_REQUIRED",
    employeeCanUpload: true
  } as HrDocumentTypeView;
}
