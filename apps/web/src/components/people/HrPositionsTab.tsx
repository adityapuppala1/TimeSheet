/** Organisation, Positions tab: summary numbers, departments with filled and approved counts, and the positions. */
import { useQuery } from "@tanstack/react-query";
import { Briefcase, ClipboardPen, Plus, Users } from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import { HR_POSITION_PAGE_SIZE, canConfigureHrms, hrPositionListStates, type HrPositionListState, type HrPositionRow, type HrPositionSummary } from "@timesheet/shared";
import { useDebouncedValue } from "../../hooks/use-debounced-value";
import { HR_POSITION_STATE_LABELS, canHire, positionTag } from "../../lib/hr-positions";
import { useHiringAccess } from "../../lib/use-hiring";
import { HR_POSITIONS_KEY, hrPositionsApi } from "../../services/hr-positions-api";
import { useAuthStore } from "../../store/auth";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Skeleton } from "../ui/skeleton";
import { HrLoadError, HrReadOnlyNote, HR_CARD_CLASS, HR_SELECT_CLASS } from "./hr-org-ui";
import { HrPositionBackfill } from "./HrPositionBackfill";
import { HrPositionDetailSheet } from "./HrPositionDetailSheet";
import { HrPositionSheet } from "./HrPositionSheet";
import { HrEmptyState, HrStatTile, revealProps } from "./ui";

const COLUMNS = "md:grid-cols-[minmax(0,2fr)_minmax(0,1.3fr)_4rem_5rem_minmax(0,1.3fr)_auto]";

export function HrPositionsTab() {
  const [params, setParams] = useSearchParams();
  const user = useAuthStore((s) => s.user);
  const access = useHiringAccess().data;
  const [state, setState] = useState<HrPositionListState>("ALL");
  const [departmentId, setDepartmentId] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [adding, setAdding] = useState<"new" | "record" | null>(null);
  const q = useDebouncedValue(search.trim(), 250);
  const filters = { state, departmentId: departmentId || undefined, q: q || undefined, page };
  const list = useQuery({ queryKey: [...HR_POSITIONS_KEY, "list", filters], queryFn: () => hrPositionsApi.list(filters) });
  const summary = useQuery({ queryKey: [...HR_POSITIONS_KEY, "summary"], queryFn: hrPositionsApi.summary });
  const openId = params.get("position");
  const open = (id: string | null) => {
    const next = new URLSearchParams(params);
    if (id) next.set("position", id);
    else next.delete("position");
    setParams(next, { replace: true });
  };
  const narrow = (change: () => void) => {
    change();
    setPage(1);
  };
  const filtered = state !== "ALL" || departmentId !== "" || q !== "";
  const canHireHere = Boolean(access?.hiring && access.canRaise);
  const canRecord = canConfigureHrms(user);
  const data = list.data;
  const pages = data ? Math.max(1, Math.ceil(data.total / HR_POSITION_PAGE_SIZE)) : 1;
  return (
    <div className="grid min-w-0 gap-4">
      <Numbers summary={summary.data} loading={summary.isLoading} />
      {summary.isError && <HrLoadError error={summary.error} fallback="The summary could not be loaded." onRetry={() => summary.refetch()} />}
      {data && !data.canManage && <HrReadOnlyNote>You can see positions but not change them.</HrReadOnlyNote>}
      {data?.canManage && (
        <div className="flex flex-wrap justify-end gap-2">
          <Button className="min-h-[44px]" onClick={() => setAdding("new")}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Add position
          </Button>
          {canRecord && data.canConfigure && (
            <>
              <Button variant="outline" className="min-h-[44px]" onClick={() => setAdding("record")}>
                <ClipboardPen className="mr-1.5 h-4 w-4" aria-hidden="true" />
                Record an existing position
              </Button>
              <HrPositionBackfill />
            </>
          )}
        </div>
      )}
      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
        <DepartmentCounts summary={summary.data} selected={departmentId} onSelect={(id) => narrow(() => setDepartmentId(id))} />
        <section aria-label="Positions" className={HR_CARD_CLASS}>
          <div className="flex min-w-0 flex-wrap gap-2">
            <Input type="search" aria-label="Search positions" placeholder="Search positions" className="min-h-[44px] min-w-0 flex-1" value={search} onChange={(e) => narrow(() => setSearch(e.target.value))} />
            <select aria-label="Status" className={`${HR_SELECT_CLASS} sm:w-52`} value={state} onChange={(e) => narrow(() => setState(e.target.value as HrPositionListState))}>
              {hrPositionListStates.map((s) => <option key={s} value={s}>{HR_POSITION_STATE_LABELS[s]}</option>)}
            </select>
          </div>
          {list.isLoading && (
            <div className="grid gap-2" aria-busy="true" aria-label="Loading positions">
              <Skeleton className="h-16 w-full" />
              <Skeleton className="h-16 w-full" />
            </div>
          )}
          {list.isError && <HrLoadError error={list.error} fallback="The positions could not be loaded." onRetry={() => list.refetch()} />}
          {data?.items.length === 0 && (
            <HrEmptyState icon={Briefcase} title={filtered ? "No positions match" : "No positions yet"} description={filtered ? "Change the search or the status." : "Add the positions your company has approved."} />
          )}
          {data && data.items.length > 0 && (
            <>
              <div aria-hidden="true" className={`hidden gap-3 px-3 text-xs font-medium text-muted-foreground md:grid ${COLUMNS}`}>
                <span>Position</span>
                <span>Holder</span>
                <span>Grade</span>
                <span>Budgeted</span>
                <span>Status</span>
                <span className="w-20" />
              </div>
              <ul className="grid min-w-0 gap-2">
                {data.items.map((row, i) => <Row key={row.id} row={row} index={i} canHireHere={canHireHere} onOpen={() => open(row.id)} />)}
              </ul>
            </>
          )}
          {pages > 1 && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Button variant="outline" className="min-h-[44px]" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
              <span className="text-sm text-muted-foreground">{`Page ${page} of ${pages}`}</span>
              <Button variant="outline" className="min-h-[44px]" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</Button>
            </div>
          )}
        </section>
      </div>
      {adding && <HrPositionSheet position={null} record={adding === "record"} canEditBudget={Boolean(data?.canConfigure)} onClose={() => setAdding(null)} />}
      {openId && <HrPositionDetailSheet positionId={openId} canHireHere={canHireHere} onClose={() => open(null)} />}
    </div>
  );
}

