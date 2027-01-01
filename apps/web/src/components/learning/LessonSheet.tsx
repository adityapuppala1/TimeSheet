/** Write one lesson: its kind, and what that kind holds. A file is uploaded first, then the lesson is saved with it. */
import { useState } from "react";
import { canConfigureHrms, HR_DEFAULT_LEARNING_SETTINGS, HR_LEARNING_FILE_MAX_BYTES, HR_LEARNING_LESSON_LABELS, HR_LEARNING_TEXT_MAX, hrLearningLessonKinds, hrLearningLessonSchema, type HrLearningCourseEdit, type HrLearningFileKind, type HrLearningFileView, type HrLearningLessonEdit, type HrLearningLessonKind } from "@timesheet/shared";
import { useQuery } from "@tanstack/react-query";
import { fieldErrors } from "../../lib/hr-organisation";
import { serverMessage } from "../../lib/payroll";
import { useCourseWrite } from "../../pages/PeopleLearningCourse";
import { hrLearningApi } from "../../services/hr-learning-api";
import { useAuthStore } from "../../store/auth";
import { HrField, HrSheetForm, HR_SELECT_CLASS } from "../people/hr-org-ui";
import { HrToggleRow } from "../people/HrSupportSettingsShared";
import { Button } from "../ui/button";
import { FileDropzone } from "../ui/file-dropzone";
import { Input } from "../ui/input";
import { RichComposer } from "../rich/RichComposer";
import { useAttachments } from "../rich/use-attachments";
import { LessonText } from "./LearnParts";
import { QuestionPicker } from "./QuestionPicker";

const FILES: Partial<Record<HrLearningLessonKind, { kind: HrLearningFileKind; accept: Record<string, readonly string[]>; hint: string }>> = {
  VIDEO: { kind: "VIDEO", accept: { "video/mp4": [".mp4"], "video/webm": [".webm"] }, hint: "MP4 or WebM, 25 MB at most. For a longer video, use a link lesson." },
  DOCUMENT: { kind: "DOCUMENT", accept: { "application/pdf": [".pdf"], "image/png": [".png"], "image/jpeg": [".jpg", ".jpeg"], "image/webp": [".webp"] }, hint: "PDF, PNG, JPEG or WebP, 10 MB at most." },
  SCORM: { kind: "PACKAGE", accept: { "application/zip": [".zip"] }, hint: "A SCORM 1.2 package as a zip, 25 MB at most." }
};

interface Draft {
  kind: HrLearningLessonKind;
  title: string;
  minutes: string;
  required: boolean;
  preview: boolean;
  body: string;
  link: string;
  passPercent: string;
  attempts: string;
  timeLimitMinutes: string;
  draw: string;
  shuffle: boolean;
  questionIds: string[];
}
const num = (v: string): number | null => (v.trim() === "" ? null : Number(v));
const text = (v: number | null | undefined) => (v === null || v === undefined ? "" : String(v));

/** A new quiz starts with the workspace's defaults, which only somebody who may set them can read. */
function useQuizDefaults(wanted: boolean): { passPercent: number; attempts: number | null } {
  const may = useAuthStore((s) => canConfigureHrms(s.user));
  const q = useQuery({ queryKey: ["hr", "module-settings", "learning"], queryFn: hrLearningApi.settings, enabled: wanted && may, retry: false, refetchOnWindowFocus: false });
  return q.data ?? HR_DEFAULT_LEARNING_SETTINGS;
}

