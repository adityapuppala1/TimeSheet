/**
 * Attendance → Team → Map: summary tiles (Inside / Near edge / Outside / No location, each a filter),
 * the map (PunchMap: offline schematic by default, street map when a super admin opted in), and a
 * list of people furthest-first with a distance bar. A row focuses its pin; a pin opens a card.
 *
 * Same people as the Cards and Table views (GET /attendance/team/map applies Team's scope). Only super
 * admins receive coordinates; everyone else sees status, site and distance, and the schematic draws
 * their direction as decoration (and says so).
 */
import { runInBackground } from "../../lib/run-in-background";
import { useQuery } from "@tanstack/react-query";
import { MapPinned } from "lucide-react";
import { useMemo, useState } from "react";
import { byDistanceDesc, distanceText, placeText, STATUS_ORDER } from "../../lib/punch-map";
import { useRememberedView } from "../../lib/use-remembered-view";
import { cn } from "../../lib/utils";
import { attendanceTeamApi, type PunchMapStatus, type PunchSourceKind, type TeamFilterParams } from "../../services/attendance-api";
import { useAuthStore } from "../../store/auth";
import { EmptyState } from "../ui/empty-state";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Skeleton } from "../ui/skeleton";
import { CardError, PersonAvatar, Segmented } from "./attendance-ui";
import { MAP_STATUS, PunchMap, type MapRenderer } from "./PunchMap";

const ALL = "ALL";
const RENDERERS: readonly MapRenderer[] = ["street", "schematic"];

