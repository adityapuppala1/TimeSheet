// @vitest-environment jsdom
/** Signing in with a finger or a face, from the sign-in page to the server: the offer, the button, and what is said when it does not work. */
import { DEVICE_KEY_CODES } from "@timesheet/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deviceKeyProblem } from "../../src/lib/device-key";
import { PhoneKeyError } from "../../src/lib/phone-key";
import { Login } from "../../src/pages/Login";
import { authApi, brandingApi, setAccessToken } from "../../src/services/api";
import { deviceKeysApi } from "../../src/services/device-keys-api";
import { useAuthStore } from "../../src/store/auth";

const w = window as unknown as { TimeSphereKey?: unknown };
const ANA = { user: { id: "u1", name: "Ana Roy", email: "ana@example.com", role: "EMPLOYEE" }, accessToken: "fresh" };
const HERE = { keyId: "k1", workspaceId: "w1", name: "Ana Roy", detail: "ana@example.com", person: "u1" };
const BEN = { keyId: "k2", workspaceId: "w1", name: "Ben Shah", detail: "ben@example.com", person: "u2" };
const LIST = { keys: [], most: 5, cantAdd: null, needsCode: false };
const refusedWith = (code: string, message = "words of the server") => ({ response: { status: 401, data: { code, message } } });

