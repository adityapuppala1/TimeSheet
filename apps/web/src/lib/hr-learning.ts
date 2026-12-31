/** Pure rules and words of the learning screens. Nothing here decides what somebody may do: the server's answers do. */
import type { HrLearningAnswers, HrLearningCard, HrLearningCourseEdit, HrLearningLessonState, HrLearningShare, HrMyLearningCourse } from "@timesheet/shared";
import { errorStatus } from "../components/joining/use-hr-write";
import type { Tone } from "./hr-support";
import { runInBackground } from "./run-in-background";

export const LESSON_STATE_LABELS: Record<HrLearningLessonState, string> = { LOCKED: "Locked", OPEN: "Not started", STARTED: "In progress", DONE: "Done" };
export const COURSE_STATUS_LABELS = { NONE: "No content", DRAFT: "Draft", PUBLISHED: "Published" } as const;
export const COURSE_STATUS_TONES = { NONE: "muted", DRAFT: "warning", PUBLISHED: "success" } as const satisfies Record<string, Tone>;

export const sharePercent = ({ done, of }: HrLearningShare): number => (of === 0 ? 0 : Math.floor((done * 100) / of));
export const shareText = ({ done, of }: HrLearningShare): string => `${done} of ${of} lessons done`;
export const minutesText = (minutes: number): string => {
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return rest === 0 ? `${Math.floor(minutes / 60)} h` : `${Math.floor(minutes / 60)} h ${rest} min`;
};
export const lessonCount = (n: number): string => (n === 1 ? "1 lesson" : `${n} lessons`);
/** Category, lessons and length of a course, as far as it has them. */
export const courseAbout = (c: HrLearningCard): string => [c.category, lessonCount(c.lessons), c.minutes > 0 ? minutesText(c.minutes) : null].filter(Boolean).join(" · ");

export type CourseGroup = "due" | "progress" | "done";
/** Done is history. Of the rest, what was started stands apart from what still waits. */
export function courseGroup(c: Pick<HrMyLearningCourse, "completedOn" | "share">): CourseGroup {
  if (c.completedOn !== null) return "done";
  return c.share.done > 0 ? "progress" : "due";
}

/* ---------- Ordering a course ---------- */

export type Order = { id: string; lessons: string[] }[];
export const orderOf = (sections: HrLearningCourseEdit["sections"]): Order => sections.map((s) => ({ id: s.id, lessons: s.lessons.map((l) => l.id) }));
function swapped<T>(all: readonly T[], at: number, to: number): T[] {
  const list = [...all];
  [list[at], list[to]] = [list[to]!, list[at]!];
  return list;
}
export function moveSection(order: Order, id: string, step: -1 | 1): Order | null {
  const at = order.findIndex((s) => s.id === id);
  return at < 0 || !order[at + step] ? null : swapped(order, at, at + step);
}
/** Past the edge of its section a lesson goes into the one before or after. null: it is at the very end already. */
export function moveLesson(order: Order, lessonId: string, step: -1 | 1): Order | null {
  const from = order.findIndex((s) => s.lessons.includes(lessonId));
  if (from < 0) return null;
  const lessons = order[from]!.lessons;
  const at = lessons.indexOf(lessonId);
  if (lessons[at + step] !== undefined) return order.map((s, i) => (i === from ? { ...s, lessons: swapped(lessons, at, at + step) } : s));
  const to = from + step;
  if (!order[to]) return null;
  return order.map((s, i) => {
    if (i === from) return { ...s, lessons: lessons.filter((l) => l !== lessonId) };
    if (i !== to) return s;
    return { ...s, lessons: step === 1 ? [lessonId, ...s.lessons] : [...s.lessons, lessonId] };
  });
}

/* ---------- A package ---------- */

export type ScormNote = { done: boolean } | { failed: true };
/** Only the frame we opened, from the address the server gave, is believed. */
export function scormNote(event: Pick<MessageEvent, "origin" | "source" | "data">, url: string, frame: Window | null): ScormNote | null {
  if (frame === null || event.source !== frame || event.origin !== new URL(url).origin) return null;
  const data = event.data as { type?: unknown; done?: unknown; failed?: unknown } | null;
  if (data?.type !== "timesphere-learning") return null;
  return data.failed === true ? { failed: true } : { done: data.done === true };
}

/** What a package may do. It keeps its own storage only on an address that is not the app's: on the app's it could act as the reader. */
export const scormSandbox = (url: string, app: string): string => (new URL(url, app).origin === app ? "allow-scripts allow-forms" : "allow-scripts allow-forms allow-same-origin");

/* ---------- Saving answers ---------- */

