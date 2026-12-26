/** The handover list as one reader may see it (programme phase 8 D11, D12): titles of tickets and projects they cannot open are not sent. */
import type { Prisma } from "@prisma/client";
import { HR_APPROVAL_CHAIN_LABELS, permissions, type HrApprovalChainKind, type HrHandoverKind, type HrHandoverRow, type HrHandoverView } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { may } from "../hr-approval-requests/views.js";
import { hrExitAiOn } from "../hr-organisation/ai-features.js";
import { hrOrgPersonOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { hrToday } from "../hr-positions/position-shared.js";
import { isHrmsModuleOn } from "../hrms-settings.service.js";
import { mayAssignToSomeProject } from "../project-assign.service.js";
import { ticketProjectScope } from "../ticket.service.js";
import { dayOf, leaverFacts, loadHandoverSight, momentDay, type ExitSight } from "./access.js";
import { handoverCounts, handoverLines, type HandoverLine } from "./handover-lines.js";
import { leavingPeople, suggestForProjects, type HrSuggestion } from "./handover-suggest.js";
import { hrNamedIn } from "./named-in.js";
import type { HrExitActor } from "./settings.js";

type Tx = Prisma.TransactionClient;

export const ADD_TO_PROJECT_FIRST = "Add them to the project first.";
export const WHO_PROJECT = "Somebody who runs the project adds them to it.";
export const WHO_REPORT = "An admin changes this in Users.";
export const WHO_APPROVAL = "HR Admin passes this request on.";

/** Which projects this reader may open, by the rule of the ticket pages. */
export async function openableProjects(viewer: HrExitActor): Promise<(projectId: string) => boolean> {
  const { unrestricted, projectIds } = await ticketProjectScope({ user: { id: viewer.id, role: viewer.role } });
  const visible = new Set(projectIds);
  return (projectId) => unrestricted || visible.has(projectId);
}

interface About {
  code: string | null;
  title: string | null;
  detail: string;
  link: string | null;
  suggested: HrSuggestion | null;
  /** Why the chosen person cannot take it from here. */
  why: string | null;
}
type Describe = (line: HandoverLine) => About;
const nothing: About = { code: null, title: null, detail: "", link: null, suggested: null, why: null };
const idsOf = (lines: readonly HandoverLine[], kind: HrHandoverKind) => lines.filter((l) => l.kind === kind).map((l) => l.itemId);
const priorityWords = (priority: string) => `${priority[0]}${priority.slice(1).toLowerCase()} priority`;

async function ticketsOf(db: Tx, viewer: HrExitActor, sight: ExitSight, lines: readonly HandoverLine[]): Promise<Describe> {
  const rows = await db.ticket.findMany({ where: { id: { in: idsOf(lines, "TICKET") } }, select: { id: true, key: true, title: true, priority: true, projectId: true, project: { select: { name: true } } } });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const opens = await openableProjects(viewer);
  const { members, best } = await suggestForProjects(db, sight.leaver.id, [...new Set(rows.map((r) => r.projectId))]);
  return ({ itemId, plan }) => {
    const t = byId.get(itemId);
    if (!t) return nothing;
    const owner = plan?.newOwnerId ?? null;
    const facts = { suggested: best.get(t.projectId) ?? null, why: owner !== null && !members.get(t.projectId)?.has(owner) ? ADD_TO_PROJECT_FIRST : null };
    // The key holds the project's code, so it goes with the title.
    if (!opens(t.projectId)) return { ...nothing, ...facts };
    return { code: t.key, title: t.title, detail: `${t.project.name}, ${priorityWords(t.priority)}`, link: `/app/tickets?open=${t.id}`, ...facts };
  };
}

async function projectsOf(db: Tx, viewer: HrExitActor, lines: readonly HandoverLine[]): Promise<Describe> {
  const rows = await db.project.findMany({ where: { id: { in: idsOf(lines, "PROJECT") } }, select: { id: true, code: true, name: true } });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const opens = await openableProjects(viewer);
  const manages = may(viewer, permissions.PROJECTS_MANAGE);
  const why = mayAssignToSomeProject(viewer.role) ? null : WHO_PROJECT;
  return ({ itemId }) => {
    const p = byId.get(itemId);
    if (!p || !opens(itemId)) return { ...nothing, why };
    return { ...nothing, code: p.code, title: p.name, link: manages ? "/app/projects" : null, why };
  };
}

async function reportsOf(db: Tx, viewer: HrExitActor, sight: ExitSight, lines: readonly HandoverLine[]): Promise<Describe> {
  const rows = await db.user.findMany({ where: { id: { in: idsOf(lines, "REPORT") } }, select: { id: true, name: true, designation: true } });
  const byId = new Map(rows.map((r) => [r.id, r]));
  const why = may(viewer, permissions.USERS_MANAGE) ? null : WHO_REPORT;
  const { managerId } = sight.leaver;
  return ({ itemId }) => {
    const r = byId.get(itemId);
    if (!r) return { ...nothing, why };
    return { code: null, title: r.name, detail: r.designation ?? "", link: sight.hr ? `/app/people/${r.id}` : null, suggested: managerId === null || managerId === r.id ? null : { id: managerId, why: "MANAGER" }, why };
  };
}

async function approvalsOf(db: Tx, viewer: HrExitActor, sight: ExitSight, lines: readonly HandoverLine[]): Promise<Describe> {
  const steps = await db.hrApprovalStep.findMany({ where: { id: { in: idsOf(lines, "APPROVAL") } }, select: { id: true, requestId: true } });
  const requests = await db.hrApprovalRequest.findMany({ where: { id: { in: steps.map((s) => s.requestId) } }, select: { id: true, kind: true } });
  const why = may(viewer, permissions.HR_CONFIG) ? null : WHO_APPROVAL;
  return ({ itemId }) => {
    const kind = requests.find((r) => r.id === steps.find((s) => s.id === itemId)?.requestId)?.kind;
    const title = kind === undefined ? null : (HR_APPROVAL_CHAIN_LABELS[kind as HrApprovalChainKind] ?? "Request");
    return { code: null, title, detail: "Waits for an answer", link: sight.self ? "/app/my-approvals" : null, suggested: sight.leaver.managerId === null ? null : { id: sight.leaver.managerId, why: "MANAGER" }, why };
  };
}

/** Who plans: the leaver, their manager, hr:manage. Who hands over: the last two. */
export const plansHandover = (sight: ExitSight) => sight.exit.erasedAt === null && (sight.self || sight.manager || sight.manages);
export const appliesHandover = (sight: ExitSight) => sight.exit.erasedAt === null && (sight.manager || sight.manages);

export async function handoverViewOf(db: Tx, viewer: HrExitActor, sight: ExitSight): Promise<HrHandoverView> {
  const { lines, more } = await handoverLines(db, sight.exit);
  const describe: Record<HrHandoverKind, Describe> = {
    TICKET: await ticketsOf(db, viewer, sight, lines),
    PROJECT: await projectsOf(db, viewer, lines),
    REPORT: await reportsOf(db, viewer, sight, lines),
    APPROVAL: await approvalsOf(db, viewer, sight, lines)
  };
  const described = lines.map((line) => ({ line, about: describe[line.kind](line) }));
  const people = await loadHrOrgPeople(db, described.flatMap(({ line, about }) => [about.suggested?.id ?? null, line.plan?.newOwnerId ?? null]));
  // Who else leaves is for HR to know.
  const leaving = sight.hr ? await leavingPeople(db, lines.flatMap((l) => l.plan?.newOwnerId ?? [])) : new Set<string>();
  const on = await isHrmsModuleOn("offboarding");
  const can = { plan: on && plansHandover(sight), apply: appliesHandover(sight) };
  const rows = described.map(({ line: { kind, itemId, plan, state }, about }): HrHandoverRow => {
    const active = state === "OPEN" || state === "PLANNED";
    // A finished line that is open again starts anew.
    const planned = state === "OPEN" && plan?.doneAt ? null : (plan?.newOwnerId ?? null);
    return {
      kind,
      itemId,
      seen: plan?.version ?? 0,
      code: about.code,
      title: about.title,
      detail: about.detail,
      link: about.link,
      suggested: active ? hrOrgPersonOf(people, about.suggested?.id ?? null) : null,
      suggestedWhy: active ? (about.suggested?.why ?? null) : null,
      newOwner: hrOrgPersonOf(people, planned),
      newOwnerLeaving: active && planned !== null && leaving.has(planned),
      note: plan?.note ?? "",
      state,
      doneAt: state === "DONE" && plan?.doneAt ? momentDay(plan.doneAt) : null,
      can: { plan: can.plan && active, apply: can.apply && state === "PLANNED" && about.why === null },
      why: active && can.apply ? about.why : null
    };
  });
  return {
    exitId: sight.exit.id,
    today: dayOf(hrToday()),
    lastWorkingDate: dayOf(sight.exit.lastWorkingDate),
    person: sight.person,
    ...(await leaverFacts(db, sight)),
    rows,
    more,
    counts: handoverCounts(lines),
    namedIn: await hrNamedIn(db, viewer, sight.leaver.id),
    can: { ...can, draft: can.plan && (await hrExitAiOn()).handover }
  };
}

export async function getExitHandover(viewer: HrExitActor, exitId: string): Promise<HrHandoverView> {
  return handoverViewOf(prisma, viewer, await loadHandoverSight(viewer, exitId));
}

