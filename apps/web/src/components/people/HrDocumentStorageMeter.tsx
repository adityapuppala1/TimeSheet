/**
 * The HR document storage meter (People > HR documents). Text always carries the true figure; the bar is capped at
 * 100% visually. Warning from 90%, danger from 100%. A native-role progressbar exposes the same figure to assistive tech.
 */
import { useQuery } from "@tanstack/react-query";
import { formatDocumentSize } from "../../lib/hr-documents";
import { hrDocumentStorageKey, hrDocumentsApi } from "../../services/hr-api";
import { Skeleton } from "../ui/skeleton";
import { HrProgressRing } from "./HrProgressRing";
import { HrSpotlightCard } from "./ui";

export const HR_STORAGE_NONE_TEXT = "This plan includes no HR document storage.";
export const HR_STORAGE_PAUSED_TEXT = "Uploads are paused until space is freed. A deleted document frees space only once it is deleted for good.";

export function storageMeterState(usedBytes: number, quotaBytes: number): { percent: number; tone: "ok" | "warning" | "danger" } {
  if (quotaBytes <= 0) return { percent: 0, tone: "ok" };
  const percent = Math.round((usedBytes / quotaBytes) * 100);
  if (usedBytes >= quotaBytes) return { percent, tone: "danger" };
  return { percent, tone: usedBytes / quotaBytes >= 0.9 ? "warning" : "ok" };
}

const BORDER = { ok: "border-border", warning: "border-warning/50", danger: "border-destructive/40" } as const;

export function HrDocumentStorageMeter() {
  const q = useQuery({ queryKey: hrDocumentStorageKey, queryFn: () => hrDocumentsApi.storage(), retry: false });
  if (q.isLoading) return <Skeleton role="status" className="h-16 w-full rounded-xl lg:h-56" aria-busy="true" aria-label="Loading storage use" />;
  if (q.isError || !q.data) {
    return (
      <p role="alert" className="rounded-lg border border-border p-3 text-sm text-muted-foreground">
        Could not load storage use.
      </p>
    );
  }
  const { usedBytes, quotaBytes } = q.data;
  if (quotaBytes <= 0) {
    return (
      <div className="min-w-0 rounded-xl border border-border bg-card p-4 shadow-xs">
        <p className="text-sm font-medium">HR document storage</p>
        <p className="mt-1 break-words text-sm text-muted-foreground">{HR_STORAGE_NONE_TEXT}</p>
      </div>
    );
  }
  const { percent, tone } = storageMeterState(usedBytes, quotaBytes);
  const text = `${formatDocumentSize(usedBytes)} of ${formatDocumentSize(quotaBytes)} used`;
  return (
    <HrSpotlightCard className={`min-w-0 rounded-xl p-4 text-center shadow-xs ${BORDER[tone]}`}>
      <div className="grid min-w-0 gap-1">
        <p className="text-sm font-semibold">HR document storage</p>
        <p className="min-w-0 break-words text-xs text-muted-foreground">{`${text} (${percent}%)`}</p>
      </div>
      <div
        role="progressbar"
        aria-label="HR document storage used"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(percent, 100)}
        aria-valuetext={`${text}, ${percent} percent`}
        className="mt-3 flex justify-center"
      >
        <HrProgressRing fraction={percent / 100} tone={tone} className="h-28 w-28 lg:h-36 lg:w-36 [&>span]:text-2xl">
          <span aria-hidden="true">{`${percent}%`}</span>
        </HrProgressRing>
      </div>
      {tone === "warning" && <p className="mt-2 break-words text-sm text-warning-ink">Storage is almost full.</p>}
      {tone === "danger" && <p className="mt-2 break-words text-sm text-destructive">{HR_STORAGE_PAUSED_TEXT}</p>}
    </HrSpotlightCard>
  );
}
