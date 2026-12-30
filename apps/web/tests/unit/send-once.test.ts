// @vitest-environment jsdom
/** A double click in Profile and at sign-in security sends once. The second press comes before React has drawn the button as disabled. */
import { QueryClient, QueryClientProvider, useMutation } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ForcedPasswordChange } from "../../src/components/ForcedPasswordChange";
import { TwoFactorPanel } from "../../src/components/TwoFactorPanel";
import { useSendOnce } from "../../src/lib/use-send-once";
import { Profile } from "../../src/pages/Profile";
import { authApi } from "../../src/services/api";
import { useAuthStore } from "../../src/store/auth";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never;
// Nothing leaves this test: every other call of the page waits for ever.
vi.mock("axios", async (original) => {
  const real = await original<{ default: { create: (...args: unknown[]) => { defaults: { adapter: unknown } } } }>();
  const create = (...args: unknown[]) => {
    const made = real.default.create(...args);
    made.defaults.adapter = () => new Promise(() => {});
    return made;
  };
  return { ...real, default: Object.assign(Object.create(real.default as object), { create }) };
});

let root: Root;
const settle = () => act(async () => void (await new Promise((r) => setTimeout(r, 20))));
const show = async (element: ReactElement) => {
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => root.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, element))));
  await settle();
};
const fill = (el: Element, value: string) =>
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
const twice = async (name: RegExp) => {
  const el = [...document.querySelectorAll("button")].find((b) => name.test(b.textContent ?? ""))!;
  act(() => {
    el.click();
    el.click();
  });
  await settle();
};
const passwords = () => {
  const fields = [...document.querySelectorAll('input[type="password"]')];
  expect(fields).toHaveLength(3);
  ["Old-pass-2026", "New-pass-2026", "New-pass-2026"].forEach((value, n) => fill(fields[n], value));
};
beforeEach(() => useAuthStore.setState({ user: { id: "u1", name: "Nisha Patel", email: "nisha@example.test", role: "EMPLOYEE", permissions: [] } as never, hydrated: true }));
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  useAuthStore.setState({ user: undefined });
});

it("Profile: Update password, and the text says what happens to other devices", async () => {
  const change = vi.spyOn(authApi, "changePassword").mockRejectedValueOnce(new Error("no")).mockReturnValue(new Promise(() => {}));
  await show(createElement(Profile));
  expect(document.body.textContent).toContain("You stay signed in here, and every other device is signed out.");
  passwords();
  await twice(/Update password/);
  expect(change).toHaveBeenCalledTimes(1);
  // It failed: the next press sends again.
  await twice(/Update password/);
  expect(change).toHaveBeenCalledTimes(2);
});

it("the password that has to be changed at sign-in", async () => {
  const change = vi.spyOn(authApi, "changePassword").mockReturnValue(new Promise(() => {}));
  await show(createElement(ForcedPasswordChange));
  passwords();
  const form = document.querySelector("form")!;
  act(() => {
    form.requestSubmit();
    form.requestSubmit();
  });
  await settle();
  expect(change).toHaveBeenCalledTimes(1);
});

it("setting up two-factor sign-in", async () => {
  const setup = vi.spyOn(authApi, "mfaSetup").mockReturnValue(new Promise(() => {}));
  vi.spyOn(authApi, "mfaStatus").mockResolvedValue({ enabled: false } as never);
  await show(createElement(TwoFactorPanel));
  await twice(/two-factor|two-step|authenticator|set up/i);
  expect(setup).toHaveBeenCalledTimes(1);
});

/** The mutation is forgotten while its answer is on the way, as a form that is closed does. */
it("can send again after a reset in the middle", async () => {
  let answer = () => {};
  const sent = vi.fn(() => new Promise<void>((done) => (answer = done)));
  let reset = () => {};
  function Form() {
    const mutation = useMutation({ mutationFn: sent });
    const send = useSendOnce(mutation.mutateAsync);
    reset = mutation.reset;
    return createElement("button", { onClick: () => send() }, "Send");
  }
  await show(createElement(Form));
  await twice(/Send/);
  act(() => reset());
  act(() => answer());
  await settle();
  await twice(/Send/);
  expect(sent).toHaveBeenCalledTimes(2);
});

it("new recovery codes: no Cancel while they are being made", async () => {
  const codes = vi.spyOn(authApi, "mfaRecoveryCodes").mockReturnValue(new Promise(() => {}));
  vi.spyOn(authApi, "mfaStatus").mockResolvedValue({ enabled: true, recoveryCodesLeft: 8 } as never);
  await show(createElement(TwoFactorPanel));
  await twice(/New recovery codes/);
  fill(document.querySelector("#mfa-manage")!, "123456");
  await twice(/Make new codes/);
  expect(codes).toHaveBeenCalledTimes(1);
  expect([...document.querySelectorAll("button")].find((b) => b.textContent === "Cancel")!.disabled).toBe(true);
});
