/** AI drafts from a document. Nothing of one is part of a course until a person has read it, changed it and taken it over. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Sparkles, X } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import { HR_LEARNING_DRAFT_NOTE, hrLearningDraftFormSchema, hrLearningDraftQuestionsSchema, hrLearningOutlineSchema, type HrLearningCourseList, type HrLearningDraftKind, type HrLearningDraftView, type HrLearningOutline, type HrLearningQuestionInput } from "@timesheet/shared";
import { fieldErrors } from "../../lib/hr-organisation";
import { longDay } from "../../lib/hr-requisitions";
import { runInBackground } from "../../lib/run-in-background";
import { HR_LEARNING_KEY, hrLearningApi } from "../../services/hr-learning-api";
import { HrProblem } from "../hiring/HrConflict";
import { Load } from "../joining/joining-ui";
import { useHrWrite } from "../joining/use-hr-write";
import { HrConfirmDialog, HrField, HrSheetForm, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { HrEmptyState } from "../people/ui";
import { SupportAiCard } from "../support/support-ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { FileDropzone } from "../ui/file-dropzone";
import { Input } from "../ui/input";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { QuestionFields } from "./QuestionFields";

const KEY = [...HR_LEARNING_KEY, "drafts"] as const;
const KINDS: Record<HrLearningDraftKind, string> = { OUTLINE: "Course outline", QUESTIONS: "Quiz questions" };
type Courses = HrLearningCourseList["items"];

export function DraftsTab({ courses }: Readonly<{ courses: Courses }>) {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: KEY, queryFn: hrLearningApi.drafts, retry: false });
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="grid min-w-0 gap-3">
      <Load q={q} fallback="The drafts could not be loaded.">
        {({ items, aiHelp }) => (
          <>
            {aiHelp ? (
              <Button className="min-h-[44px] justify-self-start" onClick={() => setAdding(true)}><Sparkles className="mr-1.5 h-4 w-4" aria-hidden="true" />New draft</Button>
            ) : (
              <p className="rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm">AI drafts are switched off, or no AI is set up for this workspace. A super admin can change both in the AI settings.</p>
            )}
            {items.length === 0 ? (
              <HrEmptyState title="No drafts" description="AI can write a first outline or first questions from a company document. You read and change it before anything is used." />
            ) : (
              <ul className="grid min-w-0 grid-cols-1 divide-y divide-border rounded-xl border border-border bg-card shadow-xs">
                {items.map((d) => (
                  <li key={d.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2 p-3">
                    <div className="min-w-0 flex-1 basis-60">
                      <p className="break-words text-sm font-medium">{d.title}</p>
                      <p className="text-xs text-muted-foreground">{`${KINDS[d.kind]} · ${longDay(d.createdAt)}`}</p>
                    </div>
                    <Badge variant="outline">AI draft</Badge>
                    <Button variant="outline" className="min-h-[44px]" aria-label={`Read ${d.title}`} onClick={() => setOpen(d.id)}>Read</Button>
                  </li>
                ))}
              </ul>
            )}
            {items.length > 0 && <p className="text-xs text-muted-foreground">A draft that is not taken over is removed after 30 days.</p>}
          </>
        )}
      </Load>
      {open !== null && <Draft key={open} id={open} courses={courses} onClose={() => setOpen(null)} />}
      {adding && <NewDraft onClose={() => setAdding(false)} onMade={(d) => { setAdding(false); qc.setQueryData([...KEY, d.id], d); runInBackground(qc.invalidateQueries({ queryKey: KEY, exact: true })); setOpen(d.id); }} />}
    </div>
  );
}

function NewDraft({ onClose, onMade }: Readonly<{ onClose: () => void; onMade: (d: HrLearningDraftView) => void }>) {
  const [kind, setKind] = useState<HrLearningDraftKind>("OUTLINE");
  const [title, setTitle] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const write = useHrWrite<HrLearningDraftView>("No draft could be written. Try again.");
  const submit = () => {
    const parsed = hrLearningDraftFormSchema.safeParse({ kind, title });
    const found = parsed.success ? {} : fieldErrors(parsed.error.issues);
    if (!files[0]) found.file = "Choose a document first.";
    setErrors(found);
    if (!parsed.success || !files[0]) return write.setProblem("Check the marked fields.");
    write.run(() => hrLearningApi.createDraft(parsed.data, files[0]!), onMade);
  };
  return (
    <HrSheetForm title="New AI draft" description="The document is scanned, read once and not kept." onClose={onClose} onSubmit={submit} saving={write.pending} problem={write.problem} action="Write the draft">
      <HrField label="What to draft" required>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={kind} onChange={(e) => setKind(e.target.value as HrLearningDraftKind)}>
            {(Object.keys(KINDS) as HrLearningDraftKind[]).map((k) => <option key={k} value={k}>{KINDS[k]}</option>)}
          </select>
        )}
      </HrField>
      <HrField label="Name of the draft" required error={errors.title}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={80} value={title} onChange={(e) => setTitle(e.target.value)} />}</HrField>
      <HrField label="Document" required error={errors.file}>
        {(p) => <FileDropzone {...p} files={files} onChange={setFiles} maxFiles={1} maxSizeMb={10} accept={{ "application/pdf": [".pdf"], "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"], "text/plain": [".txt", ".md"] }} hint="PDF, Word or text, 10 MB at most. Pick one chapter of a long document." />}
      </HrField>
      {write.pending && <p role="status" className="text-sm text-muted-foreground">Writing the draft. This can take a minute.</p>}
    </HrSheetForm>
  );
}

function Draft({ id, courses, onClose }: Readonly<{ id: string; courses: Courses; onClose: () => void }>) {
  // Changes live on this screen until they are taken over: nothing may replace them by refetching.
  const q = useQuery({ queryKey: [...KEY, id], queryFn: () => hrLearningApi.draft(id), retry: false, staleTime: Infinity, refetchOnWindowFocus: false, refetchOnReconnect: false });
  if (q.data) return <Editor draft={q.data} courses={courses} onClose={onClose} />;
  return <Load q={q} fallback="The draft could not be loaded.">{() => null}</Load>;
}

type Section = HrLearningOutline["sections"][number];
/** The list with one entry changed; null leaves it out. */
const replaced = <T,>(all: readonly T[], at: number, next: T | null): T[] => [...all.slice(0, at), ...(next === null ? [] : [next]), ...all.slice(at + 1)];

