/**
 * WHAT: one row per AI capability, carrying BOTH questions the product asks about it — does it run
 * at all, and how much may it do on its own.
 *
 * WHY ONE ROW AND NOT TWO LISTS: those questions are genuinely orthogonal in the data (turning a
 * feature off and on again must not silently restore its autonomy, which is why the level lives in
 * its own table), but they are questions about the SAME capability. Asking them in two separate
 * lists of twenty-odd rows made this tab look like it held two copies of everything, and left a
 * reader wondering which of the two was the real switch. They are now one control group: a switch
 * for "does it run", a ladder underneath for "how much".
 *
 * WHY THE LOCKED RUNGS ARE RENDERED RATHER THAN HIDDEN: the most valuable thing this screen
 * produces is not the settings it changes, it is the ceiling it lets you point at. "This product
 * will never approve a timesheet without a person" carries far more weight when an auditor can see
 * the option disabled with the reason beneath it than when the option simply is not there — an
 * absent option looks like something nobody considered.
 *
 * WHY THE UI NEVER RE-DERIVES A LEVEL: the server returns both what the workspace asked for and
 * what is in force, having already applied the master latch, the feature toggle and the ceiling.
 * Two implementations of that rule is how a screen ends up confidently disagreeing with the server.
 *
 * WHY IT IS LAID OUT LIKE EMAIL TEMPLATES: every AI switch in the product, attendance and HR
 * included, now lives in this one list, so it needs search, area chips, a status filter and a sort.
 * The filtering is in components/ai-settings/capability-filters.ts and the filters are kept in the
 * address, so a link can open the list already narrowed.
 *
 * WHY EVERY SWITCH USES ONE ROUTE: the server knows which store each switch lives in and applies
 * the plan and module rules; this screen only sends on or off.
 */
