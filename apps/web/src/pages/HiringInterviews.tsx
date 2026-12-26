/** WHAT: /app/hiring/interviews. Every interview this person may see, by time. */
import { useQuery } from "@tanstack/react-query";
import { CalendarClock } from "lucide-react";
import { useState } from "react";
import { Link } from "react-router";
import {
  HR_FEEDBACK_STATE_LABELS,
  HR_INTERVIEW_MODE_LABELS,
  HR_INTERVIEW_PAGE_SIZE,
  HR_INTERVIEW_STATE_LABELS,
  type HrInterviewListState,
  type HrInterviewView
} from "@timesheet/shared";
import { HrHiringGate } from "../components/hiring/HrHiringGate";
import { ManageRow } from "../components/hiring/HrInterviewCard";
import { HrInterviewEndSheet, HrInterviewSheet, HrRemindButton } from "../components/hiring/HrInterviewSheets";
import { HrPager } from "../components/hiring/HrPager";
import { HrLoadError, HR_CARD_CLASS, HR_SELECT_CLASS } from "../components/people/hr-org-ui";
import { HrEmptyState, HrPageHeader, HrTabsList, revealProps } from "../components/people/ui";
import { Badge } from "../components/ui/badge";
import { Skeleton } from "../components/ui/skeleton";
import { Tabs, TabsContent, TabsTrigger } from "../components/ui/tabs";
import { whenText } from "../lib/hr-interviews";
import { allHiringJobs, HR_HIRING_KEY } from "../services/hr-hiring-api";
import { HR_INTERVIEWS_KEY, hrOffersApi } from "../services/hr-offers-api";

const TABS: Array<[HrInterviewListState, string]> = [["UPCOMING", "Coming up"], ["FEEDBACK", "Feedback missing"], ["PAST", "Past"], ["ALL", "All"]];

export function HiringInterviewsPage() {
  return (
    <HrHiringGate need="jobs">
      <List />
    </HrHiringGate>
  );
}

type Sheet = { kind: "change" | "cancel" | "noShow"; id: string } | null;

function List() {
  const [state, setState] = useState<HrInterviewListState>("UPCOMING");
  const [jobId, setJobId] = useState("");
  const [page, setPage] = useState(1);
  const [sheet, setSheet] = useState<Sheet>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const params = { state, jobId: jobId || undefined, page };
  const list = useQuery({ queryKey: [...HR_INTERVIEWS_KEY, "list", params], queryFn: () => hrOffersApi.list(params), retry: false, placeholderData: (previous) => previous });
  const jobs = useQuery({ queryKey: [...HR_HIRING_KEY, "job-filter"], queryFn: () => allHiringJobs(), retry: false });
  const chosen = sheet ? list.data?.items.find((i) => i.id === sheet.id) : undefined;
  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Interviews" icon={CalendarClock} description="What is coming up, and whose feedback is missing." />
      <Tabs value={state} onValueChange={(v) => { setState(v as HrInterviewListState); setPage(1); }} className="min-w-0">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <HrTabsList aria-label="Which interviews">
            {TABS.map(([value, label]) => <TabsTrigger key={value} value={value} className="min-h-[44px]">{label}</TabsTrigger>)}
          </HrTabsList>
          <select aria-label="Job" className={`${HR_SELECT_CLASS} sm:w-64`} value={jobId} onChange={(e) => { setJobId(e.target.value); setPage(1); }}>
            <option value="">All jobs</option>
            {(jobs.data ?? []).map((j) => <option key={j.id} value={j.id}>{`${j.code} · ${j.title}`}</option>)}
          </select>
        </div>
        <TabsContent value={state} className="grid min-w-0 gap-3">
          {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
          {list.isLoading && <Skeleton className="h-64 w-full" />}
          {list.isError && <HrLoadError error={list.error} fallback="The interviews could not be loaded." onRetry={() => list.refetch()} />}
          {list.data?.items.length === 0 && <HrEmptyState icon={CalendarClock} title="Nothing here" description="Interviews are arranged from a candidate's page." />}
          <ul aria-label="Interviews" className="grid min-w-0 grid-cols-1 gap-2">
            {(list.data?.items ?? []).map((i, at) => (
              <li key={i.id} {...revealProps(at, "min-w-0")}>
                <Item interview={i} onSheet={setSheet} onProblem={setProblem} />
              </li>
            ))}
          </ul>
          <HrPager page={page} total={list.data?.total ?? 0} size={HR_INTERVIEW_PAGE_SIZE} onPage={setPage} />
        </TabsContent>
      </Tabs>
      {sheet?.kind === "change" && chosen && <HrInterviewSheet key={chosen.seen} applicationId={chosen.applicationId} candidateName={chosen.candidateName} rounds={[]} interview={chosen} onClose={() => setSheet(null)} onReload={() => list.refetch()} />}
      {(sheet?.kind === "cancel" || sheet?.kind === "noShow") && chosen && <HrInterviewEndSheet interview={chosen} kind={sheet.kind} onClose={() => setSheet(null)} onReload={() => { setSheet(null); return list.refetch(); }} />}
    </div>
  );
}

function Item({ interview, onSheet, onProblem }: Readonly<{ interview: HrInterviewView; onSheet: (sheet: Sheet) => void; onProblem: (text: string | null) => void }>) {
  return (
    <div className={HR_CARD_CLASS}>
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <Link to={`/app/hiring/candidates/${encodeURIComponent(interview.applicationId)}`} className="focus-ring inline-flex min-h-[44px] items-center break-words rounded-sm text-sm font-semibold text-primary underline-offset-2 hover:underline">{interview.candidateName}</Link>
          <p className="break-words text-xs text-muted-foreground">{`${interview.job.code} · ${interview.job.title} · ${interview.round.name}`}</p>
          <p className="break-words text-sm">{`${whenText(interview.startsAt, interview.timeZone)} · ${HR_INTERVIEW_MODE_LABELS[interview.mode]}`}</p>
          {interview.place && <p className="break-words text-xs text-muted-foreground">{interview.place}</p>}
          {interview.link && <a href={interview.link} target="_blank" rel="noreferrer" className="focus-ring inline-flex min-h-[44px] items-center break-all rounded-sm text-sm text-primary underline">Join the call</a>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {interview.candidateTold === false && <Badge variant="warning">Candidate not emailed</Badge>}
          <Badge variant={interview.state === "UPCOMING" ? "info" : "muted"}>{HR_INTERVIEW_STATE_LABELS[interview.state]}</Badge>
        </div>
      </div>
      <ul className="grid min-w-0 gap-1">
        {interview.interviewers.map((x) => {
          const owes = x.feedback === "DUE" || x.feedback === "OVERDUE" || x.feedback === "REOPENED";
          return (
            <li key={x.person.id} className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
              <span className="min-w-0 break-words">{x.person.name}</span>
              <Badge variant={owes ? "warning" : "muted"}>{HR_FEEDBACK_STATE_LABELS[x.feedback]}</Badge>
              {owes && interview.can.remind && <HrRemindButton interviewId={interview.id} person={x.person} onProblem={onProblem} />}
            </li>
          );
        })}
      </ul>
      <div className="flex min-w-0 flex-wrap gap-2">
        <ManageRow interview={interview} onOpen={onSheet} />
      </div>
    </div>
  );
}
