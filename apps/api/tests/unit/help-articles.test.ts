/**
 * The in-app manual's contracts — the ones that make it trustworthy rather than merely present.
 *
 * The article CONTENT is prose and no test can vouch for it. What a test CAN pin is the structure
 * the two consumers rely on: that role filtering actually hides the super-admin SOPs from an
 * employee (the Help page and the Ask AI tool both filter through these helpers, so one test covers
 * both surfaces), that search finds the obvious questions people will actually type, and that every
 * screenshot an article names is a file that exists — a manual with a broken image teaches the
 * reader to distrust the text beside it.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  HELP_ARTICLES,
  HELP_CATEGORIES,
  HR_PRIVATE_PROMISE,
  helpArticleVisible,
  searchHelpArticles,
  visibleHelpArticles
} from "@timesheet/shared";

describe("article structure", () => {
  it("has unique ids — they are anchors and the assistant's deep links", () => {
    const ids = HELP_ARTICLES.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("every article carries a category from the list, real steps and a where", () => {
    for (const a of HELP_ARTICLES) {
      expect(HELP_CATEGORIES, a.id).toContain(a.category);
      expect(a.steps.length, a.id).toBeGreaterThan(0);
      expect(a.where.length, a.id).toBeGreaterThan(5);
      expect(a.keywords.length, a.id).toBeGreaterThan(2);
    }
  });

  it("every named screenshot exists on disk", () => {
    // The same twelve real captures the marketing pages use. `fileURLToPath`, not a string edit on
    // the href — the hand-rolled version of this passed on Windows and ENOENT'd on every CI runner.
    for (const a of HELP_ARTICLES) {
      if (!a.screenshot) continue;
      const full = fileURLToPath(new URL(`../../../web/public/product/${a.screenshot}`, import.meta.url));
      expect(() => readFileSync(full), `${a.id} names missing screenshot ${a.screenshot}`).not.toThrow();
    }
  });
});

describe("role filtering — the same predicate the Help page and the Ask AI tool use", () => {
  it("hides super-admin SOPs from an employee", () => {
    const employee = visibleHelpArticles("EMPLOYEE").map((a) => a.id);
    for (const gated of ["ai-settings", "sso-setup", "install-sop", "platform-admin", "billing-plans"]) {
      expect(employee, `employee should not see ${gated}`).not.toContain(gated);
    }
  });

  it("shows everyone the everyday flows", () => {
    const employee = visibleHelpArticles("EMPLOYEE").map((a) => a.id);
    for (const open of ["sign-in", "log-time", "raise-ticket", "raise-change", "ask-ai", "home-dashboard"]) {
      expect(employee).toContain(open);
    }
  });

  it("gives approvers the approval articles and the super admin everything", () => {
    expect(visibleHelpArticles("MANAGER").map((a) => a.id)).toContain("approve-timesheets");
    expect(visibleHelpArticles("SUPER_ADMIN", ["buddy"])).toHaveLength(HELP_ARTICLES.length);
  });

  it("treats an absent roles list as everyone — the deliberate default", () => {
    const open = HELP_ARTICLES.find((a) => !a.roles)!;
    for (const role of ["EMPLOYEE", "TEAM_LEAD", "MANAGER", "ADMIN", "SUPER_ADMIN", "HR", "HR_ADMIN"] as const) {
      expect(helpArticleVisible(open, role)).toBe(true);
    }
  });

  it("shows HR and HR_ADMIN every article an EMPLOYEE sees, and none of the super-admin SOPs", () => {
    const employee = visibleHelpArticles("EMPLOYEE").map((a) => a.id);
    for (const role of ["HR", "HR_ADMIN"] as const) {
      const ids = visibleHelpArticles(role).map((a) => a.id);
      expect(ids).toEqual(expect.arrayContaining(employee));
      for (const gated of ["ai-settings", "sso-setup", "install-sop", "platform-admin", "billing-plans"]) expect(ids).not.toContain(gated);
    }
  });
});

describe("articles about a part the workspace does not have", () => {
  it("leaves them out of the list and the search, whatever the role", () => {
    for (const role of ["EMPLOYEE", "SUPER_ADMIN"] as const) {
      expect(visibleHelpArticles(role).filter((a) => a.needs)).toEqual([]);
      expect(searchHelpArticles("sticker", role).map((a) => a.id)).not.toContain("buddy-stickers");
    }
    expect(searchHelpArticles("sticker", "EMPLOYEE", ["buddy"]).map((a) => a.id)).toContain("buddy-stickers");
  });

  it("every Buddy Chat article needs it, except how to switch it on, which super admins keep", () => {
    expect(HELP_ARTICLES.filter((a) => a.category === "Buddy Chat" && a.needs !== "buddy").map((a) => a.id)).toEqual(["buddy-setup"]);
    expect(visibleHelpArticles("SUPER_ADMIN").map((a) => a.id)).toContain("buddy-setup");
    expect(visibleHelpArticles("ADMIN").map((a) => a.id)).not.toContain("buddy-setup");
  });
});

describe("search — the questions people will actually type", () => {
  it.each([
    ["raise a ticket", "raise-ticket"],
    ["how do I log time", "log-time"],
    ["approve timesheet", "approve-timesheets"],
    ["change management", "raise-change"],
    ["install", "install-sop"],
    ["scim", "sso-setup"]
  ])("finds the right article first for %j", (query, expected) => {
    const results = searchHelpArticles(query, "SUPER_ADMIN");
    expect(results.length).toBeGreaterThan(0);
    expect(results[0].id).toBe(expected);
  });

  it("respects the role inside search, not just inside listing", () => {
    // An employee searching "install" must not get a SOP for a page they lack — this is the exact path
    // the Ask AI tool takes. Putting the app on their own phone is the one thing everybody can install.
    expect(searchHelpArticles("install SOP", "EMPLOYEE").map((a) => a.id)).toEqual(["install-app"]);
  });

  it("returns everything visible for an empty query — the Help page's resting state", () => {
    expect(searchHelpArticles("", "EMPLOYEE").length).toBe(visibleHelpArticles("EMPLOYEE").length);
  });

  it("returns nothing for gibberish rather than everything", () => {
    expect(searchHelpArticles("xyzzy quux", "SUPER_ADMIN")).toHaveLength(0);
  });
});

describe("People (HR) chapters", () => {
  const hr = HELP_ARTICLES.filter((a) => a.category === "People (HR)");
  const idsFor = (role: Parameters<typeof visibleHelpArticles>[0]) => new Set(visibleHelpArticles(role).map((a) => a.id));
  const everyone = ["hr-learn", "hr-my-benefits", "hr-my-profile", "hr-sensitive-change", "hr-my-documents", "hr-policies-ack", "hr-my-tasks", "hr-resign", "hr-download-my-data", "hr-my-payroll-days", "hr-hiring-requests", "hr-candidate-review", "hr-refer", "hr-my-interviews", "hr-my-goals", "hr-my-review", "hr-team-reviews", "hr-improvement-plans", "hr-ask-help", "hr-cases", "hr-private-report", "hr-expense-claim", "hr-expense-pay", "hr-my-equipment", "hr-equipment", "hr-leavers-clearance", "hr-handover", "hr-when-you-leave", "hr-my-pay", "hr-my-salary", "hr-my-tax"];
  const hrSet = ["hr-joiner-page", "hr-joiner-to-employee", "hr-joining-letters", "hr-directory", "hr-approvals", "hr-documents-verify", "hr-onboarding", "hr-checklists", "hr-probation-hr", "hr-exits", "hr-payroll", "hr-policy-library", "hr-organisation", "hr-positions", "hr-headcount-plan", "hr-jobs", "hr-interview-setup", "hr-offers", "hr-post-job-check-sign", "hr-review-cycles", "hr-settlement-letters", "hr-exit-numbers", "hr-pay-records", "hr-pay-reviews", "hr-salary-setup", "hr-salary-run", "hr-salary-approve", "hr-salary-changes", "hr-run-benefits", "hr-learning-write", "hr-dashboard", "hr-reports", "hr-tax-declarations"];
  const adminSet = ["hr-settings", "hr-templates", "hr-retention", "hr-access-log", "hr-numbering", "hr-approval-chains", "hr-ai-settings", "hr-careers-page", "hr-candidate-privacy", "hr-interview-offer-settings", "hr-connect-services", "hr-private-committee"];

  it("has all 92 articles", () => {
    expect(hr).toHaveLength(92);
  });

  it("an EMPLOYEE sees every everyone-HR article and no HR, HR-admin or super-admin one", () => {
    const ids = idsFor("EMPLOYEE");
    for (const id of everyone) expect(ids.has(id), id).toBe(true);
    for (const id of [...hrSet, ...adminSet, "hr-roles-setup", "hr-probation-review", "hr-team-resignations"]) expect(ids.has(id), id).toBe(false);
  });

  it("a MANAGER sees hr-probation-review and hr-team-resignations", () => {
    const ids = idsFor("MANAGER");
    expect(ids.has("hr-probation-review")).toBe(true);
    expect(ids.has("hr-team-resignations")).toBe(true);
    expect(ids.has("hr-directory")).toBe(false);
  });

  it("HR sees the HR set and not the HR-admin set", () => {
    const ids = idsFor("HR");
    for (const id of hrSet) expect(ids.has(id), id).toBe(true);
    for (const id of [...adminSet, "hr-roles-setup"]) expect(ids.has(id), id).toBe(false);
  });

  it("HR_ADMIN sees both sets", () => {
    const ids = idsFor("HR_ADMIN");
    for (const id of [...hrSet, ...adminSet]) expect(ids.has(id), id).toBe(true);
    expect(ids.has("hr-roles-setup")).toBe(false);
  });

  it("a RECRUITER sees the job, interview, offer and report articles and no HR or HR-admin one besides", () => {
    const ids = idsFor("RECRUITER");
    const theirs = ["hr-jobs", "hr-interview-setup", "hr-offers", "hr-post-job-check-sign", "hr-reports"];
    for (const id of theirs) expect(ids.has(id), id).toBe(true);
    for (const id of [...hrSet.filter((x) => !theirs.includes(x)), ...adminSet]) expect(ids.has(id), id).toBe(false);
  });

  it("only the super admin sees the roles setup", () => {
    expect(idsFor("SUPER_ADMIN").has("hr-roles-setup")).toBe(true);
  });

  it("every where starts with a real entry point", () => {
    const prefixes = ["My HR profile", "My work", "My team", "People >", "Hiring >", "Users", "Attendance >", "Workspace Settings >", "My interviews", "My goals", "My reviews", "Team reviews", "HR help", "My expenses", "Waiting for me", "My assets", "My pay", "My salary", "My tax", "Leavers", "Announcements", "Surveys", "My training", "Team training", "My benefits", "Learn,"];
    for (const a of hr) expect(prefixes.some((p) => a.where.startsWith(p)), a.id).toBe(true);
  });

  it("states the private-report promise and its limits, and never that only the committee can read it", () => {
    const notes = HELP_ARTICLES.find((a) => a.id === "hr-private-report")!.notes!;
    for (const line of HR_PRIVATE_PROMISE.slice(1, 2)) expect(notes).toContain(line);
    expect(notes).toContain("unless they are on the committee");
    expect(notes).toContain("No system can promise more than this");
    expect(notes).toContain("not anonymous");
  });

  it("names no screenshot", () => {
    for (const a of hr) expect(a.screenshot, a.id).toBeUndefined();
  });
});