export function TeamMapView({ date, search, source, filters, onOpenPerson }: Readonly<{ date: string; search?: string; source?: PunchSourceKind; filters?: TeamFilterParams; onOpenPerson: (userId: string) => void }>) {
  const userId = useAuthStore((s) => s.user?.id);
  // The Team filter bar's department / manager / location narrow the map exactly as they narrow the list.
  const params = { date, search, source, ...filters };
  const map = useQuery({ queryKey: ["attendance", "team-map", params], queryFn: () => attendanceTeamApi.teamMap(params) });
  const [status, setStatus] = useState<PunchMapStatus | typeof ALL>(ALL);
  const [siteId, setSiteId] = useState<string>(ALL);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [focus, setFocus] = useState<{ id: string; nonce: number } | null>(null);
  const [renderer, setRenderer] = useRememberedView<MapRenderer>(`attendance.team.map.${userId ?? "anon"}`, "street", RENDERERS);

  const data = map.data;
  // Only people who punched are placed; a person with no punch yet is the Cards view's business.
  const punched = useMemo(() => (data?.people ?? []).filter((p) => p.punch), [data]);
  const counts = useMemo(() => {
    const c: Record<PunchMapStatus, number> = { INSIDE: 0, NEAR: 0, OUTSIDE: 0, NO_LOCATION: 0, NO_SITE: 0 };
    for (const p of punched) c[p.status] += 1;
    return c;
  }, [punched]);
  const visible = useMemo(
    () => punched.filter((p) => (status === ALL || p.status === status || (status === "NO_LOCATION" && p.status === "NO_SITE")) && (siteId === ALL || p.site?.id === siteId)).sort(byDistanceDesc),
    [punched, status, siteId]
  );
  const maxDistance = Math.max(1, ...visible.map((p) => p.distanceM ?? 0));
  const effectiveRenderer: MapRenderer = data?.streetMap ? renderer : "schematic";

  if (map.isLoading) return <Skeleton className="h-[460px] w-full" aria-busy="true" />;
  if (map.isError || !data) return <CardError message="Punch locations could not be loaded." onRetry={() => runInBackground(map.refetch())} />;
  if (data.sites.length === 0) {
    return <EmptyState icon={MapPinned} title="No work sites yet" description="The map measures each punch against your work sites. A super admin adds them in Settings → Attendance & Leave → Work sites." />;
  }

  return (
    <div className="grid min-w-0 gap-3" data-testid="team-map">
      <div role="group" aria-label="Filter by location" className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {STATUS_ORDER.map((key) => {
          const meta = MAP_STATUS[key];
          const active = status === key;
          const n = key === "NO_LOCATION" ? counts.NO_LOCATION + counts.NO_SITE : counts[key];
          return (
            <button
              key={key}
              type="button"
              aria-pressed={active}
              onClick={() => setStatus(active ? ALL : key)}
              className={cn(
                "focus-ring flex min-h-[64px] min-w-0 items-center gap-2.5 rounded-lg border bg-card p-2.5 text-left transition-colors",
                active ? "border-primary ring-2 ring-primary" : "border-border hover:bg-muted/50"
              )}
            >
              <span className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-full text-white", meta.bar)}>
                <meta.icon className="h-4 w-4" aria-hidden="true" />
              </span>
              <span className="min-w-0">
                <span className="block text-lg font-black leading-none tabular-nums">{n}</span>
                <span className="block truncate text-xs text-muted-foreground">{meta.label}</span>
              </span>
            </button>
          );
        })}
      </div>

      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {data.sites.length > 1 && (
          <Select value={siteId} onValueChange={setSiteId}>
            <SelectTrigger className="w-full sm:w-52" aria-label="Work site">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={ALL}>All sites</SelectItem>
              {data.sites.map((s) => (
                <SelectItem key={s.id} value={s.id}>
                  {s.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}
        {data.streetMap && (
          <Segmented
            label="Map style"
            value={renderer}
            onChange={setRenderer}
            className="ml-auto"
            options={[
              { value: "street", label: "Street map" },
              { value: "schematic", label: "Schematic" }
            ]}
          />
        )}
      </div>

      <div className="grid min-w-0 gap-3 lg:grid-cols-[minmax(0,1fr)_300px]">
        <PunchMap
          data={data}
          people={visible}
          selectedId={selectedId}
          onSelect={setSelectedId}
          focus={focus}
          renderer={effectiveRenderer}
          siteIds={siteId === ALL ? undefined : [siteId]}
          onOpenPerson={onOpenPerson}
        />
        <div className="min-w-0 rounded-xl border border-border bg-card">
          <p className="border-b border-border px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            {visible.length} {visible.length === 1 ? "person" : "people"} · furthest first
          </p>
          {visible.length === 0 ? (
            <p className="p-4 text-sm text-muted-foreground">Nobody to show for these filters.</p>
          ) : (
            <ul className="max-h-[408px] overflow-y-auto p-1">
              {visible.map((p) => {
                const meta = MAP_STATUS[p.status];
                const active = p.user.id === selectedId;
                return (
                  <li key={p.user.id}>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedId(active ? null : p.user.id);
                        if (!active) setFocus((f) => ({ id: p.user.id, nonce: (f?.nonce ?? 0) + 1 }));
                      }}
                      aria-pressed={active}
                      className={cn("focus-ring grid w-full min-w-0 gap-1 rounded-lg px-2 py-2 text-left transition-colors", active ? "bg-primary/10" : "hover:bg-muted/60")}
                    >
                      <span className="flex min-w-0 items-center gap-2">
                        <PersonAvatar name={p.user.name} avatarUrl={p.user.avatarUrl} className="h-7 w-7" />
                        <span className="grid min-w-0 flex-1">
                          <span className="truncate text-sm font-medium">{p.user.name}</span>
                          {p.user.jobTitle && (
                            <span className="truncate text-[11px] text-muted-foreground" title={p.user.jobTitle}>
                              {p.user.jobTitle}
                            </span>
                          )}
                        </span>
                        <span className={cn("inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold", meta.text)}>
                          <meta.icon className="h-3 w-3" aria-hidden="true" />
                          {p.distanceM == null ? meta.label : distanceText(p.distanceM)}
                        </span>
                      </span>
                      <span className="h-1.5 w-full overflow-hidden rounded-full bg-muted" aria-hidden="true">
                        <span className={cn("block h-full rounded-full", meta.bar)} style={{ width: `${p.distanceM == null ? 0 : Math.max(4, (p.distanceM / maxDistance) * 100)}%` }} />
                      </span>
                      <span className="truncate text-[11px] text-muted-foreground">{placeText(p)}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
}
