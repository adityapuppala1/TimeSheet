/**
 * Read and accept one HR policy or the HR privacy notice. The notice body is plain text (whitespace-pre-wrap, never HTML).
 * A policy is a file: "Open the policy" downloads it with plain async (never a query or mutation cache, 3a D17), and the
 * checkbox stays off until it worked once for THIS version. The dialog reads the item from the shared "mine" query by id,
 * so a refetch after a 409 (a newer version was published) swaps in the new version without closing the dialog.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText, Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { HR_PRIVACY_NOTICE_TITLE, type HrMyPolicyItem } from "@timesheet/shared";
import { HR_POLICY_OPEN_FIRST, HR_POLICY_STALE_MESSAGE, isStalePolicyError, policyErrorMessage, policyStatusLabel } from "../../lib/hr-policies";
import { downloadErrorMessage } from "../../lib/hr-documents";
import { runInBackground } from "../../lib/run-in-background";
import { hrMyPoliciesKey, hrPoliciesApi } from "../../services/hr-api";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Label } from "../ui/label";
import { toast } from "../ui/toaster";

export interface HrPolicyAcceptDialogProps {
  /** The policy (or notice) to show; null closes the dialog. */
  policyId: string | null;
  onClose: () => void;
  onCloseFocus?: (e: Event) => void;
}

export function HrPolicyAcceptDialog({ policyId, onClose, onCloseFocus }: Readonly<HrPolicyAcceptDialogProps>) {
  const mine = useQuery({ queryKey: hrMyPoliciesKey, queryFn: hrPoliciesApi.mine, retry: false, enabled: policyId !== null });
  // Kept here, not in AcceptBody: the body remounts on the new version, and the message must survive that.
  const [stale, setStale] = useState(false);
  useEffect(() => setStale(false), [policyId]);
  const item: HrMyPolicyItem | undefined = policyId === null ? undefined : [mine.data?.privacyNotice, ...(mine.data?.policies ?? [])].find((i) => i?.policyId === policyId) ?? undefined;
  return (
    <Dialog open={policyId !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="min-w-0 sm:max-w-lg" onCloseAutoFocus={onCloseFocus}>
        {item ? (
          // Keyed by version: a new version starts again (nothing opened, nothing ticked).
          <AcceptBody key={item.version.id} item={item} stale={stale} onStale={() => setStale(true)} onClose={onClose} />
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Policy</DialogTitle>
              <DialogDescription>{mine.isLoading ? "Loading..." : "This policy is no longer available."}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button type="button" variant="outline" className="min-h-[44px]" onClick={onClose}>
                Close
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function AcceptBody({ item, stale, onStale, onClose }: Readonly<{ item: HrMyPolicyItem; stale: boolean; onStale: () => void; onClose: () => void }>) {
  const qc = useQueryClient();
  const isNotice = item.kind === "PRIVACY_NOTICE";
  const accepted = item.status === "ACKNOWLEDGED";
  const [openedHere, setOpenedHere] = useState(false);
  // The server records the open when the file is served, so Accept follows `item.opened` after a refetch.
  const opened = item.opened || openedHere;
  const [opening, setOpening] = useState(false);
  const [agreed, setAgreed] = useState(false);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const inFlight = useRef(false);
  const readFirst = !isNotice && !opened;
  const title = isNotice ? HR_PRIVACY_NOTICE_TITLE : item.title;

  const open = async () => {
    setOpening(true);
    setProblem(null);
    try {
      await hrPoliciesApi.download(item.policyId, item.version);
      setOpenedHere(true);
      await qc.invalidateQueries({ queryKey: hrMyPoliciesKey });
    } catch (err) {
      setProblem(downloadErrorMessage(err));
    } finally {
      setOpening(false);
    }
  };

  const accept = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setSending(true);
    setProblem(null);
    try {
      await hrPoliciesApi.accept(item.policyId, item.version.id);
      await qc.invalidateQueries({ queryKey: ["hr", "policies"] });
      toast.success("Thanks. Your acceptance is saved.");
      onClose();
    } catch (err) {
      if (isStalePolicyError(err)) {
        onStale();
        await qc.invalidateQueries({ queryKey: hrMyPoliciesKey });
      } else {
        setProblem(policyErrorMessage(err, "Could not save your acceptance. Try again."));
      }
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  return (
    <>
      <DialogHeader>
        <DialogTitle className="break-words">{title}</DialogTitle>
        <DialogDescription>{`Version ${item.version.number}. ${policyStatusLabel(item)}`}</DialogDescription>
      </DialogHeader>
      {item.description && !isNotice && <p className="min-w-0 break-words text-sm text-muted-foreground">{item.description}</p>}
      {isNotice ? (
        <div className="max-h-[50vh] min-w-0 overflow-y-auto rounded-xl border border-border bg-muted/30 p-3 text-sm">
          <p className="whitespace-pre-wrap break-words">{item.version.body ?? ""}</p>
        </div>
      ) : (
        <div>
          <Button type="button" variant="outline" className="min-h-[44px] w-full sm:w-auto" disabled={opening} onClick={() => runInBackground(open())}>
            {opening ? <Loader2 className="mr-1.5 h-4 w-4 animate-spin" aria-hidden="true" /> : <FileText className="mr-1.5 h-4 w-4" aria-hidden="true" />}
            {opening ? "Opening..." : "Open the policy"}
          </Button>
        </div>
      )}
      {item.version.changeNote && <p className="min-w-0 break-words text-xs text-muted-foreground">{`What changed: ${item.version.changeNote}`}</p>}
      {stale && !problem && (
        <p role="alert" className="min-w-0 break-words text-sm text-destructive">
          {HR_POLICY_STALE_MESSAGE}
        </p>
      )}
      {problem && (
        <p role="alert" className="min-w-0 break-words text-sm text-destructive">
          {problem}
        </p>
      )}
      {!accepted && (
        <div className="grid gap-1">
          <div className="flex min-h-[44px] items-center gap-2">
            <Checkbox id="hr-policy-agree" checked={agreed} disabled={readFirst || sending} aria-describedby={readFirst ? "hr-policy-open-first" : undefined} onCheckedChange={(v) => setAgreed(v === true)} />
            <Label htmlFor="hr-policy-agree">I have read and accept this</Label>
          </div>
          {readFirst && <p id="hr-policy-open-first" className="text-xs text-muted-foreground">{HR_POLICY_OPEN_FIRST}</p>}
        </div>
      )}
      <DialogFooter className="gap-2">
        <Button type="button" variant="outline" className="min-h-[44px]" onClick={onClose}>
          {accepted ? "Close" : "Not yet"}
        </Button>
        {!accepted && (
          <Button type="button" className="min-h-[44px]" disabled={!agreed || sending} onClick={() => runInBackground(accept())}>
            {sending ? "Saving..." : "Accept"}
          </Button>
        )}
      </DialogFooter>
    </>
  );
}
