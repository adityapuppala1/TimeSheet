/**
 * People > Policy library. hr:view reads the privacy notice card and the policy list (counts, "See who"); hr:config adds
 * write controls. Policy writes also need HR documents switched on (a banner says why when it is off); the privacy notice
 * needs core on. An archived policy can be restored (hr:config); the server refuses a restore while a site delete has left the
 * policy with no site (HR_POLICY_SCOPE_REQUIRED: edit its scope first).
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MoreHorizontal, Plus, ScrollText, ShieldCheck } from "lucide-react";
import { useRef, useState } from "react";
import { Link } from "react-router";
import { HR_PRIVACY_NOTICE_TITLE, permissions, type HrPolicyAdminView } from "@timesheet/shared";
import { HR_DOCUMENTS_OFF_BANNER } from "../../lib/hr-documents";
import { HR_ARCHIVE_WARNING, POLICY_WAITING_CLASS, policyDaysWaiting, policyErrorMessage, policyWaitingText, policyWaitingTone } from "../../lib/hr-policies";
import { scopeSummary } from "../../lib/employment-type";
import { runInBackground } from "../../lib/run-in-background";
import { useHrmsStatus } from "../../lib/use-hrms";
import { hrPoliciesApi, hrPoliciesKey, hrPrivacyNoticeKey } from "../../services/hr-api";
import { useAuthStore } from "../../store/auth";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { HrPolicyDialog } from "./HrPolicyDialog";
import { HrPolicyVersionDialog } from "./HrPolicyVersionDialog";
import { HrPrivacyNoticeDialog } from "./HrPrivacyNoticeDialog";
import { HrPolicyRing } from "./HrPolicyRing";
import { HrEmptyState, HrSpotlightCard, revealProps } from "./ui";

const NO_PERMISSIONS: string[] = [];
const dayText = (iso: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" }).format(new Date(iso));
const policyPath = (id: string) => `/app/people/policies/${encodeURIComponent(id)}`;

function ErrorBox({ error, fallback, onRetry }: Readonly<{ error: unknown; fallback: string; onRetry: () => void }>) {
  return (
    <div role="alert" className="grid min-w-0 gap-3 rounded-xl border border-destructive/40 p-4">
      <p className="text-sm text-destructive">{policyErrorMessage(error, fallback)}</p>
      <div>
        <Button variant="outline" className="min-h-[44px]" onClick={onRetry}>
          Try again
        </Button>
      </div>
    </div>
  );
}

export function HrPolicyLibrary() {
  const qc = useQueryClient();
  const status = useHrmsStatus();
  const held = useAuthStore((s) => s.user?.permissions) ?? NO_PERMISSIONS;
  const canConfig = held.includes(permissions.HR_CONFIG);
  const canView = held.includes(permissions.HR_VIEW);
  const coreOn = status?.enabled.core === true;
  const docsEntitled = status?.entitled.documents === true;
  const docsOn = status?.enabled.documents === true;
  const canWritePolicies = canConfig && docsOn;
  const canWriteNotice = canConfig && coreOn;
  const [showArchived, setShowArchived] = useState(false);
  const includeArchived = canConfig && showArchived;
  const [editing, setEditing] = useState<{ policy: HrPolicyAdminView | null } | null>(null);
  const [uploadFor, setUploadFor] = useState<string | null>(null);
  const [noticeOpen, setNoticeOpen] = useState(false);
  const [archiving, setArchiving] = useState<HrPolicyAdminView | null>(null);
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [archiveProblem, setArchiveProblem] = useState<string | null>(null);
  const [restoring, setRestoring] = useState<string | null>(null);
  const [restoreProblem, setRestoreProblem] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);

  const notice = useQuery({ queryKey: hrPrivacyNoticeKey, queryFn: hrPoliciesApi.privacyNotice, retry: false });
  const list = useQuery({ queryKey: hrPoliciesKey(includeArchived), queryFn: () => hrPoliciesApi.list(includeArchived), retry: false, enabled: docsEntitled });
  const rows = (list.data ?? []).filter((p) => p.kind === "POLICY");

  const remember = () => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  };
  const restoreFocus = (e: Event) => {
    const el = opener.current;
    opener.current = null;
    if (el?.isConnected) {
      e.preventDefault();
      el.focus();
    }
  };
  const archive = async () => {
    if (!archiving || archiveBusy) return;
    setArchiveBusy(true);
    setArchiveProblem(null);
    try {
      await hrPoliciesApi.setArchived(archiving.id, true);
      toast.success("Policy archived.");
      await qc.invalidateQueries({ queryKey: ["hr", "policies"] });
      setArchiving(null);
    } catch (err) {
      setArchiveProblem(policyErrorMessage(err, "Could not archive it. Try again."));
    } finally {
      setArchiveBusy(false);
    }
  };

  const restore = async (p: HrPolicyAdminView) => {
    if (restoring) return;
    setRestoring(p.id);
    setRestoreProblem(null);
    try {
      await hrPoliciesApi.setArchived(p.id, false);
      toast.success("Policy restored.");
      await qc.invalidateQueries({ queryKey: ["hr", "policies"] });
    } catch (err) {
      setRestoreProblem(policyErrorMessage(err, "Could not restore it. Try again."));
    } finally {
      setRestoring(null);
    }
  };

  const n = notice.data?.notice ?? null;
  return (
    <div className="grid min-w-0 gap-5">
      {docsEntitled && !docsOn && (
        <Alert>
          <AlertDescription>{HR_DOCUMENTS_OFF_BANNER}</AlertDescription>
        </Alert>
      )}
      <HrSpotlightCard className="min-w-0 rounded-xl shadow-xs">
      <section aria-label="Privacy notice" className="grid min-w-0 gap-2 p-4">
        <h2 className="flex min-w-0 items-center gap-3 text-sm font-semibold">
          <span aria-hidden="true" className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary"><ShieldCheck className="h-5 w-5" /></span>
          {HR_PRIVACY_NOTICE_TITLE}
        </h2>
        {notice.isLoading && <Skeleton className="h-12 w-full" aria-busy="true" aria-label="Loading the privacy notice" />}
        {notice.isError && <ErrorBox error={notice.error} fallback="Could not load the privacy notice." onRetry={() => runInBackground(notice.refetch())} />}
        {notice.data && (
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
            <div className="grid min-w-0 gap-1">
              {n ? (
                <>
                  <p className="text-sm">{n.currentVersion ? `Version ${n.currentVersion.number}, published ${dayText(n.currentVersion.publishedAt)}` : "Not published yet."}</p>
                  <p className="text-xs text-muted-foreground">{`${n.counts.acknowledged} of ${n.counts.inScope} accepted`}</p>
                </>
              ) : (
                <p className="text-sm text-muted-foreground">No privacy notice published yet.</p>
              )}
            </div>
            <div className="flex min-w-0 flex-wrap gap-2">
              {n && canView && (
                <Button asChild variant="outline" className="min-h-[44px]">
                  <Link to={policyPath(n.id)}>See who</Link>
                </Button>
              )}
              {canWriteNotice && (
                <Button
                  type="button"
                  className="min-h-[44px]"
                  onClick={() => {
                    remember();
                    setNoticeOpen(true);
                  }}
                >
                  {n ? "Edit and publish" : "Write the privacy notice"}
                </Button>
              )}
            </div>
          </div>
        )}
      </section>
      </HrSpotlightCard>

      {docsEntitled && (
        <section aria-label="Company policies" className="grid min-w-0 gap-3">
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
            <h2 className="text-sm font-semibold">Company policies</h2>
            <div className="contents min-w-0 flex-wrap items-center gap-3 sm:flex">
              {canConfig && (
                <div className="flex min-h-[44px] items-center gap-2">
                  <Checkbox id="hr-policies-archived" checked={showArchived} onCheckedChange={(v) => setShowArchived(v === true)} />
                  <Label htmlFor="hr-policies-archived">Show archived</Label>
                </div>
              )}
              {canWritePolicies && (
                <Button
                  type="button"
                  className="min-h-[44px] w-full sm:w-auto"
                  onClick={() => {
                    remember();
                    setEditing({ policy: null });
                  }}
                >
                  <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
                  New policy
                </Button>
              )}
            </div>
          </div>
          {list.isLoading && (
            <div className="grid gap-3" aria-busy="true" aria-label="Loading policies">
              <Skeleton className="h-20 w-full" />
              <Skeleton className="h-20 w-full" />
            </div>
          )}
          {list.isError && <ErrorBox error={list.error} fallback="Could not load policies." onRetry={() => runInBackground(list.refetch())} />}
          {restoreProblem && (
            <p role="alert" className="text-sm text-destructive">
              {restoreProblem}
            </p>
          )}
          {list.data && rows.length === 0 && <HrEmptyState compact icon={ScrollText} title="No policies yet." />}
          {(rows.length > 0 || (list.data && canWritePolicies)) && (
            <ul className="grid min-w-0 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {rows.map((p, i) => (
                <PolicyRow
                  key={p.id}
                  index={i}
                  p={p}
                  canView={canView}
                  write={canWritePolicies}
                  onEdit={() => {
                    remember();
                    setEditing({ policy: p });
                  }}
                  onUpload={() => {
                    remember();
                    setUploadFor(p.id);
                  }}
                  onArchive={() => {
                    remember();
                    setArchiveProblem(null);
                    setArchiving(p);
                  }}
                  restoring={restoring === p.id}
                  onRestore={() => runInBackground(restore(p))}
                />
              ))}
              {list.data && canWritePolicies && (
                <li {...revealProps(rows.length, "grid min-w-0")}>
                  <button
                    type="button"
                    className="focus-ring pressable grid min-h-[6rem] min-w-0 place-content-center justify-items-center gap-2 rounded-xl border border-primary/25 bg-primary/5 p-4 text-sm font-semibold transition-colors hover:border-primary/50 hover:bg-primary/10"
                    onClick={() => {
                      remember();
                      setEditing({ policy: null });
                    }}
                  >
                    <Plus className="h-7 w-7 text-primary" aria-hidden="true" />
                    New policy
                  </button>
                </li>
              )}
            </ul>
          )}
        </section>
      )}

      <HrPolicyDialog open={editing !== null} policy={editing?.policy ?? null} onClose={() => setEditing(null)} onCloseFocus={restoreFocus} />
      <HrPolicyVersionDialog policyId={uploadFor} onClose={() => setUploadFor(null)} onCloseFocus={restoreFocus} />
      <HrPrivacyNoticeDialog open={noticeOpen} current={n?.currentVersion?.body ?? null} starter={notice.data?.starter ?? ""} onClose={() => setNoticeOpen(false)} onCloseFocus={restoreFocus} />
      <Dialog open={archiving !== null} onOpenChange={(o) => !o && !archiveBusy && setArchiving(null)}>
        <DialogContent className="min-w-0 sm:max-w-md" onCloseAutoFocus={restoreFocus}>
          <DialogHeader>
            <DialogTitle>Archive this policy?</DialogTitle>
            <DialogDescription>{HR_ARCHIVE_WARNING}</DialogDescription>
          </DialogHeader>
          {archiveProblem && (
            <p role="alert" className="text-sm text-destructive">
              {archiveProblem}
            </p>
          )}
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="min-h-[44px]" disabled={archiveBusy} onClick={() => setArchiving(null)}>
              Cancel
            </Button>
            <Button type="button" variant="destructive" className="min-h-[44px]" disabled={archiveBusy} onClick={() => runInBackground(archive())}>
              {archiveBusy ? "Archiving..." : "Archive policy"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function WaitingLine({ since }: Readonly<{ since: string }>) {
  const days = policyDaysWaiting(since, new Date());
  const text = policyWaitingText(days);
  const tone = policyWaitingTone(days);
  if (!text) return null;
  return <p className={`min-w-0 break-words text-xs ${POLICY_WAITING_CLASS[tone]}`}>{`${text} since the latest version`}</p>;
}

function PolicyRow({
  p,
  index,
  canView,
  write,
  restoring,
  onEdit,
  onUpload,
  onArchive,
  onRestore
}: Readonly<{ p: HrPolicyAdminView; index: number; canView: boolean; write: boolean; restoring: boolean; onEdit: () => void; onUpload: () => void; onArchive: () => void; onRestore: () => void }>) {
  return (
    <li {...revealProps(index, "grid min-w-0")}>
      <HrSpotlightCard className={`flex min-w-0 flex-col gap-4 rounded-xl p-4 shadow-xs ${p.archived ? "opacity-70" : ""}`}>
      <div className="flex min-w-0 items-center gap-4">
      {p.currentVersion && p.counts.inScope > 0 && <HrPolicyRing done={p.counts.acknowledged} total={p.counts.inScope} label={`${Math.floor((p.counts.acknowledged / p.counts.inScope) * 100)}%`} />}
      <div className="grid min-w-0 gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="min-w-0 break-words text-sm font-medium">{p.title}</span>
          <Badge variant="muted">{p.currentVersion ? `Version ${p.currentVersion.number}` : "No version yet"}</Badge>
          {p.archived && <Badge variant="muted">Archived</Badge>}
        </div>
        {p.description && <p className="min-w-0 break-words text-xs text-muted-foreground">{p.description}</p>}
        <p className="min-w-0 break-words text-xs text-muted-foreground">{scopeSummary(p.scope.employmentTypes, p.scope.siteIds)}</p>
        <p className="min-w-0 break-words text-xs text-muted-foreground">{p.currentVersion ? `${p.counts.acknowledged} accepted, ${p.counts.pending} pending` : "Nobody is asked to accept it yet."}</p>
        {p.currentVersion && p.counts.pending > 0 && !p.archived && <WaitingLine since={p.currentVersion.publishedAt} />}
      </div>
      </div>
      <div className="mt-auto flex min-w-0 flex-nowrap items-center gap-2">
        {canView && (
          <Button asChild variant="outline" className="min-h-[44px]">
            <Link to={policyPath(p.id)}>See who</Link>
          </Button>
        )}
        {write && (p.can.edit || (p.can.publish && !p.archived) || (p.can.archive && !p.archived)) && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button type="button" variant="outline" size="icon" className="h-11 w-11" aria-label={`Actions for ${p.title}`}>
                <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {p.can.edit && (
                <DropdownMenuItem className="min-h-[44px]" onSelect={onEdit}>
                  Edit
                </DropdownMenuItem>
              )}
              {p.can.publish && !p.archived && (
                <DropdownMenuItem className="min-h-[44px]" onSelect={onUpload}>
                  Upload new version
                </DropdownMenuItem>
              )}
              {p.can.archive && !p.archived && (
                <DropdownMenuItem className="min-h-[44px]" onSelect={onArchive}>
                  Archive
                </DropdownMenuItem>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        {write && p.can.archive && p.archived && (
          <Button type="button" variant="outline" className="min-h-[44px]" disabled={restoring} onClick={onRestore}>
            {restoring ? "Restoring..." : "Restore"}
          </Button>
        )}
      </div>
      </HrSpotlightCard>
    </li>
  );
}
