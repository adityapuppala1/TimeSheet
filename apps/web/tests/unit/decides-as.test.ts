// @vitest-environment jsdom
/** A request that is the reader's own because nobody else could decide it says so, in the queue it is decided from. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ApprovalsInbox } from "../../src/components/attendance/ApprovalsInbox";
import { decidesAsLine } from "../../src/lib/decides-as";
import { useAuthStore } from "../../src/store/auth";

const get = vi.fn();
vi.mock("../../src/services/api", async (original) => ({
  ...(await original<typeof import("../../src/services/api")>()),
  api: { get: (...a: unknown[]) => get(...a), post: vi.fn(), put: vi.fn(), patch: vi.fn(), delete: vi.fn(), defaults: { baseURL: "/api" } },
  fileUrl: () => null
}));

let root: Root;
beforeEach(() => vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
});

const row = (id: string, name: string, extra: object = {}) => ({
  id, user: { id, name, email: `${id}@x.io`, avatarUrl: null }, userId: id, leaveType: { id: "pl", code: "PL", name: "Privilege leave", colour: "emerald", isPaid: true },
  startDate: "2026-11-30", endDate: "2026-11-30", startHalf: "FULL", endHalf: "FULL", days: 1, status: "PENDING", reason: null, source: "WEB", createdAt: "2026-11-23T10:00:00Z", ...extra
});

it("labels the reader's own request and no other", async () => {
  expect([decidesAsLine({ soleDecider: true }), decidesAsLine({ onBehalfOf: "u1" }), decidesAsLine({ onBehalfOf: null })]).toEqual(["Yours: nobody else can decide this", "You are deciding on behalf of their approver.", null]);
  useAuthStore.setState({ user: { id: "sam", name: "Sam", role: "SUPER_ADMIN", permissions: [] } as never, hydrated: true } as never);
  get.mockImplementation(async (url: string) => (url === "/leave/inbox" ? { data: { total: 2, page: 1, pageSize: 50, items: [row("sam", "Sam Test", { soleDecider: true }), row("asha", "Asha Test")] } } : { data: { items: [] } }));
  root = createRoot(document.body.appendChild(document.createElement("div")));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => root.render(createElement(QueryClientProvider, { client }, createElement(MemoryRouter, null, createElement(ApprovalsInbox)))));
  for (let i = 0; i < 6; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
  const text = document.body.textContent ?? "";
  expect(text).toContain("Asha Test");
  expect(text.split("Yours: nobody else can decide this")).toHaveLength(2);
});
