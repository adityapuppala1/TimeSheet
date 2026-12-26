/** WHAT: /app/hiring/requisitions. The requisitions the server lets this person see. */
import { useQuery } from "@tanstack/react-query";
import { ClipboardList, Plus } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { HR_REQUISITION_STATUS_LABELS, hrRequisitionStatuses, type HrRequisitionRow, type HrRequisitionStatus } from "@timesheet/shared";
import { HrLoadError, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, revealProps } from "../components/people/ui";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Skeleton } from "../components/ui/skeleton";
import { useDebouncedValue } from "../hooks/use-debounced-value";
import { HR_REQUISITION_STATUS_VARIANTS, longDay } from "../lib/hr-requisitions";
import { useHiringAccess } from "../lib/use-hiring";
import { HR_REQUISITIONS_KEY, hrRequisitionsApi } from "../services/hr-positions-api";

const PAGE_SIZE = 50;

export function HiringRequisitionsPage() {
  const access = useHiringAccess().data;
  const [status, setStatus] = useState<HrRequisitionStatus | "">("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const q = useDebouncedValue(search.trim(), 250);
  const filters = { status: status || undefined, q: q || undefined, page };
  const list = useQuery({ queryKey: [...HR_REQUISITIONS_KEY, "list", filters], queryFn: () => hrRequisitionsApi.list(filters), retry: false });
  const canRaise = Boolean(access?.hiring && access.canRaise);
  const raise = canRaise ? (
    <Button asChild className="min-h-[44px]">
      <Link to="/app/hiring/requisitions/new">
        <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
        New hiring request
      </Link>
    </Button>
  ) : undefined;
  const filtered = status !== "" || q !== "";
  const total = list.data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Requisitions" icon={ClipboardList} description="Requests for approval to hire." actions={raise} />
      <div className="flex min-w-0 flex-wrap gap-2">
        <Input type="search" aria-label="Search requisitions" placeholder="Search by title or code" className="min-h-[44px] min-w-0 flex-1" value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />
        <select aria-label="Status" className={`${HR_SELECT_CLASS} sm:w-52`} value={status} onChange={(e) => { setStatus(e.target.value as HrRequisitionStatus | ""); setPage(1); }}>
          <option value="">All statuses</option>
          {hrRequisitionStatuses.map((s) => <option key={s} value={s}>{HR_REQUISITION_STATUS_LABELS[s]}</option>)}
        </select>
      </div>
      {list.isLoading && (
        <div className="grid gap-2" aria-busy="true" aria-label="Loading requisitions">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      )}
      {list.isError && <HrLoadError error={list.error} fallback="The requisitions could not be loaded." onRetry={() => list.refetch()} />}
      {list.data?.items.length === 0 && (
        <HrEmptyState icon={ClipboardList} title={filtered ? "No requisitions match" : "No requisitions yet"} description={filtered ? "Change the search or the status." : "Hiring requests show up here."} action={filtered ? undefined : raise} />
      )}
      {list.data && list.data.items.length > 0 && (
        <ul className="grid min-w-0 gap-2">
          {list.data.items.map((r, i) => <Row key={r.id} row={r} index={i} />)}
        </ul>
      )}
      {pages > 1 && (
        <div className="flex flex-wrap items-center justify-between gap-2">
          <Button variant="outline" className="min-h-[44px]" disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</Button>
          <span className="text-sm text-muted-foreground">{`Page ${page} of ${pages}`}</span>
          <Button variant="outline" className="min-h-[44px]" disabled={page >= pages} onClick={() => setPage(page + 1)}>Next</Button>
        </div>
      )}
    </div>
  );
}

function Row({ row, index }: Readonly<{ row: HrRequisitionRow; index: number }>) {
  const openings = `${row.openings} ${row.openings === 1 ? "opening" : "openings"}`;
  return (
    <li {...revealProps(index, "min-w-0")}>
      <Link to={`/app/hiring/requisitions/${encodeURIComponent(row.id)}`} className="focus-ring grid min-w-0 gap-2 rounded-xl border border-border bg-card p-3 shadow-xs transition-colors hover:border-primary/35 md:grid-cols-[minmax(0,2fr)_minmax(0,1.4fr)_minmax(0,1.2fr)] md:items-center">
        <div className="min-w-0">
          <p className="break-words text-sm font-medium">{row.title}</p>
          <p className="break-words text-xs tabular-nums text-muted-foreground">{`${row.code} · ${row.department.name}`}</p>
        </div>
        <p className="break-words text-xs text-muted-foreground">{`${openings} · hire by ${longDay(row.hireBy)}`}</p>
        <div className="flex min-w-0 flex-wrap items-center gap-2 md:justify-end">
          {row.waitingFor && <span className="break-words text-xs text-muted-foreground">{`Waiting for ${row.waitingFor.name}`}</span>}
          <Badge variant={HR_REQUISITION_STATUS_VARIANTS[row.status]}>{HR_REQUISITION_STATUS_LABELS[row.status]}</Badge>
        </div>
      </Link>
    </li>
  );
}
