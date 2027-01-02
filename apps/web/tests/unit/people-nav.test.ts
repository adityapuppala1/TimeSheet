/** Task 8: the People nav section, its gates, and that the settings card is mounted in both places. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isVisible, nav, type NavItem } from "../../src/components/Sidebar";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const peopleItems = nav.filter((n) => n.section === "People" || n.section === "HR admin");
const find = (label: string) => peopleItems.find((n) => n.label === label)!;
const as = (role: string, permissions: string[]) => ({ role, permissions });
const HR = as("HR", ["hr:view", "hr:manage"]);
const HR_ADMIN = as("HR_ADMIN", ["hr:view", "hr:config", "hr:manage"]);
const ADMIN = as("ADMIN", ["users:manage", "reports:view"]);
const vis = (item: NavItem, user: ReturnType<typeof as>, hrms: { entitled: boolean; enabled: boolean; hasChangeRequests?: boolean; documents?: boolean; onboarding?: boolean }) =>
  isVisible(item, user, undefined, false, false, false, hrms);

describe("People nav", () => {
  it("HR approvals shows when core is on, or when hasChangeRequests is true with core off; hidden for a super admin of a workspace with neither (Review Focus 5)", () => {
    const item = find("HR approvals");
    expect(vis(item, HR, { entitled: true, enabled: true })).toBe(true);
    expect(vis(item, HR, { entitled: true, enabled: false, hasChangeRequests: true })).toBe(true);
    expect(vis(item, HR, { entitled: false, enabled: false, hasChangeRequests: true })).toBe(true);
    expect(vis(item, HR, { entitled: true, enabled: false, hasChangeRequests: false })).toBe(false);
    expect(vis(item, HR, { entitled: false, enabled: false })).toBe(false);
    expect(vis(item, ADMIN, { entitled: false, enabled: false, hasChangeRequests: true })).toBe(false);
    expect(vis(find("People directory"), HR, { entitled: true, enabled: false, hasChangeRequests: true })).toBe(false);
  });

  it("has no Learn for a client or a contractor", () => {
    const learn = (learner?: boolean) => isVisible(nav.find((n) => n.to === "/app/learning")!, HR, undefined, false, false, false, { entitled: true, enabled: true, learning: true, learner });
    expect([learn(), learn(true), learn(false)]).toEqual([true, true, false]);
  });

  it("People (daily work) and HR admin (setup) sit after Team, in that order, with the same paths as before", () => {
    const inSection = (s: string) => nav.filter((n) => n.section === s).map((n) => [n.label, n.to]);
    expect(inSection("People")).toEqual([["HR dashboard", "/app/people/dashboard"], ["Reports", "/app/people/reports"], ["People directory", "/app/people"], ["Organisation", "/app/people/organisation"], ["HR approvals", "/app/people/approvals"], ["HR documents", "/app/people/documents"], ["Onboarding", "/app/people/onboarding"], ["Exits", "/app/people/exits"], ["Pay records", "/app/people/pay"], ["Assets", "/app/people/assets"], ["Payroll", "/app/people/payroll"], ["Salary runs", "/app/people/salary"], ["Salary set-up", "/app/people/salary/setup"], ["Tax declarations", "/app/people/salary/declarations"], ["Salary files", "/app/people/salary/files"], ["Checklists", "/app/people/checklists"], ["Performance", "/app/people/performance"], ["Probation", "/app/people/probation"], ["Celebrations", "/app/celebrations"], ["HR announcements", "/app/people/announcements"], ["HR surveys", "/app/people/surveys"], ["Training register", "/app/people/training"], ["Learning courses", "/app/people/learning"], ["Benefits", "/app/people/benefits"], ["HR cases", "/app/people/cases"], ["Committee", "/app/hr-help/private"]]);
    expect(inSection("HR admin")).toEqual([["Document types", "/app/people/document-types"], ["Policy library", "/app/people/policies"], ["HR templates", "/app/people/templates"], ["Retention", "/app/people/retention"], ["Data access log", "/app/people/access-log"]]);
    const src = read("../../src/components/Sidebar.tsx");
    expect(src).toMatch(/SECTION_ORDER: NavSection\[\] = \["Work", "Plan", "My space", "Team", "People", "Hiring", "HR admin"/);
  });

  it("Requisitions follows the hiring access answer, not an hr:* key", () => {
    const item = nav.find((n) => n.label === "Requisitions")!;
    const state = { entitled: true, enabled: true };
    expect(item.section).toBe("Hiring");
    expect(isVisible(item, as("EMPLOYEE", []), undefined, false, false, false, { ...state, hiringMenu: true })).toBe(true);
    expect(isVisible(item, HR_ADMIN, undefined, false, false, false, state)).toBe(false);
  });

  it("Waiting for me shows to an employee who was asked to approve", () => {
    const mine = nav.find((n) => n.to === "/app/my-approvals")!;
    const state = { entitled: true, enabled: true };
    expect(isVisible(mine, as("EMPLOYEE", []), undefined, false, false, false, state)).toBe(false);
    expect(isVisible(mine, as("EMPLOYEE", []), undefined, false, false, false, { ...state, approvalsWaiting: true })).toBe(true);
  });

  it("Organisation shows to hr:view once core is entitled (reads stay open with the module off), never to ADMIN", () => {
    const item = find("Organisation");
    expect(vis(item, HR, { entitled: true, enabled: true })).toBe(true);
    expect(vis(item, HR, { entitled: true, enabled: false })).toBe(true);
    expect(vis(item, HR, { entitled: false, enabled: false })).toBe(false);
    expect(vis(item, ADMIN, { entitled: true, enabled: true })).toBe(false);
  });

  it("Waiting for me shows to the people the inboxes serve, and Approvals keeps its own gate", () => {
    const mine = nav.find((n) => n.to === "/app/my-approvals")!;
    const none = { entitled: false, enabled: false };
    expect(mine.section).toBe("Team");
    expect(vis(mine, as("MANAGER", []), none)).toBe(true);
    expect(vis(mine, as("CUSTOM", ["timesheets:approve"]), none)).toBe(true);
    expect(vis(mine, HR_ADMIN, none)).toBe(false);
    expect(vis(mine, as("HR", ["hr:view", "hr:approve"]), none)).toBe(true);
    expect(vis(mine, as("EMPLOYEE", ["timesheets:write"]), none)).toBe(false);
    expect(nav.find((n) => n.label === "Approvals")!.permission).toBe("timesheets:approve");
  });

  it("Data access log needs hr:config AND hr:view and the entitlement (shown with core off)", () => {
    const item = find("Data access log");
    expect(vis(item, HR_ADMIN, { entitled: true, enabled: false })).toBe(true);
    expect(vis(item, HR_ADMIN, { entitled: false, enabled: false })).toBe(false);
    expect(vis(item, HR, { entitled: true, enabled: true })).toBe(false);
    expect(vis(item, as("CUSTOM", ["hr:config"]), { entitled: true, enabled: true })).toBe(false);
    expect(vis(item, ADMIN, { entitled: true, enabled: true })).toBe(false);
  });

  it("hides every People entry while HRMS core is not entitled, whatever the permissions", () => {
    for (const item of peopleItems) expect(vis(item, HR_ADMIN, { entitled: false, enabled: false })).toBe(false);
  });

  it("shows People directory and HR approvals to hr:view only once core is entitled AND enabled", () => {
    for (const label of ["People directory", "HR approvals"]) {
      expect(vis(find(label), HR, { entitled: true, enabled: false })).toBe(false);
      expect(vis(find(label), HR, { entitled: true, enabled: true })).toBe(true);
    }
  });

  it("never shows People entries to an ADMIN, who holds no hr:* key", () => {
    for (const item of peopleItems) expect(vis(item, ADMIN, { entitled: true, enabled: true, documents: true })).toBe(false);
  });

  it("has no HR settings entry: they live in Workspace settings", () => {
    expect(nav.find((n) => n.label === "HR settings")).toBeUndefined();
  });

  it("shows Probation to admins and hr:manage while tracking is on, with People (HR) off too", () => {
    const item = find("Probation");
    const on = { entitled: false, enabled: false, probation: true };
    for (const user of [HR, HR_ADMIN, ADMIN, as("SUPER_ADMIN", [])]) expect(vis(item, user, on), user.role).toBe(true);
    for (const user of [as("MANAGER", []), as("EMPLOYEE", [])]) expect(vis(item, user, on), user.role).toBe(false);
    expect(vis(item, ADMIN, { ...on, probation: false })).toBe(false);
  });

  it("hides HR templates from HR (hr:view without hr:config)", () => {
    for (const label of ["HR templates"]) expect(vis(find(label), HR, { entitled: true, enabled: true })).toBe(false);
  });

  it("HR documents and Document types show to hr:view only when the plan includes documents, and stay reachable when the module is off", () => {
    for (const label of ["HR documents", "Document types"]) {
      const item = find(label);
      expect(vis(item, HR, { entitled: true, enabled: true, documents: true }), label).toBe(true);
      expect(vis(item, HR, { entitled: true, enabled: false, documents: true }), label).toBe(true);
      expect(vis(item, HR, { entitled: true, enabled: true, documents: false }), label).toBe(false);
      expect(vis(item, HR, { entitled: true, enabled: true }), label).toBe(false);
      expect(vis(item, ADMIN, { entitled: true, enabled: true, documents: true }), label).toBe(false);
    }
  });

  it("Checklists shows for hr:view when core and onboarding are entitled (on or switched off)", () => {
    const item = find("Checklists");
    expect(vis(item, HR, { entitled: true, enabled: true, onboarding: true })).toBe(true);
    expect(vis(item, HR, { entitled: true, enabled: false, onboarding: true })).toBe(true);
    expect(vis(item, HR, { entitled: true, enabled: true, onboarding: false })).toBe(false);
    expect(vis(item, HR, { entitled: true, enabled: true })).toBe(false);
    expect(vis(item, HR, { entitled: false, enabled: false, onboarding: true })).toBe(false);
    expect(vis(item, ADMIN, { entitled: true, enabled: true, onboarding: true })).toBe(false);
    expect(vis(item, as("CUSTOM", ["hr:config"]), { entitled: true, enabled: true, onboarding: true })).toBe(false);
  });

  it("HR templates shows for hr:config when core and onboarding are entitled (on or switched off)", () => {
    const item = find("HR templates");
    const CONFIG = as("CUSTOM", ["hr:config"]);
    expect(vis(item, CONFIG, { entitled: true, enabled: true, onboarding: true })).toBe(true);
    expect(vis(item, CONFIG, { entitled: true, enabled: false, onboarding: true })).toBe(true);
    expect(vis(item, CONFIG, { entitled: true, enabled: true, onboarding: false })).toBe(false);
    expect(vis(item, HR, { entitled: true, enabled: true, onboarding: true })).toBe(false);
  });

  it("Policy library shows for hr:view when core is enabled", () => {
    const item = find("Policy library");
    expect(vis(item, HR, { entitled: true, enabled: true })).toBe(true);
    expect(vis(item, HR, { entitled: true, enabled: false })).toBe(false);
    expect(vis(item, ADMIN, { entitled: true, enabled: true })).toBe(false);
    expect(vis(item, as("CUSTOM", ["hr:config"]), { entitled: true, enabled: true })).toBe(true);
    expect(vis(item, as("CUSTOM", ["reports:view"]), { entitled: true, enabled: true })).toBe(false);
  });

  it("the tour and other callers that pass no HRMS state never see People entries", () => {
    for (const item of peopleItems) expect(isVisible(item, HR_ADMIN)).toBe(false);
  });

  it("mounts HR settings in Workspace settings only, and keeps the old address as a redirect", () => {
    expect(read("../../src/pages/People.tsx")).not.toMatch(/<HrSettingsSections\b/);
    const ws = read("../../src/pages/WorkspaceSettings.tsx");
    expect(ws).toMatch(/<TabsTrigger value="people">People \(HR\)<\/TabsTrigger>/);
    expect(ws).toMatch(/<HrSettingsSections\b/);
    expect(read("../../src/components/people/HrSettingsSections.tsx")).toMatch(/<HrmsFields\b/);
    const app = read("../../src/App.tsx");
    for (const p of ["people", "people/approvals", "people/documents", "people/document-types", "people/policies", "people/organisation", "people/templates", "people/settings", "people/probation"]) expect(app).toContain(`path: "${p}"`);
    expect(app).toContain('{ path: "people/settings", element: <PeopleSettingsRedirect /> }');
  });

  it("Onboarding shows for hr:view when core and onboarding are entitled", () => {
    const item = find("Onboarding");
    expect(vis(item, HR, { entitled: true, enabled: true, onboarding: true })).toBe(true);
    expect(vis(item, HR, { entitled: true, enabled: true, onboarding: false })).toBe(false);
    expect(vis(item, HR, { entitled: false, enabled: false, onboarding: true })).toBe(false);
    expect(vis(item, ADMIN, { entitled: true, enabled: true, onboarding: true })).toBe(false);
    expect(item.to).toBe("/app/people/onboarding");
    expect(peopleItems.findIndex((n) => n.label === "Onboarding")).toBeLessThan(peopleItems.findIndex((n) => n.label === "Checklists"));
  });
});

describe("asset keepers", () => {
  it("see People > Assets without an hr:* key, and only that", () => {
    const keeper = as("EMPLOYEE", []);
    const state = { entitled: true, enabled: true, assets: true, assetKeeper: true };
    expect(vis(find("Assets"), keeper, state)).toBe(true);
    expect(vis(find("Assets"), keeper, { ...state, assetKeeper: false })).toBe(false);
    expect(vis(find("Exits"), keeper, state)).toBe(false);
  });
});

describe("Insights entries (phase 9)", () => {
  const state = { entitled: true, enabled: true };
  it("stay hidden until the insights routes have answered", () => {
    for (const label of ["HR dashboard", "Reports"]) expect(vis(find(label), HR, state), label).toBe(false);
  });
  it("show to hr:view once the server answers, never to somebody without the key", () => {
    expect(isVisible(find("HR dashboard"), HR, undefined, false, false, false, { ...state, insights: true })).toBe(true);
    expect(isVisible(find("Reports"), HR, undefined, false, false, false, { ...state, reports: true })).toBe(true);
    expect(isVisible(find("HR dashboard"), ADMIN, undefined, false, false, false, { ...state, insights: true })).toBe(false);
    const hiring = nav.find((n) => n.section === "Hiring" && n.label === "Reports")!;
    expect(isVisible(hiring, as("EMPLOYEE", []), undefined, false, false, false, state)).toBe(false);
    expect(isVisible(hiring, as("EMPLOYEE", []), undefined, false, false, false, { ...state, hiringReports: true })).toBe(true);
  });
});
