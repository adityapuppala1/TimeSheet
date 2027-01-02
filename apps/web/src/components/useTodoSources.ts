/**
 * What somebody has to do, as one list per source: interview feedback to give, reviews and goals to write, HR checklist
 * tasks. Each only opens its page. A source is asked only when its switch and the person's own access answer say there
 * can be something, so a person without one costs no request.
 */
import { useQuery } from "@tanstack/react-query";
import { HR_PERF_PAGE_SIZE } from "@timesheet/shared";
import { checklistKindOn } from "../lib/hr-checklists";
import { whenText } from "../lib/hr-interviews";
import { moduleAllowed } from "../lib/module-access";
import { listRead, refused, type ApprovalRow as Row, type ApprovalSource as Source, type ApprovalType } from "../lib/my-approvals";
import { runInBackground } from "../lib/run-in-background";
import { useHiringAccess } from "../lib/use-hiring";
import { useHrmsStatusQuery } from "../lib/use-hrms";
import { usePerfAccess } from "../lib/use-perf";
import { hrChecklistsApi, hrMyChecklistTasksKey } from "../services/hr-api";
import { HR_INTERVIEWS_KEY, hrOffersApi } from "../services/hr-offers-api";
import { HR_PERF_KEY, hrPerfApi } from "../services/hr-perf-api";
import { useAuthStore } from "../store/auth";

interface Read {
  isLoading: boolean;
  isError: boolean;
  error: unknown;
  refetch: () => Promise<unknown>;
}

const dueText = (day: string) => {
  const noon = new Date(`${day}T12:00:00Z`);
  return `Due ${noon.toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}`;
};
const failed = (q: Read) => q.isError && !refused(q.error);

/**
 * One source: listed while a read of it is loading or failed, or when there is something in it. `gate` is the answer that
 * says whether to read at all: its loading is the page's `checking`, and its failure means it is not known what waits.
 */
function todo(type: ApprovalType, gate: Read, reads: Read[], rows: Row[], total: number, moreAt: string): Source[] {
  const loading = reads.some((q) => q.isLoading);
  const broken = [gate, ...reads].filter(failed);
  if (!loading && broken.length === 0 && total === 0) return [];
  const retry = () => broken.forEach((q) => runInBackground(q.refetch()));
  return [{ type, rows: rows.map((r) => ({ ...r, todo: true })), total, loading, error: broken[0] ? (broken[0].error ?? true) : null, retry, moreAt, todo: true }];
}

/** `checking`: it is not yet known which lists to ask, so an empty answer means nothing. */
export function useTodoSources({ countOnly = false } = {}): { sources: Source[]; checking: boolean } {
  const POLL = listRead(countOnly);
  const user = useAuthStore((s) => s.user);
  const signedIn = Boolean(user);
  const has = (key: string) => moduleAllowed(user, key);
  const status = useHrmsStatusQuery();
  const hiring = useHiringAccess();
  const performance = usePerfAccess();

  const interviewsOn = has("hiring.my_interviews") && (hiring.data?.feedbackDue ?? 0) > 0;
  const interviews = useQuery({ queryKey: [...HR_INTERVIEWS_KEY, "mine"], queryFn: hrOffersApi.mine, enabled: interviewsOn, ...POLL });

  const perfOn = Boolean(performance.data?.performance);
  const mineOn = perfOn && has("performance.mine") && Boolean(performance.data?.mine);
  const teamOn = perfOn && has("performance.team") && Boolean(performance.data?.reviews);
  const mine = useQuery({ queryKey: [...HR_PERF_KEY, "mine"], queryFn: hrPerfApi.mine, enabled: mineOn, ...POLL });
  const team = useQuery({ queryKey: [...HR_PERF_KEY, "team", "REVIEW_WAITING", 1], queryFn: () => hrPerfApi.team({ filter: "REVIEW_WAITING", page: 1 }), enabled: teamOn, ...POLL });

  const on = status.data?.enabled;
  const tasksOn = signedIn && Boolean(on?.core && (on.onboarding || on.offboarding || on.payroll));
  const tasks = useQuery({ queryKey: hrMyChecklistTasksKey, queryFn: hrChecklistsApi.myTasks, enabled: tasksOn, ...POLL });

  const own: Row[] = [
    ...(mine.data?.entries ?? []).flatMap((e) =>
      e.next
        ? [{ key: `review-own-${e.id}`, type: "review" as const, name: e.cycle.name, subject: e.next.step === "GOALS" ? "Write your goals" : "Write your self review", since: null, details: [dueText(e.next.dueOn)], open: `/app/reviews/${encodeURIComponent(e.id)}${e.next.step === "GOALS" ? "?tab=goals" : ""}` }]
        : []
    ),
    ...(mine.data?.peerRequests ?? [])
      .filter((r) => r.status === "OPEN")
      .map((r) => ({ key: `review-peer-${r.id}`, type: "review" as const, name: r.person.name, avatarUrl: r.person.avatarUrl, subject: "Give peer feedback", since: null, details: [r.cycle, dueText(r.dueOn)], open: `/app/feedback/${encodeURIComponent(r.id)}` }))
  ];
  const ofTeam: Row[] = (team.data?.items ?? []).map((e) => ({ key: `review-team-${e.id}`, type: "review" as const, name: e.person.name, avatarUrl: e.person.avatarUrl, subject: "Write the review", since: null, details: [e.cycle.name], open: `/app/reviews/${encodeURIComponent(e.id)}` }));
  const teamTotal = team.data?.total ?? 0;
  const reviewReads = [...(mineOn ? [mine] : []), ...(teamOn ? [team] : [])];

  const myTasks: Row[] = (tasks.data?.items ?? [])
    .filter((i) => checklistKindOn(status.data, i.kind))
    .map((i) => ({ key: `task-${i.task.id}`, type: "task" as const, name: i.subject.name, subject: i.task.title, since: null, details: [dueText(i.task.dueDate), i.task.status === "BLOCKED" && "Blocked"], open: "/app/my-work#hr-tasks" }));

  const toGive = interviews.data?.toGive ?? [];
  const sources = [
    ...todo(
      "interview",
      hiring,
      interviewsOn ? [interviews] : [],
      toGive.map((i) => ({ key: `interview-${i.id}`, type: "interview" as const, name: i.candidateName, subject: i.round.name, since: null, details: [i.job.title, whenText(i.startsAt, i.timeZone)], open: `/app/my-interviews/${encodeURIComponent(i.id)}` })),
      toGive.length,
      "/app/my-interviews"
    ),
    ...todo("review", performance, reviewReads, [...own, ...ofTeam], own.length + teamTotal, teamTotal > Math.min(ofTeam.length, HR_PERF_PAGE_SIZE) ? "/app/team/reviews" : "/app/my-reviews"),
    ...todo("task", status, tasksOn ? [tasks] : [], myTasks, myTasks.length, "/app/my-work#hr-tasks")
  ];
  return { sources, checking: status.isLoading || hiring.isLoading || performance.isLoading };
}
