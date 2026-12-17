/** People > Retention lists: one tab's cases (Due, Coming up, On hold), the "no exit date" count, and Preview / Hold / Release. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive } from "lucide-react";
import { useState } from "react";
import { HR_RETENTION_HOLD_LABELS, type HrRetentionCaseView } from "@timesheet/shared";
import { HR_RETENTION_TABS, exitDayText, noExitDateLine, offboardingServerMessage, retentionDueLine } from "../../lib/hr-offboarding";
import { runInBackground } from "../../lib/run-in-background";
import { hrRetentionApi, hrRetentionKey } from "../../services/hr-api";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { HrEmptyState, revealProps } from "./ui";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { HrExitConfirmDialog } from "./HrExitConfirmDialog";
import { HrRetentionHoldDialog } from "./HrRetentionHoldDialog";
import { HrRetentionPreviewDialog } from "./HrRetentionPreviewDialog";

type View = (typeof HR_RETENTION_TABS)[number]["value"];

function CaseRow({ c, index, writable, onPreview, onHold, onRelease }: Readonly<{ c: HrRetentionCaseView; index: number; writable: boolean; onPreview: () => void; onHold: () => void; onRelease: () => void }>) {
  return (
    <li {...revealProps(index, "grid min-w-0 gap-2 rounded-xl border border-border bg-card p-3 shadow-xs transition-colors hover:bg-primary/5 focus-within:bg-primary/5 md:grid-cols-[minmax(0,1fr)_auto] md:items-center")}>
      <div className="grid min-w-0 gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="min-w-0 break-words text-sm font-medium">{c.label}</span>
          {c.employeeCode && <span className="text-xs text-muted-foreground">{c.employeeCode}</span>}
          {c.hold && <Badge variant="muted">{`On hold: ${HR_RETENTION_HOLD_LABELS[c.hold.reason]}`}</Badge>}
          {c.pendingErase && <Badge variant="warning">Erase request waiting</Badge>}
        </div>
        <p className="break-words text-xs text-muted-foreground">{`${c.subjectKind === "PRE_JOINER" ? "Never joined" : "Left"} ${exitDayText(c.exitDay)} · ${retentionDueLine(c)}`}</p>
      </div>
      {writable && (
        <div className="flex min-w-0 flex-wrap gap-2">
          <Button variant="outline" className="min-h-[44px]" aria-label={`Preview ${c.label}`} onClick={onPreview}>
            Preview
          </Button>
          {c.state === "held" ? (
            <Button variant="outline" className="min-h-[44px]" aria-label={`Release ${c.label}`} onClick={onRelease}>
              Release
            </Button>
          ) : (
            <Button variant="outline" className="min-h-[44px]" aria-label={`Hold ${c.label}`} onClick={onHold}>
              Hold
            </Button>
          )}
        </div>
      )}
    </li>
  );
}

export function HrRetentionQueue({ view, writable }: Readonly<{ view: View; writable: boolean }>) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: hrRetentionKey(view), queryFn: () => hrRetentionApi.queue(view), retry: false });
  const [preview, setPreview] = useState<HrRetentionCaseView | null>(null);
  const [hold, setHold] = useState<HrRetentionCaseView | null>(null);
  const [release, setRelease] = useState<HrRetentionCaseView | null>(null);
  const tab = HR_RETENTION_TABS.find((t) => t.value === view);
  const items = q.data?.items ?? [];

  return (
    <div className="grid min-w-0 gap-3 pt-3">
      {q.isLoading && (
        <div className="grid gap-2" aria-busy="true" aria-label="Loading retention cases">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      )}
      {q.isError && (
        <div role="alert" className="grid min-w-0 gap-3 rounded-xl border border-destructive/40 p-4">
          <p className="text-sm text-destructive">{offboardingServerMessage(q.error)}</p>
          <div>
            <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(q.refetch())}>
              Try again
            </Button>
          </div>
        </div>
      )}
      {q.data && q.data.noExitDateCount > 0 && <p className="text-sm text-muted-foreground">{noExitDateLine(q.data.noExitDateCount)}</p>}
      {q.data && items.length === 0 && <HrEmptyState icon={Archive} title={tab?.empty ?? "Nothing here."} />}
      {items.length > 0 && (
        <ul className="grid min-w-0 gap-2" aria-label="Retention cases">
          {items.map((c, i) => (
            <CaseRow key={c.id} index={i} c={c} writable={writable} onPreview={() => setPreview(c)} onHold={() => setHold(c)} onRelease={() => setRelease(c)} />
          ))}
        </ul>
      )}
      <HrRetentionPreviewDialog target={preview} onClose={() => setPreview(null)} />
      <HrRetentionHoldDialog target={hold} onClose={() => setHold(null)} />
      <HrExitConfirmDialog
        open={release !== null}
        title="Release this hold?"
        description={release ? `${release.label}'s record becomes eligible for erasure again when it is due. Nothing is erased until someone previews and confirms it.` : ""}
        confirmLabel="Release hold"
        cancelLabel="Keep the hold"
        onConfirm={async () => {
          if (!release) return null;
          try {
            await hrRetentionApi.release(release.id);
            toast.success("Hold released.");
            await qc.invalidateQueries({ queryKey: ["hr", "retention"] });
            return null;
          } catch (e) {
            return offboardingServerMessage(e);
          }
        }}
        onClose={() => setRelease(null)}
      />
    </div>
  );
}
