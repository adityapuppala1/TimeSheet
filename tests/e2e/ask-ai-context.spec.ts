/**
 * Ask AI furniture that costs no model call: the page-context chip, the follow-up chips and the
 * "Based on" sources line. The model is stubbed at the network edge (capabilities, ask, history), so
 * no live AI runs and nothing is written; the request bodies are captured to prove what was sent.
 */
import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./helpers/sign-in";
import { stubAttendance } from "./helpers/attendance-stubs";

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1280, height: 900 } });

type AskBody = { prompt: string; pageContext?: { kind: string; id: string } | null };

let seq = 0;
function row(prompt: string, tools: string[] = []) {
  return {
    id: `22222222-2222-4222-8222-${String(++seq).padStart(12, "0")}`,
    prompt, answer: "Stubbed answer.", error: null,
    toolCalls: tools.map((tool) => ({ tool, detail: "{}" })),
    model: "stub", provider: "stub", inputTokens: 1, outputTokens: 1, costUsd: 0, durationMs: 5, feedback: null, createdAt: new Date().toISOString()
  };
}

async function stubAi(page: Page, opts: { tools?: string[]; allowed?: string[] } = {}) {
  const asks: AskBody[] = [];
  const history: unknown[] = [];
  await page.route("**/api/ai-chat/capabilities", async (r) => {
    const real = await r.fetch();
    const body = await real.json();
    const allowed = opts.allowed ?? [];
    const groups = allowed.length
      ? [{ group: "Stub", tools: allowed.map((name) => ({ name, description: name, group: "Stub", acts: false, publishes: false, allowed: true, requires: "Everyone" })) }]
      : (body.groups ?? []);
    await r.fulfill({ json: { ...body, groups } });
  });
  await page.route("**/api/ai-chat/ask", (r) => {
    const body = r.request().postDataJSON() as AskBody;
    asks.push(body);
    const x = row(body.prompt, opts.tools);
    history.push(x);
    return r.fulfill({ json: x });
  });
  await page.route("**/api/ai-chat/history*", (r) => r.fulfill({ json: history }));
  return asks;
}

/** Opens the floating copilot panel on the current page. */
// dispatchEvent rather than a pointer click: on a ticket URL the ticket sheet is a modal above the panel's
// trigger, and its overlay would swallow a real click; the handlers themselves are the thing under test.
const openPanel = (page: Page) => page.locator('button[aria-label^="Ask AI about"]').dispatchEvent("click");
const chip = (page: Page, label: string) => page.getByText(`Asking about: ${label}`, { exact: true });

async function sendFromPanel(page: Page, question: string) {
  await page.getByLabel("Question for AI").fill(question);
  await page.locator('button[aria-label="Send question"]').dispatchEvent("click");
}

