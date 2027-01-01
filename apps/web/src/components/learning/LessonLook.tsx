/** HR looks at a lesson as it is stored. Nothing is recorded as learning, and what a package reports is dropped. */
import { useQuery } from "@tanstack/react-query";
import type { HrLearningLessonEdit, HrLearningLessonPage } from "@timesheet/shared";
import { fileUrl } from "../../services/api";
import { HR_LEARNING_KEY, hrLearningApi } from "../../services/hr-learning-api";
import { Load } from "../joining/joining-ui";
import { HrSheet } from "../people/ui";
import { Button } from "../ui/button";
import { DocumentViewer, linkedDocument, type ViewableDocument } from "../ui/document-viewer";
import { useState } from "react";
import { MediaGallery } from "../rich/MediaGallery";
import { LessonText } from "./LearnParts";
import { ScormFrame } from "./ScormFrame";

export function LessonLook({ lesson, onClose }: Readonly<{ lesson: HrLearningLessonEdit; onClose: () => void }>) {
  const q = useQuery({ queryKey: [...HR_LEARNING_KEY, "look", lesson.id], queryFn: () => hrLearningApi.lookAtLesson(lesson.id), retry: false, gcTime: 0, staleTime: Infinity, refetchOnWindowFocus: false, refetchOnReconnect: false });
  return (
    <HrSheet open onOpenChange={(o) => !o && onClose()} title={lesson.title} description="As it is stored now." className="sm:w-[min(48rem,100vw)]">
      <Load q={q} fallback="The lesson could not be opened.">{(page) => <Body page={page} />}</Load>
    </HrSheet>
  );
}

function Body({ page }: Readonly<{ page: HrLearningLessonPage }>) {
  const [viewing, setViewing] = useState<ViewableDocument | null>(null);
  const file = page.file;
  return (
    <div className="grid min-w-0 gap-3">
      <MediaGallery media={page.media} />
      {page.kind === "TEXT" && page.body && <LessonText body={page.body} rich={{ people: page.people }} />}
      {page.kind === "LINK" && page.link && <a href={page.link} target="_blank" rel="noopener noreferrer" className="focus-ring min-h-[44px] break-all rounded text-sm font-medium text-primary underline">{page.link}</a>}
      {page.kind === "VIDEO" && file && <video className="aspect-video w-full rounded-lg bg-black" controls playsInline preload="metadata" src={fileUrl(file.url)} aria-label={page.title} />}
      {page.kind === "DOCUMENT" && file && <Button variant="outline" className="h-auto min-h-[44px] justify-self-start whitespace-normal break-all text-left" onClick={() => setViewing(linkedDocument(file.name, fileUrl(file.url)!))}>{`Open ${file.name}`}</Button>}
      {page.kind === "QUIZ" && page.quiz && <p className="text-sm">{`A quiz with ${page.quiz.questions} questions per attempt, ${page.quiz.passPercent}% to pass. Its questions are in the question bank.`}</p>}
      {page.kind === "SCORM" && <ScormFrame title={page.title} launch={() => hrLearningApi.launchForHr(page.id)} readOnly />}
      <DocumentViewer document={viewing} onClose={() => setViewing(null)} />
    </div>
  );
}
