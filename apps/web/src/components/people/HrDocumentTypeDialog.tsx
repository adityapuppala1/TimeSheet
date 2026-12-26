/**
 * Create or edit a document type. MEDICAL forces Sensitive on and disables it; POLICY_ACK is never offered.
 * Server refusals map to fixed messages (never the server's own text). State resets on close.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState, type MutableRefObject } from "react";
import {
  HR_DOCUMENT_CATEGORY_LABELS,
  HR_DOCUMENT_RETENTION_DEFAULT_YEARS,
  hrDocumentTypeEditableCategories,
  hrDocumentTypeInputSchema,
  type HrDocumentTypeEditableCategory,
  type HrDocumentTypeInput,
  type HrDocumentTypeView
} from "@timesheet/shared";
import { HR_DOCUMENT_MEDICAL_NOTE, HR_DOCUMENT_RETENTION_NOTE, documentErrorMessage } from "../../lib/hr-documents";
import { runInBackground } from "../../lib/run-in-background";
import { hrDocumentsApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { FORM_DIALOG_CLASS, FORM_FIELD_FULL, FormSection, RequiredMark } from "../ui/form-section";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";

export interface HrDocumentTypeDialogProps {
  open: boolean;
  /** null = create. */
  type: HrDocumentTypeView | null;
  onClose: () => void;
  onCloseFocus: (e: Event) => void;
}

const selectClass = "focus-ring min-h-[44px] w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm";

interface Draft {
  name: string;
  category: HrDocumentTypeEditableCategory;
  description: string;
  uploadNotice: string;
  employeeCanUpload: boolean;
  requiresVerification: boolean;
  hasExpiry: boolean;
  maskedCopyOnly: boolean;
  allowSeveral: boolean;
  sensitive: boolean;
  retention: string;
}

function draftOf(t: HrDocumentTypeView | null): Draft {
  // Policy acknowledgement types are managed with the policy library; they can never be re-categorised here.
  if (t?.category === "POLICY_ACK") throw new Error("POLICY_ACK types are not editable here");
  return {
    name: t?.name ?? "",
    category: t ? t.category : "OTHER",
    description: t?.description ?? "",
    uploadNotice: t?.uploadNotice ?? "",
    employeeCanUpload: t?.employeeCanUpload ?? true,
    requiresVerification: t?.requiresVerification ?? true,
    hasExpiry: t?.hasExpiry ?? false,
    maskedCopyOnly: t?.maskedCopyOnly ?? false,
    allowSeveral: t?.allowSeveral ?? false,
    sensitive: t?.sensitive ?? false,
    retention: String(t?.retentionYearsAfterExit ?? HR_DOCUMENT_RETENTION_DEFAULT_YEARS)
  };
}

export function HrDocumentTypeDialog({ open, type, onClose, onCloseFocus }: Readonly<HrDocumentTypeDialogProps>) {
  // True while a save is in flight: Escape, the overlay and Cancel all stay put until it settles.
  const sendingRef = useRef(false);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !sendingRef.current && onClose()}>
      <DialogContent className={FORM_DIALOG_CLASS} onCloseAutoFocus={onCloseFocus}>
        {/* Keyed so each open starts from the type's own values. Policy types are never editable here. */}
        {open && type?.category !== "POLICY_ACK" && <TypeForm key={type?.id ?? "new"} type={type} onClose={onClose} sendingRef={sendingRef} />}
      </DialogContent>
    </Dialog>
  );
}