function Cell({ label, children }: Readonly<{ label: string; children: string }>) {
  return (
    <p className="min-w-0 break-words text-sm">
      <span className="mr-1 text-xs text-muted-foreground md:sr-only">{label}:</span>
      {children}
    </p>
  );
}

function Row({ row, index, canHireHere, onOpen }: Readonly<{ row: HrPositionRow; index: number; canHireHere: boolean; onOpen: () => void }>) {
  const tag = positionTag(row);
  return (
    <li {...revealProps(index, `grid min-w-0 gap-2 rounded-lg border border-border p-3 md:items-center md:gap-3 ${COLUMNS}`)}>
      <div className="min-w-0">
        <p className="break-words text-sm font-medium">{row.title}</p>
        <p className="break-words text-xs tabular-nums text-muted-foreground">{`${row.code} · ${row.department.name}`}</p>
      </div>
      <Cell label="Holder">{row.holder?.name ?? "None"}</Cell>
      <Cell label="Grade">{row.grade?.name ?? "None"}</Cell>
      <Cell label="Budgeted">{row.budgeted ? "Yes" : "No"}</Cell>
      <p>
        <Badge variant={tag.variant}>{tag.label}</Badge>
      </p>
      <div className="flex flex-wrap gap-2 md:w-20 md:flex-col">
        {canHireHere && canHire(row) && (
          <Button asChild className="min-h-[44px]">
            <Link to={`/app/hiring/requisitions/new?positionId=${encodeURIComponent(row.id)}`} aria-label={`Hire for ${row.code}`}>Hire</Link>
          </Button>
        )}
        <Button variant="outline" className="min-h-[44px]" aria-label={`Open ${row.code}`} onClick={onOpen}>Open</Button>
      </div>
    </li>
  );
}

function Numbers({ summary, loading }: Readonly<{ summary: HrPositionSummary | undefined; loading: boolean }>) {
  if (loading) return <Skeleton className="h-20 w-full" />;
  if (!summary) return null;
  return (
    <div className="grid min-w-0 grid-cols-2 gap-2 md:grid-cols-5">
      <HrStatTile label="Approved" value={summary.approved} icon={<Briefcase className="h-4 w-4" aria-hidden="true" />} />
      <HrStatTile label="Filled" value={summary.filled} />
      <HrStatTile label="Vacant" value={summary.vacant} />
      <HrStatTile label="Days vacant" value={summary.averageDaysVacant === null ? "-" : Math.round(summary.averageDaysVacant)} hint="Average" />
      <HrStatTile label="No position" value={summary.peopleWithoutPosition} icon={<Users className="h-4 w-4" aria-hidden="true" />} hint="Active people who hold none" />
    </div>
  );
}

function DepartmentCounts({ summary, selected, onSelect }: Readonly<{ summary: HrPositionSummary | undefined; selected: string; onSelect: (id: string) => void }>) {
  if (!summary) return <div />;
  const rows = [{ id: "", name: "All departments", filled: summary.filled, approved: summary.approved, child: false }, ...summary.departments.map((d) => ({ ...d, child: d.parentId !== null }))];
  return (
    <nav aria-label="Departments" className={HR_CARD_CLASS}>
      <ul className="grid min-w-0 gap-1">
        {rows.map((d) => (
          <li key={d.id || "all"}>
            <button
              type="button"
              aria-current={d.id === selected ? "true" : undefined}
              onClick={() => onSelect(d.id)}
              className={`focus-ring flex min-h-[44px] w-full min-w-0 items-center justify-between gap-2 rounded-md pr-3 text-left text-sm transition-colors ${d.child ? "pl-6" : "pl-3"} ${d.id === selected ? "bg-primary/10 font-semibold text-primary dark:text-foreground" : "hover:bg-muted"}`}
            >
              <span className="min-w-0 break-words">{d.name}</span>
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                <span aria-hidden="true">{`${d.filled} / ${d.approved}`}</span>
                <span className="sr-only">{`${d.filled} filled of ${d.approved} approved`}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
