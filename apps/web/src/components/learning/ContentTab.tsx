/** The sections and lessons of a course: add, rename, move, remove, look at. Every change carries the version that is shown. */
import { ArrowDown, ArrowUp, Eye, Pencil, Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import type { HrLearningCourseEdit, HrLearningLessonEdit } from "@timesheet/shared";
import { lessonMeta, LESSON_ICONS } from "./LearnParts";
import { moveLesson, moveSection, orderOf, type Order } from "../../lib/hr-learning";
import { useCourseWrite } from "../../pages/PeopleLearningCourse";
import { hrLearningApi } from "../../services/hr-learning-api";
import { HrProblem } from "../hiring/HrConflict";
import { HrConfirmDialog, HrField, HrSheetForm, HR_CARD_CLASS } from "../people/hr-org-ui";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { LessonLook } from "./LessonLook";
import { LessonSheet } from "./LessonSheet";

type Section = HrLearningCourseEdit["sections"][number];
type Open =
  | { what: "section"; section: Section | null }
  | { what: "lesson"; sectionId: string; lesson: HrLearningLessonEdit | null }
  | { what: "look"; lesson: HrLearningLessonEdit }
  | { what: "removeSection"; section: Section }
  | { what: "removeLesson"; lesson: HrLearningLessonEdit };

const ICON = "h-[44px] w-[44px] shrink-0 p-0";

export function ContentTab({ course }: Readonly<{ course: HrLearningCourseEdit }>) {
  const write = useCourseWrite(course);
  const [open, setOpen] = useState<Open | null>(null);
  const order = orderOf(course.sections);
  const move = (next: Order | null) => next && write.save(() => hrLearningApi.order(course.id, course.version, next));
  const close = () => setOpen(null);
  const arrows = (name: string, up: Order | null, down: Order | null) => (
    <>
      <Button variant="ghost" className={ICON} aria-label={`Move ${name} up`} disabled={!up || write.pending} onClick={() => move(up)}><ArrowUp className="h-4 w-4" aria-hidden="true" /></Button>
      <Button variant="ghost" className={ICON} aria-label={`Move ${name} down`} disabled={!down || write.pending} onClick={() => move(down)}><ArrowDown className="h-4 w-4" aria-hidden="true" /></Button>
    </>
  );
  return (
    <div className="grid min-w-0 gap-4">
      {course.status === "PUBLISHED" && <p className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm">People are taking this course. What you save reaches them at once.</p>}
      <HrProblem text={write.problem} onReload={write.conflict ? write.reload : undefined} />
      {course.sections.length === 0 && <p className="text-sm text-muted-foreground">Add a section, then lessons inside it.</p>}
      {course.sections.map((s) => (
        <section key={s.id} aria-label={s.title} className={`${HR_CARD_CLASS} content-start`}>
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            <h2 className="min-w-0 flex-1 break-words text-base font-semibold">{s.title}</h2>
            <div className="flex flex-wrap">
              {arrows(`section ${s.title}`, moveSection(order, s.id, -1), moveSection(order, s.id, 1))}
              <Button variant="ghost" className={ICON} aria-label={`Rename section ${s.title}`} onClick={() => setOpen({ what: "section", section: s })}><Pencil className="h-4 w-4" aria-hidden="true" /></Button>
              <Button variant="ghost" className={ICON} aria-label={`Remove section ${s.title}`} disabled={s.lessons.length > 0} title={s.lessons.length > 0 ? "Move or remove its lessons first" : undefined} onClick={() => setOpen({ what: "removeSection", section: s })}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
            </div>
          </div>
          <ul className="grid min-w-0 divide-y divide-border">
            {s.lessons.map((l) => {
              const Icon = LESSON_ICONS[l.kind];
              return (
                <li key={l.id} className="flex min-w-0 flex-wrap items-center gap-2 py-1.5">
                  <Icon className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <div className="min-w-0 flex-1 basis-40">
                    <p className="break-words text-sm font-medium">{l.title}</p>
                    <p className="text-xs text-muted-foreground">{[lessonMeta(l), l.preview ? "Preview" : null].filter(Boolean).join(" · ")}</p>
                  </div>
                  <div className="ml-auto flex flex-wrap">
                    {arrows(l.title, moveLesson(order, l.id, -1), moveLesson(order, l.id, 1))}
                    <Button variant="ghost" className={ICON} aria-label={`Look at ${l.title}`} onClick={() => setOpen({ what: "look", lesson: l })}><Eye className="h-4 w-4" aria-hidden="true" /></Button>
                    <Button variant="ghost" className={ICON} aria-label={`Edit ${l.title}`} onClick={() => setOpen({ what: "lesson", sectionId: s.id, lesson: l })}><Pencil className="h-4 w-4" aria-hidden="true" /></Button>
                    <Button variant="ghost" className={ICON} aria-label={`Remove ${l.title}`} onClick={() => setOpen({ what: "removeLesson", lesson: l })}><Trash2 className="h-4 w-4" aria-hidden="true" /></Button>
                  </div>
                </li>
              );
            })}
          </ul>
          <Button variant="outline" className="min-h-[44px] justify-self-start" aria-label={`Add a lesson to ${s.title}`} onClick={() => setOpen({ what: "lesson", sectionId: s.id, lesson: null })}><Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />Add a lesson</Button>
        </section>
      ))}
      <Button variant={course.sections.length === 0 ? "default" : "outline"} className="min-h-[44px] justify-self-start" onClick={() => setOpen({ what: "section", section: null })}><Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />Add a section</Button>
      {open?.what === "section" && <SectionForm course={course} section={open.section} onClose={close} />}
      {open?.what === "lesson" && <LessonSheet course={course} sectionId={open.sectionId} lesson={open.lesson} onClose={close} />}
      {open?.what === "look" && <LessonLook lesson={open.lesson} onClose={close} />}
      {open?.what === "removeSection" && <HrConfirmDialog open title="Remove this section?" body={`"${open.section.title}" has no lessons.`} action="Remove" onConfirm={() => { close(); write.save(() => hrLearningApi.removeSection(open.section.id, course.version), "Removed."); }} onClose={close} />}
      {open?.what === "removeLesson" && <HrConfirmDialog open title="Remove this lesson?" body={`"${open.lesson.title}" leaves the course. What people have already done in it is kept.`} action="Remove" onConfirm={() => { close(); write.save(() => hrLearningApi.removeLesson(open.lesson.id, course.version), "Removed."); }} onClose={close} />}
    </div>
  );
}

function SectionForm({ course, section, onClose }: Readonly<{ course: HrLearningCourseEdit; section: Section | null; onClose: () => void }>) {
  const write = useCourseWrite(course);
  const [title, setTitle] = useState(section?.title ?? "");
  const [error, setError] = useState("");
  const submit = () => {
    const value = title.trim();
    setError(value ? "" : "Name the section.");
    if (!value) return;
    write.save(() => (section ? hrLearningApi.saveSection(section.id, course.version, value) : hrLearningApi.addSection(course.id, course.version, value)), "Saved.", onClose);
  };
  return (
    <HrSheetForm title={section ? "Rename the section" : "Add a section"} onClose={onClose} onSubmit={submit} saving={write.pending} problem={write.problem}>
      <HrField label="Name" required error={error || undefined}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={150} value={title} onChange={(e) => setTitle(e.target.value)} />}</HrField>
      {write.conflict && <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" onClick={() => { write.reload(); }}>Load the latest</Button>}
    </HrSheetForm>
  );
}