let root: Root;
let host: HTMLElement;
let sent: { kind: string }[];
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
/** What has to come, however busy the computer is. */
const comes = async (check: () => void) => {
  for (let i = 0; i < 100; i += 1) {
    try {
      return check();
    } catch {
      await settle();
    }
  }
  check();
};
const button = (name: RegExp) => [...document.querySelectorAll("button")].find((b) => name.test(b.getAttribute("aria-label") ?? b.textContent ?? ""));
const press = async (name: RegExp) => {
  for (let i = 0; i < 60 && !(button(name) && !button(name)!.disabled); i += 1) await settle();
  act(() => button(name)!.click());
  await settle();
};
const type = (id: string, value: string) => act(() => {
  const el = document.getElementById([...host.querySelectorAll("label")].find((l) => l.textContent === id)!.htmlFor) as HTMLInputElement;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
  el.dispatchEvent(new Event("input", { bubbles: true }));
});
/** The phone app: `answers` for each kind of message. */
function phone(answers: Record<string, object>) {
  sent = [];
  const bridge = { onmessage: null as ((event: { data: string }) => void) | null, postMessage(text: string) {
    const message = JSON.parse(text) as { id: number; kind: string };
    sent.push(message);
    setTimeout(() => bridge.onmessage?.({ data: JSON.stringify({ ok: true, id: message.id, ...answers[message.kind] }) }), 0);
  } };
  w.TimeSphereKey = bridge;
}
const show = async () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => root.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(Login)))));
  await settle();
};
const signInWithPassword = async () => {
  type("Email", "ana@example.com");
  type("Password", "a password");
  act(() => { host.querySelector("form")!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true })); });
  await settle();
};
const kinds = () => sent.map((m) => m.kind);
const nobody = () => {
  setAccessToken(null);
  useAuthStore.setState({ user: null } as never);
};
const signedIn = () => useAuthStore.getState().user?.id ?? null;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  window.matchMedia = (() => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} })) as never;
  localStorage.clear();
  nobody();
  vi.spyOn(authApi, "ssoMethods").mockResolvedValue({ passwordEnabled: true, providers: [], apex: false } as never);
  vi.spyOn(brandingApi, "get").mockResolvedValue({ displayName: "Halden", hasLogo: false, logoVersion: null } as never);
  vi.spyOn(authApi, "login").mockResolvedValue(ANA as never);
  vi.spyOn(deviceKeysApi, "list").mockResolvedValue(LIST);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  delete w.TimeSphereKey;
  nobody();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("the offer after a password", () => {
  it("is not made in a browser", async () => {
    await show();
    await signInWithPassword();
    await comes(() => expect([signedIn(), button(/Switch it on/)]).toEqual(["u1", undefined]));
    expect(deviceKeysApi.list).not.toHaveBeenCalled();
  });
  it("switches it on with the password that was typed, and only then goes in", async () => {
    phone({ state: { available: "yes", keys: [] }, add: { publicKey: "pub", signature: "sig", device: "Pixel\u0007 9" } });
    vi.spyOn(deviceKeysApi, "addOptions").mockResolvedValue({ keyId: "k1", workspaceId: "w1", challenge: "c", expiresInSeconds: 120 });
    const add = vi.spyOn(deviceKeysApi, "add").mockResolvedValue({} as never);
    await show();
    await signInWithPassword();
    expect(signedIn()).toBeNull();
    await press(/Switch it on/);
    await comes(() => expect(signedIn()).toBe("u1"));
    expect(kinds().at(-1)).toBe("keep");
    expect(deviceKeysApi.addOptions).toHaveBeenCalledWith("a password", undefined, "fresh");
    expect(add).toHaveBeenCalledWith({ keyId: "k1", challenge: "c", kind: "APP_ANDROID", publicKey: "pub", signature: "sig", name: "Pixel 9" }, "fresh");
  });
  it("is not kept by the phone when the server refuses the key", async () => {
    phone({ state: { available: "yes", keys: [] }, add: { publicKey: "pub", signature: "sig", device: "Pixel" } });
    vi.spyOn(deviceKeysApi, "addOptions").mockResolvedValue({ keyId: "k1", workspaceId: "w1", challenge: "c", expiresInSeconds: 120 });
    vi.spyOn(deviceKeysApi, "add").mockRejectedValue(refusedWith("X"));
    await show();
    await signInWithPassword();
    await press(/Switch it on/);
    await comes(() => expect(document.querySelector("[role=alert]")?.textContent).toBe("words of the server"));
    expect(kinds()).not.toContain("keep");
    await press(/Not now/);
    await comes(() => expect(signedIn()).toBe("u1"));
  });
  it("comes once: after Not now that person is not asked again", async () => {
    phone({ state: { available: "yes", keys: [] } });
    await show();
    await signInWithPassword();
    await press(/Not now/);
    await comes(() => expect(signedIn()).toBe("u1"));
    act(nobody);
    await signInWithPassword();
    await comes(() => expect([signedIn(), button(/Switch it on/)]).toEqual(["u1", undefined]));
  });
  it.each([
    ["the phone has no finger", { available: "none-enrolled", keys: [] }, LIST],
    ["the workspace does not take it", { available: "yes", keys: [] }, { ...LIST, cantAdd: { code: "X", message: "off" } }],
    ["five others are on it", { available: "yes", keys: [2, 3, 4, 5, 6].map((n) => ({ ...BEN, keyId: `k${n}`, person: `u${n}` })) }, LIST],
    ["an older app has somebody else's key", { available: "yes", key: BEN }, LIST],
    ["a code would be needed", { available: "yes", keys: [] }, { ...LIST, needsCode: true }]
  ])("is not made when %s", async (_, state, list) => {
    phone({ state });
    vi.mocked(deviceKeysApi.list).mockResolvedValue(list);
    await show();
    await signInWithPassword();
    await comes(() => expect([signedIn(), button(/Switch it on/)]).toEqual(["u1", undefined]));
  });
});

