// @vitest-environment jsdom
/** An external account does not meet screens that only answer "no": panels of a closed module stay away and ask nothing. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { beforeEach, expect, it, vi } from "vitest";
import { CelebrationsProfileCard } from "../../src/components/attendance/Celebrations";
import { pageAllowed } from "../../src/lib/module-access";
import { RelatedDocumentsPanel } from "../../src/pages/Tickets";
import { WorkflowApprovalsPage } from "../../src/pages/WorkflowApprovals";
import { api, MODULE_REFUSED_EVENT } from "../../src/services/api";
import { useAuthStore } from "../../src/store/auth";

const asked: string[] = [];
const answers: Record<string, unknown> = { "/hr/status": { enabled: {} } };
const REFUSED = "/refused";
beforeEach(() => {
  asked.length = 0;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  api.defaults.adapter = async (config) => {
    asked.push(String(config.url));
    const closed = config.url === REFUSED;
    const response = { data: closed ? { code: "CLOSED_FOR_EXTERNAL", message: "No." } : (answers[String(config.url)] ?? []), status: closed ? 403 : 200, statusText: "", headers: {}, config };
    if (closed) throw Object.assign(new Error("403"), { isAxiosError: true, config, response });
    return response;
  };
});

async function show(deniedModules: string[], node: ReturnType<typeof createElement>, then?: (host: HTMLElement) => Promise<void>) {
  useAuthStore.setState({ user: { id: "u1", name: "Client Test", role: "EMPLOYEE", permissions: [], deniedModules } as never, hydrated: true } as never);
  const host = document.createElement("div");
  const root = createRoot(host);
  await act(async () => {
    root.render(createElement(QueryClientProvider, { client: new QueryClient() }, createElement(MemoryRouter, null, node)));
  });
  await act(async () => new Promise((done) => setTimeout(done, 0)));
  const text = host.textContent ?? "";
  await then?.(host);
  await act(async () => root.unmount());
  return text;
}

const documents = () => createElement(RelatedDocumentsPanel, { ticketId: "t1", documents: [], onChanged: () => undefined, drafts: { field: () => ["", () => undefined] } as never });

it("the ticket's related documents", async () => {
  expect(await show([], documents())).toContain("Related documents");
  expect(asked).toContain("/requirements-docs");
  asked.length = 0;
  expect(await show(["planning.requirements"], documents())).toBe("");
  expect(asked).toEqual([]);
});

it("an external approver finds the step behind the notice, and can answer", async () => {
  const page = () => createElement(WorkflowApprovalsPage);
  answers["/flows/waiting"] = [{ id: "run1", subjectLabel: "A-1 Release", startedAt: "2027-01-01T08:00:00Z", awaitingOrder: 2, flow: { name: "Ask first", emoji: "x" } }];
  const text = await show(["ai.workflows"], page(), async (host) => {
    const button = [...host.querySelectorAll("button")].find((b) => b.textContent === "Approve");
    await act(async () => button!.click());
  });
  expect(text).toContain("A-1 Release");
  expect(asked).toContain("/flows/runs/run1/decision");
  expect(pageAllowed({ role: "EMPLOYEE", deniedModules: ["ai.workflows"] }, "/app/workflow-approvals")).toBe(true);
});

it("the birthday card on the profile", async () => {
  await show(["celebrations"], createElement(CelebrationsProfileCard));
  expect(asked.filter((url) => url.includes("celebrations"))).toEqual([]);
});

it("a refusal for external accounts makes the menus follow", async () => {
  const heard = vi.fn();
  window.addEventListener(MODULE_REFUSED_EVENT, heard);
  await expect(api.get(REFUSED)).rejects.toThrow();
  expect(heard).toHaveBeenCalledTimes(1);
});
