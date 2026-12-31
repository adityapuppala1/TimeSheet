/**
 * The inboxes behind My approvals, as one list per source. My approvals draws them; "Your team now" on My team adds up
 * their totals, so both show the same number. No new authority: the same reads and the same decision routes.
 */
import { useQuery } from "@tanstack/react-query";
import { permissions } from "@timesheet/shared";
import { overtimeWeekLine } from "./attendance/Overtime";
import { compOffLine } from "./attendance/CompOff";
import { todayKey } from "./attendance/attendance-ui";
import { useChainApprovals } from "./people/useChainApprovals";
import { usePerfApprovals } from "./performance/usePerfApprovals";
import type { useTimesheetDecision } from "./useTimesheetDecision";
import { addDayKeys } from "../lib/attendance-calendar";
import { decidesAsLine } from "../lib/decides-as";
import { wfhRangeLine } from "../lib/hr-ui";
import { overlapLine } from "../lib/leave-ui";
import { approverSources, type ApprovalDecision as Decision, type ApprovalRow as Row, type ApprovalSource as Source, type ApprovalType } from "../lib/my-approvals";
import { markLabels, reviewMarks } from "../lib/review-marks";
import { runInBackground } from "../lib/run-in-background";
import { useChangesOn } from "../lib/use-changes-on";
import { changeApi, timesheetApi, type ChangeRow } from "../services/api";
import { MY_TODAY_QUERY_KEY, attendanceApi, hrPolicyApi, overtimeApi, regularizationApi } from "../services/attendance-api";
import { HR_STATUS_KEY, hrApi, hrApprovalsApi, wfhApi } from "../services/hr-api";
import { LEAVE_STATUS_KEY, compOffApi, leaveApi } from "../services/leave-api";
import { useAuthStore } from "../store/auth";
import { moduleAllowed } from "../lib/module-access";

const TEAM_APPROVALS = "/app/attendance/team?view=approvals";
/** The same keys the Attendance inboxes and the sidebar badge use. */
const LEAVE_INBOX = ["leave", "inbox", "PENDING"] as const;
const COMP_OFF_INBOX = ["leave", "comp-off", "inbox"] as const;
const CORRECTIONS = ["attendance", "regularizations"] as const;
const OVERTIME = ["attendance", "overtime"] as const;
const WFH = ["attendance", "wfh"] as const;
const POLL = { staleTime: 30_000, retry: false } as const;