function TypeForm({ type, onClose, sendingRef }: Readonly<{ type: HrDocumentTypeView | null; onClose: () => void; sendingRef: MutableRefObject<boolean> }>) {
  const qc = useQueryClient();
  const base = useId();
  const [d, setD] = useState<Draft>(() => draftOf(type));
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const medical = d.category === "MEDICAL";
  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => setD((p) => ({ ...p, [k]: v }));

  const submit = async () => {
    const parsed = hrDocumentTypeInputSchema.safeParse({
      name: d.name,
      category: d.category,
      description: d.description,
      uploadNotice: d.uploadNotice,
      employeeCanUpload: d.employeeCanUpload,
      requiresVerification: d.requiresVerification,
      hasExpiry: d.hasExpiry,
      maskedCopyOnly: d.maskedCopyOnly,
      allowSeveral: d.allowSeveral,
      sensitive: medical ? true : d.sensitive,
      retentionYearsAfterExit: d.retention.trim() === "" ? Number.NaN : Number(d.retention)
    });
    if (!parsed.success) {
      setProblem(parsed.error.issues[0]?.message ?? "Check the form and try again.");
      return;
    }
    const body: HrDocumentTypeInput = parsed.data;
    setProblem(null);
    setSending(true);
    sendingRef.current = true;
    try {
      if (type) await hrDocumentsApi.updateType(type.id, body);
      else await hrDocumentsApi.createType(body);
      toast.success(type ? "Document type saved." : "Document type added.");
      await qc.invalidateQueries({ queryKey: ["hr", "document-types"] });
      sendingRef.current = false;
      onClose();
    } catch (err) {
      setProblem(documentErrorMessage(err, "Could not save. Try again."));
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  const check = (id: string, label: string, key: "employeeCanUpload" | "requiresVerification" | "hasExpiry" | "maskedCopyOnly" | "allowSeveral") => (
    <div className="flex min-h-[44px] items-center gap-2">
      <Checkbox id={`${base}-${id}`} checked={d[key]} onCheckedChange={(v) => set(key, v === true)} />
      <Label htmlFor={`${base}-${id}`}>{label}</Label>
    </div>
  );

  return (
    <>
      <DialogHeader className="border-b border-border pb-3">
        <DialogTitle>{type ? "Edit document type" : "New document type"}</DialogTitle>
        <DialogDescription>Restricted types open only for HR with the documents permission.</DialogDescription>
      </DialogHeader>
      <form
        className="grid min-w-0 gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          runInBackground(submit());
        }}
      >
        <FormSection title="Details">
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${base}-name`}>
            Name
            <RequiredMark />
          </Label>
          <Input id={`${base}-name`} aria-required="true" value={d.name} maxLength={80} onChange={(e) => set("name", e.target.value)} />
        </div>
        <div className={`grid min-w-0 gap-1.5 ${FORM_FIELD_FULL}`}>
          <Label htmlFor={`${base}-desc`}>Description</Label>
          <Input id={`${base}-desc`} value={d.description} maxLength={300} onChange={(e) => set("description", e.target.value)} />
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${base}-cat`}>Category</Label>
          <select id={`${base}-cat`} className={selectClass} value={d.category} onChange={(e) => set("category", e.target.value as HrDocumentTypeEditableCategory)}>
            {hrDocumentTypeEditableCategories.map((c) => (
              <option key={c} value={c}>
                {HR_DOCUMENT_CATEGORY_LABELS[c]}
              </option>
            ))}
          </select>
        </div>
        </FormSection>
        <FormSection title="Rules">
        <div className="grid min-w-0 gap-1">
          <div className="flex min-h-[44px] items-center gap-2">
            <Checkbox id={`${base}-sens`} checked={medical || d.sensitive} disabled={medical} aria-describedby={medical ? `${base}-sens-help` : undefined} onCheckedChange={(v) => set("sensitive", v === true)} />
            <Label htmlFor={`${base}-sens`}>Sensitive</Label>
          </div>
          {medical && (
            <p id={`${base}-sens-help`} className="text-xs text-muted-foreground">
              {HR_DOCUMENT_MEDICAL_NOTE}
            </p>
          )}
        </div>
        {check("emp", "Employees can upload this", "employeeCanUpload")}
        {check("ver", "HR checks each upload", "requiresVerification")}
        {check("exp", "Has an expiry date", "hasExpiry")}
        {check("mask", "Masked copy only (last 4 digits)", "maskedCopyOnly")}
        {check("several", "A person can have several of these", "allowSeveral")}
        </FormSection>
        <FormSection title="Upload">
        <div className={`grid min-w-0 gap-1.5 ${FORM_FIELD_FULL}`}>
          <Label htmlFor={`${base}-notice`}>Warning shown on upload</Label>
          <Textarea id={`${base}-notice`} rows={2} maxLength={300} value={d.uploadNotice} onChange={(e) => set("uploadNotice", e.target.value)} />
        </div>
        <div className="grid min-w-0 gap-1.5">
          <Label htmlFor={`${base}-ret`}>Retention after exit (years)</Label>
          <Input id={`${base}-ret`} type="number" inputMode="numeric" min={1} max={50} value={d.retention} aria-describedby={`${base}-ret-help`} onChange={(e) => set("retention", e.target.value)} />
          <p id={`${base}-ret-help`} className="text-xs text-muted-foreground">
            {HR_DOCUMENT_RETENTION_NOTE}
          </p>
        </div>
        </FormSection>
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
            {sending ? "Saving..." : "Save"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
