// @vitest-environment jsdom
/** Changing somebody's sign-in address, or giving them their first HR role, takes their private chat devices with it as a password reset does: the edit dialog says so as soon as it is typed. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UserEditDialog } from "../../src/pages/AdminPages";
import { BUDDY_STATUS_KEY } from "../../src/services/buddy-api";
import { HR_STATUS_KEY } from "../../src/services/hr-api";
import { useAuthStore } from "../../src/store/auth";

const WARNING = "Their private chat devices are removed, and they can't open their private messages any more.";
const PERSON = { id: "u1", name: "Asha", email: "asha@x.test", status: "ACTIVE", role: { name: "EMPLOYEE" }, heldRoles: ["EMPLOYEE"] };
let root: Root | undefined;
async function open({ user = {}, viewer = {}, possible = true }: { user?: object; viewer?: object; possible?: boolean } = {}) {
  useAuthStore.setState({ user: { id: "admin", role: "SUPER_ADMIN", ...viewer } as never });
  const qc = new QueryClient({ defaultOptions: { queries: { staleTime: Infinity, retry: false, enabled: false } } });
  qc.setQueryData(BUDDY_STATUS_KEY, possible ? { privatePossible: true } : { reason: null });
  qc.setQueryData(HR_STATUS_KEY, { entitled: { core: true }, on: { core: true } });
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root!.render(createElement(QueryClientProvider, { client: qc }, createElement(MemoryRouter, null, createElement(UserEditDialog, { user: { ...PERSON, ...user } as never, onClose: () => {}, eligibleManagers: [], onSubmit: () => {} })))));
}
const address = async (value: string) => {
  const input = document.querySelector<HTMLInputElement>("#ue-email")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const warned = () => (document.body.textContent ?? "").split(WARNING).length - 1;

beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => {
  act(() => root?.unmount());
  document.body.innerHTML = "";
});

describe("the edit dialog", () => {
  it("warns once the address is another one, and not of the same in other letters", async () => {
    await open();
    expect(warned()).toBe(0);
    await address(" ASHA@x.test ");
    expect(warned()).toBe(0);
    await address("asha.new@x.test");
    expect(warned()).toBe(1);
    await address("asha@x.test");
    expect(warned()).toBe(0);
  });
  it("warns of a first HR role", async () => {
    await open();
    const box = [...document.querySelectorAll("label")].find((label) => label.textContent?.trim() === "HR")!.querySelector<HTMLButtonElement>("button")!;
    await act(async () => box.click());
    expect(warned()).toBe(1);
  });
  it("says nothing of one's own account, nor where Private chat was never possible", async () => {
    await open({ user: { id: "admin" } });
    await address("other@x.test");
    expect(warned()).toBe(0);
    act(() => root?.unmount());
    document.body.innerHTML = "";
    await open({ possible: false });
    await address("other@x.test");
    expect(warned()).toBe(0);
  });
});
