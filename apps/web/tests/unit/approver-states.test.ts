// @vitest-environment jsdom
/** My team without timesheet totals, a sign-off naming somebody who can't use it, and waiting lists whose switch is unknown. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { RouterProvider, createMemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TooltipProvider } from "../../src/components/ui/tooltip";
import { TicketApprovalsPanel } from "../../src/components/TicketApprovalsPanel";
import { Team } from "../../src/pages/Team";
import { api } from "../../src/services/api";
import { regularizationApi } from "../../src/services/attendance-api";
import { useAuthStore } from "../../src/store/auth";

const refusal = (status: number, data: object = {}) => Object.assign(new Error("refused"), { response: { status, data } });
const asked: string[] = [];
let routes: Record<string, unknown> = {};

/** Answers by address at the transport, so every API helper runs as it does in the app. */
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal("Request", class { url: string; signal: AbortSignal; method = "GET"; constructor(url: string, init?: { signal?: AbortSignal }) { this.url = url; this.signal = init?.signal as AbortSignal; } });
  asked.length = 0;
  routes = {};
  api.defaults.adapter = async (config) => {
    const key = `${config.method?.toUpperCase()} ${config.url}`;
    asked.push(key);
    const answer = routes[key];
    if (answer === undefined || answer instanceof Error) throw answer ?? refusal(404);
    return { data: answer, status: 200, statusText: "OK", headers: {}, config };
  };
});

let root: Root | undefined;
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

const settle = async () => {
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
async function mount(node: ReactElement) {
  const router = createMemoryRouter([{ path: "*", element: node }]);
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => root!.render(createElement(QueryClientProvider, { client }, createElement(TooltipProvider, null, createElement(RouterProvider, { router })))));
  await settle();
}
const text = () => document.body.textContent ?? "";
const signIn = (deniedModules: string[] = []) =>
  useAuthStore.setState({ user: { id: "me1", name: "Meera Test", role: "MANAGER", permissions: ["timesheets:approve", "tickets:view", "approvals:manage"], deniedModules } as never, hydrated: true } as never);
const report = (stats: unknown) => ({ id: "p1", name: "Asha Sample", email: "asha@example.com", status: "ACTIVE", avatarUrl: null, bio: null, role: "EMPLOYEE", stats });

describe("My team", () => {
  it("lists the person without any total when the server leaves the totals out", async () => {
    signIn();
    routes["GET /team/reports"] = [report(null)];
    await mount(createElement(Team));
    expect(text()).toContain("Asha Sample");
    expect(text()).not.toContain("Pending:");
    expect(text()).not.toContain("Approved hours (90 days)");
  });

  it("keeps the people but asks for no approval figures without that module", async () => {
    signIn(["timesheets.approvals"]);
    routes["GET /team/reports"] = [report(null)];
    await mount(createElement(Team));
    expect(text()).toContain("Asha Sample");
    expect(text()).toContain("The people who report to you.");
    expect(text()).not.toContain("Pending:");
    expect(asked.filter((a) => /team\/(sla-summary|escalations)/.test(a))).toEqual([]);
  });

  it("shows no empty team card to somebody nobody reports to", async () => {
    signIn(["timesheets.approvals"]);
    routes["GET /team/reports"] = [];
    await mount(createElement(Team));
    expect(text()).not.toContain("The people who report to you.");
    expect(text()).toContain("Org chart");
  });
});

describe("a ticket sign-off naming somebody who can't use sign-offs", () => {
  const button = (name: RegExp) => [...document.querySelectorAll("button")].find((b) => name.test(b.textContent ?? ""));
  const type = (input: HTMLInputElement, value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

  it("says so beside the approvers, until they are changed", async () => {
    signIn();
    const message = "Ravi Sample can't use sign-offs in any of their roles. Choose somebody else.";
    routes["GET /planning/settings"] = { settings: {}, effective: { approvals: true } };
    routes["GET /approvals/ticket/t1"] = [];
    routes["GET /users"] = [];
    routes["POST /approvals"] = refusal(422, { code: "APPROVER_WITHOUT_MODULE", message });
    await mount(createElement(TicketApprovalsPanel, { ticketId: "t1" }));
    await act(async () => button(/^Request approval$/)!.click());
    await settle();
    const title = document.querySelector<HTMLInputElement>('input[placeholder="Sign off the final design"]')!;
    const email = document.querySelector<HTMLInputElement>('input[placeholder="…or an external email"]')!;
    type(title, "Sign off the plan");
    type(email, "ravi@example.com");
    await act(async () => button(/^Request$/)!.click());
    await settle();
    expect(asked).toContain("POST /approvals");
    expect(document.querySelector('[role="alert"]')?.textContent).toBe(message);
    type(email, "other@example.com");
    await settle();
    expect(text()).not.toContain(message);
  });
});

describe("a waiting list whose switch is unknown", () => {
  it("is empty and marked off when the server says the feature is off, and still fails on a real error", async () => {
    routes["GET /attendance/regularizations/inbox"] = refusal(403);
    await expect(regularizationApi.inbox()).resolves.toEqual({ total: 0, items: [], off: true });
    routes["GET /attendance/regularizations/inbox"] = refusal(500);
    await expect(regularizationApi.inbox()).rejects.toBeTruthy();
  });
});
