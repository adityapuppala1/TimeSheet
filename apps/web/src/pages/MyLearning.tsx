/** /app/learning: my courses, the catalogue, learning paths and certificates. */
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { BookOpen, Check, CircleDashed, CirclePlay, Download } from "lucide-react";
import { useId, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { PhoneCourses } from "../components/phone/self/PhoneCourses";
import { usePhoneFrame } from "../lib/phone-look";
import type { HrMyLearning, HrMyLearningCourse } from "@timesheet/shared";
import { HrProblem } from "../components/hiring/HrConflict";
import { Load } from "../components/joining/joining-ui";
import { TagFilter } from "../components/rich/TagFilter";
import { useHrWrite } from "../components/joining/use-hr-write";
import { download, ShareBar } from "../components/learning/LearnParts";
import { HrField, HR_CARD_CLASS, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, HrTabsList, revealProps } from "../components/people/ui";
import { TrainingStateBadge } from "../components/training/TrainingParts";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Input } from "../components/ui/input";
import { Tabs, TabsContent, TabsTrigger } from "../components/ui/tabs";
import { toast } from "../components/ui/toaster";
import { useDebouncedValue } from "../hooks/use-debounced-value";
import { courseAbout, courseGroup, type CourseGroup } from "../lib/hr-learning";
import { useHrmsStatus } from "../lib/use-hrms";
import { longDay } from "../lib/hr-requisitions";
import { trainingLine } from "../lib/hr-training";
import { runInBackground } from "../lib/run-in-background";
import { HR_LEARNING_KEY, HR_MY_LEARNING_KEY, hrLearningApi } from "../services/hr-learning-api";

const TABS = [["mine", "My courses"], ["catalogue", "Catalogue"], ["paths", "Paths"], ["certificates", "Certificates"]] as const;
const coursePath = (id: string) => `/app/learning/courses/${encodeURIComponent(id)}`;

export function MyLearningPage() {
  const [params, setParams] = useSearchParams();
  // An External account finishes courses it was given before; it starts none, so there is no catalogue for it.
  const learner = useHrmsStatus()?.learner !== false;
  const tabs = TABS.filter(([key]) => learner || key !== "catalogue");
  const tab = tabs.find(([key]) => key === params.get("tab"))?.[0] ?? "mine";
  const q = useQuery({ queryKey: HR_MY_LEARNING_KEY, queryFn: hrLearningApi.mine, retry: false });
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Learn" icon={BookOpen} description={learner ? "Your courses, what you can start, and your certificates." : "Your courses and your certificates."} />
      <Load q={q} fallback="Your courses could not be loaded.">
        {(mine) => (
          <Tabs value={tab} onValueChange={(v) => setParams(v === "mine" ? {} : { tab: v }, { replace: true })} className="grid min-w-0 gap-4">
            <HrTabsList className="h-auto w-full flex-wrap justify-start sm:w-fit">
              {tabs.map(([key, label]) => <TabsTrigger key={key} value={key} className="min-h-[44px]">{label}</TabsTrigger>)}
            </HrTabsList>
            <TabsContent value="mine" className="mt-0 min-w-0"><Courses mine={mine} learner={learner} /></TabsContent>
            {learner && <TabsContent value="catalogue" className="mt-0 min-w-0"><Catalogue tag={params.get("tag")} onClearTag={() => setParams({ tab: "catalogue" }, { replace: true })} /></TabsContent>}
            <TabsContent value="paths" className="mt-0 min-w-0"><Paths mine={mine} /></TabsContent>
            <TabsContent value="certificates" className="mt-0 min-w-0"><Certificates mine={mine} /></TabsContent>
          </Tabs>
        )}
      </Load>
    </div>
  );
}

const GROUPS: ReadonlyArray<readonly [CourseGroup, string]> = [["progress", "In progress"], ["due", "To do"], ["done", "Done"]];
const GRID = "grid min-w-0 grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3";

function Courses({ mine, learner }: Readonly<{ mine: HrMyLearning; learner: boolean }>) {
  const phone = usePhoneFrame();
  if (mine.courses.length === 0 && mine.suggestions.length === 0) return <HrEmptyState title="You have no courses yet" description={learner ? "Courses you are given show here. You can also start one from the catalogue." : "Courses you are given show here."} />;
  return (
    <div className="grid min-w-0 gap-6">
      {mine.suggestions.length > 0 && <Suggestions mine={mine} />}
      {phone && <PhoneCourses courses={mine.courses} />}
      {!phone && GROUPS.map(([group, title]) => {
        const items = mine.courses.filter((c) => courseGroup(c) === group);
        if (items.length === 0) return null;
        return (
          <section key={group} aria-label={title} className="grid min-w-0 gap-3">
            <h2 className="text-sm font-semibold">{title}</h2>
            <ul className={GRID}>{items.map((c, i) => <li key={c.courseId} {...revealProps(i, "min-w-0")}><CourseCard course={c} /></li>)}</ul>
          </section>
        );
      })}
    </div>
  );
}

