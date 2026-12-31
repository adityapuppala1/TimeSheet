// @vitest-environment jsdom
/** Workspace settings > Buddy Chat: locked switches, a review before the save, and somebody else's save losing nothing. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BUDDY_DEFAULT_SETTINGS, type BuddyApproversProposal, type BuddySettingsView } from "@timesheet/shared";
import { BUDDY_SECTIONS, draftFrom } from "../../src/lib/buddy-settings";
import { buddyTileSays } from "../../src/lib/buddy-settings-tiles";
import { BuddyChatSettingsCard } from "../../src/pages/settings/BuddyChatSettingsCard";

const mocks = vi.hoisted(() => ({ settings: vi.fn(), save: vi.fn(), status: vi.fn(), decideApprovers: vi.fn(), dashboard: () => new Promise(() => {}) }));
vi.mock("../../src/services/buddy-api", () => ({ BUDDY_DASHBOARD_KEY: ["buddy", "dashboard"], BUDDY_SETTINGS_KEY: ["buddy", "settings"], BUDDY_STATUS_KEY: ["buddy", "status"], buddyApi: mocks }));
vi.mock("../../src/services/buddy-chat-api", () => ({ buddyChatApi: { aiReceiver: async () => ({ place: "OWN_NETWORK", names: ["Ollama"], near: [] }) } }));
const users = [
  { id: "u1", name: "Asha", email: "asha@x.test", status: "ACTIVE" },
  { id: "u2", name: "Bilal", email: "bilal@x.test", status: "ACTIVE" }
];
vi.mock("../../src/services/api", () => ({ userApi: { list: async () => users } }));

const view = (version: number, patch: Partial<BuddySettingsView> = {}): BuddySettingsView => ({
  version,
  updatedAt: null,
  settings: { ...BUDDY_DEFAULT_SETTINGS },
  plan: { chat: true, groups: true, files: true, ai: true, maxGroupSize: 200, maxFileMb: 100, storageMb: 1024 },
  locks: {},
  people: [],
  unreadable: [],
  unreadableAlerts: [],
  keys: null,
  ...patch
});
const refusal = (status: number, code: string) => Object.assign(new Error("refused"), { response: { status, data: { code, message: "no" } } });

let root: Root | undefined;
const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
/** The card with a switch for "is its tab open", which the settings page holds. */
let openTab: (open: boolean) => void = () => {};
function Page() {
  const [active, setActive] = useState(true);
  openTab = setActive;
  return createElement(BuddyChatSettingsCard, { active });
}
async function mount(section = "") {
  const router = createMemoryRouter([{ path: "*", element: createElement(Page) }], { initialEntries: [`/app/settings?tab=buddy&section=${section}`] });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(RouterProvider, { router }))));
  await settle();
}
const button = (name: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim().startsWith(name));
const press = async (el: Element | null | undefined) => {
  expect(el).toBeTruthy();
  act(() => (el as HTMLElement).click());
  await settle();
};
const switchFor = (name: string) => {
  const label = [...document.querySelectorAll("label")].find((l) => l.textContent === name);
  return label ? (document.getElementById(label.htmlFor) as HTMLButtonElement) : null;
};
const text = () => document.body.textContent ?? "";
const box = (name: string) => {
  const label = [...document.querySelectorAll("label")].find((l) => l.textContent === name)!;
  return document.getElementById(label.htmlFor) as HTMLInputElement | HTMLTextAreaElement;
};
/** One key at a time, as a person types: what the box holds decides what the next key is added to. */
const type = async (name: string, keys: string) => {
  for (const key of keys) {
    const el = box(name);
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), "value")!.set!;
    act(() => {
      set.call(el, el.value + key);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    });
  }
  await settle();
};

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  mocks.settings.mockReset().mockResolvedValue(view(0));
  mocks.save.mockReset();
  mocks.decideApprovers.mockReset();
  mocks.status.mockReset().mockResolvedValue({ reason: null });
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

