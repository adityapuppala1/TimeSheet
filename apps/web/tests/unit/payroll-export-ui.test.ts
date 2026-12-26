// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PayrollLeftOutDto } from "../../src/lib/payroll";

const get = vi.fn();
const post = vi.fn();
vi.mock("../../src/services/api", () => ({ api: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) }, fileUrl: () => null }));

const { PayrollExportCard, lastMonth } = await import("../../src/components/attendance/PayrollExport");
const { leftOutLines } = await import("../../src/lib/payroll");
const { useAuthStore } = await import("../../src/store/auth");

const person = (name: string, over: Partial<PayrollLeftOutDto> = {}): PayrollLeftOutDto => ({ userId: name, name, wasLocked: false, external: false, ...over });

describe("lastMonth", () => {
  it("is the month that just ended, across a year boundary too", () => {
    expect(lastMonth("2026-11-24")).toBe("2026-10");
    expect(lastMonth("2027-01-03")).toBe("2026-12");
  });
});

describe("who an open month leaves out", () => {
  it("names each person once, the last locked version first, and counts a long list", () => {
    expect([leftOutLines(undefined), leftOutLines([])]).toEqual([[], []]);
    const both = [person("Ana", { wasLocked: true, external: true }), person("Rex", { external: true })];
    expect(leftOutLines(both)).toEqual([
      "In the last locked version of this month, and not in it now: Ana.",
      "Not employees, so left out although they have attendance, leave or hours in this month: Rex."
    ]);
    const many = Array.from({ length: 12 }, (_, i) => person(`P${i}`, { wasLocked: true }));
    expect(leftOutLines(many)).toEqual([expect.stringMatching(/P9 and 2 more\.$/)]);
  });
});

describe("the payroll card", () => {
  let root: Root;
  const text = (node: ParentNode | null) => node?.textContent ?? "";
  const settle = async () => {
    for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  };
  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
    get.mockReset();
    post.mockReset();
  });
  afterEach(() => {
    act(() => root.unmount());
    document.body.innerHTML = "";
  });

  it("names who is left out before the month is locked, in the card and again in the lock dialog", async () => {
    useAuthStore.setState({ user: { id: "a1", name: "Ada", role: "ADMIN", permissions: [] } as never });
    const lock = { enabled: true, month: "2026-11", status: "OPEN", version: 1, lockable: true, lockedBy: null, lockedAt: null, contentHash: null, forced: false, pendingAtLock: null, lastUnlock: null, history: [] };
    const report = {
      month: "2026-11", leaveYearClosed: false, generatedAt: "2026-12-01T00:00:00.000Z", rows: [], lock, lockedSnapshot: null,
      rules: { absentIsUnpaid: false, workHours: false, lateMarks: false, lateness: false, attendance: true },
      pending: { total: 0, items: [] },
      totals: { people: 0, payableDays: 0, lossOfPayDays: 0, absent: 0, paidLeave: 0, pendingItems: 0 },
      leftOut: [person("Rex Rivera", { external: true })]
    };
    get.mockImplementation(async (url: string) => ({ data: url === "/leave/payroll" ? report : [] }));
    const host = document.body.appendChild(document.createElement("div"));
    root = createRoot(host);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    act(() => root.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(PayrollExportCard)))));
    await settle();
    expect(text(host.querySelector("[data-testid=payroll-left-out]"))).toContain("Rex Rivera");

    const button = [...host.querySelectorAll("button")].find((b) => text(b).includes("Lock month"))!;
    await act(async () => button.click());
    await settle();
    const dialog = document.querySelector("[data-testid=payroll-lock-dialog]");
    expect(text(dialog?.querySelector("[data-testid=payroll-left-out]") ?? null)).toContain("Rex Rivera");
    expect(post).not.toHaveBeenCalled();
  });
});
