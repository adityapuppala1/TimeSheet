/**
 * Captures the product screenshots used by the public marketing pages (Landing, PitchDeck).
 *
 * WHY this is a Playwright spec rather than someone taking screenshots by hand: marketing shots go
 * stale silently. A hand-taken PNG of a screen that has since been redesigned keeps selling a
 * product that no longer exists, and nobody notices until a prospect does. Re-running this
 * regenerates every image from the app as it actually is today.
 *
 * SKIPPED BY DEFAULT — it writes files into apps/web/public and adds ~30s, neither of which
 * belongs in a normal test run. To refresh the images:
 *
 *   CAPTURE_SCREENSHOTS=1 npx playwright test screenshots --project=desktop
 *
 * It also fails on console errors while it walks the app, so a refresh doubles as a smoke test of
 * every major screen.
 */
import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";
import sharp from "sharp";
import { signIn } from "./helpers/sign-in";
import { addDays, PEOPLE, stubAttendance, TODAY } from "./helpers/attendance-stubs";

const ENABLED = Boolean(process.env.CAPTURE_SCREENSHOTS);
const OUT_DIR = path.join("apps", "web", "public", "product");
/** Matches how the images are actually laid out: full-bleed hero, ~2/3 column in the tour, and a
 *  phone. Anything finer just multiplies files for bytes nobody notices. */
const VARIANT_WIDTHS = [1280, 800, 480];

/** Applies the gitignored anonymise map to the live page just before a photograph. See the notes inside. */
async function anonymise(page: Page) {
  const anonPath = path.join("tests", "e2e", ".screenshot-anonymise.json");
  if (fs.existsSync(anonPath)) {
    const map: Record<string, string> = JSON.parse(fs.readFileSync(anonPath, "utf8"));
    await page.evaluate((entries) => {
      const swap = (text: string) => {
        let out = text;
        for (const [find, replace] of entries) out = out.split(find).join(replace);
        return out;
      };

      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const text = swap(node.nodeValue ?? "");
        if (text !== node.nodeValue) node.nodeValue = text;
      }

      // FORM VALUES TOO. A TreeWalker sees the text nodes inside a <textarea>, which are its
      // DEFAULT value — React sets the live one as a property, so everything a user (or a
      // model) typed was invisible to the pass above. That is not a theoretical gap: the first
      // capture of the practice update anonymised a real company name in the table above the
      // editor and published it verbatim in the AI-drafted paragraph below it.
      //
      // Writing `.value` directly is safe HERE and nowhere else: this is the last step before a
      // photograph, and React only overwrites it on a re-render this page will not do.
      for (const field of Array.from(document.querySelectorAll("input, textarea"))) {
        const el = field as HTMLInputElement | HTMLTextAreaElement;
        const next = swap(el.value);
        if (next !== el.value) el.value = next;
        const placeholder = swap(el.placeholder ?? "");
        if (placeholder !== el.placeholder) el.placeholder = placeholder;
      }
  
    // AVATAR INITIALS. A project avatar shows two letters derived from the real name ("HO"), which the
    // text swap above leaves beside the fictional name ("Acme Operations Platform"). Recompute them from
    // the swapped sibling label, but only where that label contains one of the replacement values, so
    // unrelated two-letter marks (leave codes, status letters) are never touched.
    const replacements = entries.map(([, to]) => to).filter(Boolean);
    for (const el of Array.from(document.querySelectorAll("span, div"))) {
      if (el.childElementCount !== 0 || !/^[A-Z&]{2}$/.test((el.textContent ?? "").trim())) continue;
      const label = [el.nextElementSibling, el.previousElementSibling, el.parentElement?.nextElementSibling]
        .map((n) => (n?.textContent ?? "").trim())
        .find((t) => t.length > 2 && replacements.some((r) => t.includes(r)));
      if (!label) continue;
      const words = label.split(/\s+/);
      el.textContent = (words[0][0] + (words[1]?.[0] ?? words[0][1] ?? "")).toUpperCase();
    }
  }, Object.entries(map));
  }
}

test.use({ storageState: "tests/e2e/.auth/superadmin-settings.json" });
test.describe.configure({ mode: "serial" });

