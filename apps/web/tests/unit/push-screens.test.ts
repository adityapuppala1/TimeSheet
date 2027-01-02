/** Profile "App and notifications", the workspace's switch, and the page a push opens. */
import { act, createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { COMPANY_NEWS_WORDS, companyNewsKinds, PUSH_AREA_WORDS, PUSH_DEFAULT_CHOICES, type PushView } from "@timesheet/shared";

const api = vi.hoisted(() => ({ view: vi.fn(), add: vi.fn(), check: vi.fn(), remove: vi.fn(), test: vi.fn(), saveChoices: vi.fn(), settings: vi.fn(), saveSettings: vi.fn(), openNotification: vi.fn() }));
vi.mock("../../src/services/push-api", async (original) => ({ ...(await original<object>()), pushApi: api }));
const here = vi.hoisted(() => ({ support: "READY", switchOnHere: vi.fn(), endHere: vi.fn() }));
vi.mock("../../src/lib/pwa/push", () => ({ pushSupport: () => here.support, switchOnHere: here.switchOnHere, endHere: here.endHere, PushFailed: class extends Error {} }));

const server = vi.hoisted(() => ({ allows: vi.fn() }));
vi.mock("../../src/lib/pwa/worker", () => ({ serverAllowsWorker: server.allows }));

const chat = vi.hoisted(() => ({ choices: vi.fn(), saveChoices: vi.fn() }));
vi.mock("../../src/services/buddy-chat-api", () => ({ buddyChatApi: chat }));

import { NotificationChoices } from "../../src/components/buddy/NotificationChoices";
import { CompanyNewsCard } from "../../src/components/push/CompanyNewsCard";
import { DevicesCard } from "../../src/components/push/DevicesCard";
import { OpenNotification } from "../../src/components/push/OpenNotification";
import { PushSettingsCard } from "../../src/components/push/PushSettingsCard";
import { useAuthStore } from "../../src/store/auth";
import { settle, show, tidy } from "./buddy-harness";

const device = { id: "d1", name: "Chrome on Android", addedAt: "2027-03-01T08:00:00.000Z", lastSentAt: null, here: true };
const view = (patch: Partial<PushView> = {}): PushView => ({ reason: null, publicKey: "KEY", endsWithBrowser: false, idleMinutes: 0, choices: { ...PUSH_DEFAULT_CHOICES }, decideAllowed: true, devices: [], ...patch });
const text = () => document.body.textContent ?? "";
const button = (name: string) => [...document.querySelectorAll<HTMLElement>("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent)?.trim() === name)!;
const press = async (name: string) => {
  act(() => button(name).click());
  await settle();
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  here.support = "READY";
  server.allows.mockResolvedValue(true);
  useAuthStore.setState({ user: { id: "asha" } as never });
});
afterEach(() => {
  tidy();
  vi.unstubAllGlobals();
});

describe("App and notifications", () => {
  it("shows them as off when the server switched the worker off, also with a device kept", async () => {
    server.allows.mockResolvedValue(false);
    api.view.mockResolvedValue(view({ devices: [device] }));
    await show(createElement(DevicesCard));
    expect(text()).toContain("switched off on this server");
    expect(document.querySelector('[role="switch"]')).toBeNull();
    expect(text()).not.toContain("What they are about");
    expect(button("Send a test to Chrome on Android")).toBeUndefined();
    expect(button("Remove Chrome on Android")).toBeDefined();
  });

  it("a switch keeps the keyboard's focus while it saves, and saves once", async () => {
    api.view.mockResolvedValue(view({ devices: [device] }));
    let done!: (choices: PushView["choices"]) => void;
    api.saveChoices.mockReturnValue(new Promise((resolve) => (done = resolve)));
    await show(createElement(DevicesCard));
    const names = button("Show who wrote in chat") as HTMLButtonElement;
    names.focus();
    await press("Show who wrote in chat");
    expect(names.disabled).toBe(false);
    expect(names.getAttribute("aria-disabled")).toBe("true");
    expect((button("Show notifications here") as HTMLButtonElement).disabled).toBe(false);
    expect((document.querySelector("select") as HTMLSelectElement).disabled).toBe(false);
    await press("Show who wrote in chat");
    expect(api.saveChoices).toHaveBeenCalledTimes(1);
    await act(async () => done({ ...PUSH_DEFAULT_CHOICES, showNames: true }));
    await settle();
    expect(document.activeElement).toBe(names);
    expect(names.getAttribute("aria-checked")).toBe("true");
  });

  it("never says that an investigation reaches a phone", () => {
    expect(JSON.stringify(PUSH_AREA_WORDS)).not.toMatch(/investigat/i);
  });

  it("is off until somebody switches it on, and then subscribes this browser", async () => {
    api.view.mockResolvedValue(view());
    await show(createElement(DevicesCard));
    expect(button("Show notifications here").getAttribute("aria-checked")).toBe("false");
    expect(text()).not.toContain("What they are about");
    api.view.mockResolvedValue(view({ devices: [device] }));
    await press("Show notifications here");
    expect(here.switchOnHere).toHaveBeenCalledWith("asha", "KEY");
    expect(text()).toContain("What they are about");
    expect(text()).toContain("Chrome on Android (this device)");
  });

  it("removing this device ends it in the browser too, removing another one does not", async () => {
    api.view.mockResolvedValue(view({ devices: [device, { ...device, id: "d2", name: "Edge on Windows", here: false }] }));
    await show(createElement(DevicesCard));
    await press("Remove Edge on Windows");
    expect(api.remove).toHaveBeenLastCalledWith("d2");
    expect(here.endHere).not.toHaveBeenCalled();
    await press("Remove Chrome on Android");
    expect(here.endHere).toHaveBeenCalledTimes(1);
  });

  it("names are hidden unless the person allows them", async () => {
    api.view.mockResolvedValue(view({ devices: [device] }));
    api.saveChoices.mockResolvedValue({ ...PUSH_DEFAULT_CHOICES, showNames: true });
    await show(createElement(DevicesCard));
    expect(button("Show who wrote in chat").getAttribute("aria-checked")).toBe("false");
    await press("Show who wrote in chat");
    expect(api.saveChoices).toHaveBeenCalledWith({ showNames: true });
    expect(button("Show who wrote in chat").getAttribute("aria-checked")).toBe("true");
  });

  it.each([
    ["SERVER", "not set up on this server"],
    ["OFF", "switched off in your workspace"]
  ] as const)("says why nobody gets one: %s", async (reason, words) => {
    api.view.mockResolvedValue(view({ reason, publicKey: null }));
    await show(createElement(DevicesCard));
    expect(text()).toContain(words);
    expect(document.querySelector('[role="switch"]')).toBeNull();
  });

  it.each([
    ["BLOCKED", "blocks notifications"],
    ["INSTALL_FIRST", "Add it to the home screen first"],
    ["STORE_APP", "The phone app can't show notifications yet"],
    ["NONE", "can't show notifications"]
  ])("says what to do on a browser that can't: %s", async (support, words) => {
    here.support = support;
    api.view.mockResolvedValue(view());
    await show(createElement(DevicesCard));
    expect(text()).toContain(words);
  });

  it("in a sign-in that ends with the browser there is no switch, and why", async () => {
    api.view.mockResolvedValue(view({ endsWithBrowser: true }));
    await show(createElement(DevicesCard));
    expect(button("Show notifications here")).toBeUndefined();
    expect(text()).toContain("sign in again with Remember me ticked");
  });

  it.each([
    [0, "until you sign out or your sign-in runs out."],
    [30, "only for 30 minutes after you last used it"],
    [60, "only for 1 hour after you last used it"],
    [480, "only for 8 hours after you last used it"]
  ])("says until when they arrive, with a limit of %i minutes", async (idleMinutes, words) => {
    api.view.mockResolvedValue(view({ idleMinutes }));
    await show(createElement(DevicesCard));
    expect(text()).toContain(words);
  });

  it("explains the steps on an iPhone", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X)");
    api.view.mockResolvedValue(view());
    await show(createElement(DevicesCard));
    expect(document.querySelectorAll("ol li")).toHaveLength(3);
    expect(text()).toContain("Add to Home Screen");
  });
});

