/** WHAT: /app/people/organisation/chart (hr:view). Open positions by who they report to, vacancies marked. The company org chart
 *  everyone sees is on /app/team and follows people's managers. */
import { useQuery } from "@tanstack/react-query";
import { ChevronRight, Network } from "lucide-react";
import { useState } from "react";
import { PersonAvatar } from "../components/attendance/attendance-ui";
import { HrLoadError } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader } from "../components/people/ui";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Skeleton } from "../components/ui/skeleton";
import { chartTree, type ChartBranch } from "../lib/hr-positions";
import { HR_POSITIONS_KEY, hrPositionsApi } from "../services/hr-positions-api";

export function PeopleOrgChartPage() {
  const chart = useQuery({ queryKey: [...HR_POSITIONS_KEY, "chart"], queryFn: hrPositionsApi.chart, retry: false });
  // The top two levels start open; a press flips one.
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set());
  const toggle = (id: string) => {
    const next = new Set(flipped);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    setFlipped(next);
  };
  const roots = chart.data ? chartTree(chart.data) : [];
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Position chart" icon={Network} description="Open positions and vacancies, by who they report to." />
      {chart.isLoading && <Skeleton className="h-64 w-full" />}
      {chart.isError && <HrLoadError error={chart.error} fallback="The position chart could not be loaded." onRetry={() => chart.refetch()} />}
      {chart.data?.length === 0 && <HrEmptyState icon={Network} title="No positions yet" description="The chart appears once positions are set up." />}
      {roots.length > 0 && (
        <ul className="grid min-w-0 gap-2" aria-label="Position chart">
          {roots.map((b) => <Branch key={b.node.id} branch={b} depth={0} flipped={flipped} onToggle={toggle} />)}
        </ul>
      )}
    </div>
  );
}

function Branch({ branch, depth, flipped, onToggle }: Readonly<{ branch: ChartBranch; depth: number; flipped: ReadonlySet<string>; onToggle: (id: string) => void }>) {
  const { node, children } = branch;
  const open = (depth < 2) !== flipped.has(node.id);
  const name = node.holder?.name ?? "Vacant";
  const listId = `org-under-${node.id}`;
  return (
    <li className="grid min-w-0 gap-2">
      <div className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-card p-2 shadow-xs">
        {children.length > 0 ? (
          <Button variant="ghost" className="min-h-[44px] min-w-[44px] shrink-0 px-0" aria-expanded={open} aria-controls={open ? listId : undefined} aria-label={`People under ${name}, ${node.title}`} onClick={() => onToggle(node.id)}>
            <ChevronRight className={`h-4 w-4 motion-safe:transition-transform ${open ? "rotate-90" : ""}`} aria-hidden="true" />
          </Button>
        ) : (
          <span aria-hidden="true" className="w-11 shrink-0" />
        )}
        {node.holder && <PersonAvatar name={node.holder.name} avatarUrl={node.holder.avatarUrl} className="h-8 w-8" />}
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-2 break-words text-sm font-medium">
            {node.holder ? name : <Badge variant="warning">Vacant</Badge>}
          </p>
          <p className="break-words text-xs text-muted-foreground">{`${node.title} · ${node.department}`}</p>
        </div>
      </div>
      {open && children.length > 0 && (
        <ul id={listId} className="ml-3 grid min-w-0 gap-2 border-l border-border pl-2 motion-safe:animate-fade-in sm:ml-6 sm:pl-3">
          {children.map((c) => <Branch key={c.node.id} branch={c} depth={depth + 1} flipped={flipped} onToggle={onToggle} />)}
        </ul>
      )}
    </li>
  );
}
