// @vitest-environment jsdom
/** The AI tab's capabilities list: search, chips, status filters, switches and a failed save. Invented data only. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { MemoryRouter, useLocation } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AIAutonomyCard } from "../../src/pages/settings/AIAutonomyCard";
import { settingsApi } from "../../src/services/api";
import { CATALOGUE } from "./ai-capability-fixtures";

let root: Root | undefined;
let address = "";
const flip = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class { observe() {} unobserve() {} disconnect() {} });
  flip.mockReset();
  // A stateful server, so the refetch after a save agrees with what the save returned.
  let rows = CATALOGUE;
  flip.mockImplementation(async ({ capability, enabled }: { capability: string; enabled: boolean }) => {
    const entry = { ...rows.find((c) => c.capability === capability)!, enabled };
    rows = rows.map((c) => (c.capability === capability ? entry : c));
    return entry;
  });
  vi.spyOn(settingsApi, "getAIAutonomy").mockImplementation(async () => ({ autonomyEnabled: true, capabilities: rows }));
  vi.spyOn(settingsApi, "setAICapabilitySwitch").mockImplementation(flip);
});
afterEach(() => {
  if (root) act(() => root?.unmount());
  root = undefined;
  document.body.innerHTML = "";
});

function Address() {
  address = useLocation().search;
  return null;
}
const flush = async () => {
  for (let i = 0; i < 5; i++) await act(async () => { await new Promise((r) => setTimeout(r, 5)); });
};
async function mount(path = "/", props = { readOnly: false, aiEnabled: true }) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  const tree = createElement(MemoryRouter, { initialEntries: [path] }, createElement(Address), createElement(AIAutonomyCard, props));
  act(() => root!.render(createElement(QueryClientProvider, { client: qc }, tree)));
  await flush();
}
const shown = () => [...document.querySelectorAll("[data-capability]")].map((el) => el.getAttribute("data-capability"));
const named = (label: string) => document.querySelector<HTMLElement>(`[aria-label="${label}"]`);
const click = async (el: Element | null | undefined) => {
  expect(el).toBeTruthy();
  await act(async () => { el!.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 })); });
  await flush();
};
const chip = (label: string) => [...document.querySelectorAll('[aria-label="Filter by area"] button')].find((b) => b.textContent?.startsWith(label));
const type = async (value: string) => {
  const input = named("Search capabilities") as HTMLInputElement;
  const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!;
  await act(async () => {
    set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await flush();
};

describe("AI capabilities", () => {
  it("searches, keeps the search in the address and clears it", async () => {
    await mount("/?tab=ai");
    expect(shown()).toHaveLength(CATALOGUE.length);
    await type("job description");
    expect(shown()).toEqual(["hr_job_description"]);
    expect(address).toContain("q=job+description");
    await click(named("Clear search"));
    expect(shown()).toHaveLength(CATALOGUE.length);
    expect(address).toBe("?tab=ai");
  });

  it("narrows by area chip and back again", async () => {
    await mount();
    await click(chip("Hiring"));
    expect(shown()).toEqual(["hr_job_description"]);
    expect(address).toContain("area=hiring");
    await click(chip("Hiring"));
    expect(shown()).toHaveLength(CATALOGUE.length);
  });

  it.each([
    ["on", ["triage", "schedule_adjustment", "attendance_insights", "hr_policy_answers"]],
    ["off", ["standup", "hr_job_description"]],
    ["alone", ["triage"]],
    ["outside", ["triage"]],
    ["failing", ["standup"]],
    ["unused", ["attendance_insights", "hr_policy_answers", "hr_job_description"]],
    ["locked", ["hr_job_description"]]
  ])("opens filtered by status %s from the address", async (status, expected) => {
    await mount(`/?tab=ai&status=${status}`);
    expect(shown()).toEqual(expected);
  });

  it("keeps the fixed limits with the People group", async () => {
    await mount("/?area=people");
    expect(document.body.textContent).toContain("AI never does this");
  });

  it("switches through the one switch route", async () => {
    await mount();
    await click(named("Enable Personal stand-up"));
    expect(flip.mock.calls[0][0]).toEqual({ capability: "standup", enabled: true, option: undefined });
    expect(named("Enable Personal stand-up")!.getAttribute("aria-checked")).toBe("true");
  });

  it("shows a locked switch disabled with its reason", async () => {
    await mount();
    const locked = named("Enable Job description draft") as HTMLButtonElement;
    expect(locked.disabled).toBe(true);
    expect(document.body.textContent).toContain("Hiring is switched off.");
  });

  it("still lets a locked or AI-off switch be turned off", async () => {
    await mount("/", { readOnly: false, aiEnabled: false });
    expect((named("Enable Answers from policies") as HTMLButtonElement).disabled).toBe(false);
    expect((named("Enable Personal stand-up") as HTMLButtonElement).disabled).toBe(true);
  });

  it("lets the weekly team summary be turned on without AI, as a template writes it then", async () => {
    const row = { ...CATALOGUE.find((c) => c.capability === "standup")!, capability: "attendance_weekly_summary", title: "Weekly team attendance summary" };
    vi.spyOn(settingsApi, "getAIAutonomy").mockResolvedValue({ autonomyEnabled: true, capabilities: [row] });
    await mount("/", { readOnly: false, aiEnabled: false });
    expect((named("Enable Weekly team attendance summary") as HTMLButtonElement).disabled).toBe(false);
  });

  it("gives attendance insights its three switches and no main one", async () => {
    await mount("/?area=attendance");
    expect(named("Enable Attendance insights")).toBeNull();
    expect(document.querySelectorAll('[data-capability="attendance_insights"] [role="switch"]')).toHaveLength(3);
    await click(named("Enable Attendance insights: For managers"));
    expect(flip.mock.calls[0][0]).toEqual({ capability: "attendance_insights", enabled: true, option: "manager" });
  });

  it("says why a save failed and leaves the switch as it was", async () => {
    flip.mockRejectedValueOnce(Object.assign(new Error("no"), { response: { data: { message: "Your plan does not include this." } } }));
    await mount();
    await click(named("Enable Ticket triage"));
    expect(document.querySelector('[role="alert"]')?.textContent).toBe("Your plan does not include this.");
    expect(named("Enable Ticket triage")!.getAttribute("aria-checked")).toBe("true");
  });

  it("keeps what it reads and the locked rungs behind Details", async () => {
    await mount();
    expect(document.body.textContent).not.toContain("Reads the ticket text.");
    await click(named("Details of Ticket triage"));
    expect(document.body.textContent).toContain("Reads the ticket text.");
    expect(document.body.textContent).toContain("Triage never goes further.");
    const rungs = [...document.querySelectorAll('[aria-label="Ticket triage autonomy"] [role="radio"]')];
    expect(rungs).toHaveLength(3);
    expect(rungs[2].getAttribute("aria-disabled")).toBe("true");
  });

  it("has no usage line for one that never calls a model", async () => {
    await mount();
    const card = (id: string) => document.querySelector(`[data-capability="${id}"]`)!.textContent;
    expect(card("hr_policy_answers")).toContain("Never used");
    expect(card("schedule_adjustment")).not.toMatch(/Never used|calls? in 30 days/);
  });

  it("is read-only for anyone who is not a super admin", async () => {
    await mount("/", { readOnly: true, aiEnabled: true });
    expect([...document.querySelectorAll<HTMLButtonElement>('[role="switch"]')].every((s) => s.disabled)).toBe(true);
  });
});