test.describe("page context chip", () => {
  test("a ticket page offers the ticket, and removing the chip sends the next question without it", async ({ page }) => {
    const asks = await stubAi(page);
    await stubAttendance(page);
    await signIn(page);
    await page.goto("/app/tickets?open=stub-ticket-1");
    // The ticket sheet first: opening after the panel, it takes the focus and the typed question is lost.
    await expect(page.getByText("There is no ticket here")).toBeVisible({ timeout: 15_000 });
    await openPanel(page);
    await expect(chip(page, "This ticket")).toBeVisible();

    await sendFromPanel(page, "Is this ticket blocked?");
    await expect.poll(() => asks.length).toBe(1);
    expect(asks[0].pageContext).toEqual({ kind: "ticket", id: "stub-ticket-1" });
    await expect(page.getByText("Stubbed answer.")).toBeVisible();

    await page.locator('button[aria-label="Remove page context"]').dispatchEvent("click");
    await expect(chip(page, "This ticket")).toBeHidden();
    await sendFromPanel(page, "And what about everything else?");
    await expect.poll(() => asks.length).toBe(2);
    expect(asks[1].pageContext ?? null).toBeNull();
  });

  test("a ?context= link opens the full Ask AI page with the chip, which can be removed", async ({ page }) => {
    const asks = await stubAi(page);
    await stubAttendance(page);
    await signIn(page);
    await page.goto("/app/ask-ai?context=ticket:stub-ticket-2");
    await expect(chip(page, "This ticket")).toBeVisible();
    const ask = async (q: string) => {
      await page.getByLabel("Ask AI", { exact: true }).fill(q);
      await page.getByRole("button", { name: "Ask", exact: true }).click();
    };
    await ask("Is it blocked?");
    await expect.poll(() => asks.length).toBe(1);
    expect(asks[0].pageContext).toEqual({ kind: "ticket", id: "stub-ticket-2" });

    await page.getByRole("button", { name: "Remove page context" }).click();
    await expect(chip(page, "This ticket")).toBeHidden();
    await expect(page).not.toHaveURL(/context=/);
    await ask("Anything else?");
    await expect.poll(() => asks.length).toBe(2);
    expect(asks[1].pageContext ?? null).toBeNull();
  });

  test("the selected sprint is offered as context", async ({ page }) => {
    const asks = await stubAi(page);
    await stubAttendance(page);
    const on = { planning: true, timeline: true, resourceManagement: true, approvals: true, proofing: true, requestForms: true, customWorkflows: true, goals: true, sprints: true };
    await page.route("**/api/planning/settings", (r) => r.fulfill({ json: { settings: { workingDays: [1, 2, 3, 4, 5] }, effective: on } }));
    await page.route(/\/api\/projects(\?.*)?$/, (r) => r.fulfill({ json: [{ id: "p-stub", name: "Stub Project", color: null }] }));
    await page.route(/\/api\/sprints(\?.*)?$/, (r) =>
      r.fulfill({ json: [{ id: "sprint-stub", projectId: "p-stub", name: "Stub Sprint", goal: null, startDate: "2026-12-01", endDate: "2026-12-14", status: "ACTIVE", ticketCount: 0, totalPoints: 0, createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z" }] })
    );
    await page.route(/\/api\/sprints\/sprint-stub\/burndown/, (r) =>
      r.fulfill({ json: { sprint: { id: "sprint-stub", name: "Stub Sprint", status: "ACTIVE", startDate: "2026-12-01", endDate: "2026-12-14" }, totalPoints: 0, ticketCount: 0, points: [] } })
    );
    await signIn(page);
    await page.goto("/app/sprints");
    await expect(page.getByText("Stub Sprint").first()).toBeVisible();
    await openPanel(page);
    await expect(chip(page, "This sprint")).toBeVisible();
    await sendFromPanel(page, "How is this sprint going?");
    await expect.poll(() => asks.length).toBe(1);
    expect(asks[0].pageContext).toEqual({ kind: "sprint", id: "sprint-stub" });
  });

  test("an open project dialog is offered as context and survives closing the dialog", async ({ page }) => {
    const asks = await stubAi(page);
    await stubAttendance(page);
    await signIn(page);
    await page.goto("/app/projects");
    await page.getByRole("button", { name: "Edit", exact: true }).first().click();
    await expect(page.getByRole("heading", { name: "Edit project" })).toBeVisible();
    await page.getByRole("button", { name: "Cancel", exact: true }).click(); // nothing is saved
    await openPanel(page);
    await expect(chip(page, "This project")).toBeVisible();
    await sendFromPanel(page, "How is this project doing?");
    await expect.poll(() => asks.length).toBe(1);
    expect(asks[0].pageContext?.kind).toBe("project");
    expect(asks[0].pageContext?.id).toBeTruthy();
  });

  test("a person's dialog on the Team page is offered as context", async ({ page }) => {
    const asks = await stubAi(page);
    await stubAttendance(page);
    await signIn(page);
    await page.goto("/app/attendance/team");
    await page.getByRole("button", { name: /Ava Patel.*Open timeline/ }).click();
    await expect(page.getByTestId("person-dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("person-dialog")).toBeHidden();
    await openPanel(page);
    await expect(chip(page, "This person")).toBeVisible();
    await sendFromPanel(page, "How has Ava been?");
    await expect.poll(() => asks.length).toBe(1);
    expect(asks[0].pageContext).toEqual({ kind: "person", id: "u-ava" });
  });
});

test.describe("answer follow-ups and sources", () => {
  test("a stubbed answer shows its follow-up chips and a Based on line, and a chip asks the question", async ({ page }) => {
    // Chip text for my_attendance needs no extra tool; "Show my pending leave requests" needs my_leave_requests, allowed here.
    await stubAttendance(page);
    const asks = await stubAi(page, { tools: ["my_attendance", "my_leave_balance"], allowed: ["my_leave_requests"] });
    await signIn(page);
    await page.goto("/app/ask-ai");
    await page.getByLabel("Ask AI", { exact: true }).fill("How was my attendance?");
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(page.getByText("Stubbed answer.")).toBeVisible();

    const sources = page.getByText("Based on:", { exact: true }).locator("..");
    await expect(sources.getByRole("link", { name: "Attendance" })).toHaveAttribute("href", "/app/attendance");
    await expect(sources.getByRole("link", { name: "Leave" })).toHaveAttribute("href", "/app/attendance/leave");

    const chips = page.getByRole("group", { name: "Suggested follow-up questions" });
    await expect(chips.getByRole("button")).toHaveCount(3);
    await expect(chips.getByRole("button", { name: "How does this compare with last month?" })).toBeVisible();
    await expect(chips.getByRole("button", { name: "Which days was I late?" })).toBeVisible();
    await expect(chips.getByRole("button", { name: "Show my pending leave requests" })).toBeVisible();

    await chips.getByRole("button", { name: "Which days was I late?" }).click();
    await expect.poll(() => asks.length).toBe(2);
    expect(asks[1].prompt).toBe("Which days was I late?");
  });

  test("a follow-up that needs a tool the person lacks is left out", async ({ page }) => {
    await stubAttendance(page);
    await stubAi(page, { tools: ["my_leave_balance"], allowed: ["workload"] });
    await signIn(page);
    await page.goto("/app/ask-ai");
    await page.getByLabel("Ask AI", { exact: true }).fill("What is my leave balance?");
    await page.getByRole("button", { name: "Ask", exact: true }).click();
    await expect(page.getByText("Stubbed answer.")).toBeVisible();
    // Both of my_leave_balance's follow-ups need other tools, none of which is allowed here.
    await expect(page.getByRole("group", { name: "Suggested follow-up questions" })).toHaveCount(0);
    await expect(page.getByRole("main").getByRole("link", { name: "Leave" })).toBeVisible();
  });
});
