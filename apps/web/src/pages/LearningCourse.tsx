/** /app/learning/courses/:courseId: one course, its sections and lessons, and the lesson that is open (?lesson=). */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, BookOpen, Download } from "lucide-react";
import { useEffect, useRef } from "react";
import { Link, useNavigationType, useParams, useSearchParams } from "react-router";
import type { HrLearningCoursePage } from "@timesheet/shared";
import { PlainText } from "../components/announcements/PlainText";
import { HrProblem } from "../components/hiring/HrConflict";
import { Load } from "../components/joining/joining-ui";
import { useHrWrite } from "../components/joining/use-hr-write";
import { download, lessonMeta, ShareBar, StateIcon } from "../components/learning/LearnParts";
import { Lesson } from "../components/learning/LessonView";
import { CourseFoot } from "../components/phone/self/CourseFoot";
import { usePhoneFrame } from "../lib/phone-look";
import { HR_CARD_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader } from "../components/people/ui";
import { TrainingStateBadge } from "../components/training/TrainingParts";
import { Button } from "../components/ui/button";
import { toast } from "../components/ui/toaster";
import { trainingLine } from "../lib/hr-training";
import { runInBackground } from "../lib/run-in-background";
import { HR_LEARNING_KEY, HR_MY_LEARNING_KEY, hrLearningApi } from "../services/hr-learning-api";

export const coursePageKey = (id: string) => [...HR_LEARNING_KEY, "page", id] as const;

export function LearningCoursePage() {
  const { courseId = "" } = useParams();
  const q = useQuery({ queryKey: coursePageKey(courseId), queryFn: () => hrLearningApi.coursePage(courseId), retry: false });
  return (
    <div className="grid min-w-0 gap-4">
      <Link to="/app/learning" className="focus-ring inline-flex min-h-[44px] items-center gap-1.5 justify-self-start rounded text-sm font-medium text-primary hover:underline">
        <ArrowLeft className="h-4 w-4" aria-hidden="true" />Learn
      </Link>
      <Load q={q} fallback="The course could not be loaded.">{(course) => <Course key={course.id} course={course} />}</Load>
    </div>
  );
}

const goOnWords = (course: HrLearningCoursePage, next: { state: string } | undefined) => (course.share.done > 0 || next?.state === "STARTED" ? "Continue" : "Begin");

