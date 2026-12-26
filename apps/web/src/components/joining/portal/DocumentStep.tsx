/** One document: the notice, the upload, and (for some photos) a check on request. The file can never be opened from here. */
import { useState } from "react";
import { HR_DOCUMENT_MAX_BYTES, hrPublicJoiningDocumentSchema, type HrPublicJoiningDocument } from "@timesheet/shared";
import { dayAndMonth } from "../../../lib/hr-joining";
import { joiningLinkApi } from "../../../services/joining-link-api";
import { HrField } from "../../people/hr-org-ui";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { FileDropzone } from "../../ui/file-dropzone";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { useHrWrite } from "../use-hr-write";
import type { PortalProps } from "./portal-props";

const ACCEPT = { "application/pdf": [".pdf"], "image/*": [".png", ".jpg", ".jpeg", ".webp"] };
const MAX_MB = HR_DOCUMENT_MAX_BYTES / (1024 * 1024);

export function DocumentStep({ token, set, doc }: Readonly<PortalProps & { doc: HrPublicJoiningDocument }>) {
  const [files, setFiles] = useState<File[]>([]);
  const [expiresOn, setExpiresOn] = useState("");
  const [masked, setMasked] = useState(false);
  const [errors, setErrors] = useState<{ file?: string; expiresOn?: string; masked?: string }>({});
  const send = useHrWrite();
  const check = useHrWrite("The photo could not be checked. Try again.");
  const upload = () => {
    const found = {
      file: files.length === 0 ? "Choose a file first." : undefined,
      expiresOn: doc.needsExpiry && !expiresOn ? "Enter the date it expires." : undefined,
      masked: doc.maskedCopyOnly && !masked ? "Confirm that this is a masked copy." : undefined
    };
    send.clear();
    setErrors(found);
    const parsed = hrPublicJoiningDocumentSchema.safeParse({ typeId: doc.typeId, expiresOn: expiresOn || null, maskedCopyConfirmed: masked });
    if (Object.values(found).some(Boolean) || !parsed.success) return;
    send.run(async () => set(await joiningLinkApi.upload(token, parsed.data, files[0])), () => setFiles([]));
  };
  const file = doc.file;
  const boxId = `masked-${doc.typeId}`;
  return (
    <form
      noValidate
      aria-label={doc.title}
      className="grid min-w-0 gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        upload();
      }}
    >
      {doc.notice && <p className="whitespace-pre-line break-words text-sm">{doc.notice}</p>}
      {doc.reason && <p className="break-words text-sm text-destructive">{doc.reason}</p>}
      {file && <p className="text-xs text-muted-foreground">{`Sent on ${dayAndMonth(file.sentAt)}. For your safety it cannot be opened from this link. A new file replaces it.`}</p>}
      {file && doc.canCheck && (
        <div className="grid gap-1">
          <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" disabled={check.pending} onClick={() => check.run(async () => set(await joiningLinkApi.check(token, file.id)))}>
            {check.pending ? "Checking..." : "Check this photo with AI"}
          </Button>
          <p className="text-xs text-muted-foreground">The check is a suggestion. HR verifies every document.</p>
          {check.problem && <p role="alert" className="text-sm text-destructive">{check.problem}</p>}
        </div>
      )}
      <FileDropzone files={files} onChange={setFiles} maxFiles={1} maxSizeMb={MAX_MB} accept={ACCEPT} hint={`A photo (JPG, PNG or WebP) or a PDF, up to ${MAX_MB} MB`} />
      {errors.file && <p role="alert" className="text-sm text-destructive">{errors.file}</p>}
      {doc.needsExpiry && <HrField label="Expires on" required error={errors.expiresOn}>{(p) => <Input {...p} type="date" className="min-h-[44px]" value={expiresOn} onChange={(e) => setExpiresOn(e.target.value)} />}</HrField>}
      {doc.maskedCopyOnly && (
        <div className="grid gap-1">
          <div className="flex min-h-[44px] items-center gap-3">
            <Checkbox id={boxId} checked={masked} onCheckedChange={(v) => setMasked(v === true)} />
            <Label htmlFor={boxId}>This is a masked copy</Label>
          </div>
          {errors.masked && <p role="alert" className="text-sm text-destructive">{errors.masked}</p>}
        </div>
      )}
      {send.problem && <p role="alert" className="text-sm text-destructive">{send.problem}</p>}
      <Button type="submit" className="min-h-[44px] justify-self-start" disabled={send.pending}>{send.pending ? "Sending..." : "Send this file"}</Button>
    </form>
  );
}
