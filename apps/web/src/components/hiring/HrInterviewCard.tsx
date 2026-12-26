/**
 * The candidate page's "Interview feedback" card: the job's rounds in order, each with its interviewers, and what this
 * person may do about each. Actions follow the `can` flags.
 */
import { useMutation, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { CalendarDays, EyeOff } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import {
  HR_FEEDBACK_STATE_LABELS,
  HR_INTERVIEW_STATE_LABELS,
  HR_NO_SHOW_LABELS,
  HR_RECOMMENDATION_LABELS,
  hrScorecardReopenSchema,
  type HrApplicationInterviews,
  type HrInterviewView,
  type HrScorecardView
} from "@timesheet/shared";
import { dayText, whenText } from "../../lib/hr-interviews";
import { serverMessage } from "../../lib/payroll";
import { refreshRecruiting } from "../../services/hr-hiring-api";
import { hrOffersApi } from "../../services/hr-offers-api";
import { initialsFor } from "../AccountMenu";
import { HrField, HrLoadError, HrSheetForm } from "../people/hr-org-ui";
import { HrSheet } from "../people/ui";
import { Avatar, AvatarFallback } from "../ui/avatar";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Skeleton } from "../ui/skeleton";
import { Textarea } from "../ui/textarea";
import { toast } from "../ui/toaster";
import { HrCard } from "./HrCandidateCards";
import { HrProblem } from "./HrConflict";
import { HrInterviewEndSheet, HrInterviewSheet, HrRemindButton } from "./HrInterviewSheets";
import { HrScorecardRead } from "./HrScorecardRead";

type Round = HrApplicationInterviews["rounds"][number];
type Sheet =
  | { kind: "arrange"; roundId: string }
  | { kind: "change" | "cancel" | "noShow"; id: string }
  | { kind: "read" | "reopen"; card: HrScorecardView }
  | null;

interface Props {
  applicationId: string;
  candidateName: string;
  data: UseQueryResult<HrApplicationInterviews>;
}

export function HrInterviewCard({ applicationId, candidateName, data }: Readonly<Props>) {
  const [sheet, setSheet] = useState<Sheet>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const view = data.data;
  if (data.isLoading) return <Skeleton className="h-40 w-full" />;
  if (data.isError) return <HrLoadError error={data.error} fallback="The interviews could not be loaded." onRetry={() => data.refetch()} />;
  if (!view) return null;
  const chosen = sheet && "id" in sheet ? view.rounds.find((r) => r.interview?.id === sheet.id)?.interview : undefined;
  const reload = () => {
    setSheet(null);
    return data.refetch();
  };
  return (
    <HrCard title="Interview feedback">
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
      {view.rounds.length === 0 && <p className="text-sm text-muted-foreground">This job has no interview rounds.</p>}
      <ul aria-label="Interview rounds" className="grid min-w-0 gap-2">
        {view.rounds.map((round, i) => (
          <RoundRows key={round.round.id} round={round} title={`Round ${i + 1}: ${round.round.name}`} view={view} onOpen={setSheet} onProblem={setProblem} />
        ))}
      </ul>
      {view.feedback === null && (
        <p className="flex items-start gap-2 text-xs text-muted-foreground">
          <EyeOff className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          Feedback is hidden until you have given yours.
        </p>
      )}
      {sheet?.kind === "arrange" && <HrInterviewSheet applicationId={applicationId} candidateName={candidateName} rounds={view.rounds} roundId={sheet.roundId} onClose={() => setSheet(null)} />}
      {sheet?.kind === "change" && chosen && <HrInterviewSheet key={chosen.seen} applicationId={applicationId} candidateName={candidateName} rounds={view.rounds} interview={chosen} onClose={() => setSheet(null)} onReload={() => data.refetch()} />}
      {(sheet?.kind === "cancel" || sheet?.kind === "noShow") && chosen && <HrInterviewEndSheet interview={chosen} kind={sheet.kind} onClose={() => setSheet(null)} onReload={reload} />}
      {sheet?.kind === "read" && (
        <HrSheet open onOpenChange={(o) => !o && setSheet(null)} title="Interview feedback" description={candidateName} footer={view.can.reopenFeedback && sheet.card.interviewer && !sheet.card.beingCorrected ? <Button variant="outline" className="min-h-[44px]" onClick={() => setSheet({ kind: "reopen", card: sheet.card })}>Reopen</Button> : undefined}>
          <HrScorecardRead card={sheet.card} />
        </HrSheet>
      )}
      {sheet?.kind === "reopen" && <ReopenSheet card={sheet.card} onClose={() => setSheet(null)} />}
    </HrCard>
  );
}

function ReopenSheet({ card, onClose }: Readonly<{ card: HrScorecardView; onClose: () => void }>) {
  const qc = useQueryClient();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string>();
  const [problem, setProblem] = useState<string | null>(null);
  const reopen = useMutation({
    mutationFn: (text: string) => hrOffersApi.reopenScorecard(card.interviewId, { interviewerId: card.interviewer!.id, reason: text }),
    onSuccess: () => {
      toast.success("Feedback reopened");
      refreshRecruiting(qc);
      onClose();
    },
    onError: (err: unknown) => setProblem(serverMessage(err, "Could not reopen it. Try again."))
  });
  const submit = () => {
    setProblem(null);
    const parsed = hrScorecardReopenSchema.safeParse({ interviewerId: card.interviewer!.id, reason });
    setError(parsed.success ? undefined : "Say why it is reopened.");
    if (parsed.success) reopen.mutate(parsed.data.reason);
  };
  return (
    <HrSheetForm title="Reopen this feedback?" description={`${card.interviewer?.name} can correct it. What was submitted stays readable.`} onClose={onClose} onSubmit={submit} saving={reopen.isPending} problem={null} action="Reopen">
      <HrField label="Reason" required error={error}>{(p) => <Textarea {...p} rows={3} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />}</HrField>
      <HrProblem text={problem} />
    </HrSheetForm>
  );
}

