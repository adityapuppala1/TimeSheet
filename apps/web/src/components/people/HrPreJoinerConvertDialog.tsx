/**
 * Convert an accepted joiner to an employee. HR never sees or types a password: the server emails a link to choose
 * one to the WORK address (D7). Every 402, 409 and 422 shows the server's fixed message. The summary plus the
 * "Convert" button is the confirmation; "Convert" is disabled while sending and a double click sends once.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { Link } from "react-router";
import { hrPreJoinerConvertSchema, type HrPreJoinerConvertResult, type HrPreJoinerView } from "@timesheet/shared";
import { preJoinerServerMessage } from "../../lib/hr-pre-joiners";
import { runInBackground } from "../../lib/run-in-background";
import { HR_NUMBER_SERIES_KEY, hrNextCodeKey, hrNumberSeriesApi } from "../../services/hr-org-api";
import { documentsChanged } from "../../lib/hr-documents-changed";
import { hrChecklistTemplatesKey, hrChecklistsApi, hrPreJoinerDocumentsKey, hrPreJoinersApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";

export interface HrPreJoinerConvertDialogProps {
  open: boolean;
  preJoiner: HrPreJoinerView;
  onClose: () => void;
}

const docs = (n: number) => (n === 1 ? "1 document" : `${n} documents`);

export function HrPreJoinerConvertDialog({ open, preJoiner, onClose }: Readonly<HrPreJoinerConvertDialogProps>) {
  const sendingRef = useRef(false);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && !sendingRef.current && onClose()}>
      <DialogContent className="max-h-[100dvh] min-w-0 overflow-y-auto max-sm:h-dvh max-sm:max-w-none max-sm:rounded-none sm:max-h-[90dvh] sm:max-w-lg">
        {open && <ConvertForm preJoiner={preJoiner} onClose={onClose} sendingRef={sendingRef} />}
      </DialogContent>
    </Dialog>
  );
}

function ConvertForm({ preJoiner, onClose, sendingRef }: Readonly<{ preJoiner: HrPreJoinerView; onClose: () => void; sendingRef: { current: boolean } }>) {
  const base = useId();
  const qc = useQueryClient();
  const [workEmail, setWorkEmail] = useState("");
  const [employeeCode, setEmployeeCode] = useState("");
  const [override, setOverride] = useState(false);
  const [codeReason, setCodeReason] = useState("");
  const [joinDate, setJoinDate] = useState(preJoiner.plannedJoinDate);
  const [workPhone, setWorkPhone] = useState("");
  const [chosen, setChosen] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<HrPreJoinerConvertResult | null>(null);
  // The view's checklist is the OPEN run, else the newest DONE one: with either, conversion moves it and a templateId is refused (D8).
  const needsTemplate = preJoiner.checklist === null;
  const templates = useQuery({ queryKey: hrChecklistTemplatesKey("ONBOARDING", false), queryFn: () => hrChecklistsApi.templates("ONBOARDING", false), enabled: needsTemplate && result === null, retry: false });
  const documents = useQuery({ queryKey: hrPreJoinerDocumentsKey(preJoiner.id, false), queryFn: () => hrPreJoinersApi.documents(preJoiner.id, false), retry: false });
  const documentCount = (documents.data ?? []).filter((d) => !d.deleted).length;
  const startable = (templates.data ?? []).filter((t) => t.can.start && !t.archived && t.kind === "ONBOARDING");
  const templateId = startable.some((t) => t.id === chosen) ? chosen : (startable[0]?.id ?? "");

  // What conversion will do about the employee code. Until this answers (or if it cannot), the typed field stays.
  const nextCode = useQuery({ queryKey: hrNextCodeKey(preJoiner.id, joinDate), queryFn: () => hrNumberSeriesApi.next(preJoiner.id, joinDate), enabled: result === null && joinDate !== "", retry: false, placeholderData: (previous) => previous });
  const automatic = nextCode.data?.automatic === true;
  const canOverride = automatic && nextCode.data?.canOverride === true;
  const typing = !automatic || (canOverride && override);
  const noFreeCode = automatic && nextCode.data?.preview === null;

  const submit = async () => {
    if (sendingRef.current) return;
    const parsed = hrPreJoinerConvertSchema.safeParse({
      workEmail,
      ...(typing ? { employeeCode } : {}),
      ...(automatic && typing ? { employeeCodeReason: codeReason } : {}),
      joinDate,
      workPhone: workPhone.trim() === "" ? null : workPhone,
      ...(needsTemplate && templateId !== "" ? { templateId } : {})
    });
    if (!parsed.success) {
      setProblem(parsed.error.issues[0]?.message ?? "Check the form and try again.");
      return;
    }
    setProblem(null);
    setSending(true);
    sendingRef.current = true;
    try {
      const res = await hrPreJoinersApi.convert(preJoiner.id, parsed.data);
      setResult(res);
      await Promise.all([
        documentsChanged(qc),
        qc.invalidateQueries({ queryKey: ["hr", "people"] }),
        qc.invalidateQueries({ queryKey: HR_NUMBER_SERIES_KEY }),
        qc.invalidateQueries({ queryKey: ["hr", "next-code"] }),
        qc.invalidateQueries({ queryKey: ["users"] })
      ]);
    } catch (err) {
      setProblem(preJoinerServerMessage(err, "Could not convert. Try again."));
      // The code shown may have gone to someone else, or the numbering may have been switched on or off.
      runInBackground(qc.invalidateQueries({ queryKey: ["hr", "next-code"] }));
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  if (result) {
    return (
      <div className="grid min-w-0 gap-3">
        <DialogHeader className="border-b border-border pb-3">
          <DialogTitle>{`${preJoiner.name} is now an employee.`}</DialogTitle>
          <DialogDescription>A link to choose a password was emailed to their work address.</DialogDescription>
        </DialogHeader>
        {!result.inviteEmail.sent && (
          <p role="alert" className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
            The email didn&apos;t go out. Ask them to use Forgot password on the sign-in page.
          </p>
        )}
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" className="min-h-[44px]" onClick={onClose}>
            Close
          </Button>
          <Button asChild className="min-h-[44px]">
            <Link to={`/app/people/${encodeURIComponent(result.userId)}`}>Open their person page</Link>
          </Button>
        </DialogFooter>
      </div>
    );
  }

  const field = (id: string, label: string, value: string, set: (v: string) => void, extra: { type?: string; required?: boolean; help?: string; inputMode?: "tel" | "email"; max?: number } = {}) => (
    <div className="grid min-w-0 gap-1.5">
      <Label htmlFor={`${base}-${id}`}>{label}</Label>
      <Input id={`${base}-${id}`} aria-invalid={problem ? true : undefined} type={extra.type ?? "text"} inputMode={extra.inputMode} maxLength={extra.max} aria-required={extra.required ? "true" : undefined} aria-describedby={[extra.help ? `${base}-${id}-help` : "", problem ? `${base}-error` : ""].filter(Boolean).join(" ") || undefined} value={value} onChange={(e) => set(e.target.value)} />
      {extra.help && (
        <p id={`${base}-${id}-help`} className="text-xs text-muted-foreground">
          {extra.help}
        </p>
      )}
    </div>
  );
  const errId = `${base}-error`;
  return (
    <>
      <DialogHeader className="border-b border-border pb-3">
        <DialogTitle>Convert to employee</DialogTitle>
        <DialogDescription className="break-words">
          {`This creates an Employee account for ${preJoiner.name}, emails a link to choose a password to the work address, moves ${documents.isSuccess ? docs(documentCount) : "their documents"}${preJoiner.checklist ? " and the joining checklist" : ""} to the account, and uses 1 seat.`}
        </DialogDescription>
      </DialogHeader>
      <form
        noValidate
        className="grid min-w-0 gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          runInBackground(submit());
        }}
      >
        {field("email", "Work email", workEmail, setWorkEmail, { type: "email", inputMode: "email", required: true, max: 254, help: "The set-password link goes here, never to their personal address." })}
        {automatic && !(canOverride && override) && (
          <div className="grid min-w-0 gap-1.5 rounded-md border border-border bg-muted/30 p-3">
            <p className="text-sm font-medium">Employee ID</p>
            <p className="break-all font-mono text-base font-semibold" data-testid="hr-next-code">{noFreeCode ? "No code is free" : nextCode.data?.preview}</p>
            <p className="text-xs text-muted-foreground">
              {noFreeCode ? "Change the next number or the digits in HR settings, Numbering." : "Created automatically. It may change if someone else joins first."}
            </p>
            {canOverride && (
              <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" onClick={() => setOverride(true)}>
                Use a different code
              </Button>
            )}
          </div>
        )}
        {nextCode.isError && (
          <div role="status" className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
            <span className="min-w-0">Could not check whether employee IDs are created automatically.</span>
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => runInBackground(nextCode.refetch())}>
              Try again
            </Button>
          </div>
        )}
        {typing && field("code", "Employee ID", employeeCode, setEmployeeCode, { required: true, max: 64 })}
        {automatic && typing && (
          <>
            {field("reason", "Why a different code", codeReason, setCodeReason, { required: true, max: 200 })}
            <Button type="button" variant="ghost" className="min-h-[44px] justify-self-start" onClick={() => setOverride(false)}>
              Use the automatic code
            </Button>
          </>
        )}
        {field("date", "Join date", joinDate, setJoinDate, { type: "date", required: true })}
        {field("phone", "Work phone (optional)", workPhone, setWorkPhone, { type: "tel", inputMode: "tel" })}
        {needsTemplate && startable.length > 0 && (
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor={`${base}-template`}>Joining checklist</Label>
            <select id={`${base}-template`} className="focus-ring min-h-[44px] w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm" value={templateId} onChange={(e) => setChosen(e.target.value)}>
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
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" className="min-h-[44px]" disabled={sending || nextCode.isLoading || (noFreeCode && !typing)}>
            {sending ? "Converting..." : "Convert"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}
