/**
 * "Request a change" for one sensitive field. The typed value lives only in this dialog's state and is reset
 * on close, so a number does not survive it. Checked inline with the shared schema before anything is sent;
 * the server's message is shown for every refusal. The parent keeps the opener and gives focus back to it.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { HR_PROFILE_FIELD_LABELS, type HrProfileSensitiveField, type HrSensitiveChange } from "@timesheet/shared";
import { HR_REASON_HELP } from "../../lib/hr-approvals";
import { HR_REASON_MAX, HR_REQUEST_SENT, bankConfirmProblem, reasonProblem, sensitiveInputProblem } from "../../lib/hr-profile";
import { serverMessage } from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import { hrProfileApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";

export interface HrProfileChangeDialogProps {
  userId: "me" | string;
  field: HrProfileSensitiveField | null;
  onClose: () => void;
  /** Return focus to whatever opened the dialog. */
  onCloseFocus: (e: Event) => void;
}

interface Form {
  value: string;
  account: string;
  confirm: string;
  ifsc: string;
  bankName: string;
  holder: string;
  reason: string;
}
const EMPTY: Form = { value: "", account: "", confirm: "", ifsc: "", bankName: "", holder: "", reason: "" };

function Field({ id, label, help, children }: Readonly<{ id: string; label: string; help?: string; children: React.ReactNode }>) {
  return (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
      {help && (
        <p id={`${id}-help`} className="text-xs text-muted-foreground">
          {help}
        </p>
      )}
    </div>
  );
}

function singleInput(field: HrProfileSensitiveField) {
  if (field === "aadhaarLast4") return { label: "Last 4 digits of Aadhaar", help: "Only the last 4 digits. Never enter the full number.", type: "text", inputMode: "numeric" as const, maxLength: 4 };
  if (field === "dateOfBirth") return { label: "Date of birth", help: undefined, type: "date", inputMode: undefined, maxLength: undefined };
  return { label: "New " + HR_PROFILE_FIELD_LABELS[field].toLowerCase(), help: undefined, type: "text", inputMode: undefined, maxLength: undefined };
}

function buildChange(field: HrProfileSensitiveField, f: Form): HrSensitiveChange {
  if (field === "bank") return { field, value: { accountNumber: f.account, ifsc: f.ifsc, bankName: f.bankName, accountHolderName: f.holder } };
  return { field, value: f.value } as HrSensitiveChange;
}

export function HrProfileChangeDialog({ userId, field, onClose, onCloseFocus }: Readonly<HrProfileChangeDialogProps>) {
  const qc = useQueryClient();
  const [form, setForm] = useState<Form>(EMPTY);
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const firstRef = useRef<HTMLInputElement>(null);
  const base = useId();
  // Keeps the title and inputs stable while the dialog animates closed (field is already null then).
  const [last, setLast] = useState<HrProfileSensitiveField>("pan");
  useEffect(() => {
    if (field) setLast(field);
  }, [field]);
  const current = field ?? last;
  const set = (key: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm((f) => ({ ...f, [key]: e.target.value }));

  const close = () => {
    setForm(EMPTY);
    setProblem(null);
    onClose();
  };

  const submit = async () => {
    if (!field) return;
    const change = buildChange(field, form);
    const found = sensitiveInputProblem(change) ?? (field === "bank" ? bankConfirmProblem(form.account, form.confirm) : null) ?? reasonProblem(form.reason);
    if (found) {
      setProblem(found);
      return;
    }
    setProblem(null);
    setSending(true);
    try {
      await hrProfileApi.requestChange(userId, change, form.reason.trim());
      toast.success(HR_REQUEST_SENT);
      await qc.invalidateQueries({ queryKey: ["hr", "profile"] });
      close();
    } catch (err) {
      setProblem(serverMessage(err, "Could not send the request. Try again."));
    } finally {
      setSending(false);
    }
  };

  const id = (k: string) => `${base}-${k}`;
  const single = singleInput(current);
  const text = { autoComplete: "off", spellCheck: false } as const;
  const errId = `${base}-error`;
  const invalid = problem ? ({ "aria-invalid": true } as const) : {};
  const singleHelpId = single.help ? `${id("value")}-help` : undefined;
  const describe = (helpId?: string) => {
    const ids = [helpId, problem ? errId : undefined].filter(Boolean).join(" ");
    return ids ? { "aria-describedby": ids } : {};
  };
  return (
    <Dialog open={field !== null} onOpenChange={(open) => !open && !sending && close()}>
      <DialogContent
        className="min-w-0 sm:max-w-md"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          firstRef.current?.focus();
        }}
        onCloseAutoFocus={onCloseFocus}
      >
        <DialogHeader className="border-b border-border pb-3">
          <DialogTitle>{`Request a change: ${HR_PROFILE_FIELD_LABELS[current]}`}</DialogTitle>
          <DialogDescription>HR approves this before it changes. You'll get a notice when it is decided.</DialogDescription>
        </DialogHeader>
        <form
          className="grid min-w-0 gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            runInBackground(submit());
          }}
        >
          {current === "bank" ? (
            <>
              <Field id={id("account")} label="Account number">
                <Input ref={firstRef} id={id("account")} inputMode="numeric" value={form.account} onChange={set("account")} {...text} />
              </Field>
              <Field id={id("confirm")} label="Confirm account number">
                <Input id={id("confirm")} inputMode="numeric" value={form.confirm} onChange={set("confirm")} {...text} />
              </Field>
              <Field id={id("ifsc")} label="IFSC">
                <Input id={id("ifsc")} value={form.ifsc} onChange={set("ifsc")} {...text} />
              </Field>
              <Field id={id("bank")} label="Bank name">
                <Input id={id("bank")} value={form.bankName} onChange={set("bankName")} {...text} />
              </Field>
              <Field id={id("holder")} label="Account holder">
                <Input id={id("holder")} value={form.holder} onChange={set("holder")} {...text} />
              </Field>
            </>
          ) : (
            <Field id={id("value")} label={single.label} help={single.help}>
              <Input ref={firstRef} id={id("value")} {...invalid} {...describe(singleHelpId)} type={single.type} inputMode={single.inputMode} maxLength={single.maxLength} value={form.value} onChange={set("value")} {...text} />
            </Field>
          )}
          <Field id={id("reason")} label="Reason" help={HR_REASON_HELP}>
            <Textarea id={id("reason")} {...describe(`${id("reason")}-help`)} rows={3} maxLength={HR_REASON_MAX} value={form.reason} onChange={set("reason")} />
          </Field>
          {problem && (
            <p id={errId} role="alert" className="text-sm text-destructive">
              {problem}
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={close}>
              Not yet
            </Button>
            <Button type="submit" className="min-h-[44px]" disabled={sending}>
              {sending ? "Sending..." : "Send for approval"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
