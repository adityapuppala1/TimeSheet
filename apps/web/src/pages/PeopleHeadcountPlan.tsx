/**
 * WHAT: /app/people/organisation/headcount-plan (hr:view). Approved headcount per department and calendar
 * quarter; editing needs the server's canEdit (hr:config). One markup: a grid from md, stacked cards below.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { BarChart3, ChevronLeft, ChevronRight, Save } from "lucide-react";
import { useRef, useState } from "react";
import type { HrHeadcountPlanView } from "@timesheet/shared";
import { HrConfirmDialog, HrLoadError, HrReadOnlyNote } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, revealProps } from "../components/people/ui";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Skeleton } from "../components/ui/skeleton";
import { toast } from "../components/ui/toaster";
import { useUnsavedGuard } from "../hooks/use-unsaved-guard";
import { HR_QUARTERS, cellKey, planChanges } from "../lib/hr-positions";
import { serverMessage } from "../lib/payroll";
import { HR_PLAN_KEY, hrHeadcountApi, refreshHiring } from "../services/hr-positions-api";

const COLUMNS = "md:grid-cols-[minmax(0,1.6fr)_repeat(4,minmax(0,1fr))_4.5rem_4.5rem]";

export function PeopleHeadcountPlanPage() {
  const [year, setYear] = useState(() => new Date().getFullYear());
  const [edits, setEdits] = useState<Record<string, string>>({});
  const [askedYear, setAskedYear] = useState<number | null>(null);
  const dirty = Object.keys(edits).length > 0;
  const dirtyRef = useRef(dirty);
  dirtyRef.current = dirty;
  const blocker = useUnsavedGuard(dirtyRef, dirty);
  const show = (next: number) => {
    setEdits({});
    setAskedYear(null);
    setYear(next);
  };
  const ask = (next: number) => (dirty ? setAskedYear(next) : show(next));
  const plan = useQuery({ queryKey: [...HR_PLAN_KEY, year], queryFn: () => hrHeadcountApi.get(year) });
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Headcount plan" icon={BarChart3} description="Approved headcount for each department and quarter." />
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Year">
        <Button variant="outline" className="min-h-[44px] min-w-[44px]" aria-label="Previous year" disabled={year <= 2020} onClick={() => ask(year - 1)}>
          <ChevronLeft className="h-4 w-4" aria-hidden="true" />
        </Button>
        <span aria-live="polite" className="min-w-16 text-center text-base font-semibold tabular-nums">{year}</span>
        <Button variant="outline" className="min-h-[44px] min-w-[44px]" aria-label="Next year" disabled={year >= 2100} onClick={() => ask(year + 1)}>
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
      {plan.isLoading && <Skeleton className="h-64 w-full" />}
      {plan.isError && <HrLoadError error={plan.error} fallback="The headcount plan could not be loaded." onRetry={() => plan.refetch()} />}
      {plan.data && <PlanGrid key={year} view={plan.data} edits={edits} setEdits={setEdits} />}
      <HrConfirmDialog
        open={askedYear !== null || blocker.state === "blocked"}
        title="Leave without saving?"
        body="What you changed here will be lost."
        action="Leave"
        onClose={() => {
          setAskedYear(null);
          blocker.reset?.();
        }}
        onConfirm={() => (askedYear === null ? blocker.proceed?.() : show(askedYear))}
      />
    </div>
  );
}

function PlanGrid({ view, edits, setEdits }: Readonly<{ view: HrHeadcountPlanView; edits: Record<string, string>; setEdits: (edits: Record<string, string>) => void }>) {
  const qc = useQueryClient();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);
  const changed = planChanges(view, edits).cells.length;
  const save = useMutation({
    mutationFn: () => hrHeadcountApi.save({ year: view.year, cells: planChanges(view, edits).cells }),
    onSuccess: (next) => {
      qc.setQueryData([...HR_PLAN_KEY, view.year], next);
      setEdits({});
      setProblem(null);
      toast.success("Saved");
      refreshHiring(qc);
    },
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not save. Try again."))
  });
  if (view.rows.length === 0) return <HrEmptyState icon={BarChart3} title="No departments yet" description="Add departments under Organisation first." />;
  const submit = () => {
    const result = planChanges(view, edits);
    setErrors(result.errors);
    setProblem(null);
    if (Object.keys(result.errors).length === 0 && result.cells.length > 0) save.mutate();
  };
  return (
    <form
      noValidate
      className="grid min-w-0 gap-3"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {!view.canEdit && <HrReadOnlyNote>You can see the plan but not change it.</HrReadOnlyNote>}
      <div aria-hidden="true" className={`hidden gap-2 px-3 text-xs font-medium text-muted-foreground md:grid ${COLUMNS}`}>
        <span>Department</span>
        {HR_QUARTERS.map((q) => <span key={q}>{q}</span>)}
        <span>People now</span>
        <span>Openings</span>
      </div>
      <ul className="grid min-w-0 gap-2">
        {view.rows.map((row, i) => (
          <li key={row.departmentId} {...revealProps(i, `grid min-w-0 grid-cols-2 gap-2 rounded-lg border border-border bg-card p-3 md:items-start ${COLUMNS}`)}>
            <h2 className={`col-span-2 min-w-0 break-words text-sm font-semibold md:col-span-1 md:self-center ${row.parentId ? "md:pl-4" : ""}`}>{row.name}</h2>
            {HR_QUARTERS.map((quarter, index) => {
              const key = cellKey(row.departmentId, index + 1);
              const stored = row.approved[index];
              const value = edits[key] ?? (stored === null || stored === undefined ? "" : String(stored));
              return (
                <div key={key} className="grid min-w-0 content-start gap-1">
                  <label htmlFor={`plan-${key}`} className="text-xs text-muted-foreground md:sr-only">
                    <span className="sr-only">{`${row.name}, `}</span>
                    {quarter}
                  </label>
                  <Input
                    id={`plan-${key}`}
                    inputMode="numeric"
                    className="min-h-[44px] tabular-nums"
                    readOnly={!view.canEdit}
                    placeholder="Not planned"
                    aria-invalid={errors[key] ? true : undefined}
                    aria-describedby={errors[key] ? `plan-${key}-error` : undefined}
                    value={value}
                    onChange={(e) => setEdits({ ...edits, [key]: e.target.value })}
                  />
                  {errors[key] && <p id={`plan-${key}-error`} role="alert" className="text-xs text-destructive">{errors[key]}</p>}
                </div>
              );
            })}
            <p className="text-sm tabular-nums md:self-center"><span className="mr-1 text-xs text-muted-foreground md:sr-only">People now:</span>{row.people}</p>
            <p className="text-sm tabular-nums md:self-center"><span className="mr-1 text-xs text-muted-foreground md:sr-only">Openings:</span>{row.openings}</p>
          </li>
        ))}
      </ul>
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      {view.canEdit && (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" className="min-h-[44px]" disabled={Object.keys(edits).length === 0 || save.isPending}>
            <Save className="mr-1.5 h-4 w-4" aria-hidden="true" />
            {save.isPending ? "Saving..." : "Save plan"}
          </Button>
          <span role="status" className="text-xs text-muted-foreground">{changed > 0 ? "You have unsaved changes." : ""}</span>
        </div>
      )}
    </form>
  );
}