function CourseCard({ course }: Readonly<{ course: HrMyLearningCourse }>) {
  const id = useId();
  const done = course.completedOn !== null;
  const next = course.share.done > 0 ? "Continue" : "Start";
  const open = done ? "Look again" : next;
  return (
    <article aria-labelledby={id} className={`${HR_CARD_CLASS} hr-card h-full grid-rows-[1fr_auto_auto]`}>
      <div className="grid min-w-0 content-start gap-1">
        <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
          <h3 id={id} className="min-w-0 break-words text-base font-semibold">{course.title}</h3>
          {/* The heading above the cards says as much. */}
          {course.state !== "TO_DO" && <TrainingStateBadge state={course.state} />}
        </div>
        <p className="break-words text-xs text-muted-foreground">{courseAbout(course)}</p>
        <p className="text-sm">{trainingLine(course)}{course.optional && !done ? " · Your choice" : ""}</p>
      </div>
      <ShareBar share={course.share} label={`Progress in ${course.title}`} />
      <Button asChild variant={done ? "outline" : "default"} className="min-h-[44px] justify-self-start">
        <Link to={coursePath(course.courseId)} aria-label={`${open}: ${course.title}`}>{open}</Link>
      </Button>
    </article>
  );
}

function Suggestions({ mine }: Readonly<{ mine: HrMyLearning }>) {
  const qc = useQueryClient();
  const write = useHrWrite<HrMyLearning>("Could not save your answer. Try again.");
  const answer = (id: string, accept: boolean) =>
    write.run(() => hrLearningApi.answerSuggestion(id, accept), (next) => {
      qc.setQueryData(HR_MY_LEARNING_KEY, next);
      toast.success(accept ? "The course is yours." : "Declined.");
    });
  return (
    <section aria-label="Suggested to you" className="grid min-w-0 gap-3">
      <h2 className="text-sm font-semibold">Suggested to you</h2>
      <ul className={GRID}>
        {mine.suggestions.map((s) => (
          <li key={s.id} className={`${HR_CARD_CLASS} content-start border-primary/40 bg-primary/5`}>
            <h3 className="break-words text-base font-semibold">{s.course.title}</h3>
            <p className="break-words text-xs text-muted-foreground">{[`From ${s.from.name}`, courseAbout(s.course)].join(" · ")}</p>
            {s.note && <p className="break-words text-sm">{s.note}</p>}
            <div className="flex flex-wrap gap-2">
              <Button className="min-h-[44px]" disabled={write.pending} aria-label={`Start ${s.course.title}`} onClick={() => answer(s.id, true)}>Start</Button>
              <Button variant="ghost" className="min-h-[44px]" disabled={write.pending} aria-label={`No thanks to ${s.course.title}`} onClick={() => answer(s.id, false)}>No, thanks</Button>
            </div>
          </li>
        ))}
      </ul>
      <HrProblem text={write.problem} onReload={() => runInBackground(qc.invalidateQueries({ queryKey: HR_MY_LEARNING_KEY }))} />
    </section>
  );
}

