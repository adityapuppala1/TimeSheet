/** Feedback still owed, who is waiting on us and offers about to expire: from waiting times and due dates only. Not AI output. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ListChecks, Mail } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import type { HrApplicationCard, HrInterviewView, HrOfferRow } from "@timesheet/shared";
import { dayText, expiryWord, openedWhen, reminders } from "../../lib/hr-interviews";
import { daysCount } from "../../lib/hr-hiring";
import { NEXT_STEPS_MAX, nextSteps } from "../../lib/hr-hiring-view";
import { serverMessage } from "../../lib/payroll";
import { HR_HIRING_KEY, hrHiringApi, refreshRecruiting } from "../../services/hr-hiring-api";
import { HR_CARD_CLASS } from "../people/hr-org-ui";
import { Button } from "../ui/button";
import { toast } from "../ui/toaster";
import { HrEmailSheet, type ApplicationWrite } from "./HrCandidateDialogs";
import { HrRemindButton } from "./HrInterviewSheets";

const openedNote = (openedAt: string | null) => (openedAt ? `was opened ${openedWhen(openedAt)}` : "has not been opened");

/** Render only for someone who may email candidates of this job. */
export function HrNextSteps({ jobId, interviews = [], offers = [] }: Readonly<{ jobId: string; interviews?: HrInterviewView[]; offers?: HrOfferRow[] }>) {
  const [target, setTarget] = useState<HrApplicationCard | null>(null);
  // The unfiltered board: the same entry the board uses when nothing is searched for.
  const board = useQuery({ queryKey: [...HR_HIRING_KEY, "board", jobId, {}], queryFn: () => hrHiringApi.board(jobId, {}), retry: false });
  const [problem, setProblem] = useState<string | null>(null);
  // At most three in all: reminders first, then replies, then offers about to expire.
  const owed = reminders(interviews).slice(0, NEXT_STEPS_MAX);
  const people = (board.data ? nextSteps(board.data) : []).slice(0, NEXT_STEPS_MAX - owed.length);
  const expiring = offers.filter((o) => o.status === "SENT" && o.expiresSoon).slice(0, NEXT_STEPS_MAX - owed.length - people.length);
  return (
    <>
      {owed.length + people.length + expiring.length > 0 && (
        <section aria-label="Suggested next steps" className={HR_CARD_CLASS}>
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            <ListChecks className="h-4 w-4 text-primary" aria-hidden="true" />
            Suggested next steps
          </h2>
          {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
          <ul className="grid min-w-0 gap-2">
            {owed.map((r) => (
              <li key={`${r.interviewId}-${r.person.id}`} className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <p className="min-w-0 break-words text-sm">{`Remind ${r.person.name} about feedback for ${r.candidate}, due since ${dayText(r.since, r.zone)}.`}</p>
                <HrRemindButton interviewId={r.interviewId} person={r.person} onProblem={setProblem} />
              </li>
            ))}
            {people.map((p) => (
              <li key={p.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <p className="min-w-0 break-words text-sm">{`Reply to ${p.name}, who has waited ${daysCount(p.stageDays)}.`}</p>
                <Button variant="outline" className="h-auto min-h-[44px] max-w-full whitespace-normal" onClick={() => setTarget(p)}>
                  <Mail className="mr-1.5 h-4 w-4 shrink-0" aria-hidden="true" />
                  {`Write to ${p.name}`}
                </Button>
              </li>
            ))}
            {expiring.map((o) => (
              <li key={o.id} className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <p className="min-w-0 break-words text-sm">{`Call ${o.candidateName}. The offer expires ${expiryWord(o.expiresOn)} and ${openedNote(o.openedAt)}.`}</p>
                <Button asChild variant="outline" className="h-auto min-h-[44px] max-w-full whitespace-normal">
                  <Link to={`/app/hiring/offers/${encodeURIComponent(o.id)}`}>{`Open ${o.code}`}</Link>
                </Button>
              </li>
            ))}
          </ul>
          <p className="text-xs text-muted-foreground">Based on waiting times and due dates only. Résumés are not compared.</p>
        </section>
      )}
      {target && <EmailFor key={target.id} card={target} onClose={() => setTarget(null)} />}
    </>
  );
}

function EmailFor({ card, onClose }: Readonly<{ card: HrApplicationCard; onClose: () => void }>) {
  const qc = useQueryClient();
  const key = [...HR_HIRING_KEY, "application", card.id];
  const view = useQuery({ queryKey: key, queryFn: () => hrHiringApi.application(card.id), retry: false });
  const write: ApplicationWrite = async (run, done) => {
    try {
      qc.setQueryData(key, await run());
      toast.success(done);
    } finally {
      refreshRecruiting(qc);
    }
  };
  if (view.isError) return <p role="alert" className="text-sm text-destructive">{serverMessage(view.error, `Could not open the email to ${card.name}. Try again.`)}</p>;
  if (!view.data) return <p role="status" className="text-sm text-muted-foreground">Opening the email...</p>;
  if (!view.data.can.email) return <p role="alert" className="text-sm text-destructive">{`You cannot email ${card.name} now.`}</p>;
  return <HrEmailSheet application={view.data} write={write} onClose={onClose} />;
}
