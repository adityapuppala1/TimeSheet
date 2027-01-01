/**
 * Client for /hr/learning/*. Contract: packages/shared/src/hrms-learning.ts. EVERY learning call of the web app is here.
 * Answers of a quiz travel in request and answer bodies only; an address carries ids of courses and lessons, never of a person.
 * Answers that open somebody's results are on record at the server, so the screens do not keep or refetch them on their own.
 */
import type {
  HrLearningAnswers,
  HrLearningAttemptResult,
  HrLearningCatalogue,
  HrLearningCourseEdit,
  HrLearningCourseList,
  HrLearningCoursePage,
  HrLearningCourseResults,
  HrLearningDraftKind,
  HrLearningDraftQuestions,
  HrLearningDraftView,
  HrLearningFileKind,
  HrLearningFileView,
  HrLearningLaunch,
  HrLearningLessonInput,
  HrLearningLessonPage,
  HrLearningOpenAttempt,
  HrLearningOutline,
  HrLearningPathInput,
  HrLearningPathRow,
  HrLearningPathView,
  HrLearningQuestionInput,
  HrLearningQuestions,
  HrLearningQuestionView,
  HrLearningReport,
  HrLearningSettings,
  HrMyLearning,
  HrTeamLearning
} from "@timesheet/shared";
import { api } from "./api";
import { saveFile } from "./hr-api";

export const HR_LEARNING_KEY = ["hr", "learning"] as const;
export const HR_MY_LEARNING_KEY = ["hr", "learning", "mine"] as const;
const root = "/hr/learning";
const at = (...parts: string[]) => `${root}/${parts.map(encodeURIComponent).join("/")}`;
/** 25 MB over a slow line, and then the virus scanner: longer than an ordinary request may take. */
const upload = { headers: { "Content-Type": "multipart/form-data" }, timeout: 5 * 60_000 };
/** `data` first, then `file`. */
function form(data: unknown, file: File): FormData {
  const body = new FormData();
  body.append("data", JSON.stringify(data));
  body.append("file", file);
  return body;
}

/** One of the two is null. */
export type HrLearningAttemptAnswer = { open: HrLearningOpenAttempt; result: null } | { open: null; result: HrLearningAttemptResult };
export interface HrLearningDrafts {
  items: { id: string; kind: HrLearningDraftKind; title: string; createdAt: string }[];
  aiHelp: boolean;
}
export type HrLearningDraftApply =
  | { kind: "OUTLINE"; version: number; courseId: string; courseVersion: number; outline: HrLearningOutline }
  | { kind: "QUESTIONS"; version: number; questions: HrLearningDraftQuestions["questions"] };
type Course = Promise<HrLearningCourseEdit>;
type Path = Promise<HrLearningPathView>;