function Catalogue({ tag, onClearTag }: Readonly<{ tag: string | null; onClearTag: () => void }>) {
  const [search, setSearch] = useState("");
  const [category, setCategory] = useState("");
  const [page, setPage] = useState(1);
  const term = useDebouncedValue(search.trim(), 250);
  const query = { q: term || undefined, category: category || undefined, tag: tag ?? undefined, page: page > 1 ? String(page) : undefined };
  const q = useQuery({ queryKey: [...HR_LEARNING_KEY, "catalogue", query], queryFn: () => hrLearningApi.catalogue(query), placeholderData: keepPreviousData, retry: false });
  const pages = q.data ? Math.max(1, Math.ceil(q.data.total / q.data.pageSize)) : 1;
  return (
    <div className="grid min-w-0 gap-4">
      {tag !== null && <TagFilter tag={tag} onClear={onClearTag} />}
      <div className="grid min-w-0 gap-3 sm:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <HrField label="Search">{(p) => <Input {...p} type="search" className="min-h-[44px]" maxLength={100} value={search} onChange={(e) => { setSearch(e.target.value); setPage(1); }} />}</HrField>
        <HrField label="Category">
          {(p) => (
            <select {...p} className={HR_SELECT_CLASS} value={category} onChange={(e) => { setCategory(e.target.value); setPage(1); }}>
              <option value="">All categories</option>
              {(q.data?.categories ?? []).map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          )}
        </HrField>
      </div>
      <Load q={q} fallback="The catalogue could not be loaded.">
        {(data) =>
          data.items.length === 0 ? (
            <HrEmptyState title={term || category || tag ? "No course matches" : "The catalogue is empty"} description={term || category || tag ? "Try other words or another category, or remove the hashtag." : "When HR opens courses to everybody, they show here."} />
          ) : (
            <>
              <ul className={GRID}>
                {data.items.map((c) => (
                  <li key={c.courseId} className={`${HR_CARD_CLASS} hr-card grid-rows-[1fr_auto]`}>
                    <div className="grid min-w-0 content-start gap-1">
                      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                        <h3 className="min-w-0 break-words text-base font-semibold">{c.title}</h3>
                        {c.mine !== "NONE" && <Badge variant={c.mine === "DONE" ? "success" : "info"}>{c.mine === "DONE" ? "Done" : "Yours"}</Badge>}
                      </div>
                      <p className="break-words text-xs text-muted-foreground">{courseAbout(c)}</p>
                      {c.summary && <p className="line-clamp-3 break-words text-sm text-muted-foreground">{c.summary}</p>}
                    </div>
                    <Button asChild variant="outline" className="min-h-[44px] justify-self-start"><Link to={coursePath(c.courseId)} aria-label={`Open ${c.title}`}>Open</Link></Button>
                  </li>
                ))}
              </ul>
              <Pager page={data.page} pages={pages} onPage={setPage} />
            </>
          )
        }
      </Load>
    </div>
  );
}

export function Pager({ page, pages, onPage }: Readonly<{ page: number; pages: number; onPage: (p: number) => void }>) {
  if (pages <= 1) return null;
  return (
    <nav aria-label="Pages" className="flex min-w-0 flex-wrap items-center justify-between gap-2">
      <Button variant="outline" className="min-h-[44px]" disabled={page <= 1} onClick={() => onPage(page - 1)}>Previous</Button>
      <p className="text-sm text-muted-foreground">{`Page ${page} of ${pages}`}</p>
      <Button variant="outline" className="min-h-[44px]" disabled={page >= pages} onClick={() => onPage(page + 1)}>Next</Button>
    </nav>
  );
}

const STEP = { DONE: { Icon: Check, label: "Done" }, NOW: { Icon: CirclePlay, label: "Now" }, LATER: { Icon: CircleDashed, label: "Later" } } as const;
function Paths({ mine }: Readonly<{ mine: HrMyLearning }>) {
  if (mine.paths.length === 0) return <HrEmptyState title="You are on no learning path" description="A path is a set of courses in order. HR puts people on one." />;
  return (
    <ul className="grid min-w-0 grid-cols-1 items-start gap-3 lg:grid-cols-2">
      {mine.paths.map((path) => (
        <li key={path.id} className={`${HR_CARD_CLASS} content-start`}>
          <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
            <h3 className="min-w-0 break-words text-base font-semibold">{path.title}</h3>
            {path.done && <Badge variant="success">Finished</Badge>}
          </div>
          {path.summary && <p className="whitespace-pre-line break-words text-sm text-muted-foreground">{path.summary}</p>}
          <ol className="grid min-w-0 divide-y divide-border">
            {path.courses.map((c) => {
              const { Icon, label } = STEP[c.state];
              const inner = (
                <>
                  <Icon className={`h-4 w-4 shrink-0 ${c.state === "DONE" ? "text-success-ink" : "text-muted-foreground"}`} aria-hidden="true" />
                  <span className="min-w-0 flex-1 break-words text-sm">{c.title}</span>
                  <span className="text-xs text-muted-foreground">{label}</span>
                </>
              );
              return (
                <li key={c.courseId} className="min-w-0">
                  {c.state === "LATER" ? (
                    <div className="flex min-h-[44px] min-w-0 items-center gap-2">{inner}</div>
                  ) : (
                    <Link to={coursePath(c.courseId)} className="focus-ring flex min-h-[44px] min-w-0 items-center gap-2 rounded hover:underline">{inner}</Link>
                  )}
                </li>
              );
            })}
          </ol>
        </li>
      ))}
    </ul>
  );
}

function Certificates({ mine }: Readonly<{ mine: HrMyLearning }>) {
  if (mine.certificates.length === 0) return <HrEmptyState title="No certificates yet" description="When you finish a course that gives one, you can download it here." />;
  return (
    <ul className="grid min-w-0 grid-cols-1 divide-y divide-border rounded-xl border border-border bg-card shadow-xs">
      {mine.certificates.map((c) => (
        <li key={c.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 p-3">
          <div className="min-w-0">
            <p className="break-words text-sm font-medium">{c.courseTitle}</p>
            <p className="break-words text-xs text-muted-foreground">{[c.number, `Issued ${longDay(c.issuedOn)}`, c.expiresOn ? `valid until ${longDay(c.expiresOn)}` : "no end date"].join(" · ")}</p>
          </div>
          <Button variant="outline" className="min-h-[44px]" aria-label={`Download the certificate of ${c.courseTitle}`} onClick={() => download(() => hrLearningApi.myCertificate(c.id, c.number))}>
            <Download className="mr-1.5 h-4 w-4" aria-hidden="true" />Download
          </Button>
        </li>
      ))}
    </ul>
  );
}
