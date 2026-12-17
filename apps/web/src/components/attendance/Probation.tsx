/**
 * 7.6 probation. ProbationAdminView (Organisation -> Probation, admins): counts, the table, and the
 * Confirm / Extend dialogs. ProbationProfileCard (Profile): the signed-in person's own status and end
 * date. Both render nothing while probation is off (the API answers null / 403 then).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { UserCheck } from "lucide-react";
import { useState } from "react";
import { formatDate } from "../../lib/format";
import { PROBATION_TEXT, PROBATION_TONE } from "../../lib/hr-ui";
import { probationServerMessage } from "../../lib/hr-probation";
import { runInBackground } from "../../lib/run-in-background";
import { useHrmsStatus } from "../../lib/use-hrms";
import { hrProbationApi, hrProbationPersonKey, probationApi, type ProbationPerson } from "../../services/hr-api";
import { useAuthStore } from "../../store/auth";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { DatePicker } from "../ui/date-picker";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { EmptyState } from "../ui/empty-state";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { CardError, SectionCard } from "./attendance-ui";
import { ProbationReviewsDialog } from "./ProbationReviewsDialog";
import { useProbationEnabled } from "./WorkFromHome";

const RECOMMENDS = { CONFIRM: "Confirm", EXTEND: "Extend", TERMINATE: "End employment" } as const;
const PENDING_LINE = "An extension is waiting for approval in HR approvals.";

/** "2 of 3 reviews in · Recommends: Extend" (hr:view only: the API sends reviews as null otherwise). */
function reviewSummary(reviews: NonNullable<NonNullable<ProbationPerson["hrms"]>["reviews"]>): string {
  const total = reviews.submitted + reviews.open + reviews.overdue;
  const base = `${reviews.submitted} of ${total} reviews in`;
  return reviews.latest ? `${base} · Recommends: ${RECOMMENDS[reviews.latest.recommendation]}` : base;
}

function dialogDescription(kind: "confirm" | "extend", person: ProbationPerson, hrmsOn: boolean): string {
  if (kind === "confirm") return "They are told they are confirmed. A note is optional.";
  const current = `Current end date: ${person.endDate ?? "not set"}.`;
  return hrmsOn ? `${current} An HR admin decides the request.` : `${current} They are told about the new date and the reason.`;
}

const CONFIRM_LABEL: Record<string, string> = { true: "Confirm anyway", false: "Confirm probation" };
const FINAL_UP_FRONT = "The final review after the extension isn't in yet.";

/** C5: with the final review missing, Confirm needs a permitted approver and a 3-500 character reason. */
function overrideState(finalNeeded: boolean, canOverride: boolean, text: string): { show: boolean; blocked: boolean; reason: string | undefined } {
  const n = text.trim().length;
  return { show: finalNeeded && canOverride, blocked: finalNeeded && (!canOverride || n < 3 || n > 500), reason: finalNeeded && canOverride ? text.trim() : undefined };
}

const isFinalReviewRequired = (err: unknown): boolean => (err as { response?: { data?: { code?: unknown } } })?.response?.data?.code === "PROBATION_FINAL_REVIEW_REQUIRED";

function useConfirmOverride(hrmsOn: boolean, perms: string[], userId: string | null, finalNeeded: boolean, reason: string) {
  const view = useQuery({ queryKey: hrProbationPersonKey(userId ?? ""), queryFn: () => hrProbationApi.person(userId ?? ""), enabled: hrmsOn && userId !== null, retry: false });
  const upFront = view.data?.finalReviewRequired === true;
  const canOverride = view.data?.canOverrideFinalReview ?? (hrmsOn && perms.includes("hr:approve"));
  return { upFront, override: overrideState(finalNeeded || upFront, canOverride, reason) };
}

function OverrideField({ value, onChange }: Readonly<{ value: string; onChange: (v: string) => void }>) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor="prob-override">Reason for confirming without the final review (required)</Label>
      <Textarea id="prob-override" rows={3} maxLength={500} value={value} onChange={(e) => onChange(e.target.value)} />
      <p className="text-xs text-muted-foreground">3 to 500 characters. This is recorded in the audit log.</p>
    </div>
  );
}

/** Ids compare as the database does (case-insensitively). */
const isSelf = (userId: string, viewerId: string | undefined) => viewerId !== undefined && userId.toLowerCase() === viewerId.toLowerCase();

const serverMessage = (err: unknown, fallback: string) => (err as { response?: { data?: { message?: string } } })?.response?.data?.message ?? fallback;

