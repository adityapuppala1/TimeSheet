/** /app/people/learning/courses/:courseId: write one course, publish it, and see how people do (?tab=results). */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, BookOpen } from "lucide-react";
import { useState } from "react";
import { Link, useParams, useSearchParams } from "react-router";
import type { HrLearningCourseEdit } from "@timesheet/shared";
import { HrProblem } from "../components/hiring/HrConflict";
import { Load } from "../components/joining/joining-ui";
import { useHrWrite } from "../components/joining/use-hr-write";
import { ContentTab } from "../components/learning/ContentTab";
import { ResultsTab } from "../components/learning/ResultsTab";
import { HrConfirmDialog, HrField, HR_CARD_CLASS } from "../components/people/hr-org-ui";
import { HrToggleRow } from "../components/people/HrSupportSettingsShared";
import { HrEmptyState, HrPageHeader, HrTabsList } from "../components/people/ui";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Tabs, TabsContent, TabsTrigger } from "../components/ui/tabs";
import { toast } from "../components/ui/toaster";
import { COURSE_STATUS_LABELS, COURSE_STATUS_TONES } from "../lib/hr-learning";
import { runInBackground } from "../lib/run-in-background";
import { HR_LEARNING_KEY, hrLearningApi } from "../services/hr-learning-api";

export const contentKey = (id: string) => [...HR_LEARNING_KEY, "content", id] as const;
const TABS = [["content", "Lessons"], ["settings", "Settings and publishing"], ["results", "Results"]] as const;

export function PeopleLearningCoursePage() {
  const { courseId = "" } = useParams();
  const q = useQuery({ queryKey: contentKey(courseId), queryFn: () => hrLearningApi.course(courseId), retry: false, refetchOnWindowFocus: false });
  return (
    <div className="grid min-w-0 gap-4">
      <Link to="/app/people/learning" className="focus-ring inline-flex min-h-[44px] items-center gap-1.5 justify-self-start rounded text-sm font-medium text-primary hover:underline">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />Learning courses
      </Link>
      <Load q={q} fallback="The course could not be loaded.">{(course) => <Editor key={course.id} course={course} />}</Load>
    </div>
  );
}

/** One write of the course: the server answers the whole course, which replaces what is shown. */
export function useCourseWrite(course: HrLearningCourseEdit) {
  const qc = useQueryClient();
  const write = useHrWrite<HrLearningCourseEdit>("The course could not be saved. Try again.");
  const keep = (next: HrLearningCourseEdit) => {
    qc.setQueryData(contentKey(course.id), next);
    runInBackground(qc.invalidateQueries({ queryKey: [...HR_LEARNING_KEY, "courses"] }));
  };
  const save = (work: () => Promise<HrLearningCourseEdit>, said?: string, then?: () => void) =>
    write.run(work, (next) => {
      keep(next);
      if (said) toast.success(said);
      then?.();
    });
  const reload = () => {
    write.clear();
    runInBackground(qc.invalidateQueries({ queryKey: contentKey(course.id) }));
  };
  return { ...write, save, keep, reload };
}

function Editor({ course }: Readonly<{ course: HrLearningCourseEdit }>) {
  const [params, setParams] = useSearchParams();
  const tab = TABS.find(([key]) => key === params.get("tab"))?.[0] ?? "content";
  const write = useCourseWrite(course);
  // 0: the register has the course and nothing is written for it.
  const empty = course.version === 0;
  return (
    <>
      <HrPageHeader title={course.title} icon={BookOpen} description="Lessons, publishing and results of this course." actions={<Badge variant={COURSE_STATUS_TONES[empty ? "NONE" : course.status]}>{COURSE_STATUS_LABELS[empty ? "NONE" : course.status]}</Badge>} />
      {empty ? (
        <>
          <HrEmptyState
            title="This course has no lessons yet"
            description="Start writing to add sections and lessons. Nobody sees them until you publish."
          />
          <HrProblem text={write.problem} onReload={write.conflict ? write.reload : undefined} />
          <Button className="min-h-[44px] justify-self-center" disabled={write.pending} onClick={() => write.save(() => hrLearningApi.saveCourse(course.id, { version: 0, category: "", catalogue: false, ordered: false, certificate: true }))}>Start writing</Button>
        </>
      ) : (
        <Tabs value={tab} onValueChange={(v) => setParams(v === "content" ? {} : { tab: v }, { replace: true })} className="grid min-w-0 gap-4">
          <HrTabsList className="h-auto w-full flex-wrap justify-start sm:w-fit">
            {TABS.map(([key, label]) => <TabsTrigger key={key} value={key} className="min-h-[44px]">{label}</TabsTrigger>)}
          </HrTabsList>
          <TabsContent value="content" className="mt-0 min-w-0"><ContentTab course={course} /></TabsContent>
          <TabsContent value="settings" className="mt-0 min-w-0"><Publishing course={course} /></TabsContent>
          <TabsContent value="results" className="mt-0 min-w-0"><ResultsTab courseId={course.id} /></TabsContent>
        </Tabs>
      )}
    </>
  );
}