export function LessonSheet({ course, sectionId, lesson, onClose }: Readonly<{ course: HrLearningCourseEdit; sectionId: string; lesson: HrLearningLessonEdit | null; onClose: () => void }>) {
  const write = useCourseWrite(course);
  const media = useAttachments("learning", lesson?.media);
  const defaults = useQuizDefaults(!lesson?.quiz);
  const [d, setD] = useState<Draft>({
    kind: lesson?.kind ?? "TEXT",
    title: lesson?.title ?? "",
    minutes: text(lesson?.minutes),
    required: lesson?.required ?? true,
    preview: lesson?.preview ?? false,
    body: lesson?.body ?? "",
    link: lesson?.link ?? "",
    passPercent: text(lesson?.quiz?.passPercent),
    attempts: lesson?.quiz ? text(lesson.quiz.attempts) : "",
    timeLimitMinutes: text(lesson?.quiz?.timeLimitMinutes),
    draw: text(lesson?.quiz?.draw),
    shuffle: lesson?.quiz?.shuffle ?? true,
    questionIds: lesson?.quiz?.questionIds ?? []
  });
  // Untouched fields of a new quiz follow the defaults, which may arrive after the sheet is open.
  const [touched, setTouched] = useState({ passPercent: Boolean(lesson?.quiz), attempts: Boolean(lesson?.quiz) });
  const passPercent = touched.passPercent ? d.passPercent : String(defaults.passPercent);
  const attempts = touched.attempts ? d.attempts : text(defaults.attempts);
  const [files, setFiles] = useState<File[]>([]);
  const [uploaded, setUploaded] = useState<{ file: File; view: HrLearningFileView } | null>(null);
  const [sending, setSending] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const set = (patch: Partial<Draft>) => setD((now) => ({ ...now, ...patch }));
  const upload = FILES[d.kind];
  const current = lesson?.file && lesson.kind === d.kind ? lesson.file : null;

  const lessonOf = (fileId: string) => {
    const base = { kind: d.kind, title: d.title, minutes: num(d.minutes), required: d.required, media: media.value() };
    const preview = d.preview;
    switch (d.kind) {
      case "VIDEO":
      case "DOCUMENT":
        return { ...base, preview, fileId };
      case "TEXT":
        return { ...base, preview, body: d.body };
      case "LINK":
        return { ...base, preview, link: d.link };
      case "QUIZ":
        return { ...base, quiz: { passPercent: Number(passPercent), attempts: num(attempts), timeLimitMinutes: num(d.timeLimitMinutes), draw: num(d.draw), shuffle: d.shuffle, questionIds: d.questionIds } };
      case "SCORM":
        return { ...base, fileId };
    }
  };
  const submit = async () => {
    setRefused(null);
    const held = media.blocked();
    if (held) return write.setProblem(held);
    const chosen = upload ? files[0] : undefined;
    const known = chosen && uploaded?.file === chosen ? uploaded.view.id : (current?.id ?? "");
    // Checked before 25 MB are sent: a stand-in for the file that is still to come.
    const parsed = hrLearningLessonSchema.safeParse(lessonOf(chosen ? known || "pending" : known));
    const found = parsed.success ? {} : fieldErrors(parsed.error.issues);
    if (upload && !chosen && !known) found.fileId = "Choose a file.";
    setErrors(found);
    if (Object.keys(found).length > 0) return write.setProblem("Check the marked fields.");
    let fileId = known;
    if (chosen && uploaded?.file !== chosen) {
      setSending(true);
      try {
        const view = await hrLearningApi.uploadFile(upload!.kind, chosen);
        setUploaded({ file: chosen, view });
        fileId = view.id;
      } catch (error) {
        setRefused(serverMessage(error, "The file could not be uploaded. Try again."));
        return;
      } finally {
        setSending(false);
      }
    }
    const input = hrLearningLessonSchema.parse(lessonOf(fileId));
    write.save(() => (lesson ? hrLearningApi.saveLesson(lesson.id, course.version, input) : hrLearningApi.addLesson(sectionId, course.version, input)), "Saved.", onClose);
  };

  const whole = (label: string, value: string, key: string, max: number, help: string, onChange: (v: string) => void) => (
    <HrField label={label} help={help} error={errors[key]}>{(p) => <Input {...p} type="number" inputMode="numeric" min={1} max={max} className="min-h-[44px]" value={value} onChange={(e) => onChange(e.target.value)} />}</HrField>
  );
  const packagesOff = d.kind === "SCORM" ? course.packagesOff : null;
  return (
    <HrSheetForm title={lesson ? "Edit the lesson" : "Add a lesson"} onClose={onClose} onSubmit={() => void submit()} saving={write.pending || sending} hold={media.sending ? "Uploading..." : undefined} problem={refused ?? write.problem}>
      {write.conflict && <Button type="button" variant="outline" className="min-h-[44px] justify-self-start" onClick={write.reload}>Load the latest</Button>}
      <HrField label="Kind" required>
        {(p) => (
          <select {...p} className={HR_SELECT_CLASS} value={d.kind} onChange={(e) => { set({ kind: e.target.value as HrLearningLessonKind }); setFiles([]); setErrors({}); }}>
            {hrLearningLessonKinds.map((k) => <option key={k} value={k}>{HR_LEARNING_LESSON_LABELS[k]}</option>)}
          </select>
        )}
      </HrField>
      <HrField label="Name" required error={errors.title}>{(p) => <Input {...p} className="min-h-[44px]" maxLength={150} value={d.title} onChange={(e) => set({ title: e.target.value })} />}</HrField>
      {whole("About how many minutes", d.minutes, "minutes", 600, "Optional.", (minutes) => set({ minutes }))}
      {/* Media stands above whatever the lesson is; only a text lesson has words for mentions and hashtags. */}
      <RichComposer
        area="learning"
        media={media}
        errors={errors}
        textError={errors.body}
        previewTitle={d.title}
        renderText={(body, rich) => <LessonText body={body} rich={rich} />}
        text={d.kind === "TEXT" ? { value: d.body, onChange: (body) => set({ body }), label: "Text", required: true, help: "# heading, - list, 1. numbered list, **bold**. @ names a person, #word is a hashtag. No HTML.", rows: 12, maxLength: HR_LEARNING_TEXT_MAX, saved: lesson?.people, tagChoices: course.sections.flatMap((s) => s.lessons).flatMap((l) => l.tags), mentionNote: "only people who have this course are told." } : undefined}
      />
      {d.kind === "LINK" && <HrField label="Web address" required error={errors.link} help="Starts with https://.">{(p) => <Input {...p} type="url" inputMode="url" className="min-h-[44px]" maxLength={1000} value={d.link} onChange={(e) => set({ link: e.target.value })} />}</HrField>}
      {packagesOff && <p role="alert" className="rounded-lg border border-warning/50 bg-warning/10 p-3 text-sm">{packagesOff}</p>}
      {upload && !packagesOff && (
        <HrField label="File" required={!current} error={errors.fileId} help={current ? `Now: ${current.name}. Choose a file only to replace it.` : undefined}>
          {(p) => <FileDropzone {...p} files={files} onChange={setFiles} maxFiles={1} maxSizeMb={HR_LEARNING_FILE_MAX_BYTES[upload.kind] / (1024 * 1024)} accept={upload.accept} hint={upload.hint} disabled={sending} />}
        </HrField>
      )}
      {d.kind === "SCORM" && <p className="text-sm text-muted-foreground">A person can fake the score a package reports. A course that needs proof should have a quiz as well.</p>}
      {d.kind === "QUIZ" && (
        <>
          <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
            {whole("Percent to pass", passPercent, "quiz.passPercent", 100, "1 to 100.", (v) => { setTouched((t) => ({ ...t, passPercent: true })); set({ passPercent: v }); })}
            {whole("Attempts", attempts, "quiz.attempts", 20, "Empty: as many as they like.", (v) => { setTouched((t) => ({ ...t, attempts: true })); set({ attempts: v }); })}
            {whole("Time limit in minutes", d.timeLimitMinutes, "quiz.timeLimitMinutes", 240, "Empty: no limit.", (timeLimitMinutes) => set({ timeLimitMinutes }))}
            {whole("Questions per attempt", d.draw, "quiz.draw", 100, "Empty: all. Fewer are chosen by chance.", (draw) => set({ draw }))}
          </div>
          <HrToggleRow id="learning-shuffle" label="Mix questions and answers" hint="A new order for every attempt." checked={d.shuffle} onChange={(shuffle) => set({ shuffle })} />
          <QuestionPicker chosen={d.questionIds} onChange={(questionIds) => set({ questionIds })} error={errors["quiz.questionIds"]} />
        </>
      )}
      <HrToggleRow id="learning-required" label="Required" hint="The course is done when every required lesson is done." checked={d.required} onChange={(required) => set({ required })} />
      {d.kind !== "QUIZ" && d.kind !== "SCORM" && <HrToggleRow id="learning-preview" label="Preview" hint="Can be opened from the catalogue without the course." checked={d.preview} onChange={(preview) => set({ preview })} />}
    </HrSheetForm>
  );
}
