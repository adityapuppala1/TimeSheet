/** The brief, reminder drafts and questions (programme phase 9 D20, D21): what goes to services/hr-insights-ai/, and what comes back with its links. */
import {
  HR_REPORTS,
  hrAskInputSchema,
  hrBriefInputSchema,
  hrInsightFactText,
  type HrAskAnswer,
  type HrBrief,
  type HrInsightDashboard,
  type HrInsightFact,
  type HrInsightFactCode,
  type HrReminderDrafts,
  type HrReportKey,
  type HrReportView
} from "@timesheet/shared";
import { AppError } from "../../middleware/error.js";
import { askAboutPage, assertBriefOn, assertQuestionsOn, draftReminders, writeBrief } from "../hr-insights-ai/index.js";
import type { HrAskRow, HrBriefFact } from "../hr-insights-prompts.js";
import { dashboardLines, getHrInsightDashboard } from "./dashboard.js";
import { loadHrInsightFacts } from "./facts.js";
import { countReminded, isRemindCode } from "./reminders.js";
import { assertReport } from "./reports/access.js";
import { buildHrReport } from "./reports/reports.service.js";
import { readsHr, reportNotFound, type InsightViewer } from "./viewer.js";

const DRAFTS = 3;
const ASK_ROWS = 100;
const NOT_THERE = "The figures on this page do not answer this.";
const factOf = (f: HrInsightFact): HrBriefFact => ({ code: f.code, text: hrInsightFactText(f), count: f.count, due: f.due });

/** The route has checked hr:view. */
export async function writeHrBrief(viewer: InsightViewer, body: unknown): Promise<HrBrief> {
  hrBriefInputSchema.parse(body);
  await assertBriefOn();
  const { facts } = await loadHrInsightFacts(viewer);
  const points = facts.length === 0 ? [] : await writeBrief(facts.map(factOf), viewer.id);
  return { points: points.map((p) => ({ code: p.code as HrInsightFactCode, text: p.text, link: facts.find((f) => f.code === p.code)!.link })), writtenAt: new Date().toISOString() };
}

/** The route has checked hr:manage. */
export async function draftHrReminders(viewer: InsightViewer, body: unknown): Promise<HrReminderDrafts> {
  hrBriefInputSchema.parse(body);
  await assertBriefOn();
  const { facts } = await loadHrInsightFacts(viewer);
  const counted = await Promise.all(facts.filter((f) => f.canRemind).map(async (fact) => ({ fact, people: isRemindCode(fact.code) ? await countReminded(viewer, fact.code) : 0 })));
  const chosen = counted.filter((c) => c.people > 0).slice(0, DRAFTS);
  if (chosen.length === 0) return { items: [] };
  const drafts = await draftReminders(chosen.map((c) => factOf(c.fact)), viewer.id);
  return { items: drafts.map((d) => ({ code: d.code as HrInsightFactCode, text: d.text, people: chosen.find((c) => c.fact.code === d.code)!.people })) };
}

/* ---------- Questions ---------- */

interface AskedPage {
  title: string;
  rows: Array<HrAskRow & { link: string | null }>;
}
const shown = (value: string | number | null) => (value === null ? "no value" : String(value));

function dashboardPage(d: HrInsightDashboard): AskedPage {
  // Never attrition or ratings (D21).
  const lines = dashboardLines({ ...d, attrition: null, ratings: null });
  const linkOf = new Map(d.attention.map((f) => [hrInsightFactText(f), f.link]));
  return {
    title: `HR dashboard, ${d.period.label.toLowerCase()}, ${d.period.from} to ${d.period.to}`,
    rows: lines.map(([card, label, value]) => ({ label: `${card}: ${label}`, name: `${card}, ${label}`, figures: `Value: ${shown(value)}`, link: linkOf.get(label) ?? null }))
  };
}
function reportPage(view: HrReportView): AskedPage {
  const { label } = HR_REPORTS[view.key];
  const page = `/app/people/reports/${view.key}`;
  return {
    title: view.periodText === null ? label : `${label}, ${view.periodText}`,
    rows: [
      ...view.summary.map((s) => ({ label: s.label, name: s.label, figures: `Value: ${shown(s.value)}`, link: page })),
      ...view.rows.map((r) => {
        // The first cell says what the row is about; all others are its figures.
        const [name, ...figures] = view.columns.map((c, i) => `${c.label}: ${shown(r.cells[i] ?? null)}`);
        return { label: shown(r.cells[0] ?? null), name, figures: figures.join("; "), link: r.link ?? page };
      })
    ]
  };
}

async function loadPage(viewer: InsightViewer, about: "DASHBOARD" | HrReportKey, period: string | undefined, filters: object | undefined): Promise<AskedPage> {
  if (about === "DASHBOARD") return dashboardPage(await getHrInsightDashboard(viewer, period === undefined ? {} : { period }));
  return reportPage(await buildHrReport(viewer, about, filters ?? {}));
}

/** Loads the page again for the caller; what they see is all the model gets. The question is kept nowhere. */
export async function askHrInsights(viewer: InsightViewer, body: unknown): Promise<HrAskAnswer> {
  const { about, period, filters, question } = hrAskInputSchema.parse(body);
  if (about === "DASHBOARD") {
    if (!readsHr(viewer)) throw reportNotFound();
  } else {
    await assertReport(viewer, about);
    if (!HR_REPORTS[about].askable) throw new AppError(422, "Questions about this report are not possible. Read the figures on the page.", { code: "HR_ASK_NOT_HERE" });
  }
  await assertQuestionsOn();
  const page = await loadPage(viewer, about, period, filters);
  const rows = page.rows.slice(0, ASK_ROWS);
  const answer = await askAboutPage(page.title, question, rows, viewer.id);
  if (!answer.found) return { found: false, answer: NOT_THERE, sources: [] };
  return { found: true, answer: answer.answer, sources: answer.rows.map((i) => ({ label: rows[i].label, link: rows[i].link })) };
}