describe("the workspace's switch", () => {
  it("tells an administrator what the server lacks, and can't be switched on then", async () => {
    api.settings.mockResolvedValue({ enabled: false, server: { ready: false, problem: "Set WEB_PUSH_PRIVATE_KEY on the server." }, people: 0, devices: 0 });
    await show(createElement(PushSettingsCard));
    expect(text()).toContain("Set WEB_PUSH_PRIVATE_KEY on the server.");
    expect((button("Allow notifications on devices") as HTMLButtonElement).disabled).toBe(true);
  });
  it("is off at first and saves", async () => {
    const settings = { enabled: false, decideAllowed: true, server: { ready: true, problem: null }, people: 1, devices: 2 };
    api.settings.mockResolvedValue(settings);
    api.saveSettings.mockResolvedValue({ ...settings, enabled: true });
    await show(createElement(PushSettingsCard));
    expect(text()).toContain("2 devices of 1 person.");
    await press("Allow notifications on devices");
    expect(api.saveSettings).toHaveBeenCalledWith({ enabled: true });
    expect(button("Allow notifications on devices").getAttribute("aria-checked")).toBe("true");
  });
});

describe("company news", () => {
  const TITLE = "Company news and celebrations";
  const settings = { enabled: false, decideAllowed: true, news: Object.fromEntries(companyNewsKinds.map((kind) => [kind, true])), server: { ready: true, problem: null }, people: 0, devices: 0 };

  it("is one of the choices, on at first, and saves only itself; an older server has none", async () => {
    api.view.mockResolvedValue(view({ devices: [device] }));
    api.saveChoices.mockResolvedValue({ ...PUSH_DEFAULT_CHOICES, news: false });
    await show(createElement(DevicesCard));
    expect(button(TITLE).getAttribute("aria-checked")).toBe("true");
    await press(TITLE);
    expect(api.saveChoices).toHaveBeenLastCalledWith({ news: false });
    expect(button(TITLE).getAttribute("aria-checked")).toBe("false");
    tidy();
    api.view.mockResolvedValue(view({ devices: [device], choices: { ...PUSH_DEFAULT_CHOICES, news: undefined } as never }));
    await show(createElement(DevicesCard));
    expect(button(TITLE)).toBeUndefined();
    expect(button(PUSH_AREA_WORDS.other.title)).toBeDefined();
  });

  it("has a switch for each kind, also while devices are off, and each saves only itself", async () => {
    api.settings.mockResolvedValue(settings);
    api.saveSettings.mockResolvedValue({ ...settings, news: { ...settings.news, newsHoliday: false } });
    await show(createElement(CompanyNewsCard));
    expect(document.querySelectorAll('[role="switch"]')).toHaveLength(companyNewsKinds.length);
    await press(COMPANY_NEWS_WORDS.newsHoliday.title);
    expect(api.saveSettings).toHaveBeenLastCalledWith({ newsHoliday: false });
    expect(button(COMPANY_NEWS_WORDS.newsHoliday.title).getAttribute("aria-checked")).toBe("false");
    expect(button(COMPANY_NEWS_WORDS.newsOwnDay.title).getAttribute("aria-checked")).toBe("true");
  });

  it("is not there on an older server", async () => {
    api.settings.mockResolvedValue({ ...settings, news: undefined });
    await show(createElement(CompanyNewsCard));
    expect(text()).toBe("");
  });
});

