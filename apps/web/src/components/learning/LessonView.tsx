/** One lesson as somebody reads it: video, document, text, link, quiz or package. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, FileText } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { HrLearningCoursePage, HrLearningLessonPage } from "@timesheet/shared";
import { runInBackground } from "../../lib/run-in-background";
import { fileUrl } from "../../services/api";
import { HR_LEARNING_KEY, HR_MY_LEARNING_KEY, hrLearningApi } from "../../services/hr-learning-api";
import { HrProblem } from "../hiring/HrConflict";
import { Load } from "../joining/joining-ui";
import { useHrWrite } from "../joining/use-hr-write";
import { HR_CARD_CLASS } from "../people/hr-org-ui";
import { Button } from "../ui/button";
import { MediaGallery } from "../rich/MediaGallery";
import { DocumentViewer, linkedDocument, type ViewableDocument } from "../ui/document-viewer";
import { toast } from "../ui/toaster";
import { LessonText } from "./LearnParts";
import { QuizView } from "./QuizView";
import { ScormFrame } from "./ScormFrame";

export function Lesson({ id, course }: Readonly<{ id: string; course: HrLearningCoursePage }>) {
  const qc = useQueryClient();
  const theirs = course.record !== null;
  const q = useQuery({
    queryKey: [...HR_LEARNING_KEY, "lesson", id, theirs ? "mine" : "preview"],
    queryFn: async () => {
      if (!theirs) return hrLearningApi.previewLesson(id);
      const page = await hrLearningApi.openLesson(id);
      // The list beside it shows "In progress" from now on.
      runInBackground(qc.invalidateQueries({ queryKey: [...HR_LEARNING_KEY, "page", course.id] }));
      return page;
    },
    retry: false,
    // A new answer brings a new address for the file, which would start a video again: only on purpose.
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false
  });
  return <Load q={q} fallback="The lesson could not be opened.">{(lesson) => <Body lesson={lesson} course={course} reopen={() => runInBackground(q.refetch())} />}</Load>;
}

function Body({ lesson, course, reopen }: Readonly<{ lesson: HrLearningLessonPage; course: HrLearningCoursePage; reopen: () => void }>) {
  const qc = useQueryClient();
  const write = useHrWrite<HrLearningCoursePage>("Could not mark it as done. Try again.");
  const pageKey = [...HR_LEARNING_KEY, "page", course.id];
  const heading = useRef<HTMLHeadingElement>(null);
  const reload = () => {
    runInBackground(qc.invalidateQueries({ queryKey: pageKey }));
    runInBackground(qc.invalidateQueries({ queryKey: HR_MY_LEARNING_KEY }));
  };
  const theirs = course.record !== null;
  const running = theirs && course.record!.completedOn === null;
  // The course page is the newer of the two.
  const state = course.sections.flatMap((s) => s.lessons).find((l) => l.id === lesson.id)?.state ?? lesson.state;
  const byHand = running && state !== "DONE" && lesson.kind !== "QUIZ" && lesson.kind !== "SCORM";
  const done = () =>
    write.run(() => hrLearningApi.finishLesson(lesson.id), (next) => {
      qc.setQueryData(pageKey, next);
      runInBackground(qc.invalidateQueries({ queryKey: HR_MY_LEARNING_KEY }));
      // The button that was pressed is gone.
      heading.current?.focus({ preventScroll: true });
      toast.success(next.record?.completedOn ? "You have finished the course." : "Done.");
    });
  return (
    <article aria-label={lesson.title} className={`${HR_CARD_CLASS} content-start`}>
      <h2 ref={heading} tabIndex={-1} className="focus-ring break-words rounded text-lg font-semibold">{lesson.title}</h2>
      {!theirs && <p className="text-sm text-muted-foreground">A preview from the catalogue. Nothing is recorded.</p>}
      {theirs && !running && <p className="text-sm text-muted-foreground">You have finished this course. You are looking at it again; nothing is recorded.</p>}
      <MediaGallery media={lesson.media} />
      {lesson.kind === "TEXT" && lesson.body && <LessonText body={lesson.body} rich={{ people: lesson.people, tagHref: (tag) => `/app/learning?tab=catalogue&tag=${encodeURIComponent(tag)}` }} />}
      {lesson.kind === "VIDEO" && lesson.file && <VideoPlayer lessonId={lesson.id} src={fileUrl(lesson.file.url)!} title={lesson.title} start={lesson.positionSeconds} record={running} reopen={reopen} />}
      {lesson.kind === "DOCUMENT" && lesson.file && <DocumentLesson file={lesson.file} />}
      {lesson.kind === "LINK" && lesson.link && (
        <a href={lesson.link} target="_blank" rel="noopener noreferrer" className="focus-ring inline-flex min-h-[44px] min-w-0 items-center gap-1.5 justify-self-start rounded text-sm font-medium text-primary hover:underline">
          <span className="min-w-0 break-all">{lesson.link}</span>
          <ExternalLink className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="sr-only">(opens in a new tab)</span>
        </a>
      )}
      {lesson.kind === "QUIZ" && lesson.quiz && <QuizView lessonId={lesson.id} quiz={lesson.quiz} running={running} onChanged={() => { reopen(); reload(); }} />}
      {lesson.kind === "SCORM" && (theirs ? <ScormFrame title={lesson.title} launch={() => hrLearningApi.launch(lesson.id)} onDone={reload} readOnly={!running} /> : <p className="text-sm text-muted-foreground">Start the course to open this package.</p>)}
      <HrProblem text={write.problem} onReload={reload} />
      {byHand && <Button className="min-h-[44px] justify-self-start" disabled={write.pending} onClick={done}>Mark as done</Button>}
      {running && state === "DONE" && <p className="text-sm font-medium text-success-ink">Done.</p>}
    </article>
  );
}

/** How often the place in a video is stored while it plays. */
const EVERY_MS = 15_000;
function VideoPlayer({ lessonId, src, title, start, record, reopen }: Readonly<{ lessonId: string; src: string; title: string; start: number; record: boolean; reopen: () => void }>) {
  const video = useRef<HTMLVideoElement>(null);
  const sent = useRef(start);
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    const el = video.current;
    if (!el || !record) return;
    const save = () => {
      const seconds = Math.floor(el.currentTime);
      if (seconds === sent.current) return;
      sent.current = seconds;
      // The next save sends a newer place, so a lost one is not worth a message.
      runInBackground(hrLearningApi.savePosition(lessonId, seconds));
    };
    const timer = setInterval(() => !el.paused && save(), EVERY_MS);
    const hidden = () => document.visibilityState === "hidden" && save();
    el.addEventListener("pause", save);
    document.addEventListener("visibilitychange", hidden);
    return () => {
      clearInterval(timer);
      el.removeEventListener("pause", save);
      document.removeEventListener("visibilitychange", hidden);
      save();
    };
  }, [lessonId, record]);
  // Where they were, unless that is the very end.
  const resume = (el: HTMLVideoElement) => {
    if (start > 0 && start < el.duration - 2) el.currentTime = start;
    setBroken(false);
  };
  return (
    <div className="grid min-w-0 gap-2">
      {/* biome-ignore lint: HR uploads have no captions; the lesson text can carry what is said. */}
      <video
        ref={video}
        className="aspect-video w-full min-w-0 rounded-lg bg-black"
        controls
        playsInline
        preload="metadata"
        src={src}
        aria-label={title}
        onLoadedMetadata={(e) => resume(e.currentTarget)}
        onError={() => setBroken(true)}
      />
      {broken && (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 px-3 py-2">
          <p role="alert" className="min-w-0 text-sm text-destructive">The video stopped. Its address may have ended, or the connection was lost.</p>
          <Button variant="outline" className="min-h-[44px]" onClick={reopen}>Open the lesson again</Button>
        </div>
      )}
    </div>
  );
}

function DocumentLesson({ file }: Readonly<{ file: NonNullable<HrLearningLessonPage["file"]> }>) {
  const [viewing, setViewing] = useState<ViewableDocument | null>(null);
  return (
    <>
      <Button variant="outline" className="h-auto min-h-[44px] max-w-full justify-self-start whitespace-normal break-all text-left" onClick={() => setViewing(linkedDocument(file.name, fileUrl(file.url)!))}>
        <FileText className="mr-1.5 h-4 w-4 shrink-0" aria-hidden="true" />{`Open ${file.name}`}
      </Button>
      <DocumentViewer document={viewing} onClose={() => setViewing(null)} />
    </>
  );
}
