/** Places that name a leaver and are changed where they live (programme phase 8 D11). Read only: labels say what and how many, never a title. */
import type { Prisma } from "@prisma/client";
import { canChangeHrSettings, HR_APPROVAL_CHAIN_LABELS, permissions, type HrApprovalChainKind, type HrHandoverView } from "@timesheet/shared";
import { may } from "../hr-approval-requests/views.js";
import { getHrExitSettings, type HrExitActor } from "./settings.js";

type Tx = Prisma.TransactionClient;
type Named = HrHandoverView["namedIn"];

const listed = (json: unknown, id: string) => Array.isArray(json) && json.includes(id);
const some = (count: number, one: string, many: string) => (count === 1 ? one : `${count} ${many}`);

/** Where in Workspace settings > People (HR) somebody is named: the `section` of the page. */
interface SettingsPlace {
  label: string;
  section: "chains" | "exits" | "assets" | "expenses" | "helpdesk";
}

async function settingsPlaces(db: Tx, id: string): Promise<SettingsPlace[]> {
  const chains = await db.hrApprovalChain.findMany({ select: { kind: true, steps: true, fallbackId: true } });
  const inChain = chains.filter((c) => c.fallbackId === id || (Array.isArray(c.steps) && c.steps.some((s) => (s as { personId?: unknown } | null)?.personId === id)));
  const exits = await getHrExitSettings(db);
  const assets = await db.hrAssetSettings.findFirst({ select: { keeperIds: true } });
  const expenses = await db.hrExpenseSettings.findFirst({ select: { payerIds: true } });
  const helpdesk = await db.hrHelpdeskSettings.findFirst({ select: { categories: true } });
  const categories = Array.isArray(helpdesk?.categories) ? (helpdesk.categories as Array<{ name?: string; ownerId?: unknown; escalateToId?: unknown; handlerIds?: unknown; archived?: unknown }>) : [];
  const helps = categories.filter((c) => c.archived !== true && (c.ownerId === id || c.escalateToId === id || listed(c.handlerIds, id)));
  return [
    ...inChain.map((c): SettingsPlace => ({ label: `Approval chain: ${HR_APPROVAL_CHAIN_LABELS[c.kind as HrApprovalChainKind] ?? c.kind}`, section: "chains" })),
    ...(exits.areas.some((a) => a.ownerIds.includes(id)) ? [{ label: "Clearance of leavers", section: "exits" as const }] : []),
    ...(listed(assets?.keeperIds, id) ? [{ label: "Keeper of the equipment", section: "assets" as const }] : []),
    ...(listed(expenses?.payerIds, id) ? [{ label: "Payer of expense claims", section: "expenses" as const }] : []),
    ...helps.map((c): SettingsPlace => ({ label: `Help desk: ${c.name ?? "a category"}`, section: "helpdesk" }))
  ];
}

export async function hrNamedIn(db: Tx, viewer: HrExitActor, id: string): Promise<Named> {
  const reads = may(viewer, permissions.HR_VIEW);
  const link = (allowed: boolean, to: string) => (allowed ? to : null);
  const departments = await db.hrDepartment.findMany({ where: { headId: id, archivedAt: null }, orderBy: { name: "asc" }, select: { name: true } });
  const settings = await settingsPlaces(db, id);
  const portfolios = await db.portfolio.count({ where: { ownerId: id, deletedAt: null, status: "ACTIVE" } });
  const goals = await db.goal.count({ where: { ownerId: id, deletedAt: null, status: "ACTIVE" } });
  const cycles = await db.hrPerfCycle.findMany({ where: { status: "OPEN" }, select: { id: true } });
  const reviews = await db.hrPerfEntry.count({ where: { reviewerId: id, cycleId: { in: cycles.map((c) => c.id) }, publishedAt: null, erasedAt: null } });
  const jobs = await db.hrJob.findMany({ where: { status: { in: ["DRAFT", "OPEN", "ON_HOLD"] }, OR: [{ recruiterId: id }, { hiringManagerId: id }] }, orderBy: { code: "asc" }, select: { code: true } });
  return [
    ...departments.map((d) => ({ label: `Head of ${d.name}`, link: link(reads, "/app/people/organisation") })),
    ...settings.map(({ label, section }) => ({ label, link: link(canChangeHrSettings(viewer), `/app/settings?tab=people&section=${section}`) })),
    ...(portfolios > 0 ? [{ label: some(portfolios, "Owner of a portfolio", "portfolios owned"), link: link(may(viewer, permissions.REPORTS_VIEW), "/app/portfolio") }] : []),
    ...(goals > 0 ? [{ label: some(goals, "Owner of a goal", "goals owned"), link: "/app/goals" }] : []),
    ...(reviews > 0 ? [{ label: some(reviews, "Reviewer of one person in an open review", "people to review in open reviews"), link: link(reads, "/app/people/performance") }] : []),
    ...jobs.map((j) => ({ label: `Recruiter or hiring manager of ${j.code}`, link: link(reads || may(viewer, permissions.HR_HIRING), "/app/hiring/jobs") }))
  ];
}
