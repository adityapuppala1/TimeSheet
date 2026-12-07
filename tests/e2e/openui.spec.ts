import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./helpers/sign-in";

/**
 * Rich Ask AI layouts (OpenUI). The model is stubbed at the network edge (capabilities, ask,
 * history, metrics), so this needs no live AI and mutates nothing: the confirm dialog is cancelled
 * and the approve endpoint is asserted NOT to have been called.
 */
test.use({ storageState: { cookies: [], origins: [] } });

const TS_ID = "11111111-1111-4111-8111-111111111111";
const PROGRAM = `root = Stack([k, bc, t, c, f, ap, ab])
k = KpiRow([Kpi("Hours this week", "31.5", "of 40 expected"), Kpi("Pending", "3")])
bc = BarChart("Hours by project", ["Alpha","Beta"], [12, 8.5])
t = DataTable(["Project","Hours"], [["Alpha",12],["Beta",8.5]])
c = Callout("warning", "Missing days", "Two days have no entries.")
f = FormField("Reason", "reason", "text", "Why?")
ap = ApprovalCard("Priya's timesheet", "31.5 hours", "timesheet:${TS_ID}")
ab = ActionBar([Button("Approvals", "open_approvals", "secondary")])`;

function row(answer: string) {
  return { id: "22222222-2222-4222-8222-222222222222", prompt: "Show my week", answer, error: null, toolCalls: [], model: "stub", provider: "stub", inputTokens: 1, outputTokens: 1, costUsd: 0, durationMs: 5, feedback: null, createdAt: new Date().toISOString() };
}

async function stub(page: Page, answer: string, flag = true) {
  const hist: unknown[] = [];
  await page.route("**/api/ai-chat/capabilities", async (r) => {
    const res = await r.fetch();
    await r.fulfill({ response: res, json: { ...(await res.json()), openUiEnabled: flag } });
  });
  await page.route("**/api/ai-chat/ask", (r) => { const x = row(answer); hist.push(x); return r.fulfill({ json: x }); });
  await page.route("**/api/ai-chat/history*", (r) => r.fulfill({ json: hist }));
  await page.route("**/api/ai-chat/*/openui-event", (r) => r.fulfill({ json: { ok: true } }));
}

async function ask(page: Page) {
  await page.goto("/app/ask-ai");
  await page.getByPlaceholder(/Ask about your tickets/).fill("Show my week");
  await page.getByRole("button", { name: "Ask", exact: true }).click();
}

test("a valid program renders as components, and approve asks first", async ({ page }) => {
  await signIn(page);
  await stub(page, "Here you go.\n\n```openui\n" + PROGRAM + "\n```\n");
  let approved = false;
  await page.route("**/api/timesheets/*/approve", (r) => { approved = true; return r.abort(); });
  await ask(page);
  await expect(page.getByText("31.5", { exact: true })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText("Hours by project")).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Project" })).toBeVisible();
  await expect(page.getByText("Missing days")).toBeVisible();

  await page.getByRole("button", { name: "Approve", exact: true }).click();
  const dialog = page.getByRole("alertdialog");
  await expect(dialog.getByText("Approve this timesheet entry?")).toBeVisible();
  // The target is not a real entry: the dialog loads it from the server, fails closed, and the
  // card's own text ("Priya's timesheet") is never offered as the thing being approved.
  await expect(dialog.getByTestId("openui-confirm-error")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Approve", exact: true })).toBeDisabled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();

  // With a record the server does return, its facts are shown and Confirm unlocks.
  await page.route(`**/api/timesheets/${TS_ID}`, (r) => r.fulfill({ json: {
    id: TS_ID, status: "SUBMITTED", workDate: "2026-12-01", totalHours: 7.5, user: { id: "u", name: "Server Person", email: "s@x" }, attachments: []
  } }));
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(dialog.getByTestId("openui-confirm-facts")).toContainText("Server Person");
  await expect(dialog.getByRole("button", { name: "Approve", exact: true })).toBeEnabled();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toBeHidden();
  expect(approved).toBe(false);

  await page.getByRole("button", { name: "Approvals", exact: true }).click();
  await expect(page).toHaveURL(/\/app\/approvals/);
});

test("a broken program falls back to markdown", async ({ page }) => {
  await signIn(page);
  await stub(page, "Plain **markdown** fallback.\n\n```openui\nroot = Nope(1, [\n```\n");
  await ask(page);
  await expect(page.getByText("fallback.")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
});

test("flag off: the same program stays plain markdown", async ({ page }) => {
  await signIn(page);
  await stub(page, "Answer.\n\n```openui\n" + PROGRAM + "\n```\n", false);
  await ask(page);
  await expect(page.getByText("Answer.")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
});