describe("Buddy Chat settings", () => {
  const section = (id: string) => document.getElementById(`buddy-section-${id}`)!;
  const chip = (id: string) => section(id).querySelector("[data-section-state]")?.textContent;

  it("shows a tile for each section, opens the one that is pressed, and marks what was changed", async () => {
    await mount();
    expect([...document.querySelectorAll("[data-board-tile]")].map((t) => t.getAttribute("data-board-tile"))).toEqual(["health", "general", "people", "messages", "files", "notifications", "privacy", "safety", "ai", "alerts"]);
    expect(section("general").dataset.sectionOpen).toBe("true");
    expect(section("messages").dataset.sectionOpen).toBe("false");
    expect(chip("messages")).toBe("Buddy Chat is off");
    await press(document.querySelector('[data-board-tile="messages"]'));
    expect(section("messages").dataset.sectionOpen).toBe("true");
    await press(switchFor("Polls"));
    expect(chip("messages")).toBe("Changed, not saved");
    // Folding it, and opening another, keeps the change.
    await press(section("messages").querySelector("button"));
    await press(document.querySelector('[data-board-tile="safety"]'));
    expect(text()).toContain("Unsaved changes: 1 setting.");
    await press(button("Discard"));
    expect(chip("messages")).toBe("Buddy Chat is off");
  });

  it("never says On over a count of nothing", () => {
    const on = view(0, { settings: { ...BUDDY_DEFAULT_SETTINGS, enabled: true, showTextInNotifications: false } });
    const says = (id: "notifications" | "alerts", change = {}) => buddyTileSays(id, on, { ...draftFrom(on.settings), ...change }, { wrong: false, edited: false });
    expect(says("notifications")).toMatchObject({ stateLabel: "On", value: "Without the message text" });
    expect(says("notifications", { showTextInNotifications: true }).value).toBe("With the message text");
    const quiet = Object.fromEntries(BUDDY_SECTIONS.find((s) => s.id === "alerts")!.keys.filter((k) => typeof on.settings[k] === "boolean").map((k) => [k, false]));
    expect(says("alerts", quiet).stateLabel).toBe("Off");
  });

  it("opens the section with a value that can't be saved", async () => {
    await mount("safety");
    await type("Messages per person each minute", "999");
    await press(section("safety").querySelector("button"));
    expect(section("safety").dataset.sectionOpen).toBe("false");
    await press(button("Review and save"));
    expect(section("safety").dataset.sectionOpen).toBe("true");
    expect(chip("safety")).toBe("Needs attention");
    expect(text()).toContain("Not saved");
  });

  it("says why a saved approver can't decide, and drops it when they are taken off", async () => {
    const why = "Their password was set by whoever proposed them.";
    mocks.settings.mockResolvedValue(
      view(0, {
        settings: { ...BUDDY_DEFAULT_SETTINGS, investigationApproverIds: ["a1"] },
        people: [{ id: "a1", name: "Vikram Menon", active: true }],
        approvers: [{ id: "a1", countsFrom: "2020-01-04T00:00:00.000Z", cantDecide: why }]
      })
    );
    await mount("privacy");
    expect(text()).toContain(`Vikram Menon: ${why}`);
    expect(text()).toContain("Can't decide");
    await press(document.querySelector('[aria-label="Remove Vikram Menon"]'));
    expect(text()).not.toContain(why);
  });

  it("says from when a new approver counts, and before saving who is told of a change to investigations", async () => {
    const person = (id: string, name: string) => ({ id, name, active: true });
    mocks.settings.mockResolvedValue(
      view(0, {
        settings: { ...BUDDY_DEFAULT_SETTINGS, investigationApproverIds: ["a1", "a2"] },
        people: [person("a1", "Vikram Menon"), person("a2", "Anita Desai")],
        approvers: [{ id: "a1", countsFrom: "2020-01-04T00:00:00.000Z", cantDecide: null }, { id: "a2", countsFrom: new Date(Date.now() + 2 * 86_400_000).toISOString(), cantDecide: null }]
      })
    );
    await mount("privacy");
    expect(text().split("Counts from")).toHaveLength(2);
    expect(text()).toContain("Choose at least four approvers.");
    await press(document.querySelector('[aria-label="Remove Anita Desai"]'));
    expect(text()).not.toContain("old and new approvers");
    await press(button("Review"));
    expect(text()).toContain("All super admins and all old and new approvers are told");
  });

  it("disables a locked switch, shows why, and says what to do about a missing key", async () => {
    mocks.settings.mockResolvedValue(view(0, { locks: { enabled: { by: "SERVER", reason: "Buddy Chat keys are not set up." } } }));
    await mount();
    const locked = switchFor("Buddy Chat")!;
    expect(locked.getAttribute("aria-disabled")).toBe("true");
    expect(locked.disabled).toBe(false);
    expect(document.getElementById(locked.getAttribute("aria-describedby")!)?.textContent).toContain("Buddy Chat keys are not set up.");
    await press(locked);
    expect(locked.getAttribute("aria-checked")).toBe("false");
    expect(text()).toContain("Buddy Chat keys are not set up.");
    expect(text()).toContain("set BUDDY_DATA_KEYS");
    expect(mocks.status).not.toHaveBeenCalled();
  });

  it("says that only employees can use it, and offers no choice", async () => {
    await mount();
    expect(text()).toContain("Only people tagged as employees can use it.");
    expect(text()).not.toMatch(/Who can use it|Every active account/);
  });

  it("says so when the keys do not open the workspace's chats", async () => {
    mocks.settings.mockResolvedValue(view(1, { settings: { ...BUDDY_DEFAULT_SETTINGS, enabled: true }, keys: "WRONG" }));
    await mount();
    expect(text()).toContain("do not open this workspace's chats");
    expect(text()).toContain("Buddy Chat is switched on, but nobody can use it now.");
    expect([...document.querySelectorAll("[data-section-state=live]")]).toEqual([]);
    // The settings say so themselves, whoever asks.
    expect(mocks.status).not.toHaveBeenCalled();
  });

  it("saves after a review, with the version it was read with", async () => {
    mocks.settings.mockResolvedValue(view(3));
    mocks.save.mockResolvedValue(view(4, { settings: { ...BUDDY_DEFAULT_SETTINGS, enabled: true } }));
    await mount();
    expect(button("Review and save")).toBeUndefined();
    await press(switchFor("Buddy Chat"));
    expect(text()).toContain("Unsaved changes: 1 setting.");
    expect(mocks.save).not.toHaveBeenCalled();
    await press(button("Review and save"));
    expect(text()).toContain("Check before saving");
    // A double click: the second press comes before the button is drawn as disabled.
    const saveIt = button("Save changes")!;
    act(() => {
      saveIt.click();
      saveIt.click();
    });
    await settle();
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.save).toHaveBeenCalledWith({ version: 3, settings: { ...BUDDY_DEFAULT_SETTINGS, enabled: true } });
    expect(button("Review and save")).toBeUndefined();
  });

  it("keeps my change when somebody else saved, and puts it on top of theirs", async () => {
    mocks.settings.mockResolvedValue(view(3));
    mocks.save.mockRejectedValueOnce(refusal(409, "BUDDY_SETTINGS_CHANGED")).mockResolvedValue(view(5));
    await mount();
    await press(switchFor("Buddy Chat"));
    await press(button("Review and save"));
    await press(button("Save changes"));
    expect(text()).toContain("Somebody else saved while you were working");
    expect(button("Review and save")?.disabled).toBe(true);

    mocks.settings.mockResolvedValue(view(4, { settings: { ...BUDDY_DEFAULT_SETTINGS, stickers: false } }));
    await press(button("Load the latest"));
    await press(button("Review and save"));
    await press(button("Save changes"));
    expect(mocks.save).toHaveBeenLastCalledWith({ version: 4, settings: { ...BUDDY_DEFAULT_SETTINGS, stickers: false, enabled: true } });
  });

  it.each([["safety", "Blocked words", "blockedWords"], ["files", "Blocked sites", "blockedSites"]] as const)("keeps a second line and a space being typed (%s)", async (section, label, key) => {
    mocks.settings.mockResolvedValue(view(1, { settings: { ...BUDDY_DEFAULT_SETTINGS, [key]: ["bad.com"] } }));
    await mount(section);
    await type(label, "\n");
    expect(box(label).value).toBe("bad.com\n");
    expect(button("Review and save")).toBeUndefined();
    await type(label, "two words");
    expect(box(label).value).toBe("bad.com\ntwo words");
    expect(text()).toContain("Unsaved changes: 1 setting.");
  });

  it("says a site is wrong only after the box is left", async () => {
    await mount("files");
    act(() => box("Blocked sites").focus());
    await type("Blocked sites", "http");
    expect(document.querySelector('[role="alert"]')).toBeNull();
    act(() => box("Blocked sites").blur());
    await settle();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain("Line 1: Enter a site");
  });

  it("cannot be closed while the save runs", async () => {
    let done: (v: BuddySettingsView) => void = () => {};
    mocks.save.mockReturnValue(new Promise((r) => (done = r)));
    await mount();
    await press(switchFor("Buddy Chat"));
    await press(button("Review and save"));
    await press(button("Save changes"));
    expect(button("Keep editing")?.disabled).toBe(true);
    act(() => void document.activeElement?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true })));
    await press(button("Close"));
    expect(text()).toContain("Check before saving");
    await act(async () => done(view(1)));
    await settle();
    expect(text()).not.toContain("Check before saving");
  });

  it("keeps the conflict when the latest cannot be read, and Discard then loads it", async () => {
    mocks.save.mockRejectedValue(refusal(409, "BUDDY_SETTINGS_CHANGED"));
    await mount();
    await press(switchFor("Buddy Chat"));
    await press(button("Review and save"));
    await press(button("Save changes"));
    mocks.settings.mockRejectedValue(refusal(500, "X"));
    await press(button("Load the latest"));
    expect(text()).toContain("Somebody else saved while you were working");
    expect(text()).toContain("The latest could not be loaded");
    await press(button("Discard"));
    expect(text()).toContain("Unsaved changes: 1 setting.");
    mocks.settings.mockResolvedValue(view(2, { settings: { ...BUDDY_DEFAULT_SETTINGS, stickers: false } }));
    const reads = mocks.settings.mock.calls.length;
    await press(button("Discard"));
    expect(mocks.settings.mock.calls.length).toBe(reads + 1);
    expect(text()).not.toContain("Somebody else saved");
    expect(button("Review and save")).toBeUndefined();
  });

  it("reads again on returning to the tab or the window, but never over unsaved changes", async () => {
    await mount();
    const reads = () => mocks.settings.mock.calls.length;
    act(() => openTab(false));
    act(() => void window.dispatchEvent(new Event("focus")));
    await settle();
    expect(reads()).toBe(1);
    act(() => openTab(true));
    await settle();
    expect(reads()).toBe(2);
    act(() => void window.dispatchEvent(new Event("focus")));
    await settle();
    expect(reads()).toBe(3);
    await press(switchFor("Buddy Chat"));
    act(() => openTab(false));
    act(() => openTab(true));
    act(() => void window.dispatchEvent(new Event("focus")));
    await settle();
    expect(reads()).toBe(3);
  });

  it("disables the group controls with the reason, and names no file limit, where the plan has neither", async () => {
    mocks.settings.mockResolvedValue(view(0, { plan: { ...view(0).plan, groups: false, files: false } }));
    await mount("people");
    for (const name of ["Who can create groups", "Largest group", "Project groups"]) {
      const el = box(name);
      expect(el.getAttribute("aria-disabled"), name).toBe("true");
      expect(document.getElementById(el.getAttribute("aria-describedby")!.split(" ")[0])?.textContent, name).toMatch(/not (in your plan|available)/);
    }
    act(() => root!.unmount());
    document.body.innerHTML = "";
    await mount("files");
    expect(text()).not.toContain("Your plan allows");
  });

  it("says which limit applies when the saved number is above the plan's", async () => {
    mocks.settings.mockResolvedValue(view(1, { plan: { ...view(0).plan, maxGroupSize: 50 } }));
    await mount("people");
    expect(text()).toContain("Your plan now allows up to 50 people, so 50 applies.");
  });

  it("says so once when the key is missing while Buddy Chat is on, and nothing when the keys are fine or not known", async () => {
    mocks.settings.mockResolvedValue(view(1, { settings: { ...BUDDY_DEFAULT_SETTINGS, enabled: true }, keys: "MISSING", locks: { enabled: { by: "SERVER", reason: "No key." } } }));
    await mount();
    expect(text().split("This server has no Buddy Chat key")).toHaveLength(2);
    expect(text()).toContain("Nobody can use Buddy Chat until this is put right.");
    for (const keys of ["OPEN", null, "NOT_MADE"] as const) {
      act(() => root?.unmount());
      mocks.settings.mockResolvedValue(view(1, { settings: { ...BUDDY_DEFAULT_SETTINGS, enabled: true }, keys }));
      await mount();
      expect(text()).not.toMatch(/no Buddy Chat key|do not open/);
    }
  });

  it("has six alert switches and the storage percentage, and saves them", async () => {
    await mount("alerts");
    expect(document.querySelectorAll('#buddy-section-alerts [role="switch"]')).toHaveLength(6);
    expect(switchFor("Messages fail to save")!.getAttribute("aria-checked")).toBe("true");
    await press(switchFor("Unusual sending"));
    mocks.save.mockResolvedValue(view(1));
    await press(button("Review and save"));
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Unusual sending");
    await press(button("Save changes"));
    expect(mocks.save.mock.calls[0][0].settings).toMatchObject({ alertUnusualSending: false, storageAlertPercent: 80 });
  });

  it("an alert setting that could not be read is named, and put right by saving", async () => {
    mocks.settings.mockResolvedValue(view(1, { unreadableAlerts: ["storageAlertPercent"] }));
    await mount("alerts");
    expect(text()).toContain("The standard value is shown for: Storage alert at. Save to put them right.");
    expect(button("Review and save")).toBeTruthy();
  });

  it("moves the focus to the next person, then to Add a person, after a removal", async () => {
    mocks.settings.mockResolvedValue(view(1, { settings: { ...BUDDY_DEFAULT_SETTINGS, reportReviewerIds: ["u1", "u2"] } }));
    await mount("safety");
    const remove = (name: string) => document.querySelector<HTMLButtonElement>(`[aria-label="Remove ${name}"]`);
    await press(remove("Asha"));
    expect(document.activeElement).toBe(remove("Bilal"));
    await press(remove("Bilal"));
    const add = document.querySelector('[role="combobox"][aria-label^="Add a person"]');
    expect(add?.textContent).toContain("Add a person");
    expect(document.activeElement).toBe(add);
  });

  it("names the plan when the workspace's exception leaves Buddy Chat out", async () => {
    mocks.settings.mockRejectedValue(refusal(403, "MODULE_NOT_IN_PLAN"));
    await mount();
    expect(text()).toContain("Buddy Chat is not in your plan");
  });
});