import { useMutation, useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import { Activity, Bot, CircleDollarSign, Power, ShieldAlert, ShieldCheck, X } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";
import { CapabilityCard, LEVEL_RANK } from "../../components/ai-settings/CapabilityCard";
import { CapabilityToolbar } from "../../components/ai-settings/CapabilityToolbar";
import { AiNeverList } from "../../components/ai-settings/AiNeverList";
import {
  countByArea,
  filterCapabilities,
  filterFromParams,
  formatCost,
  groupByArea,
  summarise,
  type CapabilityFilter
} from "../../components/ai-settings/capability-filters";
import { Alert, AlertDescription, AlertTitle } from "../../components/ui/alert";
import { Button } from "../../components/ui/button";
import { EmptyState } from "../../components/ui/empty-state";
import { Skeleton } from "../../components/ui/skeleton";
import { StatCard } from "../../components/ui/stat-card";
import { Switch } from "../../components/ui/switch";
import { toast } from "../../components/ui/toaster";
import { runInBackground } from "../../lib/run-in-background";
import { settingsApi, type AutonomyCatalogue, type AutonomyEntry, type AutonomyLevel, type CapabilityControl } from "../../services/api";
import { BUDDY_SETTINGS_KEY, BUDDY_STATUS_KEY } from "../../services/buddy-api";
import { HR_ORG_KEY } from "../../services/hr-org-api";

const CATALOGUE_KEY = ["ai-autonomy"] as const;
const GRID = "grid grid-cols-[repeat(auto-fill,minmax(min(100%,19rem),1fr))] items-start gap-3";

/** What else reads the store a switch is written to, so those screens do not show the old value. */
const ALSO_STALE: Record<CapabilityControl["source"], QueryKey[]> = {
  ai: [["settings", "ai"], ["settings", "effective-flags"]],
  hrms: [HR_ORG_KEY],
  attendance: [["attendance-admin", "settings"], ["attendance"]],
  buddy: [BUDDY_SETTINGS_KEY, BUDDY_STATUS_KEY]
};

const serverMessage = (error: unknown, fallback: string): string =>
  (error as { response?: { data?: { message?: string } } })?.response?.data?.message ?? fallback;

/** The two saves a card can make, and what each does to the screen afterwards. */
function useCapabilitySaves() {
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState<{ capability: string; message: string } | null>(null);
  const refresh = (key: QueryKey) => runInBackground(queryClient.invalidateQueries({ queryKey: key }));

  const setSwitch = useMutation({
    mutationFn: (vars: { capability: string; enabled: boolean; option?: string }) => settingsApi.setAICapabilitySwitch(vars),
    onMutate: () => setProblem(null),
    onSuccess: (entry) => {
      queryClient.setQueryData<AutonomyCatalogue>(CATALOGUE_KEY, (old) =>
        old ? { ...old, capabilities: old.capabilities.map((c) => (c.capability === entry.capability ? entry : c)) } : old
      );
      refresh(CATALOGUE_KEY);
      for (const key of entry.control ? ALSO_STALE[entry.control.source] : []) refresh(key);
    },
    onError: (err: unknown, vars) => setProblem({ capability: vars.capability, message: serverMessage(err, "Could not save. Try again.") })
  });

  const setLevel = useMutation({
    mutationFn: (vars: { capability: string; level: AutonomyLevel }) => settingsApi.updateAIAutonomy(vars),
    onSuccess: (result) => {
      refresh(CATALOGUE_KEY);
      // The server may have capped what was clicked. Say so rather than settling quietly on another value.
      if (LEVEL_RANK[result.effectiveLevel] < LEVEL_RANK[result.requestedLevel]) {
        toast.info("Saved, but capped", { description: result.clampedReason ?? undefined });
      }
    },
    // The 422 for an over-ceiling level carries the product's own reason.
    onError: (err: unknown) => toast.error("Not allowed", { description: serverMessage(err, "Could not change that setting.") })
  });

  const setLatch = useMutation({
    mutationFn: (aiAutonomyEnabled: boolean) => settingsApi.updateAI({ aiAutonomyEnabled }),
    onSuccess: () => {
      refresh(CATALOGUE_KEY);
      refresh(["settings", "ai"]);
    },
    onError: (err: unknown) => toast.error("Could not save", { description: serverMessage(err, "Try again.") })
  });

  const busy = (capability: string) =>
    (setSwitch.isPending && setSwitch.variables.capability === capability) || (setLevel.isPending && setLevel.variables.capability === capability);

  return { setSwitch, setLevel, setLatch, busy, problemFor: (capability: string) => (problem?.capability === capability ? problem.message : null) };
}

/** The filters live in the address. The search text is also held here so typing never lags the router. */
function useCapabilityFilter(): [CapabilityFilter, (patch: Partial<CapabilityFilter>) => void] {
  const [params, setParams] = useSearchParams();
  const [search, setSearch] = useState(() => params.get("q") ?? "");
  const change = (patch: Partial<CapabilityFilter>) => {
    if (patch.search !== undefined) setSearch(patch.search);
    setParams(
      (old) => {
        const next = new URLSearchParams(old);
        const values: Array<[string, string | undefined, string]> = [
          ["q", patch.search, ""],
          ["area", patch.area, "all"],
          ["status", patch.status, "all"],
          ["sort", patch.sort, "area"]
        ];
        for (const [name, value, resting] of values) {
          if (value === undefined) continue;
          if (value === resting) next.delete(name);
          else next.set(name, value);
        }
        // So that reloading a filtered address comes back to this tab.
        next.set("tab", "ai");
        return next;
      },
      { replace: true }
    );
  };
  return [{ ...filterFromParams(params), search }, change];
}

function Summary({ rows }: Readonly<{ rows: AutonomyEntry[] }>) {
  const s = summarise(rows);
  return (
    <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
      <StatCard label="Switched on" value={`${s.on} of ${s.switchable}`} icon={<Power className="h-4 w-4" />} />
      <StatCard label="Acting on their own" value={s.alone} icon={<Bot className="h-4 w-4" />} />
      <StatCard
        label="Calls, 30 days"
        value={s.calls30d.toLocaleString("en-GB")}
        hint={`${formatCost(s.costUsd30d)} estimated cost`}
        icon={<CircleDollarSign className="h-4 w-4" />}
      />
      <StatCard label="Needing attention" value={s.attention} tone={s.attention > 0 ? "warning" : "default"} icon={<Activity className="h-4 w-4" />} />
    </div>
  );
}

export function AIAutonomyCard({ readOnly, aiEnabled }: Readonly<{ readOnly: boolean; aiEnabled: boolean }>) {
  const catalogue = useQuery({ queryKey: CATALOGUE_KEY, queryFn: settingsApi.getAIAutonomy });
  const saves = useCapabilitySaves();
  const [filter, change] = useCapabilityFilter();

  if (catalogue.isLoading) {
    return (
      <div className="grid gap-3">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-24 w-full" />
        ))}
      </div>
    );
  }
  if (!catalogue.data) {
    return (
      <Alert variant="warning">
        <ShieldAlert className="h-4 w-4" />
        <AlertTitle>The AI capabilities could not be loaded</AlertTitle>
        <AlertDescription>
          <Button size="sm" variant="outline" className="h-11" onClick={() => runInBackground(catalogue.refetch())}>
            Try again
          </Button>
        </AlertDescription>
      </Alert>
    );
  }

  const rows = catalogue.data.capabilities;
  const latched = catalogue.data.autonomyEnabled;
  const elevated = summarise(rows).alone;
  const visible = filterCapabilities(rows, filter);
  const isFiltered = filter.search.trim() !== "" || filter.area !== "all" || filter.status !== "all";
  const clear = () => change({ search: "", area: "all", status: "all" });
  const card = (row: AutonomyEntry) => (
    <CapabilityCard
      key={row.capability}
      row={row}
      readOnly={readOnly}
      aiEnabled={aiEnabled}
      busy={saves.busy(row.capability)}
      problem={saves.problemFor(row.capability)}
      onSwitch={(enabled, option) => saves.setSwitch.mutate({ capability: row.capability, enabled, option })}
      onLevel={(level) => saves.setLevel.mutate({ capability: row.capability, level })}
    />
  );
  const grouped = filter.sort === "area";
  const sections = grouped ? groupByArea(visible) : [];
  // The fixed limits sit with the People group, and stay in view when People is the area picked.
  const neverBelow = filter.area === "people" && !(grouped && visible.length > 0);

  return (
    <div className="grid min-w-0 gap-4">
      <p className="text-sm text-muted-foreground">
        Every AI switch in the workspace. Each capability has two settings: whether it runs, and how much it may do without you. Everything starts at{" "}
        <strong>Suggest</strong>, where a person applies every change. Some can go further; some never can, and say why.
      </p>
      <Summary rows={rows} />

      {/* The master latch, first and visually apart: when something looks wrong, "stop the assistants
          acting" must not mean auditing which capabilities happen to be elevated. */}
      <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border bg-muted/40 p-3">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">Allow AI features to act on their own</p>
          <p className="text-xs text-muted-foreground">
            Off means every capability only suggests, whatever is chosen below. Reach for this first if something looks wrong.
          </p>
        </div>
        <label className="flex h-11 min-w-11 items-center justify-center">
          <Switch
            checked={latched}
            disabled={readOnly || saves.setLatch.isPending || (!aiEnabled && !latched)}
            onCheckedChange={(v) => saves.setLatch.mutate(v)}
            aria-label="Allow AI features to act on their own"
          />
        </label>
      </div>

      {!aiEnabled && (
        <p className="text-xs text-muted-foreground">
          AI is switched off for this workspace, so no AI runs. A switch can be turned off, but not on. The weekly team attendance summary is the exception: without AI, a fixed template writes it.
        </p>
      )}
      {latched && elevated > 0 && (
        <p className="flex items-start gap-2 text-xs text-muted-foreground">
          <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
          <span>
            {elevated} {elevated === 1 ? "capability acts" : "capabilities act"} without waiting for a person. Everything they change is recorded
            against the person they act for.
          </span>
        </p>
      )}

      <CapabilityToolbar filter={filter} counts={countByArea(rows, filter)} areas={new Set(rows.map((r) => r.area))} onChange={change} />

      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
        <p aria-live="polite">
          Showing {visible.length} of {rows.length} capabilities
        </p>
        {isFiltered && (
          <Button variant="ghost" size="sm" className="h-11" onClick={clear}>
            <X className="h-3.5 w-3.5" aria-hidden />
            Clear filters
          </Button>
        )}
      </div>

      {visible.length === 0 && (
        <EmptyState
          compact
          title="Nothing matches that"
          action={
            <Button variant="outline" size="sm" className="h-11" onClick={clear}>
              Clear search and filters
            </Button>
          }
        />
      )}

      {sections.map(({ area, rows: areaRows }) => (
        <section key={area.id} aria-label={area.label} className="grid gap-2">
          <div>
            <h4 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {area.label} <span className="tabular-nums">({areaRows.length})</span>
            </h4>
            <p className="text-[11px] text-muted-foreground">{area.hint}</p>
          </div>
          <div className={GRID}>{areaRows.map(card)}</div>
          {area.id === "people" && <AiNeverList />}
        </section>
      ))}
      {!grouped && visible.length > 0 && <div className={GRID}>{visible.map(card)}</div>}
      {neverBelow && <AiNeverList />}
    </div>
  );
}