describe("deciding from a notification", () => {
  const SWITCH = "Decide from notifications";
  const signIn = (role: string, permissions: string[] = []) => useAuthStore.setState({ user: { id: "asha", role, permissions } as never });
  const withDevice = (patch: Partial<PushView> = {}) => api.view.mockResolvedValue(view({ devices: [device], ...patch }));

  it("is off at first, says what a locked phone shows, and saves only itself", async () => {
    signIn("MANAGER");
    withDevice();
    api.saveChoices.mockResolvedValue({ ...PUSH_DEFAULT_CHOICES, decide: true });
    await show(createElement(DevicesCard));
    expect(button(SWITCH).getAttribute("aria-checked")).toBe("false");
    expect(text()).toContain("Anyone who holds your phone can read it and press the button, even when the phone is locked.");
    await press(SWITCH);
    expect(api.saveChoices).toHaveBeenLastCalledWith({ decide: true });
    expect(button(SWITCH).getAttribute("aria-checked")).toBe("true");
  });

  it.each([
    ["EMPLOYEE", [], {}, false],
    ["EMPLOYEE", ["timesheets:approve"], {}, true],
    ["EMPLOYEE", [], { choices: { ...PUSH_DEFAULT_CHOICES, decide: true } }, true],
    ["MANAGER", [], { decideAllowed: undefined }, false]
  ] as const)("is shown to people who decide, or who have it on: %s %j %j", async (role, permissions, patch, shown) => {
    signIn(role, [...permissions]);
    withDevice(patch as Partial<PushView>);
    await show(createElement(DevicesCard));
    expect(button(SWITCH) !== undefined).toBe(shown);
  });

  it.each([
    [{ decideAllowed: false }, "Your workspace does not allow this."],
    [{ choices: { ...PUSH_DEFAULT_CHOICES, time: false } }, 'Switch on "Time, leave and approvals" above first.']
  ])("can't be switched on, and says why: %j", async (patch, why) => {
    signIn("MANAGER");
    withDevice(patch);
    await show(createElement(DevicesCard));
    expect((button(SWITCH) as HTMLButtonElement).disabled).toBe(true);
    expect(text()).toContain(why);
  });

  it("can always be switched off, also where the workspace forbids it", async () => {
    signIn("MANAGER");
    withDevice({ decideAllowed: false, choices: { ...PUSH_DEFAULT_CHOICES, decide: true } });
    await show(createElement(DevicesCard));
    expect((button(SWITCH) as HTMLButtonElement).disabled).toBe(false);
  });

  it("the workspace's switch saves only itself, and an older server has none", async () => {
    const settings = { enabled: true, decideAllowed: true as boolean | undefined, server: { ready: true, problem: null }, people: 1, devices: 1 };
    api.settings.mockResolvedValue(settings);
    api.saveSettings.mockResolvedValue({ ...settings, decideAllowed: false });
    await show(createElement(PushSettingsCard));
    await press("Allow deciding from notifications");
    expect(api.saveSettings).toHaveBeenLastCalledWith({ decideAllowed: false });
    tidy();
    api.settings.mockResolvedValue({ ...settings, decideAllowed: undefined });
    await show(createElement(PushSettingsCard));
    expect(button("Allow deciding from notifications")).toBeUndefined();
  });
});

