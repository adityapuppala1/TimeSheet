/**
 * Attendance UX: the Team calendar (leave AND attendance, with analytics), the person dialog and the
 * punch-in pop-up's scan states. All data is stubbed (helpers/attendance-stubs.ts): nothing here
 * punches in, approves anything, or sends mail.
 */
import { expect, test, type Page } from "@playwright/test";
import { signIn } from "./helpers/sign-in";
import { stubAttendance } from "./helpers/attendance-stubs";

test.use({ storageState: { cookies: [], origins: [] } });

async function openCalendar(page: Page) {
  await page.goto("/app/attendance/team");
  await page.getByRole("button", { name: /Leave calendar|Calendar/ }).or(page.getByRole("radio", { name: /Leave calendar|Calendar/ })).first().click();
  await expect(page.getByRole("heading", { name: "Team calendar" })).toBeVisible();
}

test.describe("Team calendar", () => {
  test("shows attendance per person per day with a legend and analytics", async ({ page }) => {
    await stubAttendance(page);
    await signIn(page);
    await openCalendar(page);

    const table = page.getByTestId("team-calendar-table");
    await expect(table).toBeVisible();
    await expect(table.getByRole("row")).toHaveCount(1 + 5 + 1); // header, five people, team-in footer
    // Each kind is drawn with an accessible name, not colour alone.
    await expect(table.getByRole("img", { name: /Ava Patel.*Present/ }).first()).toBeVisible();
    await expect(table.getByRole("img", { name: /Ben Okafor.*Late/ }).first()).toBeVisible();
    await expect(table.getByRole("img", { name: /Chen Wei.*On leave/ }).first()).toBeVisible();

    await expect(page.getByRole("list", { name: "Calendar legend" })).toContainText("Absent");
    await expect(page.getByRole("list", { name: "Calendar legend" })).toContainText("Leave pending");
    const summary = page.getByTestId("team-calendar-summary");
    await expect(summary).toContainText("Team attendance");
    await expect(summary).toContainText("Late arrivals");
    await expect(summary).toContainText("Absent days");

    // Month view widens the grid and keeps the same analytics.
    await page.getByRole("radio", { name: "Month" }).click();
    await expect(table.locator("thead th")).toHaveCount(1 + new Date(new Date().getFullYear(), new Date().getMonth() + 1, 0).getDate() + 1);
    await expect(summary).toBeVisible();
  });

  test("a phone gets per-person cards, not a sideways grid", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await stubAttendance(page);
    await signIn(page);
    await openCalendar(page);
    await expect(page.getByTestId("team-calendar-cards")).toBeVisible();
    await expect(page.getByTestId("team-calendar-table")).toBeHidden();
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
  });
});

test.describe("Person dialog", () => {
  test("opens from the board with KPIs, a 7-day strip and a filterable timeline", async ({ page }) => {
    await stubAttendance(page);
    await signIn(page);
    await page.goto("/app/attendance/team");
    await page.getByRole("button", { name: /Ava Patel.*Open timeline/ }).click();
    const dialog = page.getByTestId("person-dialog");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("heading", { name: "Ava Patel" })).toBeVisible();
    await expect(page.getByTestId("person-kpis")).toContainText("Attendance");
    await expect(page.getByTestId("person-kpis")).toContainText("Avg. in-time");
    await expect(page.getByTestId("person-week-strip").getByRole("img")).toHaveCount(7);

    await dialog.getByRole("button", { name: /^Timesheets/ }).click();
    await expect(dialog.getByText("Updated a timesheet")).toBeVisible();
    await expect(dialog.getByText("Signed in")).toBeHidden();
    await dialog.getByRole("button", { name: /^All/ }).click();
    await expect(dialog.getByText("Signed in")).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  });

  test("is full screen on a phone", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await stubAttendance(page);
    await signIn(page);
    await page.goto("/app/attendance/team");
    await page.getByRole("button", { name: /Ava Patel.*Open timeline/ }).click();
    // Poll: the dialog zooms in, so the first frames are slightly smaller than the final full screen.
    await expect.poll(async () => (await page.getByTestId("person-dialog").boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(375);
    await expect.poll(async () => (await page.getByTestId("person-dialog").boundingBox())?.height ?? 0).toBeGreaterThanOrEqual(830);
  });
});

test.describe("Punch-in pop-up", () => {
  test.use({ permissions: ["geolocation"], geolocation: { latitude: 12.9716, longitude: 77.5946, accuracy: 18 } });

  test("scans, finds the location, punches in and shows the site result", async ({ page }) => {
    const stubs = await stubAttendance(page, { punchedIn: false });
    await signIn(page);
    await page.goto("/app/attendance");
    await expect(page.getByText(/Ready to start your day/)).toBeVisible();
    await expect(page.getByTestId("punch-scan")).toHaveAttribute("data-mode", "idle");
    await page.getByRole("dialog").getByRole("button", { name: "Punch in", exact: true }).click();
    await expect(page.getByText(/Punched in/)).toBeVisible();
    await expect(page.getByTestId("punch-scan")).toHaveAttribute("data-mode", "done");
    await expect(page.getByTestId("punch-site")).toHaveText("At Bengaluru HQ");
    expect(stubs.punchPosts()).toBe(1);
  });

  test("a server refusal (outside the work site) is an alert with a retry", async ({ page }) => {
    await stubAttendance(page, { punchedIn: false, punchResult: { status: 403, body: { message: "You are outside every work site." } } });
    await signIn(page);
    await page.goto("/app/attendance");
    await page.getByRole("dialog").getByRole("button", { name: "Punch in", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "outside every work site" })).toBeVisible();
    await expect(page.getByTestId("punch-scan")).toHaveAttribute("data-mode", "error");
    await expect(page.getByRole("dialog").getByRole("button", { name: "Punch in", exact: true })).toBeEnabled();
  });
});

test.describe("Punch-in pop-up, location denied", () => {
  test("names the permission problem when location is required", async ({ page, context }) => {
    await context.clearPermissions();
    await stubAttendance(page, { punchedIn: false, locationMode: "REQUIRED" });
    await signIn(page);
    await page.goto("/app/attendance");
    // Chromium answers a denied/unprompted headless request with an error, never a hang.
    await page.addInitScript(() => {
      navigator.geolocation.getCurrentPosition = (_ok, fail) => fail?.({ code: 1, message: "denied", PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 } as GeolocationPositionError);
    });
    await page.reload();
    await page.getByRole("dialog").getByRole("button", { name: "Punch in", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "Location is blocked" })).toBeVisible();
    await expect(page.getByTestId("punch-scan")).toHaveAttribute("data-mode", "error");
  });
});
