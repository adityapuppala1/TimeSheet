// @vitest-environment jsdom
/** The pages before sign-in in the phone design: when they have it, that nothing typed is lost, and that the code field is one real field. */
import type { PhoneDesign } from "@timesheet/shared";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { codeOf, nextCode } from "../../src/components/phone/signin/parts";
import { FindWorkspace } from "../../src/pages/FindWorkspace";
import { ForgotPassword } from "../../src/pages/ForgotPassword";
import { Login } from "../../src/pages/Login";
import { authApi, brandingApi, type WorkspaceBranding } from "../../src/services/api";

const KEY = "timesheet:phone-look";
const ON: PhoneDesign = { enabled: true, look: "professional", fixed: false };
const answer = (phoneDesign?: PhoneDesign): WorkspaceBranding => ({ displayName: "Halden", hasLogo: false, logoVersion: null, phoneDesign });

let root: Root;
let host: HTMLElement;
let narrow = true;
const listeners = new Set<() => void>();
const settle = () => act(async () => {
  await new Promise((r) => setTimeout(r, 20));
});
const show = async (page: ReactElement) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => root.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, page))));
  await settle();
};
const look = () => document.documentElement.dataset.look;
const phonePage = () => host.querySelector(".signin, .signin-page") !== null;
const field = (label: string) => document.getElementById([...host.querySelectorAll("label")].find((l) => l.textContent === label)!.htmlFor) as HTMLInputElement;
const type = (el: HTMLInputElement, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
const press = async (name: string) => {
  act(() => [...host.querySelectorAll("button")].find((b) => (b.getAttribute("aria-label") ?? b.textContent) === name)!.click());
  await settle();
};

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  window.matchMedia = ((query: string) => ({
    get matches() { return query.includes("max-width: 1023.98px") && narrow; },
    addEventListener: (_: string, run: () => void) => listeners.add(run),
    removeEventListener: (_: string, run: () => void) => listeners.delete(run)
  })) as never;
  narrow = true;
  localStorage.clear();
  vi.spyOn(authApi, "ssoMethods").mockResolvedValue({ passwordEnabled: true, providers: [], apex: false } as never);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("which design the login page has", () => {
  it.each([
    ["the workspace's", ON, null, "professional"],
    ["the one this browser remembers", ON, "classic", "classic"],
    ["the workspace's, when it holds for everybody", { ...ON, fixed: true }, "classic", "professional"]
  ] as const)("%s", async (_, design, kept, expected) => {
    if (kept) localStorage.setItem(KEY, kept);
    vi.spyOn(brandingApi, "get").mockResolvedValue(answer(design));
    await show(createElement(Login));
    expect([look(), phonePage()]).toEqual([expected, true]);
    // The person's own look is not overwritten by the workspace's.
    expect(localStorage.getItem(KEY)).toBe(kept);
  });

  it("is the old one while the design is off, and the remembered look is forgotten", async () => {
    localStorage.setItem(KEY, "classic");
    vi.spyOn(brandingApi, "get").mockResolvedValue(answer({ ...ON, enabled: false }));
    await show(createElement(Login));
    expect([look(), phonePage(), localStorage.getItem(KEY)]).toEqual([undefined, false, null]);
  });

  it("is the old one when the workspace could not be asked", async () => {
    vi.spyOn(brandingApi, "get").mockRejectedValue(new Error("offline"));
    await show(createElement(Login));
    expect([look(), phonePage()]).toEqual([undefined, false]);
  });

  it("is right from the first moment of the next visit", async () => {
    vi.spyOn(brandingApi, "get").mockResolvedValueOnce(answer(ON)).mockReturnValue(new Promise(() => {}));
    await show(createElement(Login));
    act(() => root.unmount());
    expect(look()).toBeUndefined();
    root = createRoot(host);
    await show(createElement(Login));
    expect([look(), phonePage()]).toEqual(["professional", true]);
  });
});

it("keeps what was typed, and the cursor, when the page is drawn in its other layout", async () => {
  vi.spyOn(brandingApi, "get").mockResolvedValue(answer(ON));
  await show(createElement(Login));
  type(field("Email"), "ana@example.com");
  act(() => field("Password").focus());
  narrow = false;
  act(() => listeners.forEach((run) => run()));
  expect(phonePage()).toBe(false);
  expect(field("Email").value).toBe("ana@example.com");
  expect(document.activeElement).toBe(field("Password"));
});

it("sends the code of the second step as typed into one field, and a recovery code as it is", async () => {
  vi.spyOn(brandingApi, "get").mockResolvedValue(answer(ON));
  const login = vi.spyOn(authApi, "login").mockResolvedValue({ mfaRequired: true, mfaToken: "t" });
  const send = vi.spyOn(authApi, "loginMfa").mockRejectedValue({ response: { data: { message: "That code is wrong." } } });
  await show(createElement(Login));
  type(field("Email"), "ana@example.com");
  type(field("Password"), "long-enough");
  await press("Sign in");
  expect(login.mock.calls).toEqual([["ana@example.com", "long-enough", false]]);
  const code = field("Verification code");
  expect([code.autocomplete, code.inputMode]).toEqual(["one-time-code", "numeric"]);
  type(code, "123 456");
  await press("Verify and sign in");
  expect(send.mock.calls).toEqual([["t", "123456"]]);
  expect(host.querySelector('[role="alert"]')!.textContent).toBe("That code is wrong.");
  await press("Use a recovery code");
  type(field("Recovery code"), "ABCDE-FGHJK");
  await press("Verify and sign in");
  expect(send.mock.calls[1]).toEqual(["t", "ABCDE-FGHJK"]);
});

it("a sent reset says the same for every address, and an error stays on the page", async () => {
  vi.spyOn(brandingApi, "get").mockResolvedValue(answer(ON));
  const send = vi.spyOn(authApi, "forgotPassword").mockRejectedValueOnce({ response: { data: { message: "Too many tries." } } }).mockResolvedValue({} as never);
  await show(createElement(ForgotPassword));
  type(field("Email"), "nobody@example.com");
  await press("Send reset link");
  expect(host.querySelector('[role="alert"]')!.textContent).toContain("Too many tries.");
  await press("Send reset link");
  expect(send).toHaveBeenCalledTimes(2);
  expect(host.textContent).toContain("If nobody@example.com has an account, a link is on its way.");
  expect(document.activeElement?.textContent).toBe("Check your email");
});

it("the workspace finder only follows what the browser remembers, and asks nobody", async () => {
  const asked = vi.spyOn(brandingApi, "get");
  await show(createElement(FindWorkspace));
  expect([look(), phonePage()]).toEqual([undefined, false]);
  act(() => root.unmount());
  localStorage.setItem(KEY, "classic");
  root = createRoot(host);
  await show(createElement(FindWorkspace));
  expect([look(), phonePage(), asked.mock.calls.length]).toEqual(["classic", true, 0]);
});

it("takes the digits out of whatever was pasted", () => {
  expect(["123 456", "123-456", "Your code: 123456.", "12"].map(codeOf)).toEqual(["123456", "123456", "123456", "12"]);
});

it("lets a new code take the place of a refused one", () => {
  expect(nextCode("111111", "1111112", true)).toBe("2");
  expect(nextCode("111111", "111111222222", false)).toBe("222222");
  expect(nextCode("111111", "1111112", false)).toBe("111111");
  expect(nextCode("111111", "11111", true)).toBe("11111");
  expect(nextCode("12", "123", true)).toBe("123");
});

describe("in the phone app from a store", () => {
  beforeEach(() => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Linux; Android 16; wv) Chrome/140.0 TimeSphereApp/9.0.1");
    vi.spyOn(brandingApi, "get").mockResolvedValue(answer(ON));
  });

  it("offers no company sign-in it cannot do, and no way to the page that sells the product", async () => {
    vi.spyOn(authApi, "ssoMethods").mockResolvedValue({ passwordEnabled: true, providers: ["GOOGLE"], apex: false } as never);
    await show(createElement(Login));
    expect(host.textContent).toContain("Here, use your password");
    expect(host.textContent).not.toContain("Continue with Google");
    expect(host.textContent).not.toContain("See what TimeSphere does");
    expect(host.querySelector('a[href="/"]')).toBeNull();
  });

  it("says so when company sign-in is the only way", async () => {
    vi.spyOn(authApi, "ssoMethods").mockResolvedValue({ passwordEnabled: false, providers: ["SAML"], apex: false } as never);
    await show(createElement(Login));
    expect(host.textContent).toContain("ask your administrator to allow a password");
    expect(host.textContent).not.toContain("No sign-in method is currently configured");
  });
});
