import { describe, expect, it } from "vitest";
import type { HrChecklistTaskView, HrDepartmentView, HrInsightDashboard, HrProfileView } from "@timesheet/shared";
import { holdsEdits, profileSeed, reseed, withRid, type ProfileForm } from "../../src/components/people/use-profile-form";
import { failedLine, figuresOf, headline } from "../../src/components/phone/people/dashboard-words";
import { levelOf, pathTo } from "../../src/components/phone/people/departments";
import { contactFacts, personalFacts } from "../../src/components/phone/people/record-facts";
import { openFirst, openLine, stepState } from "../../src/components/phone/people/steps";

const task = (id: string, status: string, dueDate: string) => ({ id, status, dueDate }) as HrChecklistTaskView;
const dept = (id: string, parentId: string | null) => ({ id, name: id, parentId }) as HrDepartmentView;

describe("HR phone pages", () => {
  it("lists open steps first, the soonest due first", () => {
    const tasks = [task("done", "DONE", "2026-01-01"), task("late", "TODO", "2026-03-01"), task("soon", "BLOCKED", "2026-02-01"), task("skipped", "SKIPPED", "2026-01-02")];
    expect(openFirst(tasks).map((t) => t.id)).toEqual(["soon", "late", "done", "skipped"]);
    expect(stepState(tasks[0]!, 2)).toBe("done");
  });

  it("opens departments one level at a time, a child of a hidden parent at the top", () => {
    const all = [dept("b", null), dept("a", null), dept("a1", "a"), dept("orphan", "gone")];
    expect(levelOf(all, null).map((d) => d.id)).toEqual(["a", "b", "orphan"]);
    expect(levelOf(all, "a").map((d) => d.id)).toEqual(["a1"]);
    expect(pathTo(all, "a1").map((d) => d.id)).toEqual(["a", "a1"]);
    expect(pathTo(all, null)).toEqual([]);
    expect(pathTo([dept("x", "y"), dept("y", "x")], "x")).toHaveLength(2);
  });

  it("never puts a masked field among the facts of a record", () => {
    const view = { personalEmail: null, nationality: null, bloodGroup: "AB+", maritalStatus: "MARRIED", noticePeriodDays: 60, currentAddress: null, permanentAddress: null, emergencyContacts: [], sensitive: { pan: { masked: "SECRET", pending: false } } } as unknown as HrProfileView;
    const all = [...personalFacts(view), ...contactFacts(view)];
    expect(JSON.stringify(all)).not.toContain("SECRET");
    expect(all).toContainEqual(["Marital status", "Married"]);
    expect(all).toContainEqual(["Notice period", "60 days"]);
  });

  it("does not call a closed step done when it was skipped", () => {
    const step = (status: string) => ({ status, dueState: "done", assignee: { name: "Asha" }, assigneeInactive: false }) as unknown as HrChecklistTaskView;
    expect(openLine(step("SKIPPED"))).toBe("Skipped. Asha");
  });

  it("counts the things that wait, and says when some could not be read", () => {
    const attention = [{ code: "PROBATION_DUE", count: 3 }, { code: "CASES_LATE", count: 2 }] as HrInsightDashboard["attention"];
    expect(headline({ attention, attentionFailed: [] })).toEqual({ big: "5 to look at", note: null });
    expect(headline({ attention, attentionFailed: ["SETTLEMENTS_DUE"] }).note).toBe("Not all could be read.");
    expect(headline({ attention: [], attentionFailed: ["SETTLEMENTS_DUE"] }).big).toBe("Not all could be read");
    expect(headline({ attention: [], attentionFailed: [] }).big).toBe("Nothing waits");
    expect(failedLine(["SETTLEMENTS_DUE", "CASES_LATE"])).toBe("Could not be loaded: Exits, HR help");
  });

  it("keeps the hints of the figures, and gives no figures when a card could not be read", () => {
    const ready = (data: object) => ({ state: "READY", data });
    const d = {
      headcount: ready({ people: 40, approved: 45 }),
      joiners: ready({ joined: 2, stillToJoin: 1 }),
      leavers: ready({ left: 1, stillToLeave: 4, settlementsDueIn7Days: null }),
      vacancies: ready({ vacant: 5, openJobs: 3 })
    } as unknown as HrInsightDashboard;
    expect(figuresOf(d)?.map((f) => f.hint)).toEqual(["of 45 approved", "1 still to join", "4 still to leave", "3 jobs open"]);
    expect(figuresOf({ ...d, joiners: { state: "FAILED" } })).toBeNull();
  });

  it("takes a changed record into the fields nobody touched", () => {
    const view = (over: object) => ({ personalEmail: "a@example.test", bloodGroup: null, maritalStatus: null, nationality: "Indian", noticePeriodDays: 30, currentAddress: null, permanentAddress: null, emergencyContacts: [], ...over }) as unknown as HrProfileView;
    const before = profileSeed(view({}));
    const form: ProfileForm = { ...before, nationality: "Nepali", contacts: [] };
    const after = profileSeed(view({ noticePeriodDays: 60, nationality: "Sri Lankan", emergencyContacts: [{ name: "Ravi", relationship: "Brother", phone: "1" }] }));
    const next = reseed(form, before, after);
    expect([next.notice, next.nationality, next.contacts.map((c) => c.name)]).toEqual(["60", "Nepali", ["Ravi"]]);
    expect(holdsEdits(next, after, "personal")).toBe(true);
    expect(holdsEdits(next, after, "contact")).toBe(false);
    expect(reseed(form, before, after, ["nationality"]).nationality).toBe("Sri Lankan");
    const touched: ProfileForm = { ...form, contacts: [withRid({ name: "Mina", relationship: "Aunt", phone: "2" })] };
    expect(reseed(touched, before, after).contacts).toBe(touched.contacts);
  });
});
