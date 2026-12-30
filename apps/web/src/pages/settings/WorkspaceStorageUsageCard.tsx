/**
 * WHAT: this workspace's file storage against its plan limit (storage phase B), with where the bytes
 * are: attachments, HR documents, profile pictures and the logo. Face imagery is not counted.
 *
 * The figure is the server's cached meter, never a disk walk per request: uploads add to it as they
 * land, and a count every six hours (or "Recount now") brings deletions back in. At 100% new uploads
 * are refused with STORAGE_LIMIT_REACHED; reading, downloading and deleting are never blocked.
 *
 * WHO renders this: StorageAndLogsCard.tsx, at the top of the "Storage & logs" settings tab.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Database, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import {
  STORAGE_WARNING_PERCENTS,
  formatStorageBytes,
  storageMeterTone,
  type WorkspaceStorageBreakdown,
  type WorkspaceStorageUsage
} from "@timesheet/shared";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../../components/ui/card";
import { Progress } from "../../components/ui/progress";
import { Skeleton } from "../../components/ui/skeleton";
import { formatStorageUsed, storagePercent } from "../../lib/storage-usage-format";
import { settingsApi } from "../../services/api";

const QUERY_KEY = ["settings", "storage", "usage"] as const;

const PARTS: Array<{ key: keyof WorkspaceStorageBreakdown; label: string; hint: string }> = [
  { key: "attachments", label: "Attachments", hint: "Tickets, timesheets and email intake" },
  { key: "hrDocuments", label: "HR documents", hint: "Employee documents and policies" },
  { key: "avatars", label: "Profile pictures", hint: "One per person" },
  { key: "logo", label: "Logo", hint: "Workspace branding" },
  { key: "buddyFiles", label: "Chat files", hint: "Pictures, video and documents in Buddy Chat" }
];

const TONE_FILL = { ok: "bg-primary", warning: "bg-warning", danger: "bg-destructive" } as const;

function UsageStatus({ usage }: Readonly<{ usage: WorkspaceStorageUsage }>) {
  const tone = storageMeterTone(usage.usedBytes, usage.limitBytes);
  if (usage.limitBytes <= 0) return <Badge variant="destructive">No file storage on this plan</Badge>;
  if (tone === "danger") return <Badge variant="destructive">Full</Badge>;
  if (tone === "warning") return <Badge variant="warning">Nearly full</Badge>;
  return <Badge variant="success">OK</Badge>;
}

export function WorkspaceStorageUsageCard() {
  const queryClient = useQueryClient();
  const usage = useQuery({ queryKey: QUERY_KEY, queryFn: settingsApi.getStorageUsage });
  const recount = useMutation({
    mutationFn: settingsApi.recountStorageUsage,
    onSuccess: (fresh) => {
      // Within a minute of the last count the server answers with that count instead of walking again.
      if (fresh.countedAt && fresh.countedAt === usage.data?.countedAt) {
        toast.info("Already up to date", { description: "Storage was counted less than a minute ago. Try again shortly." });
      }
      queryClient.setQueryData(QUERY_KEY, fresh);
    }
  });

  if (usage.isLoading) return <Skeleton className="h-56 w-full" />;
  if (!usage.data) {
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <Database className="h-4 w-4 text-primary" /> Workspace storage
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 p-3">
            <p role="alert" className="text-sm text-destructive">Couldn't read this workspace's storage use.</p>
            <Button size="sm" variant="outline" onClick={() => usage.refetch()}>Retry</Button>
          </div>
        </CardContent>
      </Card>
    );
  }

  const data = usage.data;
  const tone = storageMeterTone(data.usedBytes, data.limitBytes);
  const percent = storagePercent(data.usedBytes, data.limitBytes);
  const largest = Math.max(1, ...PARTS.map((part) => data.breakdown[part.key]));

  return (
    <Card>
      <CardHeader>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="flex items-center gap-2 text-base">
            <Database className="h-4 w-4 text-primary" /> Workspace storage
          </CardTitle>
          <UsageStatus usage={data} />
        </div>
        <CardDescription>
          Every file this workspace keeps counts toward its plan's storage: attachments, HR documents, profile pictures and
          the logo. Workspace admins are notified at {STORAGE_WARNING_PERCENTS.join("% and ")}%. When it is full, new uploads
          are refused; reading, downloading and deleting files always keep working.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div className="grid gap-2">
          <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
            <p className="text-sm">
              <span className="text-lg font-semibold tabular-nums">{formatStorageUsed(data.usedBytes, data.limitBytes)}</span>
              <span className="text-muted-foreground"> of {formatStorageBytes(data.limitBytes)}</span>
            </p>
            <p className="text-sm font-medium tabular-nums text-muted-foreground">{percent}%</p>
          </div>
          <Progress
            value={percent}
            className="h-2"
            indicatorClassName={TONE_FILL[tone]}
            aria-label={`Storage used: ${percent}%`}
          />
        </div>

        <ul className="grid gap-2 sm:grid-cols-2" aria-label="Storage by kind of file">
          {PARTS.map((part) => (
            <li key={part.key} className="min-w-0 rounded-lg border px-3 py-2">
              <div className="flex items-baseline justify-between gap-2">
                <span className="min-w-0 truncate text-sm font-medium">{part.label}</span>
                <span className="shrink-0 text-sm tabular-nums">{formatStorageBytes(data.breakdown[part.key])}</span>
              </div>
              <p className="truncate text-xs text-muted-foreground">{part.hint}</p>
              <Progress
                value={(data.breakdown[part.key] / largest) * 100}
                className="mt-2 h-1"
                indicatorClassName="bg-accent"
                aria-hidden
              />
            </li>
          ))}
        </ul>

        <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-muted-foreground">
          <p className="min-w-0">
            {data.countedAt
              ? `Last counted ${new Date(data.countedAt).toLocaleString()}. Uploads since then are already included; deleted attachments leave the total within a minute.`
              : "Not counted yet."}
          </p>
          <Button size="sm" variant="outline" onClick={() => recount.mutate()} disabled={recount.isPending}>
            <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${recount.isPending ? "animate-spin" : ""}`} aria-hidden />
            {recount.isPending ? "Counting…" : "Recount now"}
          </Button>
        </div>
        {recount.isError && <p className="text-xs text-destructive">Couldn't recount just now. Try again.</p>}
      </CardContent>
    </Card>
  );
}
