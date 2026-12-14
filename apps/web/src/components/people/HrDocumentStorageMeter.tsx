/**
 * The HR document storage meter (People > HR documents). Text always carries the true figure; the bar is capped at
 * 100% visually. Warning from 90%, danger from 100%. A native-role progressbar exposes the same figure to assistive tech.
 */
import { useQuery } from "@tanstack/react-query";
import { formatDocumentSize } from "../../lib/hr-documents";
import { hrDocumentStorageKey, hrDocumentsApi } from "../../services/hr-api";
import { Skeleton } from "../ui/skeleton";

export const HR_STORAGE_NONE_TEXT = "This plan includes no HR document storage.";
export const HR_STORAGE_PAUSED_TEXT = "Uploads are paused until space is freed. A deleted document frees space only once it is deleted for good.";

export function storageMeterState(usedBytes: number, quotaBytes: number): { percent: number; tone: "ok" | "warning" | "danger" } {
  if (quotaBytes <= 0) return { percent: 0, tone: "ok" };
  const percent = Math.round((usedBytes / quotaBytes) * 100);
  if (usedBytes >= quotaBytes) return { percent, tone: "danger" };
  return { percent, tone: usedBytes / quotaBytes >= 0.9 ? "warning" : "ok" };
}

const BORDER = { ok: "border-border", warning: "border-amber-500/50", danger: "border-destructive/40" } as const;
const BAR = { ok: "bg-primary", warning: "bg-amber-500", danger: "bg-destructive" } as const;

export function HrDocumentStorageMeter() {
  const q = useQuery({ queryKey: hrDocumentStorageKey, queryFn: () => hrDocumentsApi.storage(), retry: false });
  if (q.isLoading) return <Skeleton role="status" className="h-16 w-full" aria-busy="true" aria-label="Loading storage use" />;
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
      <div className="min-w-0 rounded-lg border border-border p-3">
        <p className="text-sm font-medium">HR document storage</p>
        <p className="mt-1 break-words text-sm text-muted-foreground">{HR_STORAGE_NONE_TEXT}</p>
      </div>
    );
  }
  const { percent, tone } = storageMeterState(usedBytes, quotaBytes);
  const text = `${formatDocumentSize(usedBytes)} of ${formatDocumentSize(quotaBytes)} used`;
  return (
    <div className={`min-w-0 rounded-lg border p-3 ${BORDER[tone]}`}>
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <p className="text-sm font-medium">HR document storage</p>
        <p className="min-w-0 break-words text-sm">{`${text} (${percent}%)`}</p>
      </div>
      <div
        role="progressbar"
        aria-label="HR document storage used"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.min(percent, 100)}
        aria-valuetext={`${text}, ${percent} percent`}
        className="mt-2 h-2 w-full overflow-hidden rounded-full bg-muted"
      >
        <div className={`h-full ${BAR[tone]}`} style={{ width: `${Math.min(percent, 100)}%` }} />
      </div>
      {tone === "warning" && <p className="mt-2 break-words text-sm text-amber-700 dark:text-amber-400">Storage is almost full.</p>}
      {tone === "danger" && <p className="mt-2 break-words text-sm text-destructive">{HR_STORAGE_PAUSED_TEXT}</p>}
    </div>
  );
}