const day = (key: string) => new Date(`${key}T12:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" });
const span = (from: string, to: string) => (from === to ? day(from) : `${day(from)} to ${day(to)}`);
const clock = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" }) : "no punch-out");

/** A change is decided on its own page, after its plans have been read. */
const changeRow = (c: ChangeRow): Row => ({
  key: `change-${c.id}`,
  type: "change",
  name: c.ticket.reporter?.name ?? "Someone",
  subject: c.changeKey,
  since: c.submittedAt,
  details: [c.ticket.title, c.ticket.project?.name],
  open: `/app/changes/${c.id}`
});

type Actions = (name: string, decision: Decision) => { approve: () => void; reject: () => void };
type TimesheetActions = Pick<ReturnType<typeof useTimesheetDecision>, "requestApprove" | "requestReject">;

/** A list asked with its switch unknown is shown once it has answered, unless the answer is "off". */
const listed = (switchKnown: boolean, q: { data?: { off?: boolean }; isError: boolean }) => !q.data?.off && (switchKnown || q.data !== undefined || q.isError);

/** Which of the two punch-status lists to ask for. Without punch-in the switches are unknown, so the list itself is asked. */
function queuesToAsk(has: (key: string) => boolean, team: boolean, today: Awaited<ReturnType<typeof attendanceApi.myToday>> | undefined) {
  const punch = has("attendance.punch");
  const claims = today?.overtime;
  return {
    askCorrections: team && has("attendance.corrections") && (!punch || Boolean(today?.regularization?.enabled)),
    askOvertime: team && has("attendance.overtime") && (!punch || Boolean(claims?.enabled && claims.requireApproval))
  };
}

export function useApprovalSources(actions: Actions, timesheet: TimesheetActions): { sources: Source[]; leaveOn: boolean } {
  const user = useAuthStore((s) => s.user);
  const signedIn = Boolean(user);
  const has = (key: string) => moduleAllowed(user, key);
  const may = approverSources(user);
  const chains = useChainApprovals();
  const goalSheets = usePerfApprovals();
  const changesModule = useChangesOn();

  // Module switches. The same cached reads the sidebar and the Attendance page use.
  const leaveStatus = useQuery({ queryKey: LEAVE_STATUS_KEY, queryFn: leaveApi.status, enabled: signedIn && may.team, ...POLL });
  const today = useQuery({ queryKey: MY_TODAY_QUERY_KEY, queryFn: attendanceApi.myToday, enabled: signedIn && may.team && has("attendance.punch"), ...POLL });
  const attendanceHr = useQuery({ queryKey: ["attendance", "hr", "status"], queryFn: hrPolicyApi.status, enabled: signedIn && may.team, ...POLL });
  const people = useQuery({ queryKey: HR_STATUS_KEY, queryFn: hrApi.status, enabled: signedIn && may.hr, ...POLL });

  const leaveOn = may.team && has("leave.approvals") && Boolean(leaveStatus.data?.enabled);
  const compOffOn = leaveOn && has("leave.comp_off") && Boolean(leaveStatus.data?.compOffEnabled);
  const punch = has("attendance.punch");
  const { askCorrections, askOvertime } = queuesToAsk(has, may.team, today.data);
  const wfhOn = may.team && has("leave.wfh") && Boolean(attendanceHr.data?.wfhEnabled);
  const hrOn = may.hr && has("hr_approvals") && Boolean((people.data?.entitled.core && people.data.enabled.core) || people.data?.hasChangeRequests);

  const timesheets = useQuery({ queryKey: ["timesheets", "approval-queue", { status: "SUBMITTED", page: 1, pageSize: 100 }], queryFn: () => timesheetApi.approvalQueue({ status: "SUBMITTED", page: 1, pageSize: 100 }), enabled: may.timesheets, ...POLL });
  const leave = useQuery({ queryKey: LEAVE_INBOX, queryFn: () => leaveApi.inbox("PENDING"), enabled: leaveOn, ...POLL });
  const horizon = addDayKeys(todayKey(), 92);
  const team = useQuery({ queryKey: ["leave", "team", todayKey(), horizon], queryFn: () => leaveApi.team(todayKey(), horizon), enabled: leaveOn && has("leave.who_is_off"), ...POLL });
  const compOff = useQuery({ queryKey: COMP_OFF_INBOX, queryFn: compOffApi.inbox, enabled: compOffOn, ...POLL });
  const corrections = useQuery({ queryKey: [...CORRECTIONS, "inbox"], queryFn: regularizationApi.inbox, enabled: askCorrections, ...POLL });
  const correctionsOn = askCorrections && listed(punch, corrections);
  const overtime = useQuery({ queryKey: [...OVERTIME, "inbox"], queryFn: overtimeApi.inbox, enabled: askOvertime, ...POLL });
  const overtimeOn = askOvertime && listed(punch, overtime);
  const wfh = useQuery({ queryKey: [...WFH, "inbox"], queryFn: wfhApi.inbox, enabled: wfhOn, ...POLL });
  // Its own key: the HR inbox caches the same scope as an infinite list. ["hr","approvals"] still refreshes both.
  const hr = useQuery({ queryKey: ["hr", "approvals", "waiting", "my-approvals"], queryFn: () => hrApprovalsApi.list("waiting"), enabled: hrOn, ...POLL });

  const changesOn = Boolean(changesModule && user?.permissions.includes(permissions.CHANGES_APPROVE));
  const changes = useQuery({ queryKey: ["changes", "awaiting-me"], queryFn: () => changeApi.list({ awaitingMe: true }), enabled: changesOn, ...POLL });

  /** A source is listed once its switch says on; while the switch itself is loading or failed, it says so. */
  const source = (type: ApprovalType, on: boolean, gate: { isLoading: boolean; isError: boolean; error: unknown; refetch: () => Promise<unknown> } | null, q: { isLoading: boolean; isError: boolean; error: unknown; refetch: () => Promise<unknown> }, rows: Row[], total: number, moreAt: string): Source[] => {
    const gateFailed = Boolean(gate?.isError);
    if (!on && !gateFailed && !gate?.isLoading) return [];
    const failing = gateFailed ? gate! : q;
    return [{ type, rows, total, moreAt, loading: Boolean(gate?.isLoading) || (on && q.isLoading), error: gateFailed || q.isError ? (failing.error ?? true) : null, retry: () => runInBackground(failing.refetch()) }];
  };

  const sources: Source[] = [
    ...source(
      "timesheet",
      may.timesheets,
      null,
      timesheets,
      (timesheets.data?.items ?? []).map((t) => ({
        key: `timesheet-${t.id}`,
        type: "timesheet" as const,
        name: t.user?.name ?? "Someone",
        avatarUrl: t.user?.avatarUrl,
        subject: day(t.workDate.slice(0, 10)),
        since: t.submittedAt,
        details: [`${Number(t.totalHours)} h`, t.project?.name, t.activityType, ...markLabels(reviewMarks(t))],
        flags: reviewMarks(t).flags,
        flagsUnknown: reviewMarks(t).unknown,
        open: "/app/approvals",
        approve: () => timesheet.requestApprove(t),
        reject: () => timesheet.requestReject(t)
      })),
      timesheets.data?.total ?? 0,
      "/app/approvals"
    ),
    ...(may.team
      ? [
          ...source(
            "leave",
            leaveOn,
            leaveStatus,
            leave,
            (leave.data?.items ?? []).map((r) => ({
              key: `leave-${r.id}`,
              type: "leave" as const,
              name: r.user?.name ?? "Someone",
              avatarUrl: r.user?.avatarUrl,
              subject: span(r.startDate, r.endDate),
              since: r.createdAt,
              flags: [overlapLine(r, team.data ?? []), r.shortNotice && "Short notice"],
              details: [`${r.days} ${r.days === 1 ? "day" : "days"}, ${r.leaveType.name}`, r.reason?.trim() && `“${r.reason.trim()}”`, overlapLine(r, team.data ?? []), r.shortNotice && "Short notice", r.attachment && "Document attached", decidesAsLine(r)],
              open: TEAM_APPROVALS,
              ...actions(r.user?.name ?? "Someone", { what: "Leave", run: (d, note) => leaveApi.decide(r.id, d, note), refresh: [["leave", "inbox"], ["leave", "team"]] })
            })),
            leave.data?.total ?? 0,
            TEAM_APPROVALS
          ),
          ...source(
            "compoff",
            compOffOn,
            null,
            compOff,
            (compOff.data?.items ?? []).map((r) => ({
              key: `compoff-${r.id}`,
              type: "compoff" as const,
              name: r.user?.name ?? "Someone",
              subject: day(r.workDate),
              since: r.createdAt,
              details: [compOffLine(r), r.reason && `“${r.reason}”`, decidesAsLine(r)],
              open: TEAM_APPROVALS,
              ...actions(r.user?.name ?? "Someone", { what: "Comp-off", run: (d, note) => compOffApi.decide(r.id, d, note), refresh: [["leave", "comp-off"], ["leave", "inbox"], ["leave", "balances"]] })
            })),
            compOff.data?.total ?? 0,
            TEAM_APPROVALS
          ),
          ...source(
            "correction",
            correctionsOn,
            today,
            corrections,
            (corrections.data?.items ?? []).map((r) => ({
              key: `correction-${r.id}`,
              type: "correction" as const,
              name: r.user?.name ?? "Someone",
              subject: day(r.workDate),
              since: r.createdAt,
              details: [`Asks for in ${clock(r.punchInAt)}, out ${clock(r.punchOutAt)}`, r.originalPunchInAt ? `Recorded in ${clock(r.originalPunchInAt)}, out ${clock(r.originalPunchOutAt)}` : "No punch recorded", r.reason && `“${r.reason}”`, decidesAsLine(r)],
              open: TEAM_APPROVALS,
              ...actions(r.user?.name ?? "Someone", { what: "Correction", run: (d, note) => regularizationApi.decide(r.id, d, note), refresh: [CORRECTIONS, ["attendance", "me"], ["attendance", "day-grid"], MY_TODAY_QUERY_KEY] })
            })),
            corrections.data?.total ?? 0,
            TEAM_APPROVALS
          ),
          ...source(
            "overtime",
            overtimeOn,
            null,
            overtime,
            (overtime.data?.items ?? []).map((r) => ({
              key: `overtime-${r.id}`,
              type: "overtime" as const,
              name: r.user?.name ?? "Someone",
              subject: `Week of ${day(r.weekStart)}`,
              since: r.createdAt,
              details: [overtimeWeekLine({ ...r, overtimeHours: r.hours }), decidesAsLine(r)],
              open: TEAM_APPROVALS,
              ...actions(r.user?.name ?? "Someone", { what: "Overtime", run: (d, note) => overtimeApi.decide(r.id, d, note), refresh: [OVERTIME] })
            })),
            overtime.data?.total ?? 0,
            TEAM_APPROVALS
          ),
          ...source(
            "wfh",
            wfhOn,
            attendanceHr,
            wfh,
            (wfh.data?.items ?? []).map((r) => ({
              key: `wfh-${r.id}`,
              type: "wfh" as const,
              name: r.user?.name ?? "Someone",
              avatarUrl: r.user?.avatarUrl,
              subject: span(r.startDate, r.endDate),
              since: r.createdAt,
              flags: [r.overQuota && "Over quota"],
              details: [wfhRangeLine(r), `${r.quarter}: ${r.quarterUsed} of ${r.quota} approved days used`, r.overQuota && "Over quota", r.reason && `“${r.reason}”`, decidesAsLine(r)],
              open: TEAM_APPROVALS,
              ...actions(r.user?.name ?? "Someone", { what: "Work from home", run: (d, note) => wfhApi.decide(r.id, d, note), refresh: [WFH] })
            })),
            wfh.data?.total ?? 0,
            TEAM_APPROVALS
          )
        ]
      : []),
    ...(may.hr
      ? source(
          "hr",
          hrOn,
          people,
          hr,
          (hr.data?.items ?? []).map((r) => ({
            key: `hr-${r.id}`,
            type: "hr" as const,
            name: r.scope === "workspace" ? r.maker.name : r.subject.name,
            subject: r.fieldLabel,
            since: r.createdAt,
            details: [`Asked by ${r.maker.name}`, r.reason, !r.canDecide && r.blockedReason],
            open: `/app/people/approvals?id=${encodeURIComponent(r.id)}`
          })),
          hr.data?.counts.waiting ?? 0,
          "/app/people/approvals"
        )
      : []),
    ...source("change", changesOn, null, changes, (changes.data ?? []).map(changeRow), changes.data?.length ?? 0, "/app/changes"),
    ...chains(actions),
    ...goalSheets
  ];

  return { sources, leaveOn };
}