/** Screens worth showing a prospect, in the order the marketing pages use them. */
const SHOTS: { slug: string; url: string; label: string; focus?: string; tab?: string; press?: string }[] = [
  { slug: "dashboard", url: "/app", label: "Dashboard" },
  { slug: "tickets", url: "/app/tickets", label: "Tickets" },
  { slug: "insights", url: "/app/insights", label: "Insights" },
  { slug: "timesheet", url: "/app/timesheet", label: "Timesheet" },
  { slug: "security", url: "/app/security-insights", label: "Security insights" },
  // `tab` clicks into a settings tab before capturing. Without it this shot was the settings
  // page's DEFAULT tab (Reminders & schedule) published under an "AI controls" heading — the
  // exact silent drift this spec exists to prevent.
  { slug: "settings-ai", url: "/app/settings", label: "AI settings", tab: "AI" },
  // 5.0.0. The Security & DevOps TAB, which is where the switches live — deliberately distinct
  // from the `security` shot above, which is the insights PAGE where findings are read. The help
  // manual's security-devops article named `security.png` for a while and therefore illustrated a
  // screen the reader was not on; a capture of the actual tab is the fix, and this is where it has
  // to come from so it is anonymised and refreshed with every other product shot.
  { slug: "settings-security-devops", url: "/app/settings", label: "Security & DevOps settings", tab: "Security & DevOps" },
  // The V8 surfaces the marketing pages now show. The Studio is captured from the top on
  // purpose: the first card's quoted activation errors are the activation gate doing its job,
  // which is exactly the claim the marketing copy makes about it.
  { slug: "goals", url: "/app/goals", label: "Goals" },
  { slug: "agents", url: "/app/agents", label: "AI teammates" },
  { slug: "studio", url: "/app/studio", label: "Workflow Studio" },
  // The V10 surfaces. All three are captured as the super admin the rest of this spec signs in as:
  // the practice update is SUPER_ADMIN-only by route, and the other two are simply richer with an
  // admin's visibility — a screenshot of an empty-for-this-role page sells nothing.
  // `press` because this page holds no saved draft — the update is generated on demand into
  // component state. Captured without it, the "screenshot" was an empty form with two date inputs,
  // which shows a prospect nothing about the one thing the feature does.
  {
    slug: "practice-update",
    url: "/app/practice-update",
    label: "Weekly practice update",
    press: "Generate update",
    // Past the recipient and period cards, to the counted figures and the initiative tables —
    // the half of the page that is the actual document.
    focus: "Tickets closed"
  },
  { slug: "requirements", url: "/app/requirements", label: "Requirements Studio" },
  { slug: "changes", url: "/app/changes", label: "Change management" },
  // 7.5.0. Captured live as the super admin, read-only: navigation and one view switch, nothing is
  // sent, wished, exported or punched. The attendance map and payroll export are stubbed below.
  { slug: "celebrations", url: "/app/celebrations", label: "Celebrations" }
];