export function ProbationAdminView() {
  const qc = useQueryClient();
  const on = useProbationEnabled();
  const user = useAuthStore((s) => s.user);
  const hrmsOn = Boolean(useHrmsStatus()?.enabled.core);
  const perms = user?.permissions ?? [];
  const canView = hrmsOn && perms.includes("hr:view");
  const canRequest = hrmsOn && perms.includes("hr:manage");
  const [reviewsFor, setReviewsFor] = useState<{ userId: string; name: string } | null>(null);
  const list = useQuery({ queryKey: ["attendance", "probation", "list"], queryFn: probationApi.list, enabled: on, retry: false });
  const [dialog, setDialog] = useState<{ kind: "confirm" | "extend"; person: ProbationPerson } | null>(null);
  const [note, setNote] = useState("");
  const [endDate, setEndDate] = useState("");
  const [error, setError] = useState<string | null>(null);
  // C5: set when the server says the extended final review is still missing; a permitted approver may confirm anyway.
  const [finalNeeded, setFinalNeeded] = useState(false);
  const [overrideReason, setOverrideReason] = useState("");
  const [confirmUserId, setConfirmUserId] = useState<string | null>(null);
  const { upFront, override } = useConfirmOverride(hrmsOn, perms, confirmUserId, finalNeeded, overrideReason);

  const close = () => {
    setDialog(null);
    setNote("");
    setEndDate("");
    setError(null);
    setFinalNeeded(false);
    setConfirmUserId(null);
    setOverrideReason("");
  };
  const done = (msg: string) => {
    toast.success(msg);
    close();
    runInBackground(qc.invalidateQueries({ queryKey: ["attendance", "probation"] }));
  };
  const confirm = useMutation({
    mutationFn: (p: ProbationPerson) => probationApi.confirm(p.userId, note.trim() || undefined, override.reason),
    onSuccess: () => done("Probation confirmed"),
    onError: (err) => {
      setFinalNeeded(isFinalReviewRequired(err));
      setError(hrmsOn ? probationServerMessage(err) : serverMessage(err, "Could not confirm. Try again."));
    }
  });
  const extend = useMutation({
    mutationFn: (p: ProbationPerson) => (hrmsOn ? hrProbationApi.requestExtension(p.userId, { endDate, reason: note.trim() }) : probationApi.extend(p.userId, endDate, note.trim())),
    onSuccess: () => done(hrmsOn ? "Sent for approval. An HR admin decides it in HR approvals." : "Probation extended"),
    onError: (err) => setError(hrmsOn ? probationServerMessage(err) : serverMessage(err, "Could not extend. Try again."))
  });

  const reasonLabel = hrmsOn ? "Reason (for the approver)" : "Reason (required)";
  if (!on) return <EmptyState icon={UserCheck} title="Probation tracking is not switched on" description="Turn it on in Workspace Settings, Attendance & Leave." />;
  const data = list.data;
  const counts = data
    ? [
        ["Overdue", data.counts.overdue],
        ["Due for review", data.counts.due],
        ["On probation", data.counts.onProbation],
        ["Not tracked", data.counts.unknown]
      ]
    : [];

  const renderStatus = (p: ProbationPerson, showReviews: boolean) => (
    <div className="grid min-w-0 gap-1">
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant={PROBATION_TONE[p.status]}>{PROBATION_TEXT[p.status]}</Badge>
        {hrmsOn && p.hrms?.pendingExtension && <Badge variant="warning">Extension waiting for approval</Badge>}
      </div>
      {showReviews && p.hrms?.reviews && <span className="block text-xs text-muted-foreground">{reviewSummary(p.hrms.reviews)}</span>}
    </div>
  );
  const renderActions = (p: ProbationPerson, showReviews: boolean) => (
    <span className="flex flex-wrap gap-1.5 md:justify-end">
      {showReviews && (
        <Button size="sm" variant="outline" className="min-h-[44px] sm:min-h-8" onClick={() => setReviewsFor({ userId: p.userId, name: p.name })}>
          Reviews
        </Button>
      )}
      {p.status !== "CONFIRMED" && (
        <>
          <Button size="sm" className="min-h-[44px] sm:min-h-8" disabled={Boolean(p.hrms?.pendingExtension)} title={p.hrms?.pendingExtension ? PENDING_LINE : undefined} onClick={() => { setConfirmUserId(p.userId); setDialog({ kind: "confirm", person: p }); }}>
            Confirm
          </Button>
          {(!hrmsOn || canRequest) && (
            <Button size="sm" variant="outline" className="min-h-[44px] sm:min-h-8" disabled={Boolean(p.hrms?.pendingExtension)} title={p.hrms?.pendingExtension ? PENDING_LINE : undefined} onClick={() => setDialog({ kind: "extend", person: p })}>
              {hrmsOn ? "Request extension" : "Extend"}
            </Button>
          )}
          {p.hrms?.pendingExtension && <span className="w-full text-xs text-muted-foreground md:text-right">{PENDING_LINE}</span>}
        </>
      )}
    </span>
  );

  return (
    <SectionCard title="Probation" description={data ? `${data.months}-month default; reminders ${data.reminderDays} days before the end` : undefined} headingId="probation-admin">
      {list.isLoading && <Skeleton className="h-40 w-full" aria-busy="true" />}
      {list.isError && <CardError message="Probation could not be loaded." onRetry={() => runInBackground(list.refetch())} />}
      {data && (
        <>
          <dl className="grid grid-cols-2 gap-2 lg:grid-cols-4" aria-label="Probation by status">
            {counts.map(([label, value]) => (
              <div key={label} className="rounded-lg border border-border bg-card p-3">
                <dt className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</dt>
                <dd className="mt-0.5 text-xl font-black tabular-nums">{value}</dd>
              </div>
            ))}
          </dl>
          {Boolean(data.counts.settled) && (
            <p className="text-xs text-muted-foreground">
              {data.counts.settled} {data.counts.settled === 1 ? "person's" : "people's"} probation ended more than 90 days ago, before it was tracked, so they are not listed. Set a probation end date on a person to track them again.
            </p>
          )}
          {data.people.length === 0 && <EmptyState compact icon={UserCheck} title="No one on probation" description="People with a join date appear here until they are confirmed." />}
          {hrmsOn && !canRequest && data.people.length > 0 && <p className="text-xs text-muted-foreground">Extensions are requested by HR.</p>}
          {data.people.length > 0 && (
            <>
              {/* R8: cards below md (the five columns do not fit 360px), the table from md. */}
              <ul className="grid min-w-0 gap-2 md:hidden" aria-label="Probation">
                {data.people.map((p) => {
                  const showReviews = canView && !isSelf(p.userId, user?.id);
                  return (
                    <li key={p.userId} className="grid min-w-0 gap-1.5 rounded-lg border border-border bg-card p-3 text-sm">
                      <p className="min-w-0 break-words font-medium">{p.name}</p>
                      {p.managerName && <p className="min-w-0 break-words text-xs text-muted-foreground">Manager: {p.managerName}</p>}
                      <p className="text-xs text-muted-foreground">
                        {`Joined ${p.joinDate ? formatDate(p.joinDate) : "-"} · Ends ${p.endDate ? formatDate(p.endDate) : "-"}`}
                        {p.extended && <Badge variant="info" className="ml-1.5">Extended</Badge>}
                      </p>
                      {renderStatus(p, showReviews)}
                      {renderActions(p, showReviews)}
                    </li>
                  );
                })}
              </ul>
              <div className="hidden min-w-0 overflow-x-auto rounded-md border border-border md:block">
                <table className="w-full border-collapse text-sm" aria-label="Probation">
                  <thead>
                    <tr className="text-left text-xs text-muted-foreground">
                      <th scope="col" className="px-3 py-2 font-medium">Person</th>
                      <th scope="col" className="px-3 py-2 font-medium">Joined</th>
                      <th scope="col" className="px-3 py-2 font-medium">Ends</th>
                      <th scope="col" className="px-3 py-2 font-medium">Status</th>
                      <th scope="col" className="px-3 py-2 font-medium"><span className="sr-only">Actions</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.people.map((p) => {
                      // D4 (final review B1): nobody reads their own reviews here, hr:view or not (the API blanks them too).
                      const showReviews = canView && !isSelf(p.userId, user?.id);
                      return (
                        <tr key={p.userId} className="border-t border-border">
                          <th scope="row" className="px-3 py-2 text-left font-medium">
                            <span className="block truncate">{p.name}</span>
                            {p.managerName && <span className="block truncate text-xs font-normal text-muted-foreground">Manager: {p.managerName}</span>}
                          </th>
                          <td className="whitespace-nowrap px-3 py-2 tabular-nums text-muted-foreground">{p.joinDate ? formatDate(p.joinDate) : "–"}</td>
                          <td className="whitespace-nowrap px-3 py-2 tabular-nums">
                            {p.endDate ? formatDate(p.endDate) : "–"}
                            {p.extended && <Badge variant="info" className="ml-1.5">Extended</Badge>}
                          </td>
                          <td className="px-3 py-2">{renderStatus(p, showReviews)}</td>
                          <td className="px-3 py-2">{renderActions(p, showReviews)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </>
      )}

      <ProbationReviewsDialog person={reviewsFor} onClose={() => setReviewsFor(null)} />
      <Dialog open={dialog !== null} onOpenChange={(o) => !o && close()}>
        <DialogContent data-testid="probation-dialog">
          {dialog && (
            <>
              <DialogHeader>
                <DialogTitle>{dialog.kind === "confirm" ? `Confirm ${dialog.person.name}` : `Extend probation for ${dialog.person.name}`}</DialogTitle>
                <DialogDescription>
                  {dialogDescription(dialog.kind, dialog.person, hrmsOn)}
                </DialogDescription>
              </DialogHeader>
              <div className="grid gap-3">
                {dialog.kind === "confirm" && hrmsOn && dialog.person.hrms?.reviews && dialog.person.hrms.reviews.submitted === 0 && (
                  <p className="text-sm text-warning-ink">No probation review has been submitted yet.</p>
                )}
                {dialog.kind === "extend" && (
                  <div className="grid gap-1.5">
                    <Label htmlFor="prob-end">New end date</Label>
                    <DatePicker id="prob-end" value={endDate} onChange={setEndDate} minValue={dialog.person.endDate ?? undefined} className="w-full" placeholder="New end date" />
                  </div>
                )}
                <div className="grid gap-1.5">
                  <Label htmlFor="prob-note">{dialog.kind === "confirm" ? "Note (optional)" : reasonLabel}</Label>
                  <Textarea id="prob-note" rows={3} maxLength={hrmsOn && dialog.kind === "extend" ? 500 : 1000} value={note} onChange={(e) => setNote(e.target.value)} />
                  {dialog.kind === "extend" && hrmsOn && <p className="text-xs text-muted-foreground">The approver reads this. {dialog.person.name} doesn't.</p>}
                </div>
                {dialog.kind === "confirm" && upFront && <p role="status" className="text-sm text-warning-ink">{FINAL_UP_FRONT}</p>}
                {dialog.kind === "confirm" && override.show && (
                  <OverrideField value={overrideReason} onChange={setOverrideReason} />
                )}
                {error && (
                  <p role="alert" className="text-sm text-destructive-ink">
                    {error}
                  </p>
                )}
              </div>
              <DialogFooter>
                <Button variant="ghost" onClick={close}>
                  Not yet
                </Button>
                {dialog.kind === "confirm" ? (
                  <Button disabled={confirm.isPending || override.blocked} onClick={() => confirm.mutate(dialog.person)}>
                    {CONFIRM_LABEL[String(override.show)]}
                  </Button>
                ) : (
                  <Button disabled={extend.isPending || !endDate || note.trim().length < 3} onClick={() => extend.mutate(dialog.person)}>
                    {hrmsOn ? "Send for approval" : "Extend probation"}
                  </Button>
                )}
              </DialogFooter>
            </>
          )}
        </DialogContent>
      </Dialog>
    </SectionCard>
  );
}

/** "Confirmed on 2026-01-02", "Ends 2026-03-01", or nothing. */
function probationDateNote(p: { status: string; confirmedAt?: string | null; endDate?: string | null }): string | null {
  if (p.status === "CONFIRMED" && p.confirmedAt) return `Confirmed on ${new Date(p.confirmedAt).toLocaleDateString("en-CA")}`;
  return p.endDate ? `Ends ${p.endDate}` : null;
}

export function ProbationProfileCard() {
  const user = useAuthStore((s) => s.user);
  const mine = useQuery({ queryKey: ["attendance", "probation", "me"], queryFn: probationApi.me, enabled: Boolean(user), retry: false, staleTime: 60_000 });
  const p = mine.data;
  if (!p) return null;
  return (
    <Card data-testid="probation-profile-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-base">
          <UserCheck className="h-4 w-4" aria-hidden="true" />
          Probation
        </CardTitle>
        <CardDescription>Your probation status.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap items-center gap-3 text-sm">
        <Badge variant={PROBATION_TONE[p.status]}>{PROBATION_TEXT[p.status]}</Badge>
        {probationDateNote(p) && <span className="text-muted-foreground">{probationDateNote(p)}</span>}
      </CardContent>
    </Card>
  );
}
