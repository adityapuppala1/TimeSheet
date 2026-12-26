/**
 * One HR change request. Masked values by default; "Show values" calls reveal directly (NOT through
 * useMutation, whose cache would retain the result) and keeps it in THIS component's useState only: never
 * the query or mutation cache, storage or URL. It is cleared on unmount, on Hide, and when the request's
 * payloadHash or status changes; a response that lands after any of those is dropped. Which buttons show comes
 * from the server's canDecide / canCancel / canReveal plus the caller's permission keys; the S2 rules are
 * not re-implemented here.
 */
import { AlertTriangle, Check, Eye, EyeOff, ShieldCheck, X } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Link } from "react-router";
import { HR_CHANGE_FLAG_LABELS, HR_CHANGE_KIND_LABELS, permissions, type HrChangeRequestView, type HrRevealedValues } from "@timesheet/shared";
import { HR_CHANGE_STATUS_TEXT, HR_CHANGE_STATUS_TONE, HR_REASON_HELP, NOTE_MAX, expiryLabel, isValidRejectNote } from "../../lib/hr-approvals";
import { monthTitle, payrollMonthPath, workspaceRequestMonth } from "../../lib/hr-payroll";
import { errorCode } from "../../lib/hr-support";
import { serverMessage } from "../../lib/payroll";
import { runInBackground } from "../../lib/run-in-background";
import { cn } from "../../lib/utils";
import { hrApprovalsApi } from "../../services/hr-api";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { PersonAvatar } from "../attendance/attendance-ui";
import { HrDocumentChangeFiles } from "./HrDocumentChangeFiles";

export interface HrApprovalCardProps {
  request: HrChangeRequestView;
  /** The caller's resolved permission keys. */
  held: readonly string[];
  busy: boolean;
  highlighted?: boolean;
  /** The three decisions return a promise: the dialog stays open and pending until it settles (rejects keep the note). */
  onApprove: (note?: string) => Promise<unknown>;
  onReject: (note: string) => Promise<unknown>;
  /** The maker's optional reason, trimmed; undefined when blank. */
  onCancel: (reason?: string) => Promise<unknown>;
  /** Reports a failed reveal (the inbox maps the code to a message). */
  onRevealError: (error: unknown) => void;
}

type Dialog = null | "approve" | "reject" | "cancel";

const WHEN_FORMAT = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hour12: false });
function when(iso: string): string {
  return WHEN_FORMAT.format(new Date(iso));
}

const PAY_APPROVE_TEXT: Partial<Record<HrChangeRequestView["kind"], string>> = {
  PAY_RECORD: "The new pay counts from its first day. A decision cannot be undone from here.",
  PAY_ROUND: "The pay records are written straight after. A decision cannot be undone from here."
};

/** Pay changes keep their own rules: the server alone says who may see them, and nothing is masked in part. */
const isPay = (request: HrChangeRequestView): boolean => PAY_APPROVE_TEXT[request.kind] !== undefined;

const approveText = (request: HrChangeRequestView): string => {
  const pay = PAY_APPROVE_TEXT[request.kind];
  if (pay) return pay;
  return request.scope === "workspace" ? "The month re-opens straight away so its attendance and leave can be corrected. A decision cannot be undone from here." : "It is applied straight away and the person is told. A decision cannot be undone from here.";
};

/** 409 HR_PAY_CHANGED on approving: the request is stale, and only its sender can put that right. */
const staleText = (request: HrChangeRequestView): string =>
  request.kind === "PAY_ROUND"
    ? `This pay review no longer matches the records, so it cannot be approved. ${request.maker.name} withdraws it, refreshes the line and sends it again.`
    : `The pay record changed after this was sent, so it cannot be approved. ${request.maker.name} withdraws it and sends it again.`;

const masked = (request: HrChangeRequestView, value: string | null): string | null => (isPay(request) ? "Hidden" : value);

/** A document change has nothing to reveal: its sealed values are only ids. */
const revealable = (request: HrChangeRequestView, held: readonly string[]): boolean =>
  request.kind !== "DOCUMENT_CHANGE" && (isPay(request) || held.includes(permissions.HR_SENSITIVE_VIEW)) && request.canReveal;

