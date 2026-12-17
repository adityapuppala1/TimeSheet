/** Task 8: the People nav section, its gates, and that the settings card is mounted in both places. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isVisible, nav, type NavItem } from "../../src/components/Sidebar";

const read = (rel: string) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), "utf8");
const peopleItems = nav.filter((n) => n.section === "People");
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

  it("the thirteen People entries sit in a People section rendered after Team", () => {
    expect(peopleItems.map((n) => n.label)).toEqual(["People directory", "HR approvals", "HR documents", "Document types", "Onboarding", "Exits", "Payroll", "Checklists", "Policy library", "HR templates", "Retention", "Data access log", "HR settings"]);
    expect(peopleItems.map((n) => n.to)).toEqual(["/app/people", "/app/people/approvals", "/app/people/documents", "/app/people/document-types", "/app/people/onboarding", "/app/people/exits", "/app/people/payroll", "/app/people/checklists", "/app/people/policies", "/app/people/templates", "/app/people/retention", "/app/people/access-log", "/app/people/settings"]);
    const src = read("../../src/components/Sidebar.tsx");
    expect(src).toMatch(/SECTION_ORDER: NavSection\[\] = \["Work", "Plan", "Team", "People"/);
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

  it("shows HR settings to hr:config as soon as core is entitled, so HRMS can be switched on", () => {
    expect(vis(find("HR settings"), HR_ADMIN, { entitled: true, enabled: false })).toBe(true);
  });

  it("hides HR templates and HR settings from HR (hr:view without hr:config)", () => {
    for (const label of ["HR templates", "HR settings"]) expect(vis(find(label), HR, { entitled: true, enabled: true })).toBe(false);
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

  it("the HR settings route and the Workspace settings tab mount the same HrmsSettingsCard", () => {
    expect(read("../../src/pages/People.tsx")).toMatch(/<HrmsSettingsCard\b/);
    const ws = read("../../src/pages/WorkspaceSettings.tsx");
    expect(ws).toMatch(/<TabsTrigger value="people">People \(HR\)<\/TabsTrigger>/);
    expect(ws).toMatch(/<HrmsSettingsCard\b/);
    const app = read("../../src/App.tsx");
    for (const p of ["people", "people/approvals", "people/documents", "people/document-types", "people/policies", "people/templates", "people/settings"]) expect(app).toContain(`path: "${p}"`);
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
