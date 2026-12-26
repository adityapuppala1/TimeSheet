/**
 * People > HR documents > Expiring: on-file documents expiring within 30 / 60 / 90 days (expired ones included).
 * Badges come from the server's expiry fields, never the browser clock. Locked rows say "Restricted" with no actions.
 */
import { useQuery } from "@tanstack/react-query";
import { CalendarCheck2, Download, FileText, Lock } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import type { HrDocumentExpiringWithin, HrExpiringDocumentItem } from "@timesheet/shared";
import { HR_DOCUMENT_STATUS_TEXT, documentErrorMessage, documentStatusTone, downloadErrorMessage, hrExpiryDay } from "../../lib/hr-documents";
import { expiryBadge } from "../../lib/hr-policies";
import { runInBackground } from "../../lib/run-in-background";
import { documentName } from "../../lib/hr-document-list";
import { hrDocumentsApi, hrExpiringDocumentsKey } from "../../services/hr-api";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { HrEmptyState, revealProps } from "./ui";

const TONE_VARIANT = { neutral: "muted", success: "success", danger: "destructive", warning: "warning" } as const;
const BADGE_VARIANT = { neutral: "muted", warning: "warning", danger: "destructive" } as const;
const WINDOWS: HrDocumentExpiringWithin[] = [30, 60, 90];
const personPath = (id: string) => `/app/people/${encodeURIComponent(id)}`;
export const HR_EXPIRING_TRUNCATED = "Showing the first 500. Narrow the window to see the rest.";
export const HR_EXPIRING_EMPTY = "No documents expire in this window.";

function expiresLine(doc: HrExpiringDocumentItem): string {
  if (!doc.expiresOn) return "";
  return `Expires ${hrExpiryDay(doc.expiresOn)}`;
}

export function HrDocumentExpiring() {
  const [within, setWithin] = useState<HrDocumentExpiringWithin>(30);
  const [busy, setBusy] = useState<string | null>(null);
  const list = useQuery({ queryKey: hrExpiringDocumentsKey(within), queryFn: () => hrDocumentsApi.expiring(within), retry: false });
  const items = list.data?.items ?? [];

  const download = async (doc: HrExpiringDocumentItem) => {
    setBusy(doc.id);
    try {
      await hrDocumentsApi.download(doc);
    } catch (err) {
      toast.error(downloadErrorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="grid min-w-0 gap-4">
      <div className="grid gap-1.5 rounded-xl border border-border bg-card p-3 shadow-xs sm:max-w-[244px]">
        <Label htmlFor="hr-expiring-within">Within</Label>
        <select
          id="hr-expiring-within"
          className="focus-ring min-h-[44px] w-full rounded-md border border-input bg-background px-3 text-sm"
          value={within}
          onChange={(e) => setWithin(Number(e.target.value) as HrDocumentExpiringWithin)}
        >
          {WINDOWS.map((w) => (
            <option key={w} value={w}>{`${w} days`}</option>
          ))}
        </select>
      </div>
      {list.isLoading && (
        <div className="grid gap-3" aria-busy="true" aria-label="Loading expiring documents">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      )}
      {list.isError && (
        <div role="alert" className="grid min-w-0 gap-3 rounded-lg border border-destructive/40 p-4">
          <p className="text-sm text-destructive">{documentErrorMessage(list.error, "Could not load expiring documents.")}</p>
          <div>
            <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(list.refetch())}>
              Try again
            </Button>
          </div>
        </div>
      )}
      {list.data && items.length === 0 && <HrEmptyState compact icon={CalendarCheck2} title={HR_EXPIRING_EMPTY} />}
      {items.length > 0 && (
        <ul className="grid min-w-0 gap-3">
          {items.map((doc, i) => {
            const can = doc.locked ? null : doc.can;
            const badge = doc.locked ? null : expiryBadge(doc, false);
            return (
              <li key={doc.id} {...revealProps(i, "grid min-w-0 gap-2 rounded-xl border border-border bg-card p-3 shadow-xs transition-colors hover:bg-primary/5 focus-within:bg-primary/5 md:grid-cols-[minmax(0,1fr)_auto] md:items-center")}>
                <div className="grid min-w-0 gap-1.5">
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                    <Link to={personPath(doc.subject.id)} className="focus-ring inline-flex min-h-[44px] min-w-0 items-center break-words text-sm font-medium underline-offset-2 hover:underline md:min-h-0">
                      {doc.subject.name}
                    </Link>
                    <span className="min-w-0 break-words text-sm text-muted-foreground">{documentName(doc)}</span>
                    {!doc.locked && <Badge variant={TONE_VARIANT[documentStatusTone(doc.status)]}>{HR_DOCUMENT_STATUS_TEXT[doc.status]}</Badge>}
                  </div>
                  {doc.locked ? (
                    <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
                      <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      Restricted
                    </p>
                  ) : (
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <span className="min-w-0 break-words text-xs text-muted-foreground">{expiresLine(doc)}</span>
                      {badge && <Badge variant={BADGE_VARIANT[badge.tone]}>{badge.label}</Badge>}
                    </div>
                  )}
                </div>
                {can?.download && (
                  <div className="flex min-w-0 flex-wrap gap-2">
                    <Button type="button" variant="outline" className="min-h-[44px]" aria-label={`Download ${documentName(doc)} for ${doc.subject.name}`} disabled={busy === doc.id} onClick={() => runInBackground(download(doc))}>
                      <Download className="mr-1.5 h-4 w-4" aria-hidden="true" />
                      {busy === doc.id ? "Downloading..." : "Download"}
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {list.data?.truncated && <p className="text-sm text-muted-foreground">{HR_EXPIRING_TRUNCATED}</p>}
    </div>
  );
}