function ReviewLink({ request }: Readonly<{ request: HrChangeRequestView }>) {
  if (request.kind !== "PAY_ROUND") return null;
  return (
    <Link to={`/app/people/pay/reviews/${encodeURIComponent(request.field)}`} className="focus-ring inline-flex min-h-[44px] items-center rounded text-xs text-primary underline-offset-2 hover:underline">
      Open the pay review
    </Link>
  );
}

/** A person is a link to their page; a workspace request ("Whole workspace") is plain text, never a link. */
function SubjectName({ request }: Readonly<{ request: HrChangeRequestView }>) {
  if (request.scope === "workspace") return <>{request.subject.name}</>;
  return (
    <Link to={`/app/people/${encodeURIComponent(request.subject.id)}`} className="focus-ring inline-flex min-h-[44px] items-center rounded hover:underline md:min-h-0">
      {request.subject.name}
    </Link>
  );
}

const fieldText = (label: string, month: string | null): string => (month === null ? label : monthTitle(month));

function MonthLink({ month, show }: Readonly<{ month: string | null; show: boolean }>) {
  if (month === null || !show) return null;
  return (
    <Link to={payrollMonthPath(month)} className="focus-ring inline-flex min-h-[44px] items-center rounded text-xs text-primary underline-offset-2 hover:underline">
      {`Open ${monthTitle(month)} payroll`}
    </Link>
  );
}

function ValueBox({ label, value }: Readonly<{ label: string; value: string | null }>) {
  return (
    <div className="min-w-0 rounded-md border border-border bg-muted/30 p-2">
      <dt className="text-[11px] font-medium uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 break-all font-mono text-sm">{value ?? "Not set"}</dd>
    </div>
  );
}

/** What would change: the two files for a document change, the two (masked) values for everything else. */
function RequestValues({ request, revealed }: Readonly<{ request: HrChangeRequestView; revealed: HrRevealedValues | null }>) {
  if (request.kind === "DOCUMENT_CHANGE") return <HrDocumentChangeFiles requestId={request.id} status={request.status} makerId={request.maker.id} />;
  return (
    <dl className="grid gap-2 sm:grid-cols-2">
      <ValueBox label="Current" value={revealed ? revealed.before : masked(request, request.beforeMasked)} />
      <ValueBox label="New" value={revealed ? revealed.after : masked(request, request.afterMasked)} />
    </dl>
  );
}

