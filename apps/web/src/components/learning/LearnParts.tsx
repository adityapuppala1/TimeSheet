/** Small pieces shared by the learning screens. */
import { Check, CircleDashed, CirclePlay, FileText, Link2, ListChecks, Lock, Package, Text, Video } from "lucide-react";
import { Fragment } from "react";
import { HR_LEARNING_LESSON_LABELS, type HrLearningLessonKind, type HrLearningLessonState, type HrLearningShare } from "@timesheet/shared";
import { LESSON_STATE_LABELS, sharePercent, shareText, textBlocks } from "../../lib/hr-learning";
import { serverMessage } from "../../lib/payroll";
import { PlainText } from "../announcements/PlainText";
import { RichPieces, type Rich } from "../rich/RichText";
import { Progress } from "../ui/progress";
import { toast } from "../ui/toaster";

export const LESSON_ICONS: Record<HrLearningLessonKind, typeof Video> = { VIDEO: Video, DOCUMENT: FileText, TEXT: Text, LINK: Link2, QUIZ: ListChecks, SCORM: Package };

export function ShareBar({ share, label }: Readonly<{ share: HrLearningShare; label: string }>) {
  return (
    <div className="grid min-w-0 gap-1">
      <Progress value={sharePercent(share)} aria-label={label} />
      <p className="text-xs text-muted-foreground">{shareText(share)}</p>
    </div>
  );
}

const STATE_ICONS = { LOCKED: Lock, OPEN: CircleDashed, STARTED: CirclePlay, DONE: Check } as const;
export function StateIcon({ state }: Readonly<{ state: HrLearningLessonState }>) {
  const Icon = STATE_ICONS[state];
  return (
    <span className="grid h-6 w-6 shrink-0 place-items-center">
      <Icon className={`h-4 w-4 ${state === "DONE" ? "text-success-ink" : "text-muted-foreground"}`} aria-hidden="true" />
      <span className="sr-only">{LESSON_STATE_LABELS[state]}</span>
    </span>
  );
}

export const lessonMeta = (l: { kind: HrLearningLessonKind; minutes: number | null; required: boolean }) =>
  [HR_LEARNING_LESSON_LABELS[l.kind], l.minutes ? `${l.minutes} min` : null, l.required ? null : "Optional"].filter(Boolean).join(" · ");

/** **bold** inside a line; web addresses can be opened, and with `rich` mentions and hashtags. */
function Line({ text, rich }: Readonly<{ text: string; rich?: Rich }>) {
  const plain = (part: string) => (rich ? <RichPieces text={part} rich={rich} /> : part);
  return <>{text.split(/\*\*(.+?)\*\*/g).map((part, i) => (i % 2 === 1 ? <strong key={i}>{plain(part)}</strong> : <Fragment key={i}>{plain(part)}</Fragment>))}</>;
}
export function LessonText({ body, rich }: Readonly<{ body: string; rich?: Rich }>) {
  return (
    <div className="grid min-w-0 gap-3 text-sm leading-6">
      {textBlocks(body).map((b, i) => {
        if (b.kind === "heading") return <h3 key={i} className="break-words text-base font-semibold">{b.text}</h3>;
        if (b.kind === "text") return /\*\*/.test(b.text) ? <p key={i} className="whitespace-pre-line break-words"><Line text={b.text} rich={rich} /></p> : <PlainText key={i} text={b.text} rich={rich} />;
        const List = b.kind === "bullets" ? "ul" : "ol";
        return <List key={i} className={`grid gap-1 pl-5 ${b.kind === "bullets" ? "list-disc" : "list-decimal"}`}>{b.items.map((item, at) => <li key={at} className="break-words"><Line text={item} rich={rich} /></li>)}</List>;
      })}
    </div>
  );
}

/** A download that is refused says why, in the server's words. */
export function download(work: () => Promise<void>): void {
  work().catch((error: unknown) => toast.error(serverMessage(error, "The file could not be downloaded.")));
}