function OutlineSection({ section, at, errors, onChange }: Readonly<{ section: Section; at: number; errors: Record<string, string>; onChange: (next: Section | null) => void }>) {
  const lesson = (i: number, next: Section["lessons"][number] | null) => {
    const lessons = replaced(section.lessons, i, next);
    // A section with no lesson left goes too.
    onChange(lessons.length ? { ...section, lessons } : null);
  };
  return (
    <fieldset className="grid min-w-0 gap-3 rounded-lg border border-border p-3">
      <legend className="px-1 text-sm font-semibold">{`Section ${at + 1}`}</legend>
      <HrField label="Section name" required error={errors[`sections.${at}.title`]}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={150} value={section.title} onChange={(e) => onChange({ ...section, title: e.target.value })} />}</HrField>
      {section.lessons.map((l, i) => (
        <div key={i} className="grid min-w-0 gap-2 border-t border-border pt-2">
          <HrField label={`Lesson ${i + 1} name`} required error={errors[`sections.${at}.lessons.${i}.title`]}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={150} value={l.title} onChange={(e) => lesson(i, { ...l, title: e.target.value })} />}</HrField>
          <HrField label={`Lesson ${i + 1} text`} required error={errors[`sections.${at}.lessons.${i}.body`]}>{(p) => <Textarea {...p} rows={6} value={l.body} onChange={(e) => lesson(i, { ...l, body: e.target.value })} />}</HrField>
          <Button type="button" variant="ghost" className="min-h-[44px] justify-self-start" onClick={() => lesson(i, null)}>
            <X className="mr-1.5 h-4 w-4" aria-hidden="true" />{`Leave out lesson ${i + 1}`}
          </Button>
        </div>
      ))}
    </fieldset>
  );
}

