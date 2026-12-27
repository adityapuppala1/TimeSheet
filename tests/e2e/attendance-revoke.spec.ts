/**
 * Super-admin undo flows: revoke a punched day, revoke an approved correction, and cancel someone's
 * approved leave. All three share RevokeReasonDialog, whose confirm stays disabled until the trimmed
 * reason is 5-500 characters. Everything is stubbed (helpers/attendance-stubs.ts plus the routes
 * below): the revoke/cancel POSTs are fulfilled here, so nothing is written and nobody is emailed.
 */
import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./helpers/sign-in";
import { addDays, stubAttendance, TODAY } from "./helpers/attendance-stubs";

test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1280, height: 900 } });

/** Fills the shared reason dialog and checks the confirm gate: short and whitespace-only stay disabled. */
async function fillReason(page: Page, confirmName: string) {
  const dialog = page.getByTestId("revoke-reason-dialog");
  await expect(dialog).toBeVisible();
  const confirm = dialog.getByRole("button", { name: confirmName, exact: true });
  const reason = dialog.getByLabel("Reason (required)");
  await expect(confirm).toBeDisabled();
  await reason.fill("abcd");
  await expect(confirm).toBeDisabled();
  await reason.fill("  ab c  ");
  await expect(confirm).toBeDisabled(); // 8 characters with the padding, 4 once trimmed
  await reason.fill("Punched in by mistake");
  await expect(confirm).toBeEnabled();
  return { dialog, confirm };
}

test.describe("revoke attendance and corrections", () => {
  test("a super admin revokes a punched day with a reason", async ({ page }) => {
    await stubAttendance(page);
    const bodies: unknown[] = [];
    await page.route("**/api/attendance/team/*/revoke", (route) => {
      bodies.push(route.request().postDataJSON());
      return route.fulfill({ json: { id: "r1", workDate: TODAY, correctionsCancelled: 0 } });
    });
    await signIn(page);
    await page.goto("/app/attendance/team");
    await page.getByRole("button", { name: /Ava Patel.*Open timeline/ }).click();
    const person = page.getByTestId("person-dialog");
    await expect(person.getByTestId("person-revoke")).toBeVisible();

    await person.getByTestId("person-revoke").getByRole("button", { name: /^Revoke attendance for/ }).last().click();
    const { confirm } = await fillReason(page, "Revoke attendance");
    await confirm.click();

    await expect(page.getByText("Attendance revoked")).toBeVisible();
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).toMatchObject({ reason: "Punched in by mistake" });
    expect((bodies[0] as { workDate: string }).workDate).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await expect(page.getByTestId("revoke-reason-dialog")).toBeHidden();
  });

  test("a super admin revokes an approved correction from Team, Approvals", async ({ page }) => {
    await stubAttendance(page);
    // The stub's me/today has no correction policy; the Approved corrections card needs it on.
    await page.route("**/api/attendance/me/today", (route) =>
      route.fulfill({
        json: {
          enabled: true, punchInMode: "OPTIONAL", locationMode: "OFF", faceRequired: false, consentNeeded: false, consentText: "",
          dateKey: TODAY, status: "PRESENT", isWorkingDay: true, holidayName: null, latenessEnabled: false, expectedStartMinute: 570,
          record: { id: "r1", workDate: TODAY, punchInAt: `${TODAY}T09:00:00.000Z`, punchOutAt: null, source: "WEB", sourceLabel: "Web", flagged: false, faceVerified: false, hasLocation: false, siteLabel: null },
          steps: [], regularization: { enabled: true, maxDaysBack: 7 }
        }
      })
    );
    let revoked = false;
    const bodies: unknown[] = [];
    const day = addDays(TODAY, -2);
    const row = { id: "reg-1", user: { id: "u-ben", name: "Ben Okafor", email: "b@example.test", avatarUrl: null }, workDate: day, punchInAt: `${day}T09:00:00.000Z`, punchOutAt: `${day}T17:30:00.000Z`, originalPunchInAt: null, originalPunchOutAt: null, reason: null, status: "APPROVED", decisionNote: null, decidedAt: `${day}T18:00:00.000Z`, createdAt: `${day}T12:00:00.000Z` };
    await page.route("**/api/attendance/regularizations/approved", (route) => route.fulfill({ json: revoked ? { total: 0, items: [] } : { total: 1, items: [row] } }));
    await page.route("**/api/attendance/regularizations/inbox", (route) => route.fulfill({ json: { total: 0, items: [] } }));
    await page.route("**/api/attendance/regularizations/reg-1/revoke", (route) => {
      bodies.push(route.request().postDataJSON());
      revoked = true;
      return route.fulfill({ json: { ...row, status: "CANCELLED" } });
    });

    await signIn(page);
    await page.goto("/app/attendance/team");
    const card = page.getByRole("region", { name: "Approved corrections" }).or(page.locator("section", { has: page.getByRole("heading", { name: "Approved corrections" }) })).first();
    await expect(card).toBeVisible();
    await expect(card.getByText("Ben Okafor")).toBeVisible();
    await card.getByRole("button", { name: "Revoke correction…" }).click();
    const { confirm } = await fillReason(page, "Revoke correction");
    await confirm.click();

    await expect(page.getByText("Correction revoked")).toBeVisible();
    expect(bodies).toEqual([{ reason: "Punched in by mistake" }]);
    await expect(card.getByText("No approved corrections")).toBeVisible();
  });
});