describe("Buddy Chat settings: proposed approvers", () => {
  beforeEach(() => {
    Element.prototype.scrollIntoView ??= () => {};
  });
  const proposal = (patch: Partial<BuddyApproversProposal> = {}): BuddyApproversProposal => ({
    hash: "a".repeat(64),
    proposedBy: { id: "u9", name: "Meera Joshi" },
    proposedAt: "2026-10-01T03:50:00.000Z",
    people: [
      { id: "a1", name: "Vikram Menon", email: "vikram@x.test", active: true, accountMadeAt: "2026-08-02T09:00:00.000Z", accountMadeBy: { id: "u9", name: "Meera Joshi" }, cantDecide: null },
      { id: "a2", name: "Anita Desai", email: "anita@x.test", active: false, accountMadeAt: "2024-01-02T09:00:00.000Z", accountMadeBy: null, cantDecide: "Their account was made by whoever proposed them." }
    ],
    signInChanges: ["Meera Joshi changed the password of Vikram Menon on 3 Oct.", "Single sign-on was changed on 1 Oct."],
    mayConfirm: true,
    whyNot: null,
    ...patch
  });
  const open = (patch: Partial<BuddyApproversProposal> = {}, version = 1) => view(version, { approversProposal: proposal(patch) });
  const boxed = () => document.querySelector("[data-proposal]");
  const dialog = () => document.querySelector('[role="alertdialog"]');
  const inDialog = (name: string) => [...(dialog()?.querySelectorAll("button") ?? [])].find((b) => b.textContent?.trim() === name);
  const refused = (status: number, code: string, message: string) => Object.assign(new Error("refused"), { response: { status, data: { code, message } } });

  it("shows who proposed whom, who made their accounts and what changed, before the button", async () => {
    mocks.settings.mockResolvedValue(open());
    await mount("privacy");
    const said = boxed()!.textContent!;
    for (const part of ["Proposed by Meera Joshi", "Vikram Menon", "vikram@x.test", "Made by: Meera Joshi", "Anita Desai (no longer active)", "Made by: Not known", "changed the password of Vikram Menon", "Single sign-on was changed"]) expect(said).toContain(part);
    expect(said.indexOf("Single sign-on was changed")).toBeLessThan(said.indexOf("Confirm"));
    expect(said).toContain("Their account was made by whoever proposed them.");
    expect(said).toContain("Sign in with your password for this. Single sign-on doesn't count here.");
    // Not in the picker: they are no approvers yet.
    expect(document.querySelector('[aria-label="Remove Vikram Menon"]')).toBeNull();
    expect(text()).toContain("Another super admin has to confirm new approvers. They can decide three days after that. Taking somebody off works at once.");
  });

  it("says that nobody changed how people sign in, and has no box without a proposal", async () => {
    mocks.settings.mockResolvedValue(open({ signInChanges: [] }));
    await mount("privacy");
    expect(boxed()!.textContent).toContain("Nobody changed how people sign in within the last 90 days.");
    act(() => root!.unmount());
    document.body.innerHTML = "";
    mocks.settings.mockResolvedValue(view(1, { approversProposal: null }));
    await mount("privacy");
    expect(boxed()).toBeNull();
  });

  it("shows why this person can't confirm instead of the button, and still lets them refuse", async () => {
    mocks.settings.mockResolvedValue(open({ mayConfirm: false, whyNot: "Only a super admin with an Employee account can confirm this." }));
    await mount("privacy");
    expect(boxed()!.textContent).toContain("Only a super admin with an Employee account can confirm this.");
    expect(button("Confirm")).toBeUndefined();
    expect(button("Refuse")).toBeTruthy();
  });

  it.each([["Confirm", "Confirm approvers", "CONFIRMED", "Confirmed. They can decide three days from now."], ["Refuse", "Refuse proposal", "REFUSED", "Refused. Nobody became an approver."]])("%s asks once more, sends the hash once, and says what happened", async (first, second, decision, outcome) => {
    mocks.settings.mockResolvedValue(open());
    let done: (v: BuddySettingsView) => void = () => {};
    mocks.decideApprovers.mockReturnValue(new Promise((r) => (done = r)));
    await mount("privacy");
    await press(button(first));
    expect(mocks.decideApprovers).not.toHaveBeenCalled();
    expect(dialog()!.textContent).toContain("Vikram Menon and Anita Desai");
    const go = inDialog(second)!;
    act(() => {
      go.click();
      go.click();
    });
    await settle();
    expect(mocks.decideApprovers).toHaveBeenCalledTimes(1);
    expect(mocks.decideApprovers).toHaveBeenCalledWith({ decision, hash: "a".repeat(64) });
    await act(async () => done(view(2, { approversProposal: null })));
    await settle();
    expect(boxed()).toBeNull();
    expect(dialog()).toBeNull();
    expect(text()).toContain(outcome);
  });

  it("reads a changed proposal again and never sends the decision again by itself", async () => {
    mocks.settings.mockResolvedValue(open());
    mocks.decideApprovers.mockRejectedValue(refused(409, "BUDDY_INVESTIGATION_PROPOSAL_CHANGED", "This proposal looks different now. Read it again."));
    await mount("privacy");
    mocks.settings.mockResolvedValue(open({ hash: "b".repeat(64), signInChanges: ["Something new happened."] }));
    await press(button("Confirm"));
    await press(inDialog("Confirm approvers"));
    expect(text()).toContain("This proposal looks different now. Read it again.");
    expect(boxed()!.textContent).toContain("Something new happened.");
    expect(mocks.settings).toHaveBeenCalledTimes(2);
    expect(mocks.decideApprovers).toHaveBeenCalledTimes(1);
    await press(button("Confirm"));
    await press(inDialog("Confirm approvers"));
    expect(mocks.decideApprovers.mock.calls[1][0].hash).toBe("b".repeat(64));
  });

  it("offers no decision on a proposal that could not be read again", async () => {
    mocks.settings.mockResolvedValue(open());
    mocks.decideApprovers.mockRejectedValue(refused(409, "BUDDY_INVESTIGATION_PROPOSAL_CHANGED", "This proposal looks different now. Read it again."));
    await mount("privacy");
    mocks.settings.mockRejectedValue(refused(500, "X", "no"));
    await press(button("Refuse"));
    await press(inDialog("Refuse proposal"));
    expect(button("Confirm")!.disabled).toBe(true);
    expect(button("Refuse")!.disabled).toBe(true);
    mocks.settings.mockResolvedValue(open({ hash: "b".repeat(64) }));
    await press(button("Read it again"));
    expect(button("Confirm")!.disabled).toBe(false);
    expect(mocks.decideApprovers).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["BUDDY_INVESTIGATION_SIGN_IN", "Single sign-on doesn't count here: whoever set it up could be signed in as you. Sign in with your password to go on."],
    ["BUDDY_INVESTIGATION_NOT_INDEPENDENT", "You can't confirm this: your account came from whoever proposed it."]
  ])("shows the server's sentence for %s", async (code, message) => {
    mocks.settings.mockResolvedValue(open());
    mocks.decideApprovers.mockRejectedValue(refused(403, code, message));
    await mount("privacy");
    await press(button("Confirm"));
    await press(inDialog("Confirm approvers"));
    expect(document.querySelector('[role="alert"]')!.textContent).toContain(message);
    expect(mocks.decideApprovers).toHaveBeenCalledTimes(1);
  });

  it("keeps an unsaved change over the version a decision made", async () => {
    mocks.settings.mockResolvedValue(open({}, 3));
    mocks.decideApprovers.mockResolvedValue(view(4, { settings: { ...BUDDY_DEFAULT_SETTINGS, investigationApproverIds: ["a1", "a2"] }, approversProposal: null }));
    mocks.save.mockResolvedValue(view(5));
    await mount("privacy");
    const keep = box("Keep messages for") as unknown as HTMLSelectElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(keep, "90");
      keep.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();
    await press(button("Confirm"));
    await press(inDialog("Confirm approvers"));
    await press(button("Review and save"));
    // Fewer days delete what is older, so that has to be confirmed first.
    expect(document.querySelector("[data-deletes]")!.textContent).toContain("Private messages also go from each person's devices the next time Private chat is open there.");
    expect(button("Save changes")!.disabled).toBe(true);
    await press(document.querySelector('[data-deletes] [role="checkbox"]'));
    await press(button("Save changes"));
    expect(mocks.save).toHaveBeenCalledWith({ version: 4, settings: { ...BUDDY_DEFAULT_SETTINGS, investigationApproverIds: ["a1", "a2"], retentionDays: 90 } });
  });

  it.each([[365, "1095", false], [365, "null", false], [null, "1095", true], [90, "30", true]] as const)("keeping messages for %s days, then %s: asks for a confirmation only when it gets shorter", async (from, to, asks) => {
    mocks.settings.mockResolvedValue(view(1, { settings: { ...BUDDY_DEFAULT_SETTINGS, retentionDays: from } }));
    await mount("privacy");
    const keep = box("Keep messages for") as unknown as HTMLSelectElement;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value")!.set!.call(keep, to);
      keep.dispatchEvent(new Event("change", { bubbles: true }));
    });
    await settle();
    await press(button("Review and save"));
    expect([Boolean(document.querySelector("[data-deletes]")), button("Save changes")!.disabled]).toEqual([asks, asks]);
  });

  it("saves other choices while investigations are on with fewer than two confirmed", async () => {
    mocks.settings.mockResolvedValue(view(1, { settings: { ...BUDDY_DEFAULT_SETTINGS, investigationsEnabled: true } }));
    mocks.save.mockResolvedValue(view(2));
    await mount();
    await press(switchFor("Buddy Chat"));
    await press(button("Review and save"));
    await press(button("Save changes"));
    expect(mocks.save).toHaveBeenCalledTimes(1);
  });

  it("locks the switch with the reason when no two super admins are independent", async () => {
    const reason = "Investigations need two super admins who don't depend on each other.";
    mocks.settings.mockResolvedValue(view(1, { locks: { investigationsEnabled: { by: "PEOPLE", reason } } }));
    await mount("privacy");
    const locked = switchFor("Investigations")!;
    expect(locked.getAttribute("aria-disabled")).toBe("true");
    expect(document.getElementById(locked.getAttribute("aria-describedby")!)?.textContent).toContain(reason);
  });

  it("says before and after a save that added approvers are only proposed", async () => {
    mocks.settings.mockResolvedValue(view(1, { settings: { ...BUDDY_DEFAULT_SETTINGS, reportReviewerIds: [] }, approversProposal: proposal() }));
    mocks.save.mockResolvedValue(open({ hash: "c".repeat(64) }, 2));
    await mount("privacy");
    await press(document.querySelector('[role="combobox"][aria-label="Add a person: investigation approvers"]'));
    await press([...document.querySelectorAll('[role="option"]')].find((o) => o.textContent?.includes("Asha")));
    await press(button("Review and save"));
    expect(document.querySelector('[role="dialog"]')!.textContent).toContain("another super admin has to confirm them. This takes the place of the open proposal.");
    await press(button("Save changes"));
    // The form is what the server saved: the proposed person is not in the picker.
    expect(document.querySelector('[aria-label="Remove Asha"]')).toBeNull();
    expect(button("Review and save")).toBeUndefined();
  });
});