function Editor({ draft, courses, onClose }: Readonly<{ draft: HrLearningDraftView; courses: Courses; onClose: () => void }>) {
  const qc = useQueryClient();
  const [outline, setOutline] = useState<HrLearningOutline>(draft.outline ?? { sections: [] });
  const [questions, setQuestions] = useState<HrLearningQuestionInput[]>(draft.questions ?? []);
  const [courseId, setCourse] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [asked, setAsked] = useState<"discard" | "close" | null>(null);
  const write = useHrWrite<unknown>("It could not be taken over. Try again.");
  const isOutline = draft.kind === "OUTLINE";
  const changed = JSON.stringify(isOutline ? outline : questions) !== JSON.stringify(isOutline ? draft.outline : draft.questions);
  const targets = courses.filter((c) => !c.archived && c.status !== "PUBLISHED");
  const finish = (said: string) => () => {
    toast.success(said);
    runInBackground(qc.invalidateQueries({ queryKey: HR_LEARNING_KEY }));
    onClose();
  };
  const submit = () => {
    const parsed = isOutline ? hrLearningOutlineSchema.safeParse(outline) : hrLearningDraftQuestionsSchema.safeParse({ questions });
    const found = parsed.success ? {} : fieldErrors(parsed.error.issues);
    if (isOutline && !courseId) found.courseId = "Choose a course.";
    setErrors(found);
    if (!parsed.success || found.courseId) return write.setProblem(found.sections ?? found.questions ?? "Check the marked fields.");
    write.run(
      async () => {
        if (!isOutline) return hrLearningApi.applyDraft(draft.id, { kind: "QUESTIONS", version: draft.version, questions });
        const { version } = await hrLearningApi.course(courseId);
        return hrLearningApi.applyDraft(draft.id, { kind: "OUTLINE", version: draft.version, courseId, courseVersion: version, outline });
      },
      finish(isOutline ? "Added to the course as a draft." : "Added to the question bank.")
    );
  };
  return (
    <HrSheetForm title={draft.title} description={KINDS[draft.kind]} onClose={() => (changed ? setAsked("close") : onClose())} onSubmit={submit} saving={write.pending} problem={write.problem} action="Take over">
      <SupportAiCard title="Read it all before you take it over">
        <p className="text-sm">{HR_LEARNING_DRAFT_NOTE}</p>
      </SupportAiCard>
      {isOutline ? (
        <>
          {outline.sections.map((s, at) => (
            <OutlineSection key={at} section={s} at={at} errors={errors} onChange={(next) => setOutline({ sections: replaced(outline.sections, at, next) })} />
          ))}
          <HrField label="Add it to the course" required error={errors.courseId} help="Only a course that is not published.">
            {(p) => (
              <select {...p} className={HR_SELECT_CLASS} value={courseId} onChange={(e) => setCourse(e.target.value)}>
                <option value="">Choose a course</option>
                {targets.map((c) => <option key={c.id} value={c.id}>{c.title}</option>)}
              </select>
            )}
          </HrField>
          {targets.length === 0 && <p className="text-sm text-muted-foreground">Every course is published. Add one in the <Link to="/app/people/training" className="text-primary underline">training register</Link>.</p>}
        </>
      ) : (
        questions.map((x, at) => (
          <fieldset key={at} className="grid min-w-0 gap-3 rounded-lg border border-border p-3">
            <legend className="px-1 text-sm font-semibold">{`Question ${at + 1}`}</legend>
            <QuestionFields value={x} errors={errors} prefix={`questions.${at}.`} onChange={(next) => setQuestions(questions.map((y, i) => (i === at ? next : y)))} />
            <Button type="button" variant="ghost" className="min-h-[44px] justify-self-start" onClick={() => setQuestions(questions.filter((_, i) => i !== at))}><X className="mr-1.5 h-4 w-4" aria-hidden="true" />{`Leave out question ${at + 1}`}</Button>
          </fieldset>
        ))
      )}
      {write.conflict && <HrProblem text="Somebody else changed it." onReload={() => { runInBackground(qc.invalidateQueries({ queryKey: KEY })); onClose(); }} />}
      <Button type="button" variant="ghost" className="min-h-[44px] justify-self-start text-destructive" onClick={() => setAsked("discard")}>Discard the draft</Button>
      <HrConfirmDialog
        open={asked !== null}
        title={asked === "discard" ? "Discard this draft?" : "Close without taking it over?"}
        body={asked === "discard" ? "It is removed for good." : "The draft stays, but what you changed here is lost."}
        action={asked === "discard" ? "Discard" : "Close"}
        onClose={() => setAsked(null)}
        onConfirm={() => {
          const what = asked;
          setAsked(null);
          if (what === "close") return onClose();
          write.run(() => hrLearningApi.discardDraft(draft.id), finish("Discarded."));
        }}
      />
    </HrSheetForm>
  );
}