export type SaveState = "saved" | "saving" | "waiting" | "refused";
/** No answer, a busy server or too many requests: worth sending again. Anything else is a no. */
export function canRetry(error: unknown): boolean {
  const status = errorStatus(error);
  return status === undefined || status >= 500 || status === 429;
}
interface SaverHooks<R> {
  state: (s: SaveState, error?: unknown) => void;
  answered: (result: R) => void;
}
export interface AnswerSaver<R> {
  change: (answers: HrLearningAnswers) => Promise<void>;
  /** Sends what is not saved yet. */
  flush: () => Promise<void>;
  unsaved: () => boolean;
  /** The server said no to the last set: sending it again changes nothing. */
  refused: () => boolean;
  /** From now on these hear about it. */
  listen: (next: SaverHooks<R>) => void;
  /** Ends it: what is on its way still arrives. */
  stop: () => void;
}
/**
 * One request at a time, always with every answer, so sending twice changes nothing and an older choice never arrives after a newer one.
 * A lost connection keeps the answers and waits for the next flush.
 */
export function createAnswerSaver<R>(send: (answers: HrLearningAnswers) => Promise<R>, first: SaverHooks<R>): AnswerSaver<R> {
  let hooks = first;
  let latest: HrLearningAnswers = [];
  let dirty = false;
  let stopped = false;
  let failed = false;
  let refused = false;
  let running: Promise<void> | null = null;
  const pump = async () => {
    failed = false;
    refused = false;
    while (dirty && !stopped) {
      dirty = false;
      hooks.state("saving");
      try {
        hooks.answered(await send(latest));
      } catch (error) {
        dirty = true;
        failed = true;
        refused = !canRetry(error);
        hooks.state(refused ? "refused" : "waiting", error);
        return;
      }
    }
    if (!dirty) hooks.state("saved");
  };
  const flush = (): Promise<void> => {
    if (!dirty) return running ?? Promise.resolve();
    running ??= pump().finally(() => {
      running = null;
      // Something was chosen in the very moment the last request ended.
      if (dirty && !failed && !stopped) return flush();
    });
    return running;
  };
  return {
    change: (answers) => {
      latest = answers;
      dirty = true;
      return flush();
    },
    flush,
    unsaved: () => dirty,
    refused: () => refused,
    listen: (next) => {
      hooks = next;
    },
    stop: () => {
      stopped = true;
    }
  };
}

const AGAIN_MS = 5000;
interface Left {
  saver: AnswerSaver<never>;
  answers: HrLearningAnswers;
  timer: ReturnType<typeof setInterval>;
}
/** Quizzes that were left before their answers arrived, by attempt. */
const left = new Map<string, Left>();
/** The quiz was left. What did not arrive is sent until it does, or until the server says no. */
export function sendAfterLeaving<R>(attemptId: string, saver: AnswerSaver<R>, answers: HrLearningAnswers): void {
  const go = () =>
    runInBackground(
      saver.flush().then(() => {
        if (saver.unsaved() && !saver.refused()) return;
        // Not when somebody came back to it meanwhile: then it is theirs again.
        if (left.get(attemptId)?.timer !== timer) return;
        clearInterval(timer);
        left.delete(attemptId);
        saver.stop();
      })
    );
  const timer = setInterval(go, AGAIN_MS);
  left.set(attemptId, { saver: saver as unknown as AnswerSaver<never>, answers, timer });
  go();
}
/** What was chosen before it was left, while that is newer than what the server has. */
export const answersLeft = (attemptId: string): HrLearningAnswers | null => left.get(attemptId)?.answers ?? null;
/** The same saver goes on, so an older set can't arrive after a newer one. */
export function takeBack<R>(attemptId: string): AnswerSaver<R> | null {
  const found = left.get(attemptId);
  if (!found) return null;
  clearInterval(found.timer);
  left.delete(attemptId);
  return found.saver as unknown as AnswerSaver<R>;
}

/** "4:05". Never below zero. */
export function clockText(ms: number): string {
  const all = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(all / 60)}:${String(all % 60).padStart(2, "0")}`;
}

/* ---------- Text of a lesson ---------- */

export type TextBlock = { kind: "heading"; text: string } | { kind: "bullets" | "numbers"; items: string[] } | { kind: "text"; text: string };
const LINE_KINDS = [
  { kind: "heading", mark: /^#{1,3}\s+/ },
  { kind: "bullets", mark: /^[-*]\s+/ },
  { kind: "numbers", mark: /^\d{1,3}[.)]\s+/ }
] as const;
/** The few marks a lesson text may hold: headings, two kinds of list, paragraphs. Never HTML. */
export function textBlocks(body: string): TextBlock[] {
  const blocks: TextBlock[] = [];
  let paragraphOpen = false;
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.trimEnd();
    const found = LINE_KINDS.find((k) => k.mark.test(line));
    const last = blocks.at(-1);
    if (line.trim() === "") {
      paragraphOpen = false;
      continue;
    }
    if (found?.kind === "heading") blocks.push({ kind: "heading", text: line.replace(found.mark, "") });
    else if (found) {
      const item = line.replace(found.mark, "");
      if (last?.kind === found.kind) last.items.push(item);
      else blocks.push({ kind: found.kind, items: [item] });
    } else if (paragraphOpen && last?.kind === "text") last.text += `\n${line}`;
    else blocks.push({ kind: "text", text: line });
    paragraphOpen = !found;
  }
  return blocks;
}
