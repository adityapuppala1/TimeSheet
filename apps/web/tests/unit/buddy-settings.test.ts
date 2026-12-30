/** Workspace settings > Buddy Chat: the rules of the form (lib/buddy-settings.ts). */
import { describe, expect, it } from "vitest";
import { BUDDY_ALERT_SETTING_KEYS, BUDDY_DEFAULT_SETTINGS, type BuddySettingsView } from "@timesheet/shared";
import { BUDDY_ALL_KEYS, BUDDY_LABELS, BUDDY_SECTIONS, changedSettings, describeValue, draftErrors, draftFrom, lockReason, rebaseDraft, saveProblem, settingsFrom } from "../../src/lib/buddy-settings";
import { initialSettingsTab } from "../../src/utils/settings-tabs";

const plan = { chat: true, groups: true, files: true, ai: true, maxGroupSize: 200, maxFileMb: 100, storageMb: 1024 };
const saved = { ...BUDDY_DEFAULT_SETTINGS };

describe("Buddy Chat settings form", () => {
  it("puts every setting in exactly one section, with a name", () => {
    const listed = BUDDY_SECTIONS.flatMap((s) => s.keys);
    expect([...listed].sort()).toEqual(Object.keys(BUDDY_DEFAULT_SETTINGS).sort());
    expect(BUDDY_ALL_KEYS).toEqual(expect.arrayContaining(BUDDY_ALERT_SETTING_KEYS));
    for (const key of BUDDY_ALL_KEYS) expect(BUDDY_LABELS[key], key).toBeTruthy();
  });

  it("the storage alert is a whole number from 50 to 95", () => {
    for (const typed of ["49", "96", "", "8.5"]) expect(draftErrors({ ...draftFrom(saved), storageAlertPercent: typed }, saved, plan).storageAlertPercent, typed).toBeTruthy();
    expect(draftErrors({ ...draftFrom(saved), storageAlertPercent: "95" }, saved, plan)).toEqual({});
    expect(changedSettings(saved, { ...draftFrom(saved), storageAlertPercent: "080" })).toEqual([]);
    expect(changedSettings(saved, { ...draftFrom(saved), storageAlertPercent: "90", alertKeys: false })).toEqual(["alertKeys", "storageAlertPercent"]);
  });

  it("sends the whole object back unchanged, and tidies the lists", () => {
    expect(settingsFrom(draftFrom(saved))).toEqual(saved);
    const next = settingsFrom({ ...draftFrom(saved), blockedWords: " one \n\ntwo\n", blockedSites: "Example.COM " });
    expect(next.blockedWords).toEqual(["one", "two"]);
    expect(next.blockedSites).toEqual(["example.com"]);
  });

  it("counts what differs, a number that can't be read included", () => {
    expect(changedSettings(saved, draftFrom(saved))).toEqual([]);
    expect(changedSettings(saved, { ...draftFrom(saved), maxGroupSize: "", enabled: true })).toEqual(["enabled", "maxGroupSize"]);
    expect(changedSettings(saved, { ...draftFrom(saved), blockedWords: "\n" })).toEqual([]);
  });

  it("counts a number by its value, so a leading zero is no change", () => {
    expect(changedSettings(saved, { ...draftFrom(saved), maxGroupSize: "0200" })).toEqual([]);
    expect(changedSettings(saved, { ...draftFrom(saved), maxGroupSize: "201" })).toEqual(["maxGroupSize"]);
  });

  it("names the line of a wrong site as the person sees it, empty lines counted", () => {
    const plan = { chat: true, groups: true, files: true, ai: true, maxGroupSize: 200, maxFileMb: 100, storageMb: 1024 };
    expect(draftErrors({ ...draftFrom(saved), blockedSites: "a.com\n\nhttps://b.com" }, saved, plan).blockedSites).toMatch(/^Line 3: Enter a site/);
  });

  it("says what is wrong, and only refuses a number above the plan when it is raised", () => {
    const errors = draftErrors({ ...draftFrom(saved), maxGroupSize: "2", blockedSites: "https://x.com" }, saved, plan);
    expect(errors.maxGroupSize).toBe("Enter 3 or more.");
    expect(errors.blockedSites).toContain("example.com");
    expect(draftErrors({ ...draftFrom(saved), maxFileMb: "150" }, saved, plan).maxFileMb).toBe("Your plan allows up to 100 MB for one file. Enter 100 or less.");
    // Saved on a bigger plan: keeping it, or lowering it, is fine.
    const big = { ...saved, maxFileMb: 250 };
    expect(draftErrors(draftFrom(big), big, plan)).toEqual({});
    expect(draftErrors({ ...draftFrom(big), maxFileMb: "200" }, big, plan)).toEqual({});
  });

  it("asks for two approvers even while something else is wrong", () => {
    const errors = draftErrors({ ...draftFrom(saved), investigationsEnabled: true, messagesPerMinute: "x" }, saved, plan);
    expect(errors.investigationApproverIds).toContain("two people");
    expect(errors.messagesPerMinute).toBeTruthy();
  });

  it("counts the proposed approvers when investigations are switched on, unless a new proposal takes their place", () => {
    const on = { ...draftFrom(saved), investigationsEnabled: true };
    expect(draftErrors(on, saved, plan, ["a1", "a2"])).toEqual({});
    expect(draftErrors(on, saved, plan, ["a1"]).investigationApproverIds).toContain("two people");
    // Adding somebody makes a new proposal: the two of the open one are gone then.
    expect(draftErrors({ ...on, investigationApproverIds: ["a3"] }, saved, plan, ["a1", "a2"]).investigationApproverIds).toContain("two people");
    expect(draftErrors({ ...on, investigationApproverIds: ["a3", "a4"] }, saved, plan, ["a1", "a2"])).toEqual({});
  });

  it("lets everything else be saved while investigations are on and the list got short", () => {
    const on = { ...saved, investigationsEnabled: true, investigationApproverIds: ["a1"] };
    expect(draftErrors({ ...draftFrom(on), stickers: false }, on, plan)).toEqual({});
    expect(draftErrors({ ...draftFrom(on), investigationApproverIds: [] }, on, plan)).toEqual({});
  });

  it("shows the server's sentence for the refusals of investigations", () => {
    const refused = (code: string, message: string, setting?: string) => saveProblem({ response: { data: { code, message, details: setting ? { setting } : undefined } } });
    expect(refused("BUDDY_INVESTIGATION_TWO_ADMINS", "Investigations need two super admins.", "investigationsEnabled")).toEqual({ conflict: false, message: "Investigations need two super admins.", setting: "investigationsEnabled" });
    expect(refused("BUDDY_INVESTIGATION_SIGN_IN", "Sign in with your password to go on.")).toEqual({ conflict: false, message: "Sign in with your password to go on.", setting: "investigationApproverIds" });
    expect(refused("BUDDY_PERSON_INVALID", "Approvers need an Employee account.", "investigationApproverIds")).toEqual({ conflict: false, message: "Approvers need an Employee account.", setting: "investigationApproverIds" });
  });

  it("locks switching on, never switching off or back", () => {
    const locks: BuddySettingsView["locks"] = { enabled: { by: "SERVER", reason: "no key" } };
    const view = { version: 1, updatedAt: null, settings: saved, plan, locks, people: [], unreadable: [] };
    expect(lockReason(view, draftFrom(saved), "enabled")).toEqual({ reason: "no key", disabled: true });
    const on = { ...view, settings: { ...saved, enabled: true } };
    expect(lockReason(on, draftFrom(on.settings), "enabled")?.disabled).toBe(false);
    expect(lockReason(on, { ...draftFrom(on.settings), enabled: false }, "enabled")?.disabled).toBe(false);
    expect(lockReason(view, draftFrom(saved), "stickers")).toBeNull();
  });

  it("carries only my changes over somebody else's save", () => {
    const mine = { ...draftFrom(saved), stickers: false };
    const latest = { ...saved, readReceipts: false, retentionDays: null };
    expect(rebaseDraft(saved, mine, latest)).toEqual(draftFrom({ ...latest, stickers: false }));
  });

  it("words values as the screen does", () => {
    const name = (id: string) => `n-${id}`;
    expect(describeValue("retentionDays", null, name)).toBe("Forever");
    expect(describeValue("enabled", true, name)).toBe("On");
    expect(describeValue("reportReviewerIds", ["a", "b"], name)).toBe("n-a, n-b");
    expect(describeValue("maxFileMb", 50, name)).toBe("50 MB");
  });

  it("answers every refusal of docs/API.md with a sentence and a next step", () => {
    const of = (code: string, more: object = {}) => saveProblem({ response: { data: { code, message: "Server words.", ...more } } });
    expect(of("BUDDY_SETTINGS_CHANGED").conflict).toBe(true);
    expect(of("BUDDY_SETTINGS_BUSY").message).toContain("save again");
    expect(of("BUDDY_NOT_READY", { details: { setting: "polls" } })).toMatchObject({ setting: "polls", message: "Server words. Switch it off, then save again." });
    expect(of("BUDDY_KEYS_MISSING").message).toContain("set BUDDY_DATA_KEYS");
    expect(of("BUDDY_KEYS_WRONG").message).toContain("put the earlier BUDDY_DATA_KEYS back");
    expect(of("BUDDY_NOT_IN_PLAN").message).toContain("Billing");
    expect(of("BUDDY_ABOVE_PLAN", { details: { setting: "maxFileMb", max: 100 } }).message).toContain("Enter 100 or less");
    expect(of("BUDDY_PERSON_INVALID").message).toContain("Remove them");
    expect(of("OTHER").message).toBe("Server words. Try again.");
    expect(saveProblem(new Error("offline")).message).toBe("Could not save. Try again.");
  });

  it("opens from a link for a super admin only", () => {
    expect(initialSettingsTab(new URLSearchParams("tab=buddy"), "SUPER_ADMIN")).toBe("buddy");
    expect(initialSettingsTab(new URLSearchParams("tab=buddy"), "HR_ADMIN")).toBe("attendance");
  });
});
