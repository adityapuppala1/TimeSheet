/** How courses and paths go: numbers only. A course opens with each person's results. */
import { useQuery } from "@tanstack/react-query";
import { Download } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import type { HrLearningReportRow } from "@timesheet/shared";
import { HR_LEARNING_KEY, hrLearningApi } from "../../services/hr-learning-api";
import { HR_TRAINING_KEY, hrTrainingApi } from "../../services/hr-training-api";
import { Load } from "../joining/joining-ui";
import { HR_SELECT_CLASS } from "../people/hr-org-ui";
import { HrEmptyState } from "../people/ui";
import { Button } from "../ui/button";
import { download } from "./LearnParts";

const ROW = "grid min-w-0 grid-cols-2 items-center gap-x-4 gap-y-1 p-3 lg:grid-cols-[minmax(0,3fr)_repeat(6,minmax(0,1fr))]";
const percent = (v: number | null) => (v === null ? "-" : `${v}%`);
const Figure = ({ label, value }: Readonly<{ label: string; value: number | string }>) => <p className="text-sm tabular-nums"><span className="text-muted-foreground lg:hidden">{`${label}: `}</span>{value}</p>;

export function ReportsTab() {
  const [departmentId, setDepartment] = useState("");
  const options = useQuery({ queryKey: [...HR_TRAINING_KEY, "options"], queryFn: hrTrainingApi.options, retry: false });
  const q = useQuery({ queryKey: [...HR_LEARNING_KEY, "report", departmentId], queryFn: () => hrLearningApi.report(departmentId), retry: false });
  return (
    <div className="grid min-w-0 gap-4">
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <select aria-label="Department" className={`${HR_SELECT_CLASS} sm:max-w-64`} value={departmentId} onChange={(e) => setDepartment(e.target.value)}>
          <option value="">All departments</option>
          {(options.data?.departments ?? []).map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <Button variant="outline" className="min-h-[44px]" disabled={!q.data?.courses.length} onClick={() => download(() => hrLearningApi.exportReport(departmentId))}><Download className="mr-1.5 h-4 w-4" aria-hidden="true" />Export CSV</Button>
      </div>
      <Load q={q} fallback="The results could not be loaded.">
        {({ courses, paths }) => (
          <>
            {courses.length === 0 ? <HrEmptyState title="No course has lessons yet" description="Results show here once a course has content and people have it." /> : <Courses rows={courses} />}
            {paths.length > 0 && (
              <section aria-label="Paths" className="grid min-w-0 gap-2">
                <h2 className="text-sm font-semibold">Paths</h2>
                <ul className="grid min-w-0 grid-cols-1 divide-y divide-border rounded-xl border border-border bg-card shadow-xs">
                  {paths.map((p) => (
                    <li key={p.id} className="flex min-w-0 flex-wrap justify-between gap-2 p-3 text-sm">
                      <span className="min-w-0 break-words font-medium">{p.title}</span>
                      <span className="text-muted-foreground">{`${p.active} on it · ${p.done} finished`}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </>
        )}
      </Load>
    </div>
  );
}

function Courses({ rows }: Readonly<{ rows: HrLearningReportRow[] }>) {
  return (
    <div className="min-w-0 rounded-xl border border-border bg-card shadow-xs">
      <div aria-hidden="true" className={`${ROW} !hidden border-b border-border text-xs font-medium text-muted-foreground lg:!grid`}>
        <span>Course</span><span>Given to</span><span>Started</span><span>Done</span><span>Overdue</span><span>Passed quizzes</span><span>Average</span>
      </div>
      <ul className="grid min-w-0 grid-cols-1 divide-y divide-border">
        {rows.map((c) => (
          <li key={c.id} className={ROW}>
            <Link to={`/app/people/learning/courses/${encodeURIComponent(c.id)}?tab=results`} className="focus-ring col-span-2 flex min-h-[44px] min-w-0 items-center break-words rounded text-sm font-semibold hover:underline lg:col-span-1">{c.title}</Link>
            <Figure label="Given to" value={c.given} />
            <Figure label="Started" value={c.started} />
            <Figure label="Done" value={c.done} />
            <Figure label="Overdue" value={c.overdue} />
            <Figure label="Passed quizzes" value={percent(c.passed)} />
            <Figure label="Average" value={percent(c.averageScore)} />
          </li>
        ))}
      </ul>
    </div>
  );
}
