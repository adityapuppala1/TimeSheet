/**
 * WHAT: People > Policy library (the list and the privacy notice card) and one policy's page (versions, who has accepted).
 * Notice text is plain text only (whitespace-pre-wrap), never HTML. Routes and gates live in App.tsx.
 */
import { useQuery } from "@tanstack/react-query";
import { ScrollText } from "lucide-react";
import { useState } from "react";
import { Link, useParams } from "react-router";
import { permissions, type HrPolicyVersionView } from "@timesheet/shared";
import { HrPolicyLibrary } from "../components/people/HrPolicyLibrary";
import { HrPolicyPeople } from "../components/people/HrPolicyPeople";
import { PageHeader } from "../components/PageHeader";
import { Button } from "../components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../components/ui/dialog";
import { Skeleton } from "../components/ui/skeleton";
import { toast } from "../components/ui/toaster";
import { downloadErrorMessage } from "../lib/hr-documents";
import { policyErrorMessage } from "../lib/hr-policies";
import { runInBackground } from "../lib/run-in-background";
import { hrPoliciesApi, hrPolicyKey } from "../services/hr-api";
import { useAuthStore } from "../store/auth";

const dayText = (iso: string) => new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" }).format(new Date(iso));

export function PeoplePoliciesPage() {
  return (
    <div className="grid min-w-0 gap-5">
      <PageHeader title="Policy library" icon={ScrollText} description="Company policies and the HR privacy notice. People read them and accept each new version." />
      <HrPolicyLibrary />
    </div>
  );
}

export function PeoplePolicyPage() {
  const { policyId = "" } = useParams();
  const q = useQuery({ queryKey: hrPolicyKey(policyId), queryFn: () => hrPoliciesApi.get(policyId), retry: false, enabled: policyId !== "" });
  const [reading, setReading] = useState<HrPolicyVersionView | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const canView = useAuthStore((st) => st.user?.permissions.includes(permissions.HR_VIEW)) === true;
  const p = q.data;

  const download = async (v: HrPolicyVersionView) => {
    if (busy) return;
    setBusy(v.id);
    try {
      await hrPoliciesApi.download(policyId, v);
    } catch (err) {
      toast.error(downloadErrorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="grid min-w-0 gap-5">
      <PageHeader title={p?.title ?? "Policy"} icon={ScrollText} description={p?.description ?? undefined} />
      <div>
        <Button asChild variant="outline" className="min-h-[44px]">
          <Link to="/app/people/policies">Back to the policy library</Link>
        </Button>
      </div>
      {q.isLoading && (
        <div className="grid gap-3" aria-busy="true" aria-label="Loading the policy">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      )}
      {q.isError && (
        <div role="alert" className="grid min-w-0 gap-3 rounded-lg border border-destructive/40 p-4">
          <p className="text-sm text-destructive">{policyErrorMessage(q.error, "Could not load this policy.")}</p>
          <div>
            <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(q.refetch())}>
              Try again
            </Button>
          </div>
        </div>
      )}
      {p && (
        <>
          <section aria-label="Versions" className="grid min-w-0 gap-2">
            <h2 className="text-sm font-semibold">Versions</h2>
            {p.versions.length === 0 && <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">No version has been published yet.</p>}
            <ul className="grid min-w-0 gap-3">
              {p.versions.map((v) => (
                <li key={v.id} className="grid min-w-0 gap-2 rounded-lg border border-border p-3 md:grid-cols-[minmax(0,1fr)_auto] md:items-center">
                  <div className="grid min-w-0 gap-1">
                    <span className="text-sm font-medium">{`Version ${v.number}`}</span>
                    <p className="min-w-0 break-words text-xs text-muted-foreground">{["Published", dayText(v.publishedAt), v.publishedBy ? `by ${v.publishedBy.name}` : ""].filter(Boolean).join(" ")}</p>
                    {v.changeNote && <p className="min-w-0 break-words text-xs">{v.changeNote}</p>}
                  </div>
                  {p.kind === "PRIVACY_NOTICE" ? (
                    <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setReading(v)}>
                      View text
                    </Button>
                  ) : (
                    <Button type="button" variant="outline" className="min-h-[44px]" disabled={busy === v.id} onClick={() => runInBackground(download(v))}>
                      {busy === v.id ? "Opening..." : "Download"}
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          </section>
          {p.currentVersion && canView && (
            <section aria-label="Who has accepted" className="grid min-w-0 gap-2">
              <h2 className="text-sm font-semibold">{`${p.counts.acknowledged} of ${p.counts.inScope} accepted`}</h2>
              <HrPolicyPeople policyId={policyId} />
            </section>
          )}
        </>
      )}
      <Dialog open={reading !== null} onOpenChange={(o) => !o && setReading(null)}>
        <DialogContent className="max-h-[90dvh] min-w-0 overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{reading ? `Version ${reading.number}` : "Text"}</DialogTitle>
            <DialogDescription>{reading ? `Published ${dayText(reading.publishedAt)}` : ""}</DialogDescription>
          </DialogHeader>
          <div className="min-w-0 whitespace-pre-wrap break-words text-sm">{reading?.body ?? ""}</div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
