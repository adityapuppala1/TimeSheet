// @vitest-environment jsdom
/** The screens of Private chat for set-up, joining, comparing and devices (components/buddy/private/). The engine is a made-up one. */
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createMemoryRouter, RouterProvider } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../../src/store/auth";

const door = vi.hoisted(() => ({
  openPrivate: vi.fn(async () => undefined),
  setUp: vi.fn(),
  startAgain: vi.fn(),
  removeDevice: vi.fn(async () => undefined),
  joining: vi.fn(),
  joinMatches: vi.fn(async () => undefined),
  joinDiffers: vi.fn(async () => undefined),
  securityNumberOf: vi.fn(),
  numbersMatch: vi.fn(async () => undefined),
  numbersDiffer: vi.fn(async () => undefined),
  keyChanges: vi.fn()
}));
vi.mock("../../src/lib/buddy/private/engine", () => door);
import { CompareNumbers } from "../../src/components/buddy/private/CompareNumbers";
import { Devices } from "../../src/components/buddy/private/Devices";
import { Join, joinMemory, JoinRequest } from "../../src/components/buddy/private/Join";
import { SecurityPanel } from "../../src/components/buddy/private/SecurityPanel";
import { SetUp } from "../../src/components/buddy/private/SetUp";
import { deviceName } from "../../src/components/buddy/private/StartAgain";
import { PrivateProblem } from "../../src/lib/buddy/private/problem";
import { PrivateRefusal } from "../../src/lib/buddy/private/refusal";
import { emptyStore, usePrivate, type PrivateStore } from "../../src/lib/buddy/private/store";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NUMBER = "48209 17356 90412 66083 25917 70344 11865 53290 84721 30658 92046 47513";
const compared = { device: "d2", identityKey: "k", keys: {} };
const now = new Date().toISOString();
const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
const device = (id: string, patch = {}) => ({ id, name: "Chrome on Windows", state: "ACTIVE", main: false, createdAt: now, lastSeenAt: now, ...patch });
const server = (patch = {}) => ({ mode: "TRIAL", reason: null, trial: { until: "2027-01-31", peopleMax: 25 }, hasIdentity: false, devices: [], hereId: null, identityVersion: 0, deviceVersion: 0, remembered: true, waiting: false, me: { id: "u1", workspaceId: "w" }, ...patch });
const main = device("d1", { main: true });
const waiting = device("d2", { name: "Chrome on Android", state: "WAITING" });
const chat = (contact: unknown = null) => ({ view: { id: 1, person: { id: "u2", name: "Asha Rao" } }, contact, lines: [], outgoing: [], unread: 0, held: null, notReceived: 0 });

const ABOUT = { chatId: 1, userId: "u2" };

let root: Root;
const is = (change: Partial<Record<keyof PrivateStore, unknown>>) => act(() => usePrivate.setState({ ...emptyStore(), ...(change as Partial<PrivateStore>) }, true));
const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => void (await new Promise((done) => setTimeout(done, 2))));
};
async function show(element: ReactElement, path = "/app/chat/private") {
  const router = createMemoryRouter([{ path: "*", element }], { initialEntries: [path] });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  act(() => root.render(createElement(RouterProvider, { router })));
  await settle();
  return router;
}
const text = () => document.body.textContent ?? "";
const buttons = () => [...document.querySelectorAll("button")];
const button = (name: string) => buttons().find((one) => (one.getAttribute("aria-label") ?? one.textContent?.trim()) === name);
const press = async (name: string) => {
  expect(button(name), name).toBeTruthy();
  await act(async () => button(name)!.click());
  await settle();
};
const type = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const password = () => document.querySelector<HTMLInputElement>("input[type=password]");
const askAgain = (needs: string, say = "Enter your password to go on.") => new PrivateRefusal("BUDDY_PRIVATE_SIGN_IN_AGAIN", 403, say, { needs });