describe("the button", () => {
  const ready = (sign: object) => {
    phone({ state: { available: "yes", keys: [HERE] }, sign });
    vi.spyOn(deviceKeysApi, "signInOptions").mockResolvedValue({ keyId: "k1", workspaceId: "w1", challenge: "c", expiresInSeconds: 120 });
  };
  it("is only there on a phone with a key", async () => {
    phone({ state: { available: "yes", keys: [] } });
    await show();
    expect(button(/Sign in as/)).toBeUndefined();
  });
  it("signs in with the phone's signature", async () => {
    ready({ signature: "sig" });
    const signIn = vi.spyOn(deviceKeysApi, "signIn").mockResolvedValue(ANA as never);
    await show();
    await press(/Sign in as Ana/);
    await comes(() => expect(signedIn()).toBe("u1"));
    expect(signIn).toHaveBeenCalledWith(expect.objectContaining({ keyId: "k1", challenge: "c", signature: "sig" }));
  });
  it("asks who it is when the phone has more than one account, and signs with that one's key", async () => {
    phone({ state: { available: "yes", keys: [HERE, BEN] }, sign: { signature: "sig" } });
    const options = vi.spyOn(deviceKeysApi, "signInOptions").mockResolvedValue({ keyId: "k2", workspaceId: "w1", challenge: "c", expiresInSeconds: 120 });
    vi.spyOn(deviceKeysApi, "signIn").mockResolvedValue({ user: { id: "u2", name: "Ben Shah", email: "ben@example.com", role: "EMPLOYEE" }, accessToken: "fresh" } as never);
    await show();
    expect(host.textContent).toContain("Who is signing in?");
    expect(host.textContent).toContain("ben@example.com");
    expect(kinds()).not.toContain("sign");
    await press(/Sign in as Ben/);
    await comes(() => expect(signedIn()).toBe("u2"));
    expect(options).toHaveBeenCalledWith("k2");
    expect(sent.find((m) => m.kind === "sign")).toMatchObject({ keyId: "k2", challenge: "c" });
    expect(kinds()).not.toContain("describe");
  });
  it("gives a key from an older app its email after the first sign-in", async () => {
    phone({ state: { available: "yes", key: { keyId: "k1", workspaceId: "w1", name: "Ana Roy" } }, sign: { signature: "sig" } });
    vi.spyOn(deviceKeysApi, "signInOptions").mockResolvedValue({ keyId: "k1", workspaceId: "w1", challenge: "c", expiresInSeconds: 120 });
    vi.spyOn(deviceKeysApi, "signIn").mockResolvedValue(ANA as never);
    await show();
    await press(/Sign in as Ana/);
    await comes(() => expect(sent.find((m) => m.kind === "describe")).toMatchObject({ keyId: "k1", detail: "ana@example.com", person: "u1" }));
  });
  it("takes one account off the phone", async () => {
    phone({ state: { available: "yes", keys: [HERE, BEN] } });
    await show();
    await press(/^Edit$/);
    await press(/Remove Ben Shah, ben@example.com/);
    expect(kinds()).not.toContain("forget");
    await press(/Take it off/);
    await comes(() => expect(sent.find((m) => m.kind === "forget")).toMatchObject({ keyId: "k2" }));
  });
  it("says nothing when the person closed the question", async () => {
    ready({ ok: false, why: "cancelled" });
    await show();
    await press(/Sign in as Ana/);
    await comes(() => expect([kinds().slice(-2), button(/Sign in as Ana/)?.disabled]).toEqual([["sign", "state"], false]));
    expect([document.querySelector("[role=alert]"), signedIn()]).toEqual([null, null]);
    expect(kinds()).not.toContain("forget");
  });
  it("goes when the phone has lost its key, and still says why", async () => {
    ready({ ok: false, why: "gone" });
    await show();
    phone({ state: { available: "yes", keys: [] }, sign: { ok: false, why: "gone" } });
    await press(/Sign in as Ana/);
    await comes(() => expect(document.querySelector("[role=alert]")?.textContent).toMatch(/have changed/));
    await comes(() => expect(button(/Sign in as Ana/)).toBeUndefined());
  });
  it("lets the phone forget a key the server refuses, and no other time", async () => {
    ready({ signature: "sig" });
    const signIn = vi.spyOn(deviceKeysApi, "signIn").mockRejectedValue(refusedWith(DEVICE_KEY_CODES.EXPIRED));
    await show();
    await press(/Sign in as Ana/);
    await comes(() => expect(document.querySelector("[role=alert]")).not.toBeNull());
    expect(kinds()).not.toContain("forget");
    signIn.mockRejectedValue(refusedWith(DEVICE_KEY_CODES.REFUSED));
    await press(/Sign in as Ana/);
    await comes(() => expect(kinds()).toContain("forget"));
  });
});

it("has words for every refusal of the phone, and none for a closed question", () => {
  expect(deviceKeyProblem(new PhoneKeyError("cancelled"))).toBeNull();
  for (const why of ["wait", "locked", "gone", "busy", "full", "failed", "unknown", "something new"]) expect(deviceKeyProblem(new PhoneKeyError(why as never)), why).toMatch(/\.$/);
});