export const hrLearningApi = {
  mine: async () => (await api.get<HrMyLearning>(at("mine"))).data,
  catalogue: async (query: { q?: string; category?: string; tag?: string; page?: string }) => (await api.get<HrLearningCatalogue>(at("mine", "catalogue"), { params: query })).data,
  coursePage: async (id: string) => (await api.get<HrLearningCoursePage>(at("mine", "courses", id))).data,
  start: async (id: string) => (await api.post<HrLearningCoursePage>(at("mine", "courses", id, "start"), {})).data,
  check: async (id: string) => (await api.post<HrLearningCoursePage>(at("mine", "courses", id, "check"), {})).data,
  /** Opening is remembered: a lesson can only be marked done after it. */
  openLesson: async (id: string) => (await api.post<HrLearningLessonPage>(at("mine", "lessons", id, "open"), {})).data,
  previewLesson: async (id: string) => (await api.get<HrLearningLessonPage>(at("mine", "lessons", id, "preview"))).data,
  finishLesson: async (id: string) => (await api.post<HrLearningCoursePage>(at("mine", "lessons", id, "done"), {})).data,
  savePosition: async (id: string, seconds: number) => {
    await api.post(at("mine", "lessons", id, "position"), { seconds });
  },
  launch: async (id: string) => (await api.post<HrLearningLaunch>(at("mine", "lessons", id, "launch"), {})).data,
  startQuiz: async (lessonId: string) => (await api.post<HrLearningOpenAttempt>(at("mine", "lessons", lessonId, "quiz"), {})).data,
  attempt: async (id: string) => (await api.get<HrLearningAttemptAnswer>(at("mine", "attempts", id))).data,
  saveAnswers: async (id: string, answers: HrLearningAnswers) => (await api.put<HrLearningAttemptAnswer>(at("mine", "attempts", id, "answers"), { answers })).data,
  finishAttempt: async (id: string, answers: HrLearningAnswers) => (await api.post<HrLearningAttemptAnswer>(at("mine", "attempts", id, "finish"), { answers })).data,
  answerSuggestion: async (id: string, accept: boolean) => (await api.post<HrMyLearning>(at("mine", "suggestions", id), { accept })).data,
  myCertificate: async (id: string, number: string) => saveFile(at("mine", "certificates", id), undefined, `certificate-${number}.pdf`),

  team: async () => (await api.get<HrTeamLearning>(at("team"))).data,
  suggest: async (input: { courseId: string; userId: string; note: string }) => (await api.post<HrTeamLearning>(at("team", "suggestions"), input)).data,

  settings: async () => (await api.get<HrLearningSettings>(at("settings"))).data,
  saveSettings: async (input: HrLearningSettings) => (await api.put<HrLearningSettings>(at("settings"), input)).data,

  courses: async () => (await api.get<HrLearningCourseList>(at("courses"))).data,
  course: async (id: string): Course => (await api.get<HrLearningCourseEdit>(at("courses", id))).data,
  saveCourse: async (id: string, input: { version: number; category: string; catalogue: boolean; ordered: boolean; certificate: boolean }): Course => (await api.put<HrLearningCourseEdit>(at("courses", id), input)).data,
  publish: async (id: string, version: number, published: boolean): Course => (await api.post<HrLearningCourseEdit>(at("courses", id, "publish"), { version, published })).data,
  order: async (id: string, version: number, sections: { id: string; lessons: string[] }[]): Course => (await api.put<HrLearningCourseEdit>(at("courses", id, "order"), { version, sections })).data,
  addSection: async (courseId: string, version: number, title: string): Course => (await api.post<HrLearningCourseEdit>(at("courses", courseId, "sections"), { version, title })).data,
  saveSection: async (id: string, version: number, title: string): Course => (await api.put<HrLearningCourseEdit>(at("sections", id), { version, title })).data,
  removeSection: async (id: string, version: number): Course => (await api.post<HrLearningCourseEdit>(at("sections", id, "remove"), { version })).data,
  addLesson: async (sectionId: string, version: number, lesson: HrLearningLessonInput): Course => (await api.post<HrLearningCourseEdit>(at("sections", sectionId, "lessons"), { version, lesson })).data,
  saveLesson: async (id: string, version: number, lesson: HrLearningLessonInput): Course => (await api.put<HrLearningCourseEdit>(at("lessons", id), { version, lesson })).data,
  removeLesson: async (id: string, version: number): Course => (await api.post<HrLearningCourseEdit>(at("lessons", id, "remove"), { version })).data,
  lookAtLesson: async (id: string) => (await api.get<HrLearningLessonPage>(at("lessons", id, "preview"))).data,
  launchForHr: async (id: string) => (await api.post<HrLearningLaunch>(at("lessons", id, "launch"), {})).data,
  uploadFile: async (kind: HrLearningFileKind, file: File) => (await api.post<HrLearningFileView>(at("files"), form({ kind }, file), upload)).data,

  questions: async (query: { topic?: string; q?: string; archived?: "true"; page?: string }) => (await api.get<HrLearningQuestions>(at("questions"), { params: query })).data,
  createQuestion: async (input: HrLearningQuestionInput) => (await api.post<HrLearningQuestionView>(at("questions"), input)).data,
  saveQuestion: async (id: string, version: number, question: HrLearningQuestionInput) => (await api.put<HrLearningQuestionView>(at("questions", id), { version, question })).data,
  archiveQuestion: async (id: string, version: number, archived: boolean) => (await api.post<HrLearningQuestionView>(at("questions", id, "archive"), { version, archived })).data,

  paths: async () => (await api.get<{ items: HrLearningPathRow[] }>(at("paths"))).data,
  path: async (id: string): Path => (await api.get<HrLearningPathView>(at("paths", id))).data,
  createPath: async (input: HrLearningPathInput): Path => (await api.post<HrLearningPathView>(at("paths"), input)).data,
  savePath: async (id: string, version: number, path: HrLearningPathInput): Path => (await api.put<HrLearningPathView>(at("paths", id), { version, path })).data,
  archivePath: async (id: string, version: number, archived: boolean): Path => (await api.post<HrLearningPathView>(at("paths", id, "archive"), { version, archived })).data,
  assignPath: async (id: string, input: { kind: "PERSON"; ids: string[] } | { kind: "DEPARTMENT" | "DESIGNATION"; targetId: string } | { kind: "NEW_JOINER" }): Path => (await api.post<HrLearningPathView>(at("paths", id, "assign"), input)).data,
  endRule: async (id: string): Path => (await api.post<HrLearningPathView>(at("path-rules", id, "end"), {})).data,
  takeBack: async (enrolmentId: string): Path => (await api.post<HrLearningPathView>(at("enrolments", enrolmentId, "take-back"), {})).data,

  report: async (departmentId: string) => (await api.get<HrLearningReport>(at("report"), { params: departmentId ? { departmentId } : {} })).data,
  exportReport: async (departmentId: string) => saveFile(at("report", "export"), departmentId ? { departmentId } : undefined, "learning-courses.csv"),
  results: async (courseId: string) => (await api.get<HrLearningCourseResults>(at("courses", courseId, "results"))).data,
  /** Opening is on record. */
  openAttempt: async (id: string) => (await api.get<HrLearningAttemptResult>(at("attempts", id))).data,
  moreAttempt: async (input: { recordId: string; lessonId: string; reason: string }) => (await api.post<HrLearningCourseResults>(at("attempts", "more"), input)).data,
  /** Opening is on record. */
  certificate: async (id: string) => saveFile(at("certificates", id), undefined, "certificate.pdf"),

  drafts: async () => (await api.get<HrLearningDrafts>(at("drafts"))).data,
  draft: async (id: string) => (await api.get<HrLearningDraftView>(at("drafts", id))).data,
  createDraft: async (input: { kind: HrLearningDraftKind; title: string }, file: File) => (await api.post<HrLearningDraftView>(at("drafts"), form(input, file), upload)).data,
  applyDraft: async (id: string, input: HrLearningDraftApply) => (await api.post<{ courseId: string | null; questionIds: string[] }>(at("drafts", id, "apply"), input)).data,
  discardDraft: async (id: string) => {
    await api.post(at("drafts", id, "discard"), {});
  }
};