beforeEach(() => {
  vi.clearAllMocks();
  joinMemory.refused = null;
  joinMemory.asked = null;
  useAuthStore.setState({ user: { id: "u1" } as never });
  door.joining.mockResolvedValue({ number: NUMBER, compared });
  door.securityNumberOf.mockResolvedValue({ number: NUMBER, key: "asha-key", contact: { state: "SAME", key: "asha-key" } });
  Object.defineProperty(navigator, "storage", { configurable: true, value: { persist: vi.fn(async () => true) } });
});
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

describe("the number", () => {
  it("is read in groups, each digit by itself", async () => {
    is({ phase: "OPEN", chats: [chat()] });
    await show(createElement(CompareNumbers, { ...ABOUT, open: true, onClose: () => {} }));
    const read = [...document.querySelectorAll("[data-number] ul li")].map((one) => one.textContent);
    expect(read).toHaveLength(12);
    expect(read[0]).toBe("Group 1 of 12: 4, 8, 2, 0, 9.");
    expect(read[11]).toBe("Group 12 of 12: 4, 7, 5, 1, 3.");
    expect(document.querySelector("[data-number] ol")!.getAttribute("aria-hidden")).toBe("true");
    expect(text()).toContain("Security number with Asha Rao. 60 digits in 12 groups of 5.");
    expect(document.title).not.toContain("48209");
    expect(location.href).not.toContain("48209");
    expect(JSON.stringify(localStorage)).not.toContain("48209");
  });
});

describe("comparing with the other person", () => {
  it("\"They don't match\" stops the chat and says so", async () => {
    const close = vi.fn();
    is({ phase: "OPEN", chats: [chat()] });
    await show(createElement(CompareNumbers, { ...ABOUT, open: true, onClose: close }));
    await press("They don't match");
    expect(door.numbersDiffer).toHaveBeenCalledWith(ABOUT, "asha-key");
    expect(text()).toContain("This chat is stopped");
    expect(text()).toContain("The numbers are not the same. Don't write anything here. Check with Asha in person, and tell your administrator.");
    expect(button("They match")).toBeUndefined();
    expect(close).not.toHaveBeenCalled();
  });

  it("closes where the chat and the person don't belong together any more", async () => {
    door.securityNumberOf.mockRejectedValue(new PrivateProblem("WRONG_CHAT"));
    const close = vi.fn();
    is({ phase: "OPEN", chats: [chat()] });
    await show(createElement(CompareNumbers, { ...ABOUT, open: true, onClose: close }));
    expect(close).toHaveBeenCalled();
    expect(door.numbersMatch).not.toHaveBeenCalled();
  });

  it("\"They match\" hands back the key that was on the screen, and closes", async () => {
    const close = vi.fn();
    is({ phase: "OPEN", chats: [chat()] });
    await show(createElement(CompareNumbers, { ...ABOUT, open: true, onClose: close }));
    await press("They match");
    expect(door.numbersMatch).toHaveBeenCalledWith(ABOUT, "asha-key");
    expect(close).toHaveBeenCalled();
  });
});