test.describe("cancel approved leave", () => {
  test("cancelling someone's approved leave needs a reason", async ({ page }) => {
    await stubAttendance(page);
    const start = addDays(TODAY, 3);
    const end = addDays(TODAY, 4);
    const item = {
      id: "l-1", user: { id: "u-chen", name: "Chen Wei", email: "c@example.test", avatarUrl: null },
      leaveType: { id: "t1", code: "PL", name: "Privilege leave", colour: null, isPaid: true },
      startDate: start, endDate: end, startHalf: "FULL", endHalf: "FULL", days: 2, leaveYear: 2026, reason: null, status: "APPROVED",
      attachment: null, approverId: null, decidedAt: null, overriddenBySuperAdmin: false, cancelledAt: null, source: "WEB", createdAt: `${TODAY}T08:00:00.000Z`
    };
    let cancelled = false;
    const bodies: unknown[] = [];
    await page.route("**/api/leave/inbox**", (route) => route.fulfill({ json: { total: cancelled ? 0 : 1, items: cancelled ? [] : [item] } }));
    await page.route("**/api/leave/requests/l-1/admin-cancel", (route) => {
      bodies.push(route.request().postDataJSON());
      cancelled = true;
      return route.fulfill({ json: { ...item, status: "CANCELLED" } });
    });

    await signIn(page);
    await page.goto("/app/attendance/team");
    await page.getByRole("button", { name: /Team calendar|Calendar/ }).or(page.getByRole("radio", { name: /Team calendar|Calendar/ })).first().click();
    const card = page.locator("section", { has: page.getByText("Cancel someone's approved leave") }).first();
    await expect(card.getByText("Chen Wei")).toBeVisible();
    await card.getByRole("button", { name: "Cancel leave…" }).click();
    const { confirm } = await fillReason(page, "Cancel leave");
    await confirm.click();

    await expect(page.getByText("Leave cancelled")).toBeVisible();
    expect(bodies).toEqual([{ reason: "Punched in by mistake" }]);
    await expect(card.getByText("No upcoming approved leave")).toBeVisible();
  });
  test("an ADMIN (not super admin) cancels leave through the own-cancel endpoint with a comment", async ({ page }) => {
    await stubAttendance(page);
    const start = addDays(TODAY, 3);
    const end = addDays(TODAY, 4);
    const item = {
      id: "l-2", user: { id: "u-chen", name: "Chen Wei", email: "c@example.test", avatarUrl: null },
      leaveType: { id: "t1", code: "PL", name: "Privilege leave", colour: null, isPaid: true },
      startDate: start, endDate: end, startHalf: "FULL", endHalf: "FULL", days: 2, leaveYear: 2026, reason: null, status: "APPROVED",
      attachment: null, approverId: null, decidedAt: null, overriddenBySuperAdmin: false, cancelledAt: null, source: "WEB", createdAt: `${TODAY}T08:00:00.000Z`
    };
    let cancelled = false;
    const bodies: unknown[] = [];
    const superAdminCalls: string[] = [];
    // Sign in as the demo super admin, then present the session as a plain ADMIN. Only the role the
    // browser sees changes; every write below is fulfilled here, so nothing real is touched.
    // The seed leaves attendance off, and only a super admin still sees a switched-off module: show it as on.
    await page.route("**/api/auth/me", async (route) => {
      const res = await route.fetch();
      const json = await res.json();
      await route.fulfill({ response: res, json: { ...json, role: "ADMIN", closedModules: [] } });
    });
    await page.route("**/api/leave/inbox**", (route) => route.fulfill({ json: { total: cancelled ? 0 : 1, items: cancelled ? [] : [item] } }));
    await page.route("**/api/leave/requests/*/admin-cancel", (route) => {
      superAdminCalls.push(route.request().url());
      return route.fulfill({ status: 403, json: { message: "forbidden" } });
    });
    await page.route("**/api/leave/me/requests/l-2/cancel", (route) => {
      bodies.push(route.request().postDataJSON());
      cancelled = true;
      return route.fulfill({ json: { ...item, status: "CANCELLED" } });
    });

    await signIn(page);
    await page.goto("/app/attendance/team");
    await page.getByRole("button", { name: /Team calendar|Calendar/ }).or(page.getByRole("radio", { name: /Team calendar|Calendar/ })).first().click();
    const card = page.locator("section", { has: page.getByText("Cancel someone's approved leave") }).first();
    await expect(card.getByText("Chen Wei")).toBeVisible();
    await card.getByRole("button", { name: "Cancel leave…" }).click();
    const { confirm } = await fillReason(page, "Cancel leave");
    await confirm.click();

    await expect(page.getByText("Leave cancelled")).toBeVisible();
    expect(bodies).toEqual([{ comment: "Punched in by mistake" }]);
    expect(superAdminCalls).toEqual([]);
    await expect(card.getByText("No upcoming approved leave")).toBeVisible();
  });
});
