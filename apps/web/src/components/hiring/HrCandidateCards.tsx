/**
 * The candidate page's cards. The evidence card shows the résumé's own words per must-have skill: no score, no count,
 * no summary and no verdict.
 */
import { useEffect, useId, useState, type ReactNode } from "react";
import { Link } from "react-router";
import { Eye, FileText, Sparkles } from "lucide-react";
import { HR_APPLICATION_STATUS_LABELS, HR_RESUME_ACCEPT, type HrApplicationEventView, type HrApplicationView, type HrNamed, type HrPipelineStage, type HrResumeEvidence } from "@timesheet/shared";
import { fileSize, resumeProblem } from "../../lib/hr-hiring";
import { eventSentence, shortDay, stageDates } from "../../lib/hr-hiring-view";
import { stepState } from "../../lib/hr-ui-kit";
import { longDay } from "../../lib/hr-requisitions";
import { HR_CARD_CLASS, HrField } from "../people/hr-org-ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { FileDropzone } from "../ui/file-dropzone";
import { Textarea } from "../ui/textarea";

export function HrCard({ title, action, children }: Readonly<{ title: string; action?: ReactNode; children: ReactNode }>) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={HR_CARD_CLASS}>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 id={id} className="text-sm font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

const where = (row: HrResumeEvidence["rows"][number]) => [row.page === null ? "" : `Page ${row.page}`, row.line === null ? "" : `line ${row.line}`].filter(Boolean).join(", ");

