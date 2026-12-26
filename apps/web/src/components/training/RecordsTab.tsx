/** Who has which course, with filters and an export of the same rows. */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { useState } from "react";
import { HR_TRAINING_STATE_LABELS, hrTrainingStates, type HrTrainingCourseRow, type HrTrainingRecordView, type HrTrainingState } from "@timesheet/shared";
import { useDebouncedValue } from "../../hooks/use-debounced-value";
import { trainingLine } from "../../lib/hr-training";
import { HR_TRAINING_KEY, hrTrainingApi } from "../../services/hr-training-api";
import { HrPager } from "../hiring/HrPager";
import { Load } from "../joining/joining-ui";
import { useHrWrite } from "../joining/use-hr-write";
import { HrField, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { PersonLine } from "../support/support-ui";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { RecordSheet } from "./RecordSheet";
import { TrainingStateBadge } from "./TrainingParts";

export function RecordsTab({ courses, courseId }: Readonly<{ courses: HrTrainingCourseRow[]; courseId: string }>) {
  const [filters, setFilters] = useState({ courseId, state: "" as HrTrainingState | "", departmentId: "", q: "" });
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<HrTrainingRecordView | null>(null);
  const options = useQuery({ queryKey: [...HR_TRAINING_KEY, "options"], queryFn: hrTrainingApi.options, retry: false });
  const q = useDebouncedValue(filters.q.trim(), 300);
  const query = { courseId: filters.courseId || undefined, state: filters.state || undefined, departmentId: filters.departmentId || undefined, q: q || undefined };
  const list = useQuery({ queryKey: [...HR_TRAINING_KEY, "records", query, page], queryFn: () => hrTrainingApi.records({ ...query, page: String(page) }), placeholderData: keepPreviousData, retry: false });
  const save = useHrWrite<void>("The file could not be made. Try again.");
  const set = (patch: Partial<typeof filters>) => {
    setFilters((now) => ({ ...now, ...patch }));
    setPage(1);
  };
  return (
    <div className="grid min-w-0 gap-4">
      <div className="grid min-w-0 grid-cols-1 items-end gap-3 sm:grid-cols-2 xl:grid-cols-[repeat(4,minmax(0,1fr))_auto]">
        <HrField label="Name">{(p) => <Input {...p} type="search" className="min-h-[44px]" maxLength={100} value={filters.q} onChange={(e) => set({ q: e.target.value })} />}</HrField>
        <Pick label="Course" all="All courses" value={filters.courseId} onChange={(v) => set({ courseId: v })} options={courses.map((c) => ({ id: c.id, name: c.title }))} />
        <Pick label="Status" all="Every status" value={filters.state} onChange={(v) => set({ state: v as HrTrainingState | "" })} options={hrTrainingStates.map((s) => ({ id: s, name: HR_TRAINING_STATE_LABELS[s] }))} />
        <Pick label="Department" all="All departments" value={filters.departmentId} onChange={(v) => set({ departmentId: v })} options={options.data?.departments ?? []} />
        <Button variant="outline" className="min-h-[44px]" disabled={save.pending || !list.data?.total} onClick={() => save.run(() => hrTrainingApi.exportCsv(query), () => undefined)}><Download className="mr-1.5 h-4 w-4" aria-hidden="true" />{save.pending ? "Making the file..." : "Export CSV"}</Button>
      </div>
      {save.problem && <p role="alert" className="text-sm text-destructive">{save.problem}</p>}
      <Load q={list} fallback="The list could not be loaded.">
        {(found) => (
          <>
            {found.total === 0 ? <p className="text-sm text-muted-foreground">Nobody matches.</p> : <Rows items={found.items} onOpen={setOpen} />}
            <HrPager page={page} total={found.total} size={found.pageSize} onPage={setPage} />
          </>
        )}
      </Load>
      {open && <RecordSheet key={open.id} r={list.data?.items.find((x) => x.id === open.id) ?? open} onClose={() => setOpen(null)} />}
    </div>
  );
}

function Pick({ label, all, value, onChange, options }: Readonly<{ label: string; all: string; value: string; onChange: (id: string) => void; options: ReadonlyArray<{ id: string; name: string }> }>) {
  return (
    <HrField label={label}>
      {(p) => (
        <select {...p} className={HR_SELECT_CLASS} value={value} onChange={(e) => onChange(e.target.value)}>
          <option value="">{all}</option>
          {options.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}
        </select>
      )}
    </HrField>
  );
}

const ROW = "grid min-w-0 grid-cols-1 items-center gap-x-4 gap-y-1.5 p-3 lg:grid-cols-[minmax(0,2fr)_minmax(0,2fr)_minmax(0,2fr)_11rem_5rem]";
function Rows({ items, onOpen }: Readonly<{ items: HrTrainingRecordView[]; onOpen: (r: HrTrainingRecordView) => void }>) {
  return (
    <ul className="grid min-w-0 grid-cols-1 divide-y divide-border rounded-xl border border-border bg-card shadow-xs">
      {items.map((r) => (
        <li key={r.id} className={ROW}>
          <PersonLine name={r.person.name} sub={r.department ?? undefined} />
          <p className="min-w-0 break-words text-sm font-medium">{r.course.title}</p>
          <p className="min-w-0 text-sm text-muted-foreground">{trainingLine(r)}</p>
          <div><TrainingStateBadge state={r.state} /></div>
          <Button variant="outline" className="min-h-[44px]" aria-label={`Open ${r.course.title} of ${r.person.name}`} onClick={() => onOpen(r)}>Open</Button>
        </li>
      ))}
    </ul>
  );
}