describe("joining", () => {
  const waits = () => is({ phase: "WAITING", server: server({ hasIdentity: true, hereId: "d2", devices: [main, waiting] }) });

  it("the new device: both halves, and \"They don't match\" refuses it and says that nothing was kept", async () => {
    waits();
    await show(createElement(Join));
    expect(text()).toContain("This device: Chrome on Android");
    expect(text()).toContain("First half");
    expect(document.querySelectorAll("[data-number]")).toHaveLength(2);
    await press("They don't match");
    expect(door.joinDiffers).toHaveBeenCalledWith(compared);
    act(() => root.unmount());
    document.body.innerHTML = "";
    // As the engine leaves it: this browser is no device any more.
    is({ phase: "SET_UP", server: server({ hasIdentity: true, devices: [main] }) });
    await show(createElement(SetUp));
    expect(text()).toContain("This device was not let in. Nothing was kept here.");
    await press("Try once more");
    expect(text()).toContain("Set up on this device");
  });

  it("the main device: \"They don't match\" refuses the new one and says so", async () => {
    is({ phase: "OPEN", server: server({ hasIdentity: true, hereId: "d1", devices: [main, waiting] }) });
    await show(createElement(JoinRequest));
    expect(text()).toContain("Chrome on Android wants to join. Do both show this number?");
    await press("They don't match");
    expect(door.joinDiffers).toHaveBeenCalledWith(compared);
    expect(door.joinMatches).not.toHaveBeenCalled();
    expect(text()).toContain("Chrome on Android was not let in. The numbers were not the same. Not your device? Change your password and tell your administrator.");
  });

  it("any other device is told that somebody asked, and can't let it in", async () => {
    is({ phase: "OPEN", server: server({ hasIdentity: true, hereId: "d3", devices: [main, waiting, device("d3")] }) });
    const router = await show(createElement(JoinRequest));
    expect(text()).toContain("A device asked to join Private chat in your name. Not you? Tell your administrator.");
    expect(button("They match")).toBeUndefined();
    await press("Show devices");
    expect(router.state.location.search).toContain("private-devices");
  });

  it("after \"They match\" the new device only waits", async () => {
    waits();
    act(() => usePrivate.setState({ accepted: true }));
    await show(createElement(Join));
    expect(text()).toContain("Waiting for your main device.");
    expect(button("They match")).toBeUndefined();
  });

  it("a request that is over after a day says so", async () => {
    joinMemory.asked = { user: "u1", at: Date.now() - 25 * 3_600_000 };
    is({ phase: "SET_UP", ended: "REFUSED", server: server({ hasIdentity: true, devices: [main] }) });
    await show(createElement(SetUp));
    expect(text()).toContain("This request has ended. A new device has to be let in within one day.");
    await press("Ask again");
    expect(text()).toContain("Set up on this device");
  });
});