function Publishing({ course }: Readonly<{ course: HrLearningCourseEdit }>) {
  const write = useCourseWrite(course);
  const [d, setD] = useState({ category: course.category, catalogue: course.catalogue, ordered: course.ordered, certificate: course.certificate });
  const [asking, setAsking] = useState(false);
  const published = course.status === "PUBLISHED";
  const dirty = d.category !== course.category || d.catalogue !== course.catalogue || d.ordered !== course.ordered || d.certificate !== course.certificate;
  const publish = (on: boolean) => write.save(() => hrLearningApi.publish(course.id, course.version, on), on ? "Published." : "Taken back to a draft.");
  return (
    <div className="grid min-w-0 gap-4 lg:grid-cols-2">
      <form
        noValidate
        aria-label="Course settings"
        className={`${HR_CARD_CLASS} content-start`}
        onSubmit={(e) => {
          e.preventDefault();
          write.save(() => hrLearningApi.saveCourse(course.id, { version: course.version, ...d }), "Saved.");
        }}
      >
        <h2 className="text-sm font-semibold">Settings</h2>
        <HrField label="Category" help="For the catalogue.">{(p) => <Input {...p} className="min-h-[44px]" maxLength={80} value={d.category} onChange={(e) => setD({ ...d, category: e.target.value })} />}</HrField>
        <HrToggleRow id="learning-catalogue" label="Show it in the catalogue" hint="Employees can start it themselves." checked={d.catalogue} onChange={(catalogue) => setD({ ...d, catalogue })} />
        <HrToggleRow id="learning-ordered" label="One lesson after the other" hint="A lesson opens when the required ones before it are done." checked={d.ordered} onChange={(ordered) => setD({ ...d, ordered })} />
        <HrToggleRow id="learning-certificate" label="Give a certificate" hint="When every required lesson is done." checked={d.certificate} onChange={(certificate) => setD({ ...d, certificate })} />
        <Button type="submit" className="min-h-[44px] justify-self-start" disabled={!dirty || write.pending}>{write.pending ? "Saving..." : "Save"}</Button>
      </form>
      <section aria-label="Publishing" className={`${HR_CARD_CLASS} content-start`}>
        <h2 className="text-sm font-semibold">Publishing</h2>
        <p className="text-sm text-muted-foreground">{published ? "People can take this course. Changes you save reach them at once." : "A draft. Nobody can open it, and the register works as without lessons."}</p>
        {!published && course.missing.length > 0 && (
          <div className="grid gap-1 rounded-lg border border-warning/50 bg-warning/10 p-3">
            <p className="text-sm font-medium">Before you can publish:</p>
            <ul className="list-disc pl-5 text-sm">{course.missing.map((m) => <li key={m} className="break-words">{m}</li>)}</ul>
          </div>
        )}
        <p className="text-sm text-muted-foreground">Whoever wrote a course or its questions can't finish it for themselves: somebody else in HR confirms that in the training register.</p>
        {published ? (
          <Button variant="outline" className="min-h-[44px] justify-self-start" disabled={write.pending} onClick={() => setAsking(true)}>Take back to a draft</Button>
        ) : (
          <Button className="min-h-[44px] justify-self-start" disabled={write.pending || course.missing.length > 0} onClick={() => publish(true)}>Publish</Button>
        )}
      </section>
      <div className="min-w-0 lg:col-span-2"><HrProblem text={write.problem} onReload={write.conflict ? write.reload : undefined} /></div>
      <HrConfirmDialog open={asking} title="Take this course back to a draft?" body="Nobody can open it until you publish it again. What people have done is kept." action="Take back" onConfirm={() => { setAsking(false); publish(false); }} onClose={() => setAsking(false)} />
    </div>
  );
}