export function HrEvidenceCard({ evidence, canRead, reading, problem, onRead }: Readonly<{ evidence: HrResumeEvidence | null; canRead: boolean; reading: boolean; problem: string | null; onRead: () => void }>) {
  const read = canRead ? (
    <Button variant="outline" className="min-h-[44px]" disabled={reading} onClick={onRead}>
      <Sparkles className="mr-1.5 h-4 w-4 text-primary" aria-hidden="true" />
      {reading && "Reading..."}
      {!reading && (evidence ? "Read it again" : "Read the résumé")}
    </Button>
  ) : undefined;
  return (
    <HrCard title="Evidence for each requirement" action={read}>
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      {!evidence && <p className="text-sm text-muted-foreground">Nothing has been read yet.</p>}
      {evidence && (
        <ul className="grid min-w-0 gap-2" aria-label="Evidence">
          {evidence.rows.map((row) => (
            <li key={row.skill} className="grid min-w-0 gap-1 border-b border-border pb-2 last:border-0 last:pb-0 md:grid-cols-[minmax(0,10rem)_minmax(0,1fr)_8rem] md:gap-3">
              <p className="break-words text-sm font-medium">{row.skill}</p>
              {row.quote === null ? <p className="break-words text-sm text-muted-foreground">Not found. Ask in the interview.</p> : <p className="break-words text-sm">{row.quote}</p>}
              <p className="text-xs tabular-nums text-muted-foreground md:text-right">{row.quote === null ? "" : where(row)}</p>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">Names and colleges are removed before AI reads the résumé. This cannot remove every clue about who someone is. It gives no verdict: you decide.</p>
    </HrCard>
  );
}

const STEP_LINE = { done: "border-success", current: "border-primary", upcoming: "border-border" } as const;
const STEP_SAID = { done: " (done)", current: " (current step)", upcoming: " (not yet)" } as const;

/** The job's stages in a row, with the date each was reached. `current` past the end marks all done. */
export function HrStageSteps({ stages, current, events, interviewNote }: Readonly<{ stages: HrPipelineStage[]; current: number; events: HrApplicationEventView[]; interviewNote?: string }>) {
  const reached = stageDates(events, stages);
  return (
    <ol aria-label="Stages" className="relative flex min-w-0 gap-1.5 overflow-x-auto pb-1">
      {stages.map((stage, i) => {
        const state = stepState(i, current);
        return (
          <li key={stage.id} aria-current={state === "current" ? "step" : undefined} data-state={state} className={`min-w-28 flex-1 border-t-[3px] pt-2 text-xs ${STEP_LINE[state]}`}>
            <span className={`block break-words text-sm ${state === "upcoming" ? "text-muted-foreground" : "font-semibold"}`}>
              {stage.name}
              <span className="sr-only">{STEP_SAID[state]}</span>
            </span>
            {state === "current" && stage.kind === "INTERVIEW" && interviewNote ? (
              <span className="text-muted-foreground">{interviewNote}</span>
            ) : (
              state !== "upcoming" && reached[stage.id] && <span className="text-muted-foreground">{shortDay(reached[stage.id])}</span>
            )}
          </li>
        );
      })}
    </ol>
  );
}

export function HrTimelineCard({ events, source, canNote, saving, onNote }: Readonly<{ events: HrApplicationEventView[]; source: HrNamed; canNote: boolean; saving: boolean; onNote: (text: string) => Promise<boolean> }>) {
  const [note, setNote] = useState("");
  return (
    <HrCard title="Notes and timeline">
      {canNote && (
        <form
          className="grid min-w-0 gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            const text = note.trim();
            if (!text) return;
            onNote(text).then((saved) => saved && setNote(""), () => undefined);
          }}
        >
          <HrField label="Add a note" help="Seen by the hiring team. Never sent to the candidate.">{(p) => <Textarea {...p} rows={2} maxLength={2000} value={note} onChange={(e) => setNote(e.target.value)} />}</HrField>
          <Button type="submit" variant="outline" className="min-h-[44px] justify-self-start" disabled={saving || note.trim() === ""}>Save note</Button>
        </form>
      )}
      <ol className="ml-1.5 grid min-w-0 gap-4 border-l-2 border-border pl-4">
        {events.map((event) => (
          <li key={event.id} className="relative min-w-0">
            <span aria-hidden="true" className="absolute -left-[22px] top-1.5 h-2.5 w-2.5 rounded-full bg-primary ring-4 ring-card" />
            <p className="break-words text-sm font-medium">{eventSentence(event, source)}</p>
            <p className="text-xs text-muted-foreground">{longDay(event.at)}</p>
            {event.text && <p className="mt-1 whitespace-pre-wrap break-words text-sm">{event.text}</p>}
          </li>
        ))}
      </ol>
    </HrCard>
  );
}

function NoResume({ refused }: Readonly<{ refused: boolean }>) {
  if (!refused) return <p className="text-sm text-muted-foreground">No résumé yet.</p>;
  return (
    <p className="rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 text-sm">
      <span className="font-medium">Résumé missing.</span> The job board sent a file that could not be accepted. Ask the person for a PDF or Word file.
    </p>
  );
}

export function HrFilesCard({ application, busy, onOpen, onPick, onReplace }: Readonly<{ application: HrApplicationView; busy: boolean; onOpen: () => void; onPick: () => void; onReplace: (file: File) => void }>) {
  const [problem, setProblem] = useState<string | null>(null);
  const [sent, setSent] = useState<File[]>([]);
  const file = application.resume;
  // Saved: the new file is shown above, so its row here has done its work.
  useEffect(() => setSent([]), [file]);
  const upload = file ? "Replace the résumé" : "Add a résumé";
  const pick = (picked: File | undefined) => {
    if (!picked) return setSent([]);
    if (busy) return;
    onPick();
    const why = resumeProblem(picked);
    setProblem(why);
    setSent(why ? [] : [picked]);
    if (!why) onReplace(picked);
  };
  return (
    <HrCard title="Files">
      {file ? (
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="break-all text-sm font-medium">{file.fileName}</p>
            <p className="text-xs text-muted-foreground">{fileSize(file.sizeBytes)}</p>
          </div>
          <Button variant="outline" className="min-h-[44px]" disabled={busy} onClick={onOpen}>
            <Eye className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Open
          </Button>
        </div>
      ) : (
        <NoResume refused={application.resumeRefused} />
      )}
      {!application.contact && file && <p className="text-xs text-muted-foreground">The résumé file itself may contain contact details.</p>}
      {application.can.addFile && (
        <div role="group" aria-label={upload} className="grid min-w-0 gap-1.5">
          <p className="text-sm font-medium">{upload}</p>
          {/* Not `accept`: resumeProblem says what is wrong in plain words, and the server checks the content. */}
          <FileDropzone files={sent} onChange={(picked) => pick(picked[0])} maxFiles={1} pickerAccept={HR_RESUME_ACCEPT} disabled={busy} onRetry={() => pick(sent[0])} hint={file ? "PDF or Word (.docx), up to 5 MB. The old file is deleted." : "PDF or Word (.docx), up to 5 MB."} />
          {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
        </div>
      )}
    </HrCard>
  );
}

export function HrOtherApplicationsCard({ items }: Readonly<{ items: HrApplicationView["otherApplications"] }>) {
  return (
    <HrCard title="Other applications">
      <ul className="grid min-w-0 gap-1">
        {items.map((a) => (
          <li key={a.id} className="min-w-0">
            <Link to={`/app/hiring/candidates/${encodeURIComponent(a.id)}`} className="focus-ring flex min-h-[44px] flex-wrap items-center justify-between gap-2 rounded-sm text-sm">
              <span className="min-w-0 break-words font-medium">{a.job}</span>
              <span className="flex items-center gap-2 text-xs text-muted-foreground">
                {longDay(a.appliedAt)}
                <Badge variant="secondary">{HR_APPLICATION_STATUS_LABELS[a.status]}</Badge>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </HrCard>
  );
}

export function HrPrivacyCard({ application, busy, onExport, onErase }: Readonly<{ application: HrApplicationView; busy: boolean; onExport: () => void; onErase: () => void }>) {
  const { privacy, can } = application;
  return (
    <HrCard title="Privacy">
      <p className="text-sm">{privacy.noticeAcceptedAt ? `Accepted the privacy notice on ${longDay(privacy.noticeAcceptedAt)}.` : "Added by someone here, so no notice was accepted."}</p>
      <p className="text-sm">{privacy.keepForOtherJobs ? "Agreed to hear about other jobs." : "Did not ask to hear about other jobs."}</p>
      <p className="text-sm">{privacy.eraseOn ? `If not hired, this record is erased on ${longDay(privacy.eraseOn)}.` : "The erase date is set when every job they applied for has closed."}</p>
      {(can.exportData || can.erase) && (
        <div className="flex min-w-0 flex-wrap gap-2">
          {can.exportData && <Button variant="outline" className="min-h-[44px]" disabled={busy} onClick={onExport}>Export data</Button>}
          {can.erase && <Button variant="ghost" className="min-h-[44px] text-destructive" disabled={busy} onClick={onErase}>Erase candidate</Button>}
        </div>
      )}
    </HrCard>
  );
}