test.describe("product screenshots", () => {
  test.skip(!ENABLED, "Set CAPTURE_SCREENSHOTS=1 to regenerate marketing images.");

  test.beforeAll(() => {
    fs.mkdirSync(OUT_DIR, { recursive: true });
  });

  /**
   * Writes the responsive WebP variants the marketing pages actually serve.
   *
   * WHY: a 390px phone was downloading and decoding the full 1920px PNG (~163KB for the hero) to
   * display it at ~350px wide, and every tour tab click pulled another full-size one — about 1MB
   * of screenshots on a page whose job is to load fast enough to be read. Screenshots are exactly
   * the content class where WebP wins big.
   *
   * The PNG stays as the `<img src>` fallback, so nothing breaks if a browser has no WebP support
   * and the assets remain viewable directly in the repo.
   */
  async function emitWebpVariants(pngPath: string, slug: string) {
    for (const width of VARIANT_WIDTHS) {
      await sharp(pngPath)
        .resize({ width, withoutEnlargement: true })
        .webp({ quality: 82 })
        .toFile(path.join(OUT_DIR, `${slug}-${width}.webp`));
    }
  }

  for (const shot of SHOTS) {
    test(`capture ${shot.slug}`, async ({ page }) => {
      // Records the failing URL, not just "401" — a bare status tells you nothing about which
      // request broke, and the auth bootstraps 401 by design on every load (see below).
      const failed: string[] = [];
      page.on("response", (res) => {
        if (res.status() >= 400) failed.push(`${res.status()} ${new URL(res.url()).pathname}`);
      });
      const consoleErrors: string[] = [];
      page.on("pageerror", (err) => consoleErrors.push(err.message));

      // Light theme: a screenshot shrunk into a marketing card reads far better light-on-dark
      // than the reverse, and the app defaults to the OS preference which we can't rely on here.
      await page.addInitScript(() => window.localStorage.setItem("timesheet:theme", "light"));
      await page.goto(shot.url);
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 15_000 });

      await page.waitForLoadState("networkidle");
      // The morning punch-in prompt opens over every page when attendance is on and nobody has
      // punched in yet today; it would blur the whole shot and block the tab clicks below.
      const notNow = page.getByRole("button", { name: "Not now", exact: true });
      if (await notNow.isVisible().catch(() => false)) await notNow.click();
      // ...and then the slim "You haven't punched in today" banner it leaves behind.
      const dismissBanner = page.getByRole("button", { name: "Dismiss for today" });
      if (await dismissBanner.isVisible().catch(() => false)) await dismissBanner.click();
      // A fixed wait, deliberately, and the one place in this suite where it's the right tool:
      // Recharts' entry animation exposes no completion event and no DOM state to synchronise on,
      // and the failure mode here is cosmetic (a half-drawn graph in a marketing image) rather
      // than a flaky assertion. Nothing is asserted against this delay.
      await page.waitForTimeout(1200); // NOSONAR — S2925: no observable end-of-animation signal exists.

      if (shot.tab) {
        const tab = page.getByRole("tab", { name: shot.tab, exact: true });
        await ((await tab.count()) ? tab : page.getByRole("button", { name: shot.tab, exact: true })).first().click();
        await page.waitForLoadState("networkidle");
        await page.waitForTimeout(600); // NOSONAR — S2925: same Recharts/entry-animation reasoning as above.
      }

      if (shot.press) {
        // Clicking a button and waiting for the RESULT, not for a fixed delay. The button relabels
        // itself while the work is in flight ("Generating…"), so waiting for its original name to
        // come back is a real completion signal rather than a guess at how long a model takes.
        //
        // The timeout is deliberately long: this is a live AI call against whatever provider the
        // workspace is configured with, and a local model on a loaded machine is minutes, not
        // seconds. This spec is opt-in and run by a person, so waiting is free; capturing a
        // half-rendered page is not.
        const trigger = page.getByRole("button", { name: shot.press, exact: true });
        await trigger.click();
        // Wait for the button to LEAVE the busy state, which means waiting for it to enter one
        // first. Asserting "enabled" straight after the click passed on the frame before React had
        // re-rendered the label, and the first capture of this page came out mid-generation with
        // the spinner still in shot. `press` therefore only works on a button that relabels while
        // it works — which is the app's convention for every long-running action.
        await expect(trigger, `${shot.press} should enter a busy state`).toBeHidden({ timeout: 30_000 });
        await expect(trigger, `${shot.press} should finish`).toBeVisible({ timeout: 300_000 });
        await page.waitForLoadState("networkidle");
        await page.waitForTimeout(1200); // NOSONAR — S2925: same Recharts/entry-animation reasoning as above.
      }

      if (shot.focus) {
        // Plain DOM scroll rather than a locator: the text also appears in run-history rows, and
        // Playwright's strict/stability checks have nothing useful to add to "scroll a card into
        // view for a photograph".
        await page.evaluate((needle) => {
          const all = Array.from(document.querySelectorAll("h1,h2,h3,h4,p,span,div"));
          const hit = all.find((el) => el.childElementCount === 0 && (el.textContent ?? "").trim() === needle);
          if (hit) {
            // behavior:"instant" matters: the app sets CSS smooth scrolling, and the default
            // (smooth) animation would still be mid-flight when the screenshot is taken.
            hit.scrollIntoView({ block: "start", behavior: "instant" });
            // 100px back out gives headroom under the sticky bar without pulling the previous
            // card's tail into frame.
            document.scrollingElement?.scrollBy({ top: -100, behavior: "instant" });
          }
        }, shot.focus);
        await page.waitForTimeout(300); // NOSONAR — S2925: scroll settling has no completion event either.
      }

      // Optional, gitignored: tests/e2e/.screenshot-anonymise.json maps text that must never
      // appear in a public marketing image (real names, a real company identifier) to fictional
      // replacements. The file stays out of the repo on purpose — committing a list of real
      // employee names to anonymise would itself publish the thing it exists to hide. When the
      // file is absent this is a no-op, so CI and fresh checkouts capture unmodified.
      await page.addStyleTag({ content: "[data-sonner-toaster]{display:none !important}" });
      await anonymise(page);

      const png = path.join(OUT_DIR, `${shot.slug}.png`);
      await page.screenshot({ path: png, fullPage: false });
      await emitWebpVariants(png, shot.slug);

      // Uncaught exceptions only — this is what makes a refresh double as a smoke test.
      expect(consoleErrors, `page errors on ${shot.url}`).toEqual([]);

      // The platform-admin session probe 401s on every tenant page by design (App.tsx's
      // PlatformAdminAuthBootstrap — "not logged in" is the expected path, not an error).
      // Anything ELSE failing is a real problem worth failing the capture over.
      const unexpected = failed.filter((f) => !f.includes("/platform-admin/auth/"));
      expect(unexpected, `failed requests on ${shot.url}`).toEqual([]);
    });
  }

  /**
   * The Email templates screen (help: `email-templates`, `email-analytics`). Read-only: tab and
   * filter clicks plus one chart click that opens a dialog — nothing is saved and no mail is sent
   * (the "Send all templates as test" button is never touched).
   *
   * Every email address on the page is replaced before the photograph, not left to the gitignored
   * anonymise map: the SMTP banner names the workspace's real sending account, and a Help image
   * ships inside the product. Doing it here means a checkout without the map still cannot leak it.
   */
  async function openEmailTemplates(page: Page) {
    await page.addInitScript(() => window.localStorage.setItem("timesheet:theme", "light"));
    await page.goto("/app/email-templates");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 15_000 });
    await page.waitForLoadState("networkidle");
    const notNow = page.getByRole("button", { name: "Not now", exact: true });
    if (await notNow.isVisible().catch(() => false)) await notNow.click();
    const dismissBanner = page.getByRole("button", { name: "Dismiss for today" });
    if (await dismissBanner.isVisible().catch(() => false)) await dismissBanner.click();
  }

  async function maskEmailAddresses(page: Page) {
    await page.evaluate(() => {
      const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      const pattern = /[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,8}/g;
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        if (node.nodeValue && pattern.test(node.nodeValue)) node.nodeValue = node.nodeValue.replace(pattern, "mailer@example.com");
        pattern.lastIndex = 0;
      }
    });
  }

  async function snapEmail(page: Page, slug: string) {
    await page.addStyleTag({ content: "[data-sonner-toaster]{display:none !important}" });
    await anonymise(page);
    await maskEmailAddresses(page);
    const png = path.join(OUT_DIR, `${slug}.png`);
    await page.screenshot({ path: png, fullPage: false });
    await emitWebpVariants(png, slug);
  }

  test("capture email-templates", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await openEmailTemplates(page);
    // The toolbar and the first groups, not the page header: the grouping is what the article shows.
    await page.evaluate(() => {
      document.querySelector('[role="tablist"]')?.scrollIntoView({ block: "start", behavior: "instant" });
      document.scrollingElement?.scrollBy({ top: -90, behavior: "instant" });
    });
    await page.waitForTimeout(400); // NOSONAR — S2925: scroll settling has no completion event.
    await snapEmail(page, "email-templates");
    expect(errors).toEqual([]);
  });

  test("capture email-analytics-hourly", async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (err) => errors.push(err.message));
    await openEmailTemplates(page);
    await page.getByRole("tab", { name: /Analytics/ }).click();
    await page.getByRole("tab", { name: "Daily", exact: true }).click();
    await page.waitForTimeout(1200); // NOSONAR — S2925: Recharts entry animation has no end signal.
    // The busiest day in the last 30: its column is the one worth drilling into.
    const bars = page.locator(".recharts-bar-rectangle path");
    let target: { x: number; y: number; width: number; height: number } | null = null;
    for (let i = 0; i < (await bars.count()); i++) {
      const box = await bars.nth(i).boundingBox();
      if (box && (!target || box.height > target.height)) target = box;
    }
    test.skip(!target, "No email was logged in the last 30 days — nothing to drill into.");
    await page.mouse.click(target!.x + target!.width / 2, target!.y + target!.height / 2);
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.waitForLoadState("networkidle");
    await page.waitForTimeout(800); // NOSONAR — S2925: same Recharts reasoning.
    await snapEmail(page, "email-analytics-hourly");
    expect(errors).toEqual([]);
  });

  /**
   * The 7.2.0-7.4.0 screens. Unlike SHOTS these are STUBBED at the network edge, for three reasons:
   * attendance would otherwise photograph real people's punches, Ask AI would need a live model call
   * (slow, nondeterministic, billable), and the Approved corrections card needs a row the demo
   * database does not hold. The names are the fictional ones from helpers/attendance-stubs.ts, so no
   * anonymise pass is needed. Nothing is written and no mail is sent: every route is fulfilled here.
   */
  test.describe("stubbed product screenshots", () => {
    test.use({ storageState: { cookies: [], origins: [] }, viewport: { width: 1920, height: 1080 } });

    async function snap(page: Page, slug: string) {
      // The "Punched in 09:05 via Web" notice is a once-per-session toast the stubbed punch triggers.
      await page.addStyleTag({ content: "[data-sonner-toaster]{display:none !important}" });
      await page.waitForTimeout(800); // NOSONAR — S2925: entry animations expose no completion signal.
      const png = path.join(OUT_DIR, `${slug}.png`);
      await anonymise(page);
      await page.screenshot({ path: png, fullPage: false });
      await emitWebpVariants(png, slug);
    }

    test.beforeEach(async ({ page }) => {
      await page.addInitScript(() => window.localStorage.setItem("timesheet:theme", "light"));
    });

    test("capture attendance-team", async ({ page }) => {
      await stubAttendance(page);
      await signIn(page);
      await page.goto("/app/attendance/team");
      await page.getByRole("button", { name: /Team calendar|Calendar/ }).or(page.getByRole("radio", { name: /Team calendar|Calendar/ })).first().click();
      await expect(page.getByTestId("team-calendar-table")).toBeVisible();
      await expect(page.getByTestId("team-calendar-summary")).toBeVisible();
      await page.getByTestId("team-calendar-table").scrollIntoViewIfNeeded();
      await snap(page, "attendance-team");
    });

    // The person dialog, opened from Who's in: KPIs, the 7-day strip, the filterable timeline and, for a
    // super admin, the Revoke attendance control (which asks for a reason, 7.3.0-7.4.0).
    test("capture attendance-person", async ({ page }) => {
      await stubAttendance(page);
      await signIn(page);
      // The stub's events sit at fixed clock times; at 3am they read "6h from now". Pin the clock to the afternoon.
      await page.clock.setFixedTime(new Date(`${TODAY}T14:00:00`));
      await page.goto("/app/attendance/team");
      await page.getByRole("button", { name: /Ava Patel.*Open timeline/ }).click();
      const dialog = page.getByTestId("person-dialog");
      await expect(dialog).toBeVisible();
      await expect(page.getByTestId("person-kpis")).toContainText("Attendance");
      await expect(page.getByTestId("person-revoke")).toBeVisible();
      await snap(page, "attendance-person");
    });

    // 7.5.0. Who's in -> Map, schematic. Stubbed: the demo database holds one punch and a street-map
    // switch, and a map of real people sells nothing. No `position` and no street map, so the shot
    // carries distances and statuses only, never a coordinate.
    test("capture attendance-map", async ({ page }) => {
      await stubAttendance(page);
      const site = { id: "s1", name: "Bengaluru HQ", latitude: 0, longitude: 0, radiusM: 150 };
      const who = (i: number, status: string, distanceM: number, mins: number) => ({
        user: { id: PEOPLE[i].id, name: PEOPLE[i].name, avatarUrl: null, jobTitle: ["Senior developer", "Designer", "QA engineer", "Developer", "Product manager"][i] },
        punch: { punchInAt: `${TODAY}T${String(9 + Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}:00`, source: "WEB", sourceLabel: "Web" },
        status, site: { id: "s1", name: site.name }, distanceM, outsideByM: status === "OUTSIDE" ? distanceM - 150 : null,
        accuracyM: 20, homeSite: null
      });
      const people = [who(0, "INSIDE", 40, 0), who(1, "INSIDE", 95, 5), who(2, "NEAR", 170, 15), who(3, "OUTSIDE", 4200, 30), who(4, "INSIDE", 60, 50)];
      await page.route("**/api/attendance/team/map**", (r) =>
        r.fulfill({ json: { date: TODAY, coordinates: false, sites: [site], summary: { INSIDE: 3, NEAR: 1, OUTSIDE: 1, NO_LOCATION: 0, NO_SITE: 0 }, streetMap: null, people } })
      );
      await signIn(page);
      await page.clock.setFixedTime(new Date(`${TODAY}T14:00:00`));
      await page.goto("/app/attendance/team");
      await page.getByRole("radio", { name: "Map", exact: true }).click();
      await expect(page.getByText("Bengaluru HQ").first()).toBeVisible();
      await expect(page.getByRole("button", { name: /Ava Patel/ }).first()).toBeVisible();
      await snap(page, "attendance-map");
    });

    // 7.5.0. Organisation -> More detail -> Payroll export: the preview, with a pending panel.
    test("capture payroll-export", async ({ page }) => {
      await stubAttendance(page);
      const names = ["Ava Patel", "Ben Okafor", "Chen Wei", "Dev Sharma", "Eli Novak"];
      const rows = names.map((name, i) => ({
        userId: PEOPLE[i].id, name, employeeCode: `E${100 + i}`, department: "Engineering", calendarDays: 30, workingDays: 21,
        present: 21 - i, leaveDays: i === 2 ? 2 : 0, paidLeave: i === 2 ? 2 : 0, unpaidLeave: i === 3 ? 1 : 0, holidays: 1, weeklyOffs: 8,
        absent: i === 3 ? 1 : 0, notApplicable: 0, notYetDue: 0, unexplainedDays: 0, autoClosedDays: 0, lateCount: i === 1 ? 2 : 0,
        lateMarkUnpaidDays: 0, workOvertimeHours: 0, workShortHours: 0, lossOfPayDays: i === 3 ? 1 : 0, payableDays: i === 3 ? 29 : 30, pendingTotal: i === 1 ? 1 : 0
      }));
      const sum = (k: string) => rows.reduce((t, r) => t + Number((r as Record<string, unknown>)[k] ?? 0), 0);
      const totals = {
        people: rows.length, calendarDays: 150, workingDays: sum("workingDays"), present: sum("present"), leaveDays: sum("leaveDays"), paidLeave: sum("paidLeave"),
        unpaidLeave: sum("unpaidLeave"), holidays: sum("holidays"), weeklyOffs: sum("weeklyOffs"), absent: sum("absent"), notApplicable: 0, notYetDue: 0,
        unexplainedDays: 0, autoClosedDays: 0, lateCount: sum("lateCount"), lateMarkUnpaidDays: 0, workOvertimeHours: 0, workShortHours: 0,
        lossOfPayDays: sum("lossOfPayDays"), payableDays: sum("payableDays"), pendingItems: 1
      };
      const lock = { enabled: true, month: "", status: "OPEN", version: 0, lockable: true, lockedBy: null, lockedAt: null, contentHash: null, forced: false, pendingAtLock: null, lastUnlock: null, history: [] };
      await page.route(/\/api\/leave\/payroll\?/, (r) => {
        const month = new URL(r.request().url()).searchParams.get("month") ?? "";
        return r.fulfill({
          json: {
            month, leaveYearClosed: false, generatedAt: `${TODAY}T08:00:00`,
            rules: { absentIsUnpaid: true, workHours: false, lateMarks: false, lateness: true, attendance: true },
            pending: { leave: 1, corrections: 0, lateMarks: 0, openPunches: 0, total: 1, items: [{ kind: "LEAVE", id: "l1", userId: "u-ben", name: "Ben Okafor", date: `${month}-27`, link: "/app/attendance/team" }] },
            totals, rows, lock: { ...lock, month }, lockedSnapshot: null
          }
        });
      });
      await signIn(page);
      await page.goto("/app/attendance/org");
      await expect(page.getByText("Payroll export", { exact: true })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByRole("rowheader", { name: "Dev Sharma" })).toBeVisible();
      // Let the cards above settle first: they load after the payroll card and push it down.
      await page.waitForLoadState("networkidle");
      await page.waitForTimeout(1500); // NOSONAR — S2925: late-loading sibling cards shift the layout; no completion signal.
      await page.getByText("Payroll export", { exact: true }).evaluate((el) => {
        el.scrollIntoView({ block: "start", behavior: "instant" });
        document.scrollingElement?.scrollBy({ top: -80, behavior: "instant" });
      });
      await snap(page, "payroll-export");
    });

    // 8.1.0. Attendance -> My attendance: the two-column layout. Every card's data is stubbed.
    test("capture attendance-my", async ({ page }) => {
      await stubAttendance(page);
      await page.route("**/api/attendance/me/history**", (r) => {
        const url = new URL(r.request().url());
        const days: unknown[] = [];
        for (let k = url.searchParams.get("from")!; k <= url.searchParams.get("to")!; k = addDays(k, 1)) {
          const weekend = [0, 6].includes(new Date(`${k}T12:00:00`).getDay());
          const present = !weekend && k <= TODAY;
          days.push({
            date: k, status: weekend ? "WEEKEND" : present ? "PRESENT" : "PENDING", holidayName: null, isWorkingDay: !weekend,
            punchInAt: present ? `${k}T09:05:00` : null, punchOutAt: present && k < TODAY ? `${k}T17:35:00` : null,
            sourceLabel: present ? "Web" : null, face: null, leave: null, hours: present && k < addDays(TODAY, -2) ? 8 : null, reasonCode: null
          });
        }
        return r.fulfill({ json: { days } });
      });
      await page.route("**/api/attendance/analytics/me**", async (r) => {
        const real = await r.fetch();
        const body = real.ok() ? await real.json() : {};
        await r.fulfill({ json: { ...body, lateness: { enabled: false, expectedStartMinute: 570 }, summary: { ...body.summary, hours: { ...body.summary?.hours, logged: 26, expected: 40 } } } });
      });
      await page.route("**/api/attendance/me/guards", (r) => r.fulfill({ json: { nudgeEnabled: false, unexplained: [], shortDays: [] } }));
      await page.route("**/api/leave/me/expected-hours**", (r) => r.fulfill({ json: { expectedHours: 40, expectedDays: 5, dailyHours: 8, holidays: 0, leaveDays: 0 } }));
      const balance = (id: string, code: string, name: string, colour: string, accrued: number, used: number) => ({
        leaveType: { id, code, name, colour, annualQuota: accrued, enabled: true, isPaid: true },
        balance: accrued - used, available: accrued - used, accrued, carriedForward: 0, used, adjusted: 0, expired: 0, pending: 0
      });
      await page.route("**/api/leave/me/balances**", (r) =>
        r.fulfill({
          json: {
            leaveYear: Number(TODAY.slice(0, 4)), yearStartMonth: 1,
            balances: [balance("t1", "PL", "Privilege", "primary", 18, 6), balance("t2", "CL", "Casual", "warning", 8, 3), balance("t3", "SL", "Sick", "info", 10, 2)]
          }
        })
      );
      await page.route("**/api/attendance/me/holidays**", (r) =>
        r.fulfill({
          json: {
            holidays: [
              { id: "h1", name: "Founders' Day", date: addDays(TODAY, 12) },
              { id: "h2", name: "Spring holiday", date: addDays(TODAY, 40) },
              { id: "h3", name: "Summer break", date: addDays(TODAY, 71) }
            ]
          }
        })
      );
      await signIn(page);
      await page.clock.setFixedTime(new Date(`${TODAY}T14:00:00`));
      await page.goto("/app/attendance");
      await expect(page.getByTestId("attendance-rail")).toContainText("Privilege");
      await page.waitForLoadState("networkidle");
      await snap(page, "attendance-my");
    });

    // 8.1.0. Workspace Settings -> Storage & logs: the usage card, with invented figures.
    test("capture settings-storage", async ({ page }) => {
      const gb = 1024 ** 3;
      await stubAttendance(page);
      await page.route("**/api/settings/storage/usage", (r) =>
        r.fulfill({
          json: {
            usedBytes: 9.4 * gb, limitBytes: 25 * gb, sinceCountBytes: 0, countedAt: `${TODAY}T08:30:00`,
            breakdown: { attachments: 6.1 * gb, hrDocuments: 3.1 * gb, avatars: 0.19 * gb, logo: 0.01 * gb }
          }
        })
      );
      // The File storage card below prints this machine's real directories; photograph invented ones.
      await page.route("**/api/settings/storage", async (r) => {
        const real = await r.fetch();
        const body = (await real.text()).replace(/"(?:[A-Za-z]:\\\\|\/)([^"]*)"/g, (_m, p: string) => `"/var/lib/timesphere/${p.split(/\\\\|\//).pop()}"`);
        await r.fulfill({ response: real, body });
      });
      await signIn(page);
      await page.goto("/app/settings");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible({ timeout: 15_000 });
      await page.waitForLoadState("networkidle");
      const tab = page.getByRole("tab", { name: "Storage & logs", exact: true });
      await ((await tab.count()) ? tab : page.getByRole("button", { name: "Storage & logs", exact: true })).first().click();
      await expect(page.getByText("Workspace storage", { exact: true }).first()).toBeVisible();
      await page.waitForLoadState("networkidle");
      await snap(page, "settings-storage");
    });

    test("capture ask-ai", async ({ page }) => {
      const program = `root = Stack([k, t, c])
k = KpiRow([Kpi("Attendance this month", "92%", "4 of 5 present today"), Kpi("Late arrivals", "2"), Kpi("Leave days", "3")])
t = DataTable(["Day","Status","In"], [["Mon 07","Present","09:00"],["Tue 08","Late","10:40"],["Wed 09","Present","09:05"]])
c = Callout("info", "Worth a look", "One late start this week, and no unexplained absences.")`;
      const rowOf = {
        id: "22222222-2222-4222-8222-000000000001", prompt: "How has Ava been this month?",
        answer: ["Here is Ava Patel's attendance so far this month.", "", "```openui", program, "```", ""].join(String.fromCharCode(10)),
        error: null, toolCalls: [{ tool: "team_attendance", detail: "{}" }],
        model: "claude-sonnet-4-5", provider: "anthropic", inputTokens: 1840, outputTokens: 412, costUsd: 0.0117, durationMs: 2400, feedback: null, createdAt: `${TODAY}T14:02:00`
      };
      await stubAttendance(page);
      await page.route("**/api/ai-chat/capabilities", async (r) => {
        const real = await r.fetch();
        const body = await real.json();
        // Same trick as ask-ai-context.spec.ts: one allowed tool so the second team_attendance follow-up chip appears.
        const groups = [{ group: "Stub", tools: [{ name: "who_is_off", description: "x", group: "Stub", acts: false, publishes: false, allowed: true, requires: "Everyone" }] }];
        await r.fulfill({ response: real, json: { ...body, groups, openUiEnabled: true } });
      });
      await page.route("**/api/ai-chat/history*", (r) => r.fulfill({ json: [rowOf] }));
      await page.route("**/api/ai-chat/*/openui-event", (r) => r.fulfill({ json: { ok: true } }));
      await signIn(page);
      await page.clock.setFixedTime(new Date(`${TODAY}T14:02:00`));
      await page.goto("/app/ask-ai?context=person:u-ava");
      await expect(page.getByText("Attendance this month", { exact: true })).toBeVisible({ timeout: 15_000 });
      await expect(page.getByText("Based on:", { exact: true })).toBeVisible();
      await expect(page.getByRole("group", { name: "Suggested follow-up questions" })).toBeVisible();
      await snap(page, "ask-ai");
    });
  });

  // A dark-mode capture used to live here "for the hero", but nothing ever referenced the file —
  // 152KB of generated asset shipped to every visitor's origin and ~5s added to each refresh, for
  // an image no page rendered. Removed rather than left as a plausible-looking artefact. If a
  // dark hero is wanted later, add it here AND to Landing.tsx's <picture>, and to PRODUCT_IMAGES
  // in marketing.spec.ts so something asserts it is actually served.
});