function Course({ course }: Readonly<{ course: HrLearningCoursePage }>) {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const write = useHrWrite<HrLearningCoursePage>();
  const phone = usePhoneFrame();
  const reader = useRef<HTMLDivElement>(null);
  const lessons = course.sections.flatMap((s) => s.lessons);
  const open = lessons.find((l) => l.id === params.get("lesson") && l.state !== "LOCKED");
  const record = course.record;
  const finished = record?.completedOn != null;
  const keep = (said: string) => (next: HrLearningCoursePage) => {
    qc.setQueryData(coursePageKey(course.id), next);
    runInBackground(qc.invalidateQueries({ queryKey: HR_MY_LEARNING_KEY }));
    // The button that was pressed is gone.
    reader.current?.focus({ preventScroll: true });
    toast.success(said);
  };
  const go = (id: string | null) => setParams(id ? { lesson: id } : {}, { replace: false });
  // Everything is done and nothing closed it: HR has changed the course since.
  const toClose = record !== null && !finished && !course.waitsForHr && course.share.of > 0 && course.share.done === course.share.of;
  const next = lessons.find((l) => l.id === course.next);
  // Coming here from a card: the link that was pressed is gone, so the focus goes to the course. Not when the page is loaded by address.
  const followed = useNavigationType() !== "POP";
  useEffect(() => {
    if (followed) reader.current?.focus({ preventScroll: true });
    // Once, on arriving.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // A lesson that was chosen is brought into view and named to a screen reader.
  useEffect(() => {
    if (!open?.id) return;
    reader.current?.focus({ preventScroll: true });
    reader.current?.scrollIntoView?.({ block: "nearest" });
  }, [open?.id]);
  const nextAfter = open ? lessons.slice(lessons.indexOf(open) + 1).find((l) => l.state !== "LOCKED") : undefined;
  const start = () => write.run(() => hrLearningApi.start(course.id), keep("The course is yours."));
  const startWords = finished ? "Take it again" : "Start the course";
  const nextWords = goOnWords(course, next);
  const offered = next && open?.id !== next.id ? next : undefined;
  return (
    <>
      <HrPageHeader
        title={course.title}
        icon={BookOpen}
        description={record ? trainingLine(record) : "From the catalogue."}
        actions={
          <>
            {record && <TrainingStateBadge state={record.state} />}
            {!phone && course.can.start && <Button className="min-h-[44px]" disabled={write.pending} onClick={start}>{startWords}</Button>}
            {!phone && offered && <Button className="min-h-[44px]" onClick={() => go(offered.id)}>{nextWords}</Button>}
            {course.certificateId && <Button variant="outline" className="min-h-[44px]" onClick={() => download(() => hrLearningApi.myCertificate(course.certificateId!, course.title))}><Download className="mr-1.5 h-4 w-4" aria-hidden="true" />Certificate</Button>}
          </>
        }
      />
      <HrProblem text={write.problem} onReload={() => runInBackground(qc.invalidateQueries({ queryKey: coursePageKey(course.id) }))} />
      {course.waitsForHr && <p className="rounded-lg border border-warning/50 bg-warning/10 px-3 py-2 text-sm">You have done every lesson. Because you worked on this course, somebody else in HR has to confirm it.</p>}
      {toClose && (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-border px-3 py-2">
          <p className="min-w-0 text-sm">Nothing is left to do in this course.</p>
          <Button className="min-h-[44px]" disabled={write.pending} onClick={() => write.run(() => hrLearningApi.check(course.id), keep("Saved."))}>Finish the course</Button>
        </div>
      )}
      <div className="grid min-w-0 grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
        <aside aria-label="Lessons" className={`${HR_CARD_CLASS} content-start ${open ? "order-2 lg:order-1" : ""}`}>
          {record && <ShareBar share={course.share} label="Progress in this course" />}
          {lessons.length === 0 && <p className="text-sm text-muted-foreground">This course has no lessons yet.</p>}
          {course.sections.map((s) => (
            <section key={s.id} aria-label={s.title} className="grid min-w-0 gap-1">
              <h2 className="break-words text-sm font-semibold">{s.title}</h2>
              <ul className="grid min-w-0 gap-1">
                {s.lessons.map((l) => (
                  <li key={l.id} className="min-w-0">
                    <button
                      type="button"
                      className={`focus-ring flex min-h-[44px] w-full min-w-0 items-center gap-2 rounded-md px-2 text-left transition-colors enabled:hover:bg-muted disabled:cursor-not-allowed disabled:opacity-60 ${open?.id === l.id ? "bg-primary/10" : ""}`}
                      disabled={l.state === "LOCKED"}
                      aria-current={open?.id === l.id ? "true" : undefined}
                      onClick={() => go(l.id)}
                    >
                      <StateIcon state={l.state} />
                      <span className="grid min-w-0">
                        <span className="min-w-0 break-words text-sm">{l.title}</span>
                        <span className="text-xs text-muted-foreground">{record ? lessonMeta(l) : [lessonMeta(l), l.preview ? "Preview" : null].filter(Boolean).join(" · ")}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </aside>
        <div ref={reader} tabIndex={-1} className={`focus-ring grid min-w-0 gap-3 rounded-xl ${open ? "order-1 lg:order-2" : ""}`}>
          {open ? (
            <>
              <Lesson key={open.id} id={open.id} course={course} />
              {!phone && nextAfter && <Button variant="outline" className="min-h-[44px] justify-self-end" onClick={() => go(nextAfter.id)}>Next lesson</Button>}
            </>
          ) : (
            <div className={`${HR_CARD_CLASS} content-start`}>
              {course.summary ? <PlainText text={course.summary} /> : <p className="text-sm text-muted-foreground">No description.</p>}
              {!record && lessons.every((l) => l.state === "LOCKED") && <p className="text-sm text-muted-foreground">Start the course to open its lessons.</p>}
              {lessons.length === 0 && <HrEmptyState title="Nothing to open yet" description="HR has not added lessons to this course." />}
            </div>
          )}
        </div>
      </div>
      {phone && (
        <CourseFoot
          start={course.can.start ? { words: startWords, run: start, busy: write.pending } : undefined}
          after={nextAfter ? () => go(nextAfter.id) : undefined}
          offered={offered ? { words: nextWords, run: () => go(offered.id) } : undefined}
        />
      )}
    </>
  );
}
