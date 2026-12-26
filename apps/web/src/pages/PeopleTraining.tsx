/** /app/people/training: the register. Courses on one tab, everybody's courses on the other. */
import { useQuery } from "@tanstack/react-query";
import { GraduationCap, Plus } from "lucide-react";
import { useState } from "react";
import { useSearchParams } from "react-router";
import type { HrTrainingCourseRow, HrTrainingCourseView, HrTrainingRegister } from "@timesheet/shared";
import { Load } from "../components/joining/joining-ui";
import { HrEmptyState, HrPageHeader, HrTabsList } from "../components/people/ui";
import { CourseForm } from "../components/training/CourseForm";
import { CourseSheet } from "../components/training/CourseSheet";
import { RecordsTab } from "../components/training/RecordsTab";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Switch } from "../components/ui/switch";
import { Tabs, TabsContent, TabsTrigger } from "../components/ui/tabs";
import { HR_TRAINING_KEY, hrTrainingApi } from "../services/hr-training-api";

export function PeopleTrainingPage() {
  const [params, setParams] = useSearchParams();
  const [form, setForm] = useState<HrTrainingCourseView | "new" | null>(null);
  const q = useQuery({ queryKey: [...HR_TRAINING_KEY, "register"], queryFn: hrTrainingApi.register, retry: false });
  const tab = params.get("tab") === "people" ? "people" : "courses";
  const courseId = params.get("course");
  const go = (next: Record<string, string>) => setParams(next, { replace: true });
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader
        title="Training register"
        icon={GraduationCap}
        description="Courses, who has to take them, and the certificates."
        actions={q.data?.can.write && <Button className="min-h-[44px]" onClick={() => setForm("new")}><Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />New course</Button>}
      />
      <Load q={q} fallback="The register could not be loaded.">
        {(register) => (
          <Tabs value={tab} onValueChange={(v) => go(v === "people" ? { tab: v } : {})} className="grid min-w-0 gap-4">
            <HrTabsList className="h-auto w-full flex-wrap justify-start sm:w-fit">
              <TabsTrigger value="courses" className="min-h-[44px]">Courses</TabsTrigger>
              <TabsTrigger value="people" className="min-h-[44px]">Who has what</TabsTrigger>
            </HrTabsList>
            <TabsContent value="courses" className="mt-0 min-w-0"><Courses register={register} onOpen={(id) => go({ course: id })} /></TabsContent>
            <TabsContent value="people" className="mt-0 min-w-0"><RecordsTab key={courseId ?? "all"} courses={register.courses} courseId={courseId ?? ""} /></TabsContent>
          </Tabs>
        )}
      </Load>
      {tab === "courses" && courseId && form === null && <CourseSheet id={courseId} onClose={() => go({})} onEdit={setForm} onPeople={() => go({ tab: "people", course: courseId })} />}
      {form !== null && <CourseForm item={form === "new" ? null : form} onClose={() => setForm(null)} onSaved={(c) => { setForm(null); go({ course: c.id }); }} />}
    </div>
  );
}

const ROW = "grid min-w-0 grid-cols-1 items-center gap-x-4 gap-y-1 p-3 lg:grid-cols-[minmax(0,3fr)_minmax(0,2fr)_6rem_6rem_6rem_9rem]";

function Courses({ register, onOpen }: Readonly<{ register: HrTrainingRegister; onOpen: (id: string) => void }>) {
  const [archived, setArchived] = useState(false);
  const { courses } = register;
  if (courses.length === 0) return <HrEmptyState title="No courses yet" description="Add the first one, then give it to people, a department or a job title." />;
  const shown = courses.filter((c) => archived || !c.archived);
  return (
    <div className="grid min-w-0 gap-3">
      {courses.some((c) => c.archived) && (
        <label className="flex min-h-[44px] items-center gap-2 justify-self-start text-sm text-muted-foreground"><Switch checked={archived} onCheckedChange={setArchived} />Show archived</label>
      )}
      <div className="min-w-0 rounded-xl border border-border bg-card shadow-xs">
        <div aria-hidden="true" className={`${ROW} !hidden border-b border-border text-xs font-medium text-muted-foreground lg:!grid`}>
          <span>Course</span><span>Provider</span><span>To do</span><span>Overdue</span><span>Done</span><span>To check</span>
        </div>
        <ul className="grid min-w-0 grid-cols-1 divide-y divide-border">{shown.map((c) => <Row key={c.id} c={c} onOpen={onOpen} />)}</ul>
      </div>
    </div>
  );
}

const Figure = ({ label, value }: Readonly<{ label: string; value: number }>) => <p className="text-sm tabular-nums"><span className="text-muted-foreground lg:hidden">{`${label}: `}</span>{value}</p>;

function Row({ c, onOpen }: Readonly<{ c: HrTrainingCourseRow; onOpen: (id: string) => void }>) {
  return (
    <li className={ROW}>
      <button type="button" className="focus-ring flex min-h-[44px] min-w-0 flex-wrap items-center gap-2 rounded text-left text-sm font-semibold hover:underline" onClick={() => onOpen(c.id)}>
        <span className="min-w-0 break-words">{c.title}</span>
        {c.archived && <Badge variant="muted">Archived</Badge>}
      </button>
      <p className="min-w-0 break-words text-sm text-muted-foreground">{c.provider || "Your own"}</p>
      <Figure label="To do" value={c.counts.open} />
      <Figure label="Overdue" value={c.counts.overdue} />
      <Figure label="Done" value={c.counts.done} />
      <div>{c.counts.toCheck > 0 ? <Badge variant="warning">{`${c.counts.toCheck} to check`}</Badge> : <span className="hidden text-sm text-muted-foreground lg:inline">None</span>}</div>
    </li>
  );
}