describe("Buddy Chat's own notification choices", () => {
  it("a switch keeps the keyboard's focus while it saves, and saves once", async () => {
    chat.choices.mockResolvedValue({ choices: { notices: true, showText: false, outsideHours: "WORKSPACE", emailMentions: false }, workspace: { showText: true, outsideHours: "HOLD", emailMentions: false } });
    chat.saveChoices.mockReturnValue(new Promise(() => {}));
    await show(createElement(NotificationChoices, { open: true, onClose: () => {} }));
    const notices = button("Short notices") as HTMLButtonElement;
    notices.focus();
    await press("Short notices");
    await press("Short notices");
    expect(notices.disabled).toBe(false);
    expect(document.activeElement).toBe(notices);
    expect(chat.saveChoices).toHaveBeenCalledTimes(1);
  });
});

describe("what a push opens", () => {
  it.each([
    ["the page it is about", { link: "/app/tickets/7?tab=comments" }, "/app/tickets/7"],
    ["the inbox when it names another site", { link: "https://evil.example/app" }, "/app/inbox"],
    ["the inbox when it names none", { link: null }, "/app/inbox"]
  ])("%s", async (_what, answer, path) => {
    api.openNotification.mockResolvedValue(answer);
    const { router } = await openAt();
    expect(router.state.location.pathname).toBe(path);
  });
  it("the inbox when it is gone or somebody else's", async () => {
    api.openNotification.mockRejectedValue({ response: { status: 404 } });
    const { router } = await openAt();
    expect(router.state.location.pathname).toBe("/app/inbox");
  });
});
async function openAt() {
  const { Route, Routes } = await import("react-router");
  return show(createElement(Routes, null, createElement(Route, { path: "/app/open/:id", element: createElement(OpenNotification) }), createElement(Route, { path: "*", element: null })), "/app/open/n1");
}