describe("setting up", () => {
  const offered = (patch = {}) => is({ phase: "SET_UP", server: server(patch) });

  it("says the plan's sentences, and nothing it must not say", async () => {
    offered();
    await show(createElement(SetUp));
    for (const words of [
      "only your devices and the other person's devices can open these messages",
      "Somebody who controls the server could deliver a changed app",
      "only after an independent outside team has reviewed it",
      "a server that cheats could read that chat",
      "while it is unlocked and signed in",
      "New devices start empty."
    ])
      expect(text()).toContain(words);
    expect(text()).not.toMatch(/end.to.end|secure chat|nobody can read|can't be read/i);
    expect(door.setUp).not.toHaveBeenCalled();
  });

  it("has no way round the password", async () => {
    door.setUp.mockRejectedValueOnce(askAgain("PASSWORD")).mockRejectedValueOnce(askAgain("PASSWORD", "That password isn't right.")).mockResolvedValue(undefined);
    offered();
    await show(createElement(SetUp));
    expect(password()).toBeNull();
    await press("Set up on this device");
    expect(door.setUp).toHaveBeenLastCalledWith({ name: deviceName() });
    expect(password()).toBe(document.activeElement);
    expect(password()!.getAttribute("aria-invalid")).toBeNull();
    await type(password()!, "wrong");
    await press("Set up on this device");
    expect(door.setUp).toHaveBeenLastCalledWith({ name: deviceName(), password: "wrong" });
    expect(text()).toContain("That password isn't right.");
    expect(password()!.value).toBe("");
    expect(password()!.getAttribute("aria-invalid")).toBe("true");
    expect(buttons().map((one) => one.textContent)).not.toContain("Skip");
  });

  it("a password that was typed while the first request ran stays, and what was sent does not", async () => {
    let refuse: (error: Error) => void = () => {};
    door.setUp.mockImplementation(() => new Promise((_, reject) => { refuse = reject; }));
    const answer = async (error: Error) => {
      await act(async () => refuse(error));
      await settle();
    };
    offered();
    await show(createElement(SetUp));
    await press("Set up on this device");
    await answer(askAgain("PASSWORD"));
    await type(password()!, "first");
    await press("Set up on this device");
    await type(password()!, "second");
    await answer(askAgain("PASSWORD", "That password isn't right."));
    expect(password()!.value).toBe("second");
    await press("Set up on this device");
    expect(door.setUp).toHaveBeenLastCalledWith({ name: deviceName(), password: "second" });
    await answer(askAgain("PASSWORD", "That password isn't right."));
    expect(password()!.value).toBe("");
  });

  it("a password that was typed is never shown in the field for a code", async () => {
    let refuse: (error: Error) => void = () => {};
    door.setUp.mockImplementation(() => new Promise((_, reject) => { refuse = reject; }));
    offered();
    await show(createElement(SetUp));
    await press("Set up on this device");
    await act(async () => refuse(askAgain("PASSWORD")));
    await settle();
    await press("Set up on this device");
    await type(password()!, "my password");
    await act(async () => refuse(askAgain("CODE", "Enter a code.")));
    await settle();
    const field = document.querySelector<HTMLInputElement>("input[autocomplete=one-time-code]")!;
    expect([field.type, field.value]).toEqual(["text", ""]);
  });

  it("nor is one that was typed instead of a code while the code was on its way", async () => {
    let refuse: (error: Error) => void = () => {};
    door.setUp.mockImplementation(() => new Promise((_, reject) => { refuse = reject; }));
    offered();
    await show(createElement(SetUp));
    await press("Set up on this device");
    await act(async () => refuse(askAgain("PASSWORD_OR_CODE")));
    await settle();
    await press("Or a code from your second step, if you use one");
    await type(document.querySelector<HTMLInputElement>("input[autocomplete=one-time-code]")!, "123456");
    await press("Set up on this device");
    await press("Use your password instead");
    await type(password()!, "my password");
    await act(async () => refuse(askAgain("CODE", "Enter a code.")));
    await settle();
    const field = document.querySelector<HTMLInputElement>("input[autocomplete=one-time-code]")!;
    expect([field.type, field.value]).toEqual(["text", ""]);
  });

  it("an account without password or code signs in again", async () => {
    door.setUp.mockRejectedValue(askAgain("FRESH", "Sign in again to go on."));
    offered();
    await show(createElement(SetUp));
    await press("Set up on this device");
    expect(password()).toBeNull();
    expect(button("Sign out and sign in again")).toBeTruthy();
    expect((button("Set up on this device") as HTMLButtonElement).disabled).toBe(true);
  });

  it("warns first where the browser may delete the messages", async () => {
    Object.defineProperty(navigator, "storage", { configurable: true, value: { persist: async () => false } });
    door.setUp.mockResolvedValue(undefined);
    offered();
    await show(createElement(SetUp));
    await press("Set up on this device");
    expect(door.setUp).not.toHaveBeenCalled();
    expect(text()).toContain("This browser may delete your messages when it closes.");
    await press("Set up anyway");
    expect(door.setUp).toHaveBeenCalledTimes(1);
  });

  it("tells Safari about the 7 days", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1");
    offered();
    await show(createElement(SetUp));
    expect(text()).toContain("Safari can delete this site's data if you don't visit for 7 days.");
    await press("How to add it");
    expect(text()).toContain("Add to Home Screen");
    expect(deviceName()).toBe("Safari on iPhone");
  });

  it.each([
    [{ hasIdentity: true, devices: [device("d5")] }, "Your main device was removed, so no new device can be added until you start again."],
    [{ hasIdentity: true, devices: [main, device("d5"), device("d6")] }, "You have 3 devices. Remove one to add this one."],
    [{ mode: "STOPPED", reason: "TRIAL_FULL" }, "The trial is full. Up to 25 people can take part. Ask your administrator."],
    [{ mode: "STOPPED", reason: "TRIAL_ENDED" }, "The trial of Private chat has ended."]
  ])("where it can't be done it says why, and offers no set-up (%#)", async (patch, words) => {
    offered(patch);
    await show(createElement(SetUp));
    expect(text()).toContain(words);
    expect(button("Set up on this device")).toBeUndefined();
  });

  it("says that a device was removed", async () => {
    is({ phase: "SET_UP", ended: "REMOVED", server: server() });
    await show(createElement(SetUp));
    expect(text()).toContain("This device was removed from Private chat.");
  });
});

