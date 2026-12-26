/** Who may open which report (programme phase 9 D2, D11): each follows the rule of the page its numbers come from. Nobody else learns that it exists. */
import { permissions, type HrmsModule, type HrReportKey } from "@timesheet/shared";
import { may } from "../../hr-approval-requests/views.js";
import { prisma } from "../../../config/prisma.js";
import { mayReadHrAssets } from "../../hr-assets/access.js";
import { getHrAssetSettings } from "../../hr-assets/settings.js";
import { claimViewerOf } from "../../hr-expenses/access.js";
import { getHrExpenseSettings } from "../../hr-expenses/settings.js";
import { worksOnCategory } from "../../hr-helpdesk/access.js";
import { getHrHelpdeskSettings } from "../../hr-helpdesk/settings.js";
import { getHrmsStatus } from "../../hrms-settings.service.js";
import { once, readsHr, reportNotFound, type InsightViewer } from "../viewer.js";

/** What the rules read, once, however many reports or people are asked about. */
export interface AccessReads {
  assets: () => ReturnType<typeof getHrAssetSettings>;
  expenses: () => ReturnType<typeof getHrExpenseSettings>;
  helpdesk: () => ReturnType<typeof getHrHelpdeskSettings>;
  /** Everybody who was given a case. */
  assignees: () => Promise<ReadonlySet<string>>;
}
export const accessReads = (): AccessReads => ({
  assets: once(() => getHrAssetSettings()),
  expenses: once(() => getHrExpenseSettings()),
  helpdesk: once(() => getHrHelpdeskSettings()),
  assignees: once(async () => {
    const rows = await prisma.hrCase.findMany({ where: { assigneeId: { not: null }, erasedAt: null }, distinct: ["assigneeId"], select: { assigneeId: true } });
    return new Set(rows.flatMap((r) => r.assigneeId ?? []));
  })
});

type Scope = "ALL" | "OWN" | null;
interface Rule {
  module: HrmsModule;
  scopeOf: (viewer: InsightViewer, reads: AccessReads) => Promise<Scope>;
}
const orNull = (allowed: boolean): Scope => (allowed ? "ALL" : null);
const forHr = async (viewer: InsightViewer) => orNull(readsHr(viewer));
/** contactHrJobs: all jobs with hr:view, or with both hiring keys; else the caller's own. */
async function forHiring(viewer: InsightViewer): Promise<Scope> {
  if (readsHr(viewer)) return "ALL";
  if (!may(viewer, permissions.HR_HIRING)) return null;
  return may(viewer, permissions.HR_CONFIG) ? "ALL" : "OWN";
}
/** isOnDesk: works on a category, or was given a case. */
async function forDesk(viewer: InsightViewer, reads: AccessReads): Promise<Scope> {
  const { categories } = await reads.helpdesk();
  if (!categories.some((c) => worksOnCategory(viewer, c)) && !(await reads.assignees()).has(viewer.id)) return null;
  return may(viewer, permissions.HR_CONFIG) ? "ALL" : "OWN";
}
async function forClaims(viewer: InsightViewer, reads: AccessReads): Promise<Scope> {
  const { seesAll, pays } = await claimViewerOf(viewer, await reads.expenses());
  return orNull(seesAll || pays);
}
const HIRING: Rule = { module: "hiring", scopeOf: forHiring };

const RULES: Record<HrReportKey, Rule> = {
  HEADCOUNT: { module: "core", scopeOf: forHr },
  JOINERS_LEAVERS: { module: "core", scopeOf: forHr },
  VACANCIES: { module: "positions", scopeOf: forHr },
  HIRING_FUNNEL: HIRING,
  TIME_TO_FILL: HIRING,
  SOURCES: HIRING,
  GOALS_REVIEWS: { module: "performance", scopeOf: forHr },
  RATINGS: { module: "performance", scopeOf: forHr },
  CASES: { module: "helpdesk", scopeOf: forDesk },
  ASSETS: { module: "assets", scopeOf: async (viewer, reads) => orNull(mayReadHrAssets(viewer, await reads.assets())) },
  EXPENSES: { module: "expenses", scopeOf: forClaims },
  TRAINING: { module: "training", scopeOf: forHr },
  ATTRITION: { module: "offboarding", scopeOf: forHr },
  SETTLEMENTS: { module: "offboarding", scopeOf: forHr }
};

export interface ReportGrant {
  ownOnly: boolean;
  moduleOff: boolean;
}
/** null: this person may not open it. */
export type GrantOf = (key: HrReportKey) => Promise<ReportGrant | null>;
export function reportGrants(viewer: InsightViewer): GrantOf {
  const [status, reads] = [once(getHrmsStatus), accessReads()];
  return async (key) => {
    const { module, scopeOf } = RULES[key];
    const scope = await scopeOf(viewer, reads);
    if (scope === null) return null;
    return { ownOnly: scope === "OWN", moduleOff: !(await status()).enabled[module] };
  };
}
export const mayOpenReport = async (viewer: InsightViewer, key: HrReportKey, reads: AccessReads): Promise<boolean> => (await RULES[key].scopeOf(viewer, reads)) !== null;
export async function assertReport(viewer: InsightViewer, key: HrReportKey): Promise<ReportGrant> {
  const grant = await reportGrants(viewer)(key);
  if (!grant) throw reportNotFound();
  return grant;
}
