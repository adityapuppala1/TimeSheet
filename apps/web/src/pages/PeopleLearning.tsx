/** /app/people/learning: courses with content, the question bank, paths, results and AI drafts. */
import { useQuery } from "@tanstack/react-query";
import { BookOpen } from "lucide-react";
import { useState } from "react";
import { Link, useSearchParams } from "react-router";
import type { HrLearningCourseList } from "@timesheet/shared";
import { Load } from "../components/joining/joining-ui";
import { DraftsTab } from "../components/learning/DraftsTab";
import { PathsTab } from "../components/learning/PathsTab";
import { QuestionsTab } from "../components/learning/QuestionsTab";
import { ReportsTab } from "../components/learning/ReportsTab";
import { HrEmptyState, HrPageHeader, HrTabsList } from "../components/people/ui";
import { Badge } from "../components/ui/badge";
import { Input } from "../components/ui/input";
import { Switch } from "../components/ui/switch";
import { Tabs, TabsContent, TabsTrigger } from "../components/ui/tabs";
import { COURSE_STATUS_LABELS, COURSE_STATUS_TONES, lessonCount } from "../lib/hr-learning";
import { HR_LEARNING_KEY, hrLearningApi } from "../services/hr-learning-api";

const TABS = [["courses", "Courses"], ["questions", "Questions"], ["paths", "Paths"], ["reports", "Results"], ["drafts", "AI drafts"]] as const;

export function PeopleLearningPage() {
  const [params, setParams] = useSearchParams();
  const tab = TABS.find(([key]) => key === params.get("tab"))?.[0] ?? "courses";
  // The server refuses whoever may not write courses: asked once, before a tab is shown.
  const q = useQuery({ queryKey: [...HR_LEARNING_KEY, "courses"], queryFn: hrLearningApi.courses, retry: false });
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Learning courses" icon={BookOpen} description="Lessons and quizzes for the courses of the register, paths and results." />
      <Load q={q} fallback="Learning courses could not be loaded.">
        {(list) => (
          <Tabs value={tab} onValueChange={(v) => setParams(v === "courses" ? {} : { tab: v }, { replace: true })} className="grid min-w-0 gap-4">
            <HrTabsList className="h-auto w-full flex-wrap justify-start sm:w-fit">
              {TABS.map(([key, label]) => <TabsTrigger key={key} value={key} className="min-h-[44px]">{label}</TabsTrigger>)}
            </HrTabsList>
            <TabsContent value="courses" className="mt-0 min-w-0"><Courses list={list} /></TabsContent>
            <TabsContent value="questions" className="mt-0 min-w-0"><QuestionsTab /></TabsContent>
            <TabsContent value="paths" className="mt-0 min-w-0"><PathsTab courses={list.items} /></TabsContent>
            <TabsContent value="reports" className="mt-0 min-w-0"><ReportsTab /></TabsContent>
            <TabsContent value="drafts" className="mt-0 min-w-0"><DraftsTab courses={list.items} /></TabsContent>
          </Tabs>
        )}
      </Load>
    </div>
  );
}

const ROW = "grid min-w-0 grid-cols-1 items-center gap-x-4 gap-y-1 p-3 md:grid-cols-[minmax(0,3fr)_minmax(0,2fr)_8rem_8rem]";

function Courses({ list }: Readonly<{ list: HrLearningCourseList }>) {
  const [search, setSearch] = useState("");
  const [archived, setArchived] = useState(false);
  const register = <Link to="/app/people/training" className="focus-ring rounded font-medium text-primary underline underline-offset-2">training register</Link>;
  if (list.items.length === 0) return <><HrEmptyState title="No courses in the register yet" description="Add a course in the training register first, then write its lessons here." /><p className="text-sm">Go to the {register}.</p></>;
  const words = search.trim().toLocaleLowerCase("en");
  const shown = list.items.filter((c) => (archived || !c.archived) && `${c.title} ${c.category}`.toLocaleLowerCase("en").includes(words));
  return (
    <div className="grid min-w-0 gap-3">
      <p className="text-sm text-muted-foreground">New courses are added in the {register}, where they are also given to people.</p>
      <div className="flex min-w-0 flex-wrap items-center gap-3">
        <Input type="search" aria-label="Search courses" placeholder="Search courses" className="min-h-[44px] w-full sm:max-w-xs" value={search} onChange={(e) => setSearch(e.target.value)} />
        {list.items.some((c) => c.archived) && <label className="flex min-h-[44px] items-center gap-2 text-sm text-muted-foreground"><Switch checked={archived} onCheckedChange={setArchived} />Show archived</label>}
      </div>
      {shown.length === 0 ? (
        <p className="text-sm text-muted-foreground">No course matches.</p>
      ) : (
        <ul className="grid min-w-0 grid-cols-1 divide-y divide-border rounded-xl border border-border bg-card shadow-xs">
          {shown.map((c) => (
            <li key={c.id} className={ROW}>
              <Link to={`/app/people/learning/courses/${encodeURIComponent(c.id)}`} className="focus-ring flex min-h-[44px] min-w-0 flex-wrap items-center gap-2 rounded text-sm font-semibold hover:underline">
                <span className="min-w-0 break-words">{c.title}</span>
                {c.archived && <Badge variant="muted">Archived</Badge>}
              </Link>
              <p className="min-w-0 break-words text-sm text-muted-foreground">{[c.category, c.catalogue ? "In the catalogue" : null].filter(Boolean).join(" · ") || "No category"}</p>
              <p className="text-sm text-muted-foreground">{lessonCount(c.lessons)}</p>
              <div><Badge variant={COURSE_STATUS_TONES[c.status]}>{COURSE_STATUS_LABELS[c.status]}</Badge></div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
