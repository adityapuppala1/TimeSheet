// @vitest-environment jsdom
/** Outside services on screen: by hand without a connection, consent before a check, the test mark, and keys that are never shown again. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HrServiceItem, HrServiceLeftover, HrServicePanel, HrServiceSetup } from "@timesheet/shared";
import { HrServiceCard } from "../../src/components/hiring/HrServiceCard";
import { HrServicesSettings } from "../../src/components/people/HrServicesSettings";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
const post = vi.fn();
const put = vi.fn();
vi.mock("../../src/services/api", async (original) => ({
  ...(await original<typeof import("../../src/services/api")>()),
  api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a), put: (...a: unknown[]) => put(...a), defaults: { baseURL: "/api" } }
}));
let on = true;
vi.mock("../../src/lib/use-hrms", async (original) => ({ ...(await original<typeof import("../../src/lib/use-hrms")>()), useHrmsStatus: () => ({ enabled: { core: true, hiring: true, connectors: on } }) }));

let root: Root | undefined;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  for (const mock of [get, post, put]) mock.mockReset();
  on = true;
  useAuthStore.setState({ user: { id: "me1", name: "Meera Test", role: "SUPER_ADMIN", permissions: ["hr:hiring", "hr:config", "hr:manage", "hr:documents:sensitive"] } as never, hydrated: true } as never);
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});
const flush = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
async function mount(node: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, node))));
  await flush();
}
const text = () => document.body.textContent ?? "";
const button = (label: string) => [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === label);
const click = async (label: string) => {
  expect(button(label), label).toBeTruthy();
  await act(async () => { button(label)!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
  await flush();
};
const field = (labelText: string) => document.getElementById([...document.querySelectorAll("label")].find((l) => l.textContent?.trim().startsWith(labelText))!.getAttribute("for")!) as HTMLInputElement;
const setValue = async (input: Element, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input) as object, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event(input.tagName === "SELECT" ? "change" : "input", { bubbles: true }));
  });
  await flush();
};

const no = { again: false, changes: false, close: false, cancel: false, refresh: false, declined: false, finish: false, upload: false, withdrawn: false };
const item = (over: Partial<HrServiceItem>): HrServiceItem => ({
  id: "s1", kind: "JOB_BOARD", status: "OPEN", byHand: true, title: "Sample Jobs", url: "", openedOn: "2026-12-20", doneAt: null, createdBy: { id: "u1", name: "Meera Test" } as never,
  outdated: false, offerVersion: null, error: null, consent: null, checks: [], result: null, note: null, file: null, history: [], version: 3, can: no, ...over
});
const panel = (over: Partial<HrServicePanel>): HrServicePanel => ({ kind: "JOB_BOARD", items: [], service: null, posting: null, blocked: null, can: { start: true }, ...over });
const card = (kind: HrServicePanel["kind"]) => createElement(HrServiceCard, { kind, id: "x1" });

describe("the card on a job, an application and an offer", () => {
  it("asks for nothing and shows nothing while the module is off", async () => {
    on = false;
    await mount(card("JOB_BOARD"));
    expect(get).not.toHaveBeenCalled();
    expect(text()).toBe("");
  });

  it.each([403, 404])("shows nothing to somebody who may not see it (%i)", async (status) => {
    get.mockRejectedValue({ isAxiosError: true, response: { status } });
    await mount(card("BACKGROUND_CHECK"));
    expect(text()).toBe("");
  });

  it("works by hand with no service: the text to copy, and a posting that is recorded", async () => {
    get.mockResolvedValue({ data: panel({ posting: { text: "Backend engineer in Pune", url: null } }) });
    post.mockResolvedValue({ data: panel({ items: [item({})] }) });
    await mount(card("JOB_BOARD"));
    expect(text()).toContain("Backend engineer in Pune");
    expect(text()).toContain("There is no public link");
    expect(button("Copy the link")).toBeUndefined();
    expect(text()).not.toContain("Post with");
    await click("Record a posting");
    await setValue(field("Job board"), "Sample Jobs");
    await setValue(field("Online since"), "2026-12-20");
    await click("Save");
    expect(post).toHaveBeenCalledWith("/hr/services/postings/of/x1", { by: "HAND", title: "Sample Jobs", url: "", openedOn: "2026-12-20" });
    expect(text()).toContain("By hand");
  });

  it("does not ask for checks without the right to them", async () => {
    useAuthStore.setState({ user: { id: "me1", permissions: ["hr:hiring"] } as never } as never);
    get.mockClear();
    await mount(card("BACKGROUND_CHECK"));
    expect(get.mock.calls.some(([url]) => String(url).includes("/checks/"))).toBe(false);
  });
  it("starts no check without the person's consent", async () => {
    get.mockResolvedValue({ data: panel({ kind: "BACKGROUND_CHECK", service: { name: "Sample Checks", test: false } }) });
    post.mockResolvedValue({ data: panel({ kind: "BACKGROUND_CHECK" }) });
    await mount(card("BACKGROUND_CHECK"));
    await click("Request with Sample Checks");
    expect(text()).toContain("go to: Sample Checks");
    await click("Send the request");
    expect(post).not.toHaveBeenCalled();
    expect(text()).toContain("Without it no check may start");
    await setValue(field("How they agreed"), "EMAIL");
    await setValue(field("Agreed on"), "2026-12-20");
    const agreed = [...document.querySelectorAll("label")].find((l) => l.textContent?.includes("I can show it"))!;
    await act(async () => { document.getElementById(agreed.getAttribute("for")!)!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await click("Send the request");
    expect(post).toHaveBeenCalledWith("/hr/services/checks/of/x1", expect.objectContaining({ by: "SERVICE", agreed: true, consentHow: "EMAIL", consentOn: "2026-12-20" }));
  });

  it("offers no second check while one is going on, and no second posting with the service", async () => {
    const service = { name: "Sample Service", test: false };
    get.mockResolvedValueOnce({ data: panel({ kind: "BACKGROUND_CHECK", service, items: [item({ kind: "BACKGROUND_CHECK" })] }) });
    await mount(card("BACKGROUND_CHECK"));
    expect(button("Record a check")).toBeUndefined();
    act(() => root!.unmount());
    get.mockResolvedValueOnce({ data: panel({ service, items: [item({ byHand: false })] }) });
    await mount(card("JOB_BOARD"));
    expect(button("Post with Sample Service")).toBeUndefined();
    expect(button("Record a posting")).toBeTruthy();
  });

  it("marks the test service and asks before a letter leaves", async () => {
    get.mockResolvedValue({ data: panel({ kind: "E_SIGNATURE", service: { name: "Test connection (no real service)", test: true } }) });
    post.mockResolvedValue({ data: panel({ kind: "E_SIGNATURE" }) });
    await mount(card("E_SIGNATURE"));
    expect(text()).toContain("reaches no real service");
    await click("Send with Test connection (no real service)");
    expect(post).not.toHaveBeenCalled();
    await click("Send the letter");
    expect(post).toHaveBeenCalledWith("/hr/services/signatures/of/x1", { by: "SERVICE" });
  });

  it("says state, problem and result in words, and offers only what may be done", async () => {
    get.mockResolvedValue({ data: panel({ kind: "BACKGROUND_CHECK", can: { start: false }, items: [
      item({ kind: "BACKGROUND_CHECK", status: "FAILED", byHand: false, error: "NO_ANSWER" as never, can: { ...no, again: true } }),
      item({ id: "s2", kind: "BACKGROUND_CHECK", status: "DONE", result: "CONCERN", checks: ["IDENTITY"], consent: { on: "2026-12-19", how: "EMAIL", by: null, withdrawnOn: null }, file: { id: "f", name: "report.pdf", addedAt: "2026-12-21T00:00:00Z" } })
    ] }) });
    post.mockResolvedValue({ data: panel({ kind: "BACKGROUND_CHECK" }) });
    await mount(card("BACKGROUND_CHECK"));
    for (const words of ["Needs a decision", "Checks: Identity", "Agreed on", "Download report.pdf"]) expect(text()).toContain(words);
    expect(button("Record a check")).toBeUndefined();
    expect(button("Cancel")).toBeUndefined();
    await click("Try again");
    expect(post).toHaveBeenCalledWith("/hr/services/checks/s1/again", { version: 3 });
  });

  it("asks before the consent is taken back, then keeps only the date", async () => {
    const agreed = { on: "2026-12-19", how: "EMAIL" as const, by: null };
    get.mockResolvedValue({ data: panel({ kind: "BACKGROUND_CHECK", items: [item({ kind: "BACKGROUND_CHECK", consent: { ...agreed, withdrawnOn: null }, can: { ...no, withdrawn: true } })] }) });
    post.mockResolvedValue({ data: panel({ kind: "BACKGROUND_CHECK", items: [item({ kind: "BACKGROUND_CHECK", status: "CANCELLED", consent: { ...agreed, withdrawnOn: "2026-12-26" } })] }) });
    await mount(card("BACKGROUND_CHECK"));
    await click("Consent withdrawn");
    expect(post).not.toHaveBeenCalled();
    await act(async () => { document.querySelector("[role=alertdialog] button:last-of-type")!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await flush();
    expect(post).toHaveBeenCalledWith("/hr/services/checks/s1/withdrawn", { version: 3 });
    expect(text()).toMatch(/withdrawn/i);
    expect(button("Consent withdrawn")).toBeUndefined();
  });
});

const provider = { id: "TEST", name: "Test connection (no real service)", fields: [
  { key: "key", label: "Key", help: "", secret: true, required: true, choices: null },
  { key: "answer", label: "What the test service does", help: "", secret: false, required: true, choices: [{ value: "GOOD", label: "Finishes with no concerns" }] }
] };
const connection = { provider: "TEST", name: provider.name, test: true, connectedAt: "2026-12-20T00:00:00Z", connectedBy: null, testedAt: "2026-12-20T00:00:00Z", testCode: "OK" as const, values: { answer: "GOOD" }, secretsSet: ["key"], working: true, open: 2, webhookUrl: "https://hr.example.com/api/hr-services/webhook/default/checks", version: 4 };
const left = (over: Partial<HrServiceLeftover> = {}): HrServiceLeftover => ({ id: "t1", kind: "BACKGROUND_CHECK", provider: "TEST", service: provider.name, reference: "EXT-1", ourReference: "s1:REQUEST", maybeAnother: false, since: "2026-12-20T00:00:00Z", state: "TRYING", code: "NO_ANSWER", tries: 2, ...over });
const setup = (over: { connected?: boolean; change?: boolean; offered?: boolean; left?: HrServiceLeftover[]; noticeMissing?: boolean }): HrServiceSetup => ({
  kinds: [{ kind: "BACKGROUND_CHECK", connection: over.connected ? connection : null, providers: over.offered === false ? [] : [provider], vendors: [{ name: "Sample Vendor", about: "Checks" }] }],
  can: { change: over.change ?? true },
  left: over.left ?? [],
  noticeMissing: over.noticeMissing ?? false
});

describe("the settings", () => {
  it("offers nothing to connect on a normal server, and says what to ask a vendor for", async () => {
    get.mockResolvedValue({ data: setup({ offered: false }) });
    await mount(createElement(HrServicesSettings));
    expect(button("Connect")).toBeUndefined();
    expect(text()).toContain("Needs an agreement with the vendor");
    expect(text()).toContain("An agreement on data processing");
    expect(text()).not.toContain("Test connection");
  });

  it("shows an HR Admin the state and the log, and no way to change anything", async () => {
    get.mockResolvedValue({ data: setup({ connected: true, change: false }) });
    await mount(createElement(HrServicesSettings));
    expect(text()).toContain("Only a super admin can connect");
    expect(text()).toContain("It answered.");
    for (const label of ["Change", "Test the connection", "New signing key", "Disconnect"]) expect(button(label), label).toBeUndefined();
    expect(button("Log")).toBeTruthy();
  });

  it("never fills in a stored key, keeps it when left empty, and shows the signing key once", async () => {
    get.mockResolvedValue({ data: setup({ connected: true }) });
    put.mockResolvedValue({ data: { setup: setup({ connected: true }), webhookSecret: "whsec-sample" } });
    await mount(createElement(HrServicesSettings));
    await click("Change");
    expect(field("Key").value).toBe("");
    expect(field("Key").type).toBe("password");
    expect(text()).toContain("Leave this empty to keep it");
    await click("Save and test");
    expect(put).toHaveBeenCalledWith("/hr/services/setup/BACKGROUND_CHECK", { version: 4, provider: "TEST", values: { key: "", answer: "GOOD" } });
    expect(field("Signing key").value).toBe("whsec-sample");
    await click("I have it");
    expect(document.body.innerHTML).not.toContain("whsec-sample");
  });

  it("says what stays open before it disconnects", async () => {
    get.mockResolvedValue({ data: setup({ connected: true }) });
    post.mockResolvedValue({ data: setup({}) });
    await mount(createElement(HrServicesSettings));
    await click("Disconnect");
    expect(text()).toContain("2 are still open there");
    expect(post).not.toHaveBeenCalled();
    await act(async () => { [...document.querySelectorAll("[role=alertdialog] button")].find((b) => b.textContent === "Disconnect")!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await flush();
    expect(post).toHaveBeenCalledWith("/hr/services/setup/BACKGROUND_CHECK/disconnect", { version: 4 });
    expect(text()).toContain("By hand");
  });

  it("lists what a service still holds, by reference, and marks it as done after a question", async () => {
    get.mockResolvedValue({ data: setup({ connected: true, change: false, left: [left(), left({ id: "t2", reference: null, state: "LEFT", code: "NOT_KNOWN", tries: 0 })] }) });
    post.mockResolvedValue({ data: { left: [] } });
    await mount(createElement(HrServicesSettings));
    for (const words of ["Still to delete at the service", "Reference: EXT-1", "Our reference: s1:REQUEST", "Still trying", "Delete it by hand", "tried 2 times"]) expect(text()).toContain(words);
    await act(async () => { document.querySelector("[aria-label='Mark as done: s1:REQUEST']")!.dispatchEvent(new MouseEvent("click", { bubbles: true })); });
    await flush();
    expect(post).not.toHaveBeenCalled();
    await click("Yes, it is deleted");
    expect(post).toHaveBeenCalledWith("/hr/services/setup/left/t2/done", {});
    expect(text()).not.toContain("Still to delete at the service");
  });

  it("keeps the list, and only that, while the module is off", async () => {
    on = false;
    get.mockResolvedValue({ data: { left: [left({ maybeAnother: true })] } });
    post.mockResolvedValue({ data: { left: [] } });
    await mount(createElement(HrServicesSettings));
    expect(get.mock.calls.map((c) => c[0])).toEqual(["/hr/services/setup/left"]);
    expect(text()).toContain("Outside services are off");
    expect(text()).toContain("look for a second one too. Our reference: s1:REQUEST");
    expect(button("Connect")).toBeUndefined();
    await click("Mark as done");
    await click("Yes, it is deleted");
    expect(post).toHaveBeenCalledWith("/hr/services/setup/left/t1/done", {});
    expect(text()).not.toContain("Still to delete at the service");
  });

  it("asks whether a new key belongs to the same account, and sends the answer", async () => {
    get.mockResolvedValue({ data: setup({ connected: true }) });
    put.mockRejectedValueOnce({ isAxiosError: true, response: { status: 409, data: { code: "HR_SERVICE_SAME_ACCOUNT", message: "This service has items from before. Is this the same account?" } } });
    put.mockResolvedValueOnce({ data: { setup: setup({ connected: true }), webhookSecret: null } });
    await mount(createElement(HrServicesSettings));
    await click("Change");
    await setValue(field("Key"), "another-key-123");
    expect(text()).not.toContain("No, another account");
    await click("Save and test");
    await setValue(field("Is this the same account?"), "other");
    await click("Save and test");
    expect(put).toHaveBeenLastCalledWith("/hr/services/setup/BACKGROUND_CHECK", { version: 4, provider: "TEST", values: { key: "another-key-123", answer: "GOOD" }, sameAccount: false });
  });

  it("warns before a disconnect that leaves something to be deleted by hand", async () => {
    get.mockResolvedValue({ data: setup({ connected: true, left: [left()] }) });
    post.mockResolvedValue({ data: setup({ left: [left({ state: "LEFT", code: "DISCONNECTED" })] }) });
    await mount(createElement(HrServicesSettings));
    await click("Disconnect");
    expect(text()).toContain("1 item is still waiting to be deleted there");
    await click("Disconnect and delete by hand");
    expect(post).toHaveBeenCalledWith("/hr/services/setup/BACKGROUND_CHECK/disconnect", { version: 4, leaveBehind: true });
    expect(text()).toContain("Delete it by hand");
  });

  it("says why people from a board are held back, and where to change it", async () => {
    get.mockResolvedValue({ data: setup({ noticeMissing: true }) });
    await mount(createElement(HrServicesSettings));
    expect(text()).toContain("held back");
    expect([...document.querySelectorAll("a")].map((a) => a.getAttribute("href"))).toContain("/app/settings?tab=people&section=hiring");
  });
});
