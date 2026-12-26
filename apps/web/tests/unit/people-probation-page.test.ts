// @vitest-environment jsdom
/** People > Probation: HR and admins get the page; a manager who follows a probation notice lands on their reviews. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter, Route, Routes, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/components/attendance/Probation", () => ({ ProbationAdminView: () => "PROBATION VIEW" }));
vi.mock("../../src/components/attendance/WorkFromHome", () => ({ useHrStatus: () => ({ isLoading: false, data: { probationEnabled: true } }), useProbationEnabled: () => true }));

const { PeopleProbationPage } = await import("../../src/pages/People");
const { useAuthStore } = await import("../../src/store/auth");

function Where() {
  const { pathname, hash } = useLocation();
  return "AT " + pathname + hash;
}

let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function openAs(role: string, permissions: string[] = []) {
  useAuthStore.setState({ user: { id: "u1", role, permissions } as never });
  const routes = createElement(Routes, null, createElement(Route, { path: "/app/people/probation", element: createElement(PeopleProbationPage) }), createElement(Route, { path: "*", element: createElement(Where) }));
  act(() => root.render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, { initialEntries: ["/app/people/probation"] }, routes))));
  return host.textContent ?? "";
}

describe("People > Probation", () => {
  it("shows the page to a super admin and to HR", () => {
    expect(openAs("SUPER_ADMIN")).toContain("PROBATION VIEW");
    expect(openAs("HR", ["hr:manage"])).toContain("PROBATION VIEW");
  });

  it("takes a manager or team lead to their reviews in My team", () => {
    expect(openAs("MANAGER")).toBe("AT /app/team#probation-reviews");
  });

  it("tells an employee it is not for them", () => {
    const text = openAs("EMPLOYEE");
    expect(text).toContain("This page is for HR and admins");
    expect(text).not.toContain("PROBATION VIEW");
  });
});
