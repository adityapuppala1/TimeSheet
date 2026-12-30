/**
 * The dry run, then the erase. The preview says exactly what would be erased now (counts by category), what is kept
 * and until when, and the blockers in plain words. A former employee: "Ask to erase" sends a request (a reason; an HR
 * admin with restricted-documents access approves it). A candidate who never joined: "Erase now" stays disabled until
 * ERASE is typed. Erasing cannot be undone, and the dialog says so. The preview is fetched fresh on every open and
 * never cached; a changed record (409 HR_RETENTION_CHANGED) asks for a new preview.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";
import { HR_EXIT_REQUEST_REASON_MAX, HR_RETENTION_BLOCKER_TEXT, HR_RETENTION_WARNING_TEXT, hrPreJoinerEraseSchema, hrRetentionEraseRequestSchema, type HrRetentionCaseView } from "@timesheet/shared";
import { HR_ERASE_APPROVER_NOTE, HR_ERASE_FOREVER, HR_ERASE_WORD, HR_EXIT_NEEDS_APPROVAL, exitDayText, isRetentionChanged, offboardingServerMessage } from "../../lib/hr-offboarding";
import { runInBackground } from "../../lib/run-in-background";
import { hrRetentionApi, hrRetentionPreviewKey } from "../../services/hr-api";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { EXIT_SHEET, FieldError } from "./hr-exit-form";

const countText = (n: number) => (n === 1 ? "1 item" : `${n} items`);

export function HrRetentionPreviewDialog({ target, onClose }: Readonly<{ target: HrRetentionCaseView | null; onClose: () => void }>) {
  return (
    <Dialog open={target !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className={EXIT_SHEET}>{target && <PreviewBody key={target.id} item={target} onClose={onClose} />}</DialogContent>
    </Dialog>
  );
}

function PreviewBody({ item, onClose }: Readonly<{ item: HrRetentionCaseView; onClose: () => void }>) {
  const qc = useQueryClient();
  const base = useId();
  const candidate = item.subjectKind === "PRE_JOINER";
  const q = useQuery({ queryKey: hrRetentionPreviewKey(item.id), queryFn: () => hrRetentionApi.preview(item.id), retry: false, staleTime: 0, gcTime: 0 });
  const [reason, setReason] = useState("");
  const [typed, setTyped] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [serverProblem, setServerProblem] = useState<string | null>(null);
  const [changed, setChanged] = useState(false);
  const [sending, setSending] = useState(false);
  const inFlight = useRef(false);
  const preview = q.data;
  const blocked = (preview?.blockers.length ?? 0) > 0;
  const nothing = preview !== undefined && preview.dueNow.length === 0;
  const canErase = preview !== undefined && !blocked && !nothing && !changed;
  const word = typed === HR_ERASE_WORD;

  const refreshAfter = async () => {
    await Promise.all([qc.invalidateQueries({ queryKey: ["hr", "retention"] }), qc.invalidateQueries({ queryKey: ["hr", "approvals"] })]);
  };
  const previewAgain = async () => {
    setChanged(false);
    setServerProblem(null);
    await q.refetch();
  };

  const submit = async () => {
    if (inFlight.current || !preview) return;
    setServerProblem(null);
    const parsed = candidate
      ? hrPreJoinerEraseSchema.safeParse({ previewHash: preview.previewHash, confirm: typed })
      : hrRetentionEraseRequestSchema.safeParse({ previewHash: preview.previewHash, reason });
    if (!parsed.success) {
      setProblem(parsed.error.issues[0].message);
      document.getElementById(`${base}-${candidate ? "typed" : "reason"}`)?.focus();
      return;
    }
    setProblem(null);
    inFlight.current = true;
    setSending(true);
    try {
      if (candidate) {
        await hrRetentionApi.eraseNow(item.id, parsed.data as { previewHash: string; confirm: "ERASE" });
        toast.success("Erased.");
      } else {
        await hrRetentionApi.requestErase(item.id, parsed.data as { previewHash: string; reason: string });
        toast.success(HR_EXIT_NEEDS_APPROVAL);
      }
      await refreshAfter();
      onClose();
    } catch (e) {
      setServerProblem(offboardingServerMessage(e));
      if (isRetentionChanged(e)) setChanged(true);
      runInBackground(refreshAfter());
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle>{`Preview: ${item.label}`}</DialogTitle>
        <DialogDescription className="break-words">{`${candidate ? "A candidate who never joined" : "A former employee"}. Left on ${exitDayText(item.exitDay)}. Nothing is erased until you confirm below.`}</DialogDescription>
      </DialogHeader>
      <div className="grid max-h-[60dvh] min-w-0 gap-4 overflow-y-auto pr-1 max-md:max-h-none">
        {q.isLoading && <Skeleton className="h-28 w-full" aria-busy="true" aria-label="Loading the preview" />}
        {q.isError && (
          <div role="alert" className="grid min-w-0 gap-2">
            <p className="text-sm text-destructive">{offboardingServerMessage(q.error)}</p>
            <div>
              <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(q.refetch())}>
                Try again
              </Button>
            </div>
          </div>
        )}
        {preview && (
          <>
            <section aria-label="Erased now" className="grid min-w-0 gap-1.5">
              <h3 className="text-sm font-medium">Will be erased now</h3>
              {preview.dueNow.length === 0 && <p className="text-sm text-muted-foreground">Nothing is due for erasure.</p>}
              <ul className="grid min-w-0 gap-1">
                {preview.dueNow.map((d) => (
                  <li key={d.category} className="flex min-w-0 justify-between gap-3 text-sm">
                    <span className="min-w-0 break-words">{d.label}</span>
                    <span className="shrink-0 text-muted-foreground">{countText(d.count)}</span>
                  </li>
                ))}
              </ul>
            </section>
            {preview.keptUntil.length > 0 && (
              <section aria-label="Kept" className="grid min-w-0 gap-1.5">
                <h3 className="text-sm font-medium">Kept for now</h3>
                <ul className="grid min-w-0 gap-1">
                  {preview.keptUntil.map((k) => (
                    <li key={k.category} className="flex min-w-0 justify-between gap-3 text-sm">
                      <span className="min-w-0 break-words">{`${k.label}, until ${exitDayText(k.until)}`}</span>
                      <span className="shrink-0 text-muted-foreground">{countText(k.count)}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {blocked && (
              <section aria-label="Blockers" className="grid min-w-0 gap-1.5 rounded-xl border border-warning/40 bg-warning/5 p-3">
                <h3 className="text-sm font-medium">Can't be erased yet</h3>
                <ul className="grid min-w-0 list-disc gap-1 pl-5 text-sm">
                  {preview.blockers.map((b) => (
                    <li key={b}>{HR_RETENTION_BLOCKER_TEXT[b]}</li>
                  ))}
                </ul>
              </section>
            )}
            {(preview.warnings ?? []).length > 0 && (
              <section aria-label="Do first" className="grid min-w-0 gap-1.5 rounded-xl border border-warning/40 bg-warning/5 p-3">
                <h3 className="text-sm font-medium">Do this first</h3>
                <ul className="grid min-w-0 list-disc gap-1 pl-5 text-sm">
                  {preview.warnings.map((w) => (
                    <li key={w}>{HR_RETENTION_WARNING_TEXT[w]}</li>
                  ))}
                </ul>
              </section>
            )}
            {canErase && (
              <form
                className="grid min-w-0 gap-3 rounded-xl border border-destructive/40 bg-destructive/5 p-3"
                noValidate
                onSubmit={(e) => {
                  e.preventDefault();
                  runInBackground(submit());
                }}
              >
                <p className="text-sm font-medium text-destructive">{HR_ERASE_FOREVER}</p>
                {candidate ? (
                  <div className="grid min-w-0 gap-1.5">
                    <Label htmlFor={`${base}-typed`}>{`Type ${HR_ERASE_WORD} to confirm`}</Label>
                    <Input id={`${base}-typed`} autoComplete="off" value={typed} aria-invalid={Boolean(problem)} aria-describedby={problem ? `${base}-err` : undefined} onChange={(e) => setTyped(e.target.value)} />
                  </div>
                ) : (
                  <div className="grid min-w-0 gap-1.5">
                    <Label htmlFor={`${base}-reason`}>Reason *</Label>
                    <Textarea id={`${base}-reason`} rows={3} maxLength={HR_EXIT_REQUEST_REASON_MAX} aria-invalid={Boolean(problem)} aria-describedby={`${base}-err`} value={reason} onChange={(e) => setReason(e.target.value)} />
                    <p className="text-xs text-muted-foreground">{HR_ERASE_APPROVER_NOTE}</p>
                  </div>
                )}
                <FieldError id={`${base}-err`} message={problem} />
                <div>
                  <Button type="submit" variant="destructive" className="min-h-[44px] w-full sm:w-auto" disabled={sending || (candidate && !word)}>
                    {sendLabel(candidate, sending)}
                  </Button>
                </div>
              </form>
            )}
          </>
        )}
        {serverProblem && (
          <div role="alert" className="grid min-w-0 gap-2">
            <p className="text-sm text-destructive">{serverProblem}</p>
            {changed && (
              <div>
                <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => runInBackground(previewAgain())}>
                  Preview again
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
      <DialogFooter className="gap-2">
        <Button type="button" variant="outline" className="min-h-[44px]" disabled={sending} onClick={onClose}>
          Close
        </Button>
      </DialogFooter>
    </>
  );
}

function sendLabel(candidate: boolean, sending: boolean): string {
  if (sending) return "Sending...";
  return candidate ? "Erase now" : "Ask to erase";
}