describe("Private chat in the settings", () => {
  const notYet = { privateChats: { by: "LATER" as const, reason: "Private chat is not available yet." } };
  const trial = { privateTrial: { until: "2027-03-28", peopleMax: 25 } };

  it("shows the switch on a server where it can't run, can't be used, with the reason in plain words", async () => {
    mocks.settings.mockResolvedValue(view(0, { locks: notYet }));
    await mount("privacy");
    const locked = switchFor("Allow Private chat")!;
    expect(locked.getAttribute("aria-disabled")).toBe("true");
    const said = locked.getAttribute("aria-describedby")!.split(" ").map((id) => document.getElementById(id)?.textContent).join(" ");
    expect(said).toContain("Off. Can't be switched on yet.");
    expect(said).toContain("No outside review yet.");
    await press(locked);
    expect(locked.getAttribute("aria-checked")).toBe("false");
    expect(button("Switch on")).toBeUndefined();
    expect(text()).not.toContain("Don't write anything secret.");
    expect(text()).toContain("Blocked words and sites: can't be applied.");
    expect(text()).toContain("If you must keep records of all chats, leave Private chat off.");
    expect(text()).not.toMatch(/Chats that only the two people can read|end-to-end|secure chat|nobody can read/i);
  });

  it("asks once more before switching it on, and saves only after the usual check", async () => {
    mocks.settings.mockResolvedValue(view(2, trial));
    await mount("privacy");
    expect(text()).toContain("Off. Trial until 28 March 2027, for up to 25 people.");
    expect(text()).toContain("Trial. Not reviewed. Don't write anything secret.");
    await press(switchFor("Allow Private chat"));
    expect(text()).toContain("Switch on Private chat for this trial?");
    await press(button("Keep it off"));
    expect(switchFor("Allow Private chat")!.getAttribute("aria-checked")).toBe("false");
    expect(button("Review and save")).toBeUndefined();
    await press(switchFor("Allow Private chat"));
    await press(button("Switch on"));
    expect(text()).toContain("On after you save. Trial until 28 March 2027");
    expect(mocks.save).not.toHaveBeenCalled();
    expect(button("Review and save")).toBeTruthy();
  });

  it("switches it off without a question, also where it can't run any more", async () => {
    mocks.settings.mockResolvedValue(view(3, { ...trial, settings: { ...BUDDY_DEFAULT_SETTINGS, privateChats: true }, locks: { privateChats: { by: "LATER", reason: "The trial of Private chat has ended." } } }));
    await mount("privacy");
    expect(text()).toContain("On, but it can't be used now. The trial of Private chat has ended.");
    await press(switchFor("Allow Private chat"));
    expect(switchFor("Allow Private chat")!.getAttribute("aria-checked")).toBe("false");
    expect(text()).not.toContain("Switch on Private chat");
  });
});
