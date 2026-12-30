/**
 * `hr.help_update` is the one notice for ordinary HR cases, private reports and committee changes. No query behind the Email templates
 * page may count or list its mails, in a total either: the burst of a private report would show there.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({
  emailLog: { groupBy: vi.fn(async (_q: unknown) => []), count: vi.fn(async (_q: unknown) => 0), findMany: vi.fn(async (_q: unknown) => []) },
  $queryRaw: vi.fn(async (..._q: unknown[]) => [])
}));
vi.mock("../../src/config/prisma.js", () => ({ prisma: db }));

const analytics = await import("../../src/services/email-analytics.service.js");

const HIDDEN = { template: { notIn: ["hr.help_update", "hr.survey", "buddy.report", "buddy.investigation", "buddy.mentions", "buddy.private_device"] } };
type Query = { where?: { template?: { in?: string[] }; status?: string; createdAt?: { gte: Date; lt?: Date } } };
const modelQueries = () => [...db.emailLog.groupBy.mock.calls, ...db.emailLog.count.mock.calls, ...db.emailLog.findMany.mock.calls].map(([q]) => q as Query);
/** The text of a raw query with its values put back in, nested pieces too. */
function sqlOf(call: unknown[]): string {
  const [strings, ...values] = call as [readonly string[], ...unknown[]];
  const text = (v: unknown): string => (typeof v === "object" && v !== null && "strings" in v ? sqlOf([(v as { strings: string[] }).strings, ...(v as unknown as { values: unknown[] }).values]) : String(v));
  return strings.map((s, i) => s + (i < values.length ? text(values[i]) : "")).join("");
}

beforeEach(() => vi.clearAllMocks());

describe("the mails of private reports in the email statistics", () => {
  it.each([
    ["the overview", () => analytics.getEmailAnalytics(), 3, 1],
    ["all templates", () => analytics.getEmailTemplateBreakdown(), 3, 0],
    ["templates in a range", () => analytics.getEmailTemplateBreakdown("2027-01-01", "2027-01-02"), 3, 0],
    ["one day by the hour", () => analytics.getEmailHourlyBreakdown("2027-01-01"), 0, 1],
    ["domains", () => analytics.getEmailDomainStats(), 1, 3]
  ])("%s: every query leaves them out", async (_name, read, models, raws) => {
    await read();
    expect(modelQueries()).toHaveLength(models);
    for (const q of modelQueries()) expect(q.where).toMatchObject(HIDDEN);
    expect(db.$queryRaw.mock.calls).toHaveLength(raws);
    for (const call of db.$queryRaw.mock.calls) expect(sqlOf(call)).toContain("template NOT IN (hr.help_update,hr.survey,buddy.report,buddy.investigation,buddy.mentions,buddy.private_device)");
  });

  it("failures: none is counted, listed or hinted at", async () => {
    const shown = await analytics.getEmailFailureBreakdown(7);
    expect(Object.keys(shown).sort()).toEqual(["reasons", "sampledFailures", "since", "totalFailures", "windowDays"]);
    expect(modelQueries().length).toBeGreaterThan(0);
    for (const q of modelQueries()) expect(q.where).toMatchObject(HIDDEN);
  });
});