function Row({ lead, title, note, children }: Readonly<{ lead: string | null; title: string; note: string; children?: React.ReactNode }>) {
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-3 border-b border-border pb-2 last:border-0 last:pb-0">
      {lead === null ? (
        <span aria-hidden="true" className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-muted"><CalendarDays className="h-4 w-4 text-muted-foreground" /></span>
      ) : (
        <Avatar aria-hidden="true" className="h-9 w-9">
          <AvatarFallback className="bg-primary/10 text-primary">{initialsFor(lead)}</AvatarFallback>
        </Avatar>
      )}
      <div className="min-w-0 flex-1 basis-40">
        <p className="break-words text-sm font-medium">{title}</p>
        <p className="break-words text-xs text-muted-foreground">{note}</p>
      </div>
      <div className="flex min-w-0 flex-wrap items-center gap-2">{children}</div>
    </li>
  );
}

function RoundRows({ round, title, view, onOpen, onProblem }: Readonly<{ round: Round; title: string; view: HrApplicationInterviews; onOpen: (sheet: Sheet) => void; onProblem: (text: string | null) => void }>) {
  const interview = round.interview;
  const schedule = view.can.schedule && (
    <Button variant="outline" className="min-h-[44px]" aria-label={`Schedule ${round.round.name}`} onClick={() => onOpen({ kind: "arrange", roundId: round.round.id })}>Schedule</Button>
  );
  if (!interview || interview.state === "CANCELLED") {
    return (
      <Row lead={null} title={title} note={interview ? HR_INTERVIEW_STATE_LABELS.CANCELLED : "Not scheduled"}>
        {schedule}
      </Row>
    );
  }
  const manage = <ManageRow interview={interview} onOpen={onOpen} />;
  if (interview.state === "NO_SHOW") {
    return (
      <Row lead={null} title={title} note={interview.noShow ? HR_NO_SHOW_LABELS[interview.noShow] : HR_INTERVIEW_STATE_LABELS.NO_SHOW}>
        <Badge variant="warning">{HR_INTERVIEW_STATE_LABELS.NO_SHOW}</Badge>
        {manage}
      </Row>
    );
  }
  return (
    <>
      {interview.interviewers.map((one) => {
        const card = view.feedback?.find((f) => f.interviewId === interview.id && f.interviewer?.id === one.person.id);
        const owes = one.feedback === "DUE" || one.feedback === "OVERDUE" || one.feedback === "REOPENED";
        let note = interview.state === "HELD" ? `Held ${dayText(interview.startsAt, interview.timeZone)}` : whenText(interview.startsAt, interview.timeZone);
        if (card) note = `${HR_RECOMMENDATION_LABELS[card.recommendation]} · ${dayText(card.submittedAt)}`;
        else if (one.submittedAt) note = `Feedback given ${dayText(one.submittedAt)}`;
        return (
          <Row key={one.person.id} lead={one.person.name} title={`${title}, ${one.person.name}`} note={note}>
            {owes && <Badge variant="warning">{HR_FEEDBACK_STATE_LABELS[one.feedback]}</Badge>}
            {owes && interview.can.remind && <HrRemindButton interviewId={interview.id} person={one.person} onProblem={onProblem} />}
            {card && <Button variant="outline" className="min-h-[44px]" aria-label={`Read ${one.person.name}'s feedback`} onClick={() => onOpen({ kind: "read", card })}>Read</Button>}
          </Row>
        );
      })}
      {(interview.can.edit || interview.can.cancel || interview.can.noShow || interview.can.giveFeedback) && (
        <li className="flex min-w-0 flex-wrap items-center justify-end gap-2 pb-1">
          {manage}
        </li>
      )}
    </>
  );
}

/** Change, cancel, did not take place and "Give feedback", as the flags allow. */
export function ManageRow({ interview, onOpen }: Readonly<{ interview: HrInterviewView; onOpen: (sheet: { kind: "change" | "cancel" | "noShow"; id: string }) => void }>) {
  const about = interview.round.name;
  const button = (kind: "change" | "cancel" | "noShow", label: string) => (
    <Button variant="ghost" className="h-auto min-h-[44px] whitespace-normal" aria-label={`${label}: ${about}`} onClick={() => onOpen({ kind, id: interview.id })}>{label}</Button>
  );
  return (
    <>
      {interview.can.giveFeedback && (
        <Button asChild className="min-h-[44px]">
          <Link to={`/app/my-interviews/${encodeURIComponent(interview.id)}`}>Give feedback</Link>
        </Button>
      )}
      {interview.can.edit && button("change", interview.state === "NO_SHOW" ? "Arrange again" : "Change")}
      {interview.can.noShow && button("noShow", "Did not take place")}
      {interview.can.cancel && button("cancel", "Cancel interview")}
    </>
  );
}