describe("devices", () => {
  const list = () =>
    is({
      phase: "OPEN",
      server: server({ hasIdentity: true, hereId: "d1", devices: [main, device("d2", { name: "Chrome on Android" }), device("d3", { name: "Safari on iPad", lastSeenAt: daysAgo(65) })] })
    });

  it("are not opened until somebody asks", async () => {
    is({});
    await show(createElement(Devices), "/app/profile");
    expect(door.openPrivate).not.toHaveBeenCalled();
    await press("Show my devices");
    expect(door.openPrivate).toHaveBeenCalledTimes(1);
  });

  it("warn from day 60, and ask before the main one goes", async () => {
    list();
    await show(createElement(Devices), "/app/profile?private-devices");
    expect(text()).toContain("3 of 3 devices. Remove one to add another.");
    expect(text()).toContain("Not opened for 65 days. It is removed after 90.");
    await press("Remove Chrome on Windows");
    expect(door.removeDevice).not.toHaveBeenCalled();
    expect(text()).toContain("This is your main device. Your other devices keep working, but you can't add a new one until you start again.");
    await press("Remove device");
    expect(door.removeDevice).toHaveBeenCalledWith("d1");
  });

  it("start again asks for the password when the server does, and stays open", async () => {
    door.startAgain.mockRejectedValue(askAgain("PASSWORD"));
    list();
    await show(createElement(Devices), "/app/profile?private-devices");
    await press("Start again");
    expect(text()).toContain("Start again with Private chat?");
    const confirm = [...document.querySelectorAll<HTMLButtonElement>("[role=dialog] button[type=submit]")][0];
    await act(async () => confirm.click());
    await settle();
    expect(door.startAgain).toHaveBeenCalledWith({ name: deviceName() });
    expect(password()).toBeTruthy();
    expect(text()).toContain("Start again with Private chat?");
  });
});

describe("the security panel", () => {
  const lists = (saw: unknown) => {
    door.keyChanges.mockImplementation(async (chatId: number | null) =>
      chatId === null
        ? { server: { devices: [], events: [] }, here: null }
        : { server: { devices: [{ id: "a1", name: "Edge on Windows", main: true, createdAt: now }], events: [{ id: "1", what: "SET_UP", deviceName: "Edge on Windows", at: now }] }, here: saw }
    );
  };
  const open = async (saw: unknown) => {
    lists(saw);
    is({ phase: "OPEN", chats: [chat({ state: "NEW", key: "k" })], server: server({ hasIdentity: true, hereId: "d1", devices: [main] }) });
    await show(createElement(SecurityPanel, { ...ABOUT, open: true, onClose: () => {} }));
  };

  it("shows both people's devices, the changes and what the server can see", async () => {
    await open({ devices: ["a1"], changes: [] });
    for (const words of ["Not compared yet", "Asha's devices", "Edge on Windows", "Asha set up Private chat: Edge on Windows", "What the server can see", "It does not get", "Remove this device", "Start again"])
      expect(text()).toContain(words);
    expect(text()).not.toContain("are not the same");
  });

  it("says calmly that the name was another one", async () => {
    lists({ devices: ["a1"], changes: [] });
    is({ phase: "OPEN", chats: [chat({ state: "SAME", key: "k", nameBefore: "Asha Iyer", pin: { comparedAt: now } })], server: server() });
    await show(createElement(SecurityPanel, { ...ABOUT, open: true, onClose: () => {} }));
    expect(text()).toContain("The name was Asha Iyer when you compared numbers.");
  });

  it("does not warn about a list that is gone for a while", async () => {
    door.keyChanges.mockResolvedValue({ server: { devices: [], events: [] }, here: { devices: ["a1"], changes: [] } });
    is({ phase: "OPEN", chats: [chat()], server: server() });
    await show(createElement(SecurityPanel, { ...ABOUT, open: true, onClose: () => {} }));
    expect(text()).not.toContain("are not the same");
  });

  it("says when the server's list and what this device saw differ", async () => {
    await open({ devices: ["a1", "a2"], changes: [] });
    expect(text()).toContain("The server's list and what this device saw are not the same.");
  });
});