export function HrApprovalCard({ request, held, busy, highlighted = false, onApprove, onReject, onCancel, onRevealError }: Readonly<HrApprovalCardProps>) {
  const [revealed, setRevealed] = useState<HrRevealedValues | null>(null);
  const [revealPending, setRevealPending] = useState(false);
  const revealSeq = useRef(0);
  const [dialog, setDialog] = useState<Dialog>(null);
  // Kept after close so the title/text don't go blank during the close animation.
  const [lastDialog, setLastDialog] = useState<Exclude<Dialog, null>>("approve");
  const [deciding, setDeciding] = useState(false);
  const [note, setNote] = useState("");
  const [stale, setStale] = useState(false);
  const noteId = useId();
  const helpId = useId();

  const dropReveal = () => {
    revealSeq.current += 1;
    setRevealed(null);
    setRevealPending(false);
  };
  // Unmount, or the request changed underneath (new payload / decided): forget the values and ignore late replies.
  useEffect(() => {
    dropReveal();
    return () => {
      revealSeq.current += 1;
    };
  }, [request.payloadHash, request.status, request.decidedAt]);

  const showValues = async () => {
    const seq = ++revealSeq.current;
    setRevealPending(true);
    try {
      const values = await hrApprovalsApi.reveal(request.id);
      if (revealSeq.current === seq) setRevealed(values);
    } catch (err) {
      if (revealSeq.current !== seq) return;
      toast.error("Could not show the values", { description: serverMessage(err, "Try again.") });
      onRevealError(err);
    } finally {
      if (revealSeq.current === seq) setRevealPending(false);
    }
  };

  const pending = request.status === "PENDING";
  const mayApprove = held.includes(permissions.HR_APPROVE);
  const mayReveal = revealable(request, held);
  const canDecide = pending && mayApprove && request.canDecide;
  const workspace = request.scope === "workspace";
  const workspaceMonth = workspaceRequestMonth(request);
  // D-rule (plan 7 D13): an hr:approve holder reaches the month page through this link; the page's own `can` flags decide the rest.
  const mayOpenMonth = mayApprove || held.includes(permissions.HR_PAYROLL);
  const blocked = pending && mayApprove && !request.canDecide ? request.blockedReason : null;
  // The dialog is opened from state, not an AlertDialogTrigger, so Radix has no trigger to give focus
  // back to on close; keep the button that opened it and return focus there (keyboard users).
  const openerRef = useRef<HTMLElement | null>(null);
  const openDialog = (kind: Exclude<Dialog, null>) => {
    openerRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setLastDialog(kind);
    setDialog(kind);
  };
  const closeDialog = () => {
    setDialog(null);
    setNote("");
  };
  const confirmDisabled = busy || deciding || (dialog === "reject" && !isValidRejectNote(note)) || note.length > NOTE_MAX;
  const dialogCopy: Record<Exclude<Dialog, null>, { title: string; text: string; action: string; label: string }> = {
    approve: { title: "Approve this change?", text: approveText(request), action: "Approve", label: "Note (optional)" },
    reject: { title: "Reject this change?", text: "The request is closed and the person who asked is told. A note is required.", action: "Reject", label: "Why are you rejecting it?" },
    cancel: { title: "Cancel your request?", text: "Nobody will be able to approve it afterwards.", action: "Cancel request", label: "Reason (optional)" }
  };
  const copy = dialogCopy[dialog ?? lastDialog];
  const noteRef = useRef<HTMLTextAreaElement>(null);

  const confirm = async () => {
    const text = note.trim();
    setDeciding(true);
    try {
      if (dialog === "approve") await onApprove(text || undefined);
      else if (dialog === "reject") await onReject(text);
      else if (dialog === "cancel") await onCancel(text || undefined);
      closeDialog();
    } catch (err) {
      if (isPay(request) && errorCode(err) === "HR_PAY_CHANGED") {
        setStale(true);
        closeDialog();
      }
      // The inbox already toasted the failure; keep the dialog and the typed note so the person can retry.
    } finally {
      setDeciding(false);
    }
  };

  return (
    <li id={`hr-request-${request.id}`} className={cn("grid min-w-0 gap-3 rounded-xl border bg-card p-3 shadow-xs transition-colors hover:border-primary/35 focus-within:border-primary/35 motion-safe:animate-fade-in sm:p-4", highlighted ? "border-primary ring-2 ring-primary/40" : "border-border")} aria-label={`${HR_CHANGE_KIND_LABELS[request.kind]} for ${request.subject.name}`}>
      <div className="flex min-w-0 items-start gap-3">
        {!workspace && <PersonAvatar name={request.subject.name} avatarUrl={request.subject.avatarUrl} className="h-9 w-9" />}
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-semibold"><SubjectName request={request} /></p>
          <p className="text-xs text-muted-foreground">
            {HR_CHANGE_KIND_LABELS[request.kind]}
            {request.field !== "-" && <span>{`: ${fieldText(request.fieldLabel, workspaceMonth)}`}</span>}
          </p>
          <MonthLink month={workspaceMonth} show={mayOpenMonth} />
          <ReviewLink request={request} />
        </div>
        <Badge variant={HR_CHANGE_STATUS_TONE[request.status]}>{HR_CHANGE_STATUS_TEXT[request.status]}</Badge>
      </div>

      <p className="text-xs text-muted-foreground">
        Requested by {request.maker.name}, {when(request.createdAt)}
        {pending && ` · ${expiryLabel(request.expiresAt, new Date())}`}
      </p>

      {request.flag && (
        <p role="note" className="flex items-start gap-2 rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm text-warning-ink">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0">{HR_CHANGE_FLAG_LABELS[request.flag]}</span>
        </p>
      )}

      {stale && pending && <p role="alert" className="rounded-md border border-warning/40 bg-warning/10 px-3 py-2 text-sm">{staleText(request)}</p>}

      <RequestValues request={request} revealed={revealed} />

      {revealed && (
        <p className="flex items-center gap-1.5 text-xs text-muted-foreground" role="status">
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          Values revealed. Viewing values is recorded in the audit log.
        </p>
      )}
      {mayReveal && (
        <div>
          {revealed ? (
            <Button variant="outline" className="min-h-[44px] w-full sm:w-auto" onClick={dropReveal}>
              <EyeOff className="mr-1.5 h-4 w-4" aria-hidden="true" />
              Hide values
            </Button>
          ) : (
            <Button variant="outline" className="min-h-[44px] w-full sm:w-auto" disabled={revealPending} onClick={() => runInBackground(showValues())}>
              <Eye className="mr-1.5 h-4 w-4" aria-hidden="true" />
              {revealPending ? "Showing..." : "Show values"}
            </Button>
          )}
          {!revealed && <p className="mt-1 text-xs text-muted-foreground">Viewing values is recorded in the audit log.</p>}
        </div>
      )}

      {request.reason && (
        <div className="grid gap-0.5 text-xs">
          <p className="text-muted-foreground">Reason</p>
          <p className="whitespace-pre-line break-words text-foreground">{request.reason}</p>
        </div>
      )}

      {!pending && (
        <div className="grid gap-0.5 text-xs text-muted-foreground">
          {request.checker && (
            <p>
              {request.status === "REJECTED" ? "Rejected" : "Decided"} by {request.checker.name}
              {request.decidedAt && `, ${when(request.decidedAt)}`}
            </p>
          )}
          {!request.checker && request.decidedAt && <p>{`${HR_CHANGE_STATUS_TEXT[request.status]}, ${when(request.decidedAt)}`}</p>}
          {request.viaFallback && <p>Approved by a super admin (no other HR admin)</p>}
          {request.decisionNote && <p className="whitespace-pre-line break-words text-foreground">Note: {request.decisionNote}</p>}
        </div>
      )}

      {blocked && <p className="text-xs text-muted-foreground">{blocked}</p>}

      {(canDecide || (pending && request.canCancel)) && (
        <div className="flex flex-wrap gap-2">
          {canDecide && (
            <>
              <Button className="min-h-[44px] flex-1" disabled={busy} onClick={() => openDialog("approve")}>
                <Check className="mr-1.5 h-4 w-4" aria-hidden="true" />
                Approve
              </Button>
              <Button variant="outline" className="min-h-[44px] flex-1" disabled={busy} onClick={() => openDialog("reject")}>
                <X className="mr-1.5 h-4 w-4" aria-hidden="true" />
                Reject
              </Button>
            </>
          )}
          {pending && request.canCancel && (
            <Button variant="ghost" className="min-h-[44px] flex-1 sm:flex-none" disabled={busy} onClick={() => openDialog("cancel")}>
              Cancel request
            </Button>
          )}
        </div>
      )}

      <AlertDialog open={dialog !== null} onOpenChange={(open) => !open && !deciding && closeDialog()}>
        <AlertDialogContent
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            noteRef.current?.focus();
          }}
          onCloseAutoFocus={(e) => {
            const opener = openerRef.current;
            openerRef.current = null;
            if (opener?.isConnected) {
              e.preventDefault();
              opener.focus();
            }
          }}
        >
          <AlertDialogHeader className="border-b border-border pb-3">
            <AlertDialogTitle>{copy.title}</AlertDialogTitle>
            <AlertDialogDescription>{copy.text}</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="grid gap-1.5">
            <label htmlFor={noteId} className="text-sm font-medium">
              {copy.label}
            </label>
            <Textarea ref={noteRef} id={noteId} rows={3} maxLength={NOTE_MAX} value={note} aria-describedby={helpId} onChange={(e) => setNote(e.target.value)} />
            <p id={helpId} className="text-xs text-muted-foreground">
              {HR_REASON_HELP}
            </p>
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel className="min-h-[44px]" disabled={deciding}>Cancel</AlertDialogCancel>
            <Button variant={dialog === "approve" ? "default" : "destructive"} className="min-h-[44px]" disabled={confirmDisabled} onClick={() => runInBackground(confirm())}>
              {deciding ? "Working..." : copy.action}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </li>
  );
}
