/**
 * The pre-joiner's own page body (phase 4b): header facts, the HR-only contact card, actions by `can`, the
 * documents card (3a UI with a pre-joiner owner) and the joining checklist card. Every date is the server's
 * calendar day, formatted in UTC; every state-dependent line (seat, retention) comes from the server's view.
 * No id is ever rendered as text. With onboarding off, the page is read-only.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";
import { HR_PRE_JOINER_WITHDRAW_REASON_LABELS, permissions, type HrPreJoinerView } from "@timesheet/shared";
import { EMPLOYMENT_TYPE_OPTIONS } from "../../lib/employment-type";
import { hrExpiryDay } from "../../lib/hr-documents";
import { progressLabel } from "../../lib/hr-checklists";
import { HR_PRE_JOINER_CONTACT_HELP, HR_PRE_JOINERS_OFF_BANNER, joinLabel, preJoinerServerMessage, preJoinerStatusLabel, seatLine } from "../../lib/hr-pre-joiners";
import { useHrmsStatus } from "../../lib/use-hrms";
import { useAuthStore } from "../../store/auth";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { PersonAvatar } from "../attendance/attendance-ui";
import { HrProgressRing } from "./HrProgressRing";
import { HrSpotlightCard } from "./ui";
import { HrChecklistStartDialog } from "./HrChecklistStartDialog";
import { HrExportRecordMenu } from "./HrExportRecordMenu";
import { HR_CANDIDATE_EXPORT_NOTE } from "../../lib/hr-offboarding";
import { HrDocumentsTab } from "./HrDocumentsTab";
import { HrPreJoinerConvertDialog } from "./HrPreJoinerConvertDialog";
import { HrPreJoinerDialog } from "./HrPreJoinerDialog";
import { HrPreJoinerWithdrawDialog } from "./HrPreJoinerWithdrawDialog";
import { PhoneJoinerSteps } from "../phone/people/PhoneJoinerSteps";
import { runInBackground } from "../../lib/run-in-background";
import { hrPreJoinersApi } from "../../services/hr-api";
import { toast } from "../ui/toaster";

const TONE_BADGE = { neutral: "muted", warning: "warning", danger: "destructive", success: "success" } as const;
const STATUS_BADGE = { OFFERED: "muted", ACCEPTED: "default", JOINED: "success", WITHDRAWN: "muted" } as const;
const EMPLOYMENT_LABEL = new Map<string, string>(EMPLOYMENT_TYPE_OPTIONS);
const NO_PERMISSIONS: string[] = [];

export function HrPreJoinerDetail({ preJoiner: p }: Readonly<{ preJoiner: HrPreJoinerView }>) {
  const qc = useQueryClient();
  const status = useHrmsStatus();
  const held = useAuthStore((s) => s.user?.permissions) ?? NO_PERMISSIONS;
  const on = status?.enabled.onboarding === true;
  const canWrite = on && held.includes(permissions.HR_MANAGE);
  const [editing, setEditing] = useState(false);
  const [withdrawing, setWithdrawing] = useState(false);
  const [converting, setConverting] = useState(false);
  const [starting, setStarting] = useState(false);
  const [accepting, setAccepting] = useState(false);
  const acceptRef = useRef(false);
  const { hash } = useLocation();
  // "Open their documents" from a checklist lands on #documents; a SPA does not scroll to the anchor by itself.
  useEffect(() => {
    if (hash === "#documents") document.getElementById("documents")?.scrollIntoView?.();
  }, [hash]);
  const join = joinLabel(p);
  const closed = p.status === "JOINED" || p.status === "WITHDRAWN";
  const open = p.status === "OFFERED" || p.status === "ACCEPTED";
  // A JOINED pre-joiner's checklist (if any) moved to their account at conversion, so the pre-joiner holds none.
  let noChecklistText = `Due dates count from ${p.name}'s planned join date. Tasks for ${p.name} wait in HR's Unassigned list until they join.`;
  if (p.status === "JOINED") noChecklistText = "Any joining checklist moved to their account when they joined. Open their person page to see it.";
  else if (closed) noChecklistText = "No joining checklist was started.";

  const accept = async () => {
    if (acceptRef.current) return;
    acceptRef.current = true;
    setAccepting(true);
    try {
      await hrPreJoinersApi.accept(p.id);
      toast.success("Offer marked as accepted.");
      await qc.invalidateQueries({ queryKey: ["hr", "pre-joiners"] });
    } catch (err) {
      toast.error(preJoinerServerMessage(err, "Could not mark it accepted. Try again."));
    } finally {
      acceptRef.current = false;
      setAccepting(false);
    }
  };

  const facts = [
    p.designation && ["Designation", p.designation],
    p.department && ["Department", p.department],
    p.site && ["Site", p.site.name],
    p.employmentType && ["Employment type", EMPLOYMENT_LABEL.get(p.employmentType) ?? p.employmentType]
  ].filter((f): f is [string, string] => Array.isArray(f));
  const seats = p.status === "ACCEPTED" ? seatLine(p.seats) : null;
  const reasonSuffix = p.withdrawReason ? " (" + HR_PRE_JOINER_WITHDRAW_REASON_LABELS[p.withdrawReason] + ")" : "";

  return (
    <div className="grid min-w-0 gap-5">
      {status && !on && <p className="rounded-lg border border-border p-3 text-sm text-muted-foreground">{HR_PRE_JOINERS_OFF_BANNER}</p>}

      <HrSpotlightCard className="min-w-0 rounded-xl shadow-xs">
        <CardHeader className="pb-3">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <PersonAvatar name={p.name} className="h-12 w-12 ring-2 ring-primary/25" />
            <Badge variant={STATUS_BADGE[p.status]}>{preJoinerStatusLabel(p.status)}</Badge>
            {p.status !== "JOINED" && <Badge variant={TONE_BADGE[join.tone]}>{join.text}</Badge>}
          </div>
        </CardHeader>
        <CardContent className="grid min-w-0 gap-3">
          <dl className="grid min-w-0 gap-2 text-sm sm:grid-cols-2">
            {facts.map(([k, v]) => (
              <div key={k} className="min-w-0">
                <dt className="text-xs text-muted-foreground">{k}</dt>
                <dd className="break-words">{v}</dd>
              </div>
            ))}
            {p.manager && (
              <div className="min-w-0">
                <dt className="text-xs text-muted-foreground">Manager</dt>
                <dd className="break-words">
                  <Link to={`/app/people/${encodeURIComponent(p.manager.id)}`} className="focus-ring inline-flex min-h-[44px] items-center rounded text-primary underline-offset-2 hover:underline">
                    {p.manager.name}
                  </Link>
                </dd>
              </div>
            )}
          </dl>

          {seats && <p className="text-sm">{seats}</p>}
          {p.status === "WITHDRAWN" && (
            <p className="break-words text-sm">
              {`Withdrawn on ${p.withdrawnAt ? hrExpiryDay(p.withdrawnAt) : "an earlier date"}${reasonSuffix}. Kept until ${p.retainUntil ? hrExpiryDay(p.retainUntil) : "the retention date"}. Confirm this period with your counsel.`}
            </p>
          )}
          {p.status === "JOINED" && (
            <div className="grid min-w-0 gap-1">
              <p className="text-sm">{`Joined on ${p.joinedAt ? hrExpiryDay(p.joinedAt) : hrExpiryDay(p.plannedJoinDate)}.`}</p>
              {p.userId && (
                <div>
                  <Button asChild variant="outline" className="min-h-[44px]">
                    <Link to={`/app/people/${encodeURIComponent(p.userId)}`}>Open their person page</Link>
                  </Button>
                </div>
              )}
            </div>
          )}

          {status?.enabled.core === true && held.includes(permissions.HR_VIEW) && held.includes(permissions.HR_MANAGE) && p.status !== "JOINED" && (
            <div className="grid min-w-0 gap-1" data-testid="candidate-export">
              <div>
                <HrExportRecordMenu userId={p.id} candidate />
              </div>
              <p className="text-xs text-muted-foreground">{HR_CANDIDATE_EXPORT_NOTE}</p>
            </div>
          )}

          {canWrite && open && (
            <div className="flex min-w-0 flex-wrap gap-2">
              {p.can.edit && (
                <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setEditing(true)}>
                  Edit
                </Button>
              )}
              {p.can.accept && (
                <Button type="button" variant="outline" className="min-h-[44px]" disabled={accepting} onClick={() => runInBackground(accept())}>
                  {accepting ? "Saving..." : "Mark offer accepted"}
                </Button>
              )}
              {p.can.withdraw && (
                <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setWithdrawing(true)}>
                  Withdraw
                </Button>
              )}
              {p.can.convert && (
                <Button type="button" className="min-h-[44px]" onClick={() => setConverting(true)}>
                  Convert to employee
                </Button>
              )}
            </div>
          )}
        </CardContent>
      </HrSpotlightCard>

      <Card className="rounded-xl shadow-xs">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Contact (HR only)</CardTitle>
          <CardDescription>{HR_PRE_JOINER_CONTACT_HELP}</CardDescription>
        </CardHeader>
        <CardContent className="grid min-w-0 gap-2 text-sm sm:grid-cols-2">
          <div className="min-w-0 rounded-xl border border-border bg-muted/20 p-3">
            <p className="text-xs text-muted-foreground">Personal email</p>
            <p className="break-all">{p.personalEmail ?? "Not recorded"}</p>
          </div>
          <div className="min-w-0 rounded-xl border border-border bg-muted/20 p-3">
            <p className="text-xs text-muted-foreground">Phone</p>
            <p className="break-words">{p.phone ?? "Not recorded"}</p>
          </div>
        </CardContent>
      </Card>

      <Card id="documents" className="rounded-xl shadow-xs">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Documents</CardTitle>
          <CardDescription>{closed ? "Documents HR collected before they joined." : "Documents HR collects before they join. They move to the account when you convert."}</CardDescription>
        </CardHeader>
        <CardContent className="min-w-0">
          <HrDocumentsTab owner={{ kind: "preJoiner", preJoinerId: p.id }} canUpload={p.can.uploadDocuments} />
        </CardContent>
      </Card>

      <PhoneJoinerSteps runId={p.checklist?.runId}>
      <Card className="rounded-xl shadow-xs">
        <CardHeader className="pb-3">
          <CardTitle className="text-base">Joining checklist</CardTitle>
        </CardHeader>
        <CardContent className="grid min-w-0 gap-3">
          {p.checklist ? (
            <div className="flex min-w-0 flex-wrap items-center gap-3">
              <HrProgressRing fraction={p.checklist.progress.done / p.checklist.progress.total}>
                <span aria-hidden="true">{`${p.checklist.progress.done}/${p.checklist.progress.total}`}</span>
              </HrProgressRing>
              <span className="text-sm">{progressLabel(p.checklist.progress)}</span>
              <Button asChild variant="outline" className="min-h-[44px]">
                <Link to={`/app/people/checklists/${encodeURIComponent(p.checklist.runId)}`}>Open the checklist</Link>
              </Button>
            </div>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">{noChecklistText}</p>
              {canWrite && p.can.startChecklist && (
                <div>
                  <Button type="button" className="min-h-[44px]" onClick={() => setStarting(true)}>
                    Start joining checklist
                  </Button>
                </div>
              )}
            </>
          )}
        </CardContent>
      </Card>
      </PhoneJoinerSteps>

      {canWrite && (
        <>
          <HrPreJoinerDialog open={editing} preJoiner={p} onClose={() => setEditing(false)} />
          <HrPreJoinerWithdrawDialog open={withdrawing} preJoinerId={p.id} name={p.name} onClose={() => setWithdrawing(false)} />
          <HrPreJoinerConvertDialog open={converting} preJoiner={p} onClose={() => setConverting(false)} />
          <HrChecklistStartDialog open={starting} subject={{ kind: "preJoiner", preJoinerId: p.id }} name={p.name} onClose={() => setStarting(false)} />
        </>
      )}
    </div>
  );
}
