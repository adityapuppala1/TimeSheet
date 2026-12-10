/**
 * The weekly team summary at the top of Team → Insights (attendance-ai-summary.service.ts). Shown as
 * stored, never regenerated on view. The text is plain and rendered as text (React escapes it); the
 * links are checked against the allowlist again here. Renders nothing while the setting is off, or
 * for someone with no direct reports.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Info, RefreshCw, Sparkles } from "lucide-react";
import { Link } from "react-router";
import { generatedText, howMadeText, regenerateHint, safeSummaryHref, showsWeeklySummary, sourceText } from "../../../lib/ai-summary";
import { weeklySummaryApi, type MyWeeklySummary } from "../../../services/attendance-api";
import { Button } from "../../ui/button";
import { Skeleton } from "../../ui/skeleton";
import { toast } from "../../ui/toaster";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../ui/tooltip";
import { SectionCard } from "../attendance-ui";

const KEY = ["attendance", "ai-summary", "me"] as const;
const serverMessage = (err: unknown, fallback: string) => (err as { response?: { data?: { message?: string } } })?.response?.data?.message ?? fallback;

function SourceLabel({ source }: Readonly<{ source: "AI" | "TEMPLATE" }>) {
  if (source === "TEMPLATE") return <span className="text-[11px] font-medium text-muted-foreground">{sourceText(source)}</span>;
  return (
    <span className="inline-flex items-center gap-1 text-[11px] font-semibold">
      <Sparkles className="h-3 w-3 text-primary" aria-hidden="true" />
      <span className="ai-gradient-text">{sourceText(source)}</span>
    </span>
  );
}

function HowMade({ facts, source }: Readonly<{ facts: string[]; source: "AI" | "TEMPLATE" }>) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button type="button" className="inline-flex items-center gap-1 rounded text-[11px] text-muted-foreground underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
          <Info className="h-3 w-3" aria-hidden="true" />
          How this was made
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-xs whitespace-normal text-left">
        <p className="mb-1">{howMadeText(source)}</p>
        <ul className="list-disc pl-4">
          {facts.map((f) => (
            <li key={f}>{f}</li>
          ))}
        </ul>
      </TooltipContent>
    </Tooltip>
  );
}

export function WeeklySummaryCard() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: weeklySummaryApi.mine, staleTime: 5 * 60_000, retry: false });
  const regen = useMutation({
    mutationFn: weeklySummaryApi.regenerate,
    onSuccess: (data: MyWeeklySummary) => qc.setQueryData(KEY, data),
    onError: (err) => toast.error("Could not regenerate the summary", { description: serverMessage(err, "Try again later.") })
  });

  if (q.isLoading) return <Skeleton className="h-28 w-full" aria-busy="true" aria-label="Loading the weekly summary" />;
  const data = q.data;
  if (!data?.enabled || !showsWeeklySummary(data)) return null;
  const s = data.summary;
  const hint = regenerateHint(data.canRegenerate, data.nextRegenerateAt);

  const action = (
    <Button size="sm" variant="outline" disabled={!data.canRegenerate || regen.isPending} onClick={() => regen.mutate()} title={hint ?? undefined}>
      <RefreshCw className={`mr-1.5 h-3.5 w-3.5 ${regen.isPending ? "motion-safe:animate-spin" : ""}`} aria-hidden="true" />
      {s ? "Regenerate" : "Write it now"}
    </Button>
  );

  return (
    <SectionCard title="Your team's week" description={s ? `Last week, ${s.weekLabel}, for your direct reports.` : "A short summary of last week for your direct reports, every Monday morning."} headingId="ti-weekly-summary" action={action}>
      {!s && <p className="text-sm text-muted-foreground">No summary yet. The first one arrives on Monday morning.</p>}
      {s?.pending && <p className="text-sm text-muted-foreground">The summary is being written.</p>}
      {s && !s.pending && (
        <div className="grid min-w-0 gap-3" data-testid="weekly-summary">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <SourceLabel source={s.source} />
            {s.factsUsed.length > 0 && <HowMade facts={s.factsUsed} source={s.source} />}
            <span className="text-[11px] text-muted-foreground">{generatedText(s.generatedAt)}</span>
          </div>
          <ul className="grid min-w-0 list-disc gap-1.5 pl-5 text-sm leading-6">
            {s.lines.map((line, i) => (
              <li key={`${i}-${line}`} className="break-words">
                {line}
              </li>
            ))}
          </ul>
          {s.actions.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {s.actions.map((a) => {
                const href = safeSummaryHref(a.href);
                return href ? (
                  <Button key={href} asChild size="sm" variant="secondary">
                    <Link to={href}>{a.label}</Link>
                  </Button>
                ) : null;
              })}
            </div>
          )}
          {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
        </div>
      )}
    </SectionCard>
  );
}
