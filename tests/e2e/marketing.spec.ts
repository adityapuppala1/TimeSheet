/**
 * The public marketing surface: landing page, pitch deck, and the split sign-in screen.
 *
 * WHY these need tests at all — they have no business logic, so the instinct is to skip them. But
 * they are the only pages an unauthenticated visitor ever sees, and they break in ways the app
 * pages don't: a screenshot filename typo renders a broken image with no error, an anchor link
 * lands under the sticky nav, and a marketing page is exactly where an overflow bug ships
 * unnoticed because nobody on the team opens `/` after logging in once.
 *
 * Runs unauthenticated on purpose — no storageState — because that's the visitor these pages are
 * for, and it also proves they don't quietly depend on a session.
 */
import { test, expect } from "@playwright/test";

/** Every product image the marketing pages reference. A 404 here is invisible to the eye at a
 *  glance but obvious to a prospect. */
const PRODUCT_IMAGES = [
  "/product/dashboard.png",
  "/product/tickets.png",
  "/product/insights.png",
  "/product/timesheet.png",
  "/product/security.png",
  "/product/settings-ai.png",
  "/product/goals.png",
  "/product/agents.png",
  "/product/agents-office.png",
  "/product/studio.png",
  "/product/practice-update.png",
  "/product/requirements.png",
  "/product/changes.png",
  "/product/attendance-team.png",
  "/product/attendance-person.png",
  "/product/ask-ai.png"
];

test.describe("marketing pages", () => {
  test("the landing page renders, and every product screenshot actually loads", async ({ page }) => {
    const failed: string[] = [];
    page.on("response", (res) => {
      const path = new URL(res.url()).pathname;
      if (res.status() < 400) return;
      // Both session probes 401 for a signed-out visitor BY DESIGN — App.tsx's two auth bootstraps
      // ask the server whether a session exists, and "no" is the expected answer on a public page.
      // Nothing else is excused: /favicon.ico used to land here and fail the test for a reason
      // unrelated to anything it checks, and the fix was to ship a favicon, not to widen this list.
      if (path.includes("/auth/refresh") || path.includes("/auth/me")) return;
      failed.push(`${res.status()} ${path}`);
    });

    await page.goto("/");
    await expect(page.getByRole("heading", { level: 1 })).toContainText(/one record for/i);
    // The h1 carries one stable sr-only sentence naming all five rotating phrases (HeroRotator), so
    // this holds whichever phrase happens to be showing.

    // The hero shot is above the fold and eager-loaded, so it must be decoded by now. Checking
    // naturalWidth rather than visibility catches the case that matters: the <img> is present and
    // laid out, but the file behind it 404'd.
    const hero = page.locator('img[src="/product/dashboard.png"]').first();
    await expect(hero).toBeVisible();
    expect(await hero.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);

    expect(failed, "no request on the landing page should fail").toEqual([]);
  });

  test("every product screenshot and its responsive variants exist on disk", async ({ request }) => {
    // Fetched directly rather than clicked through the tour: this asserts the ASSET exists,
    // independently of whether the UI happens to render it, so a rename fails loudly here.
    //
    // The .webp variants are checked too. A missing one is invisible in a browser — <picture>
    // silently falls back to the PNG — so without this the whole responsive-image path could rot
    // while every page still looked correct and only the bytes got worse.
    for (const png of PRODUCT_IMAGES) {
      const res = await request.get(png);
      expect(res.status(), `${png} should be served`).toBe(200);

      for (const width of [480, 800, 1280]) {
        const variant = png.replace(/\.png$/, `-${width}.webp`);
        expect((await request.get(variant)).status(), `${variant} should be served`).toBe(200);
      }
    }
  });

  test("the product tour swaps the screenshot when a tab is chosen", async ({ page }) => {
    /*
     * `getByRole("tab")` and `aria-selected`, not `button` and `aria-pressed`. The strip became a
     * real tablist with roving tabindex, which is a deliberate change and not an incidental one —
     * so this assertion moved with it rather than the markup being bent to keep the old test green.
     */
    await page.goto("/#tour");
    const insightsTab = page.locator("#tour").getByRole("tab", { name: "Insights", exact: true });
    await insightsTab.click();
    await expect(insightsTab).toHaveAttribute("aria-selected", "true");
    await expect(page.locator('img[src="/product/insights.png"]')).toBeVisible();
  });

  test("the tour panel REPLACES its contents rather than stacking them", async ({ page }) => {
    /*
     * A regression test for a real bug, and one that was invisible until somebody clicked a third
     * tab. The copy block and the screenshot were siblings that both carried `key={activeTour.id}`;
     * duplicate keys among siblings are undefined territory for React's reconciler, and it appended
     * a fresh copy block on every press while the image swapped correctly. Four tabs in, the page
     * showed four stacked descriptions against one screenshot.
     *
     * Counting headings is the assertion because it is what a reader actually sees go wrong. The
     * console warning ("Encountered two children with the same key") existed the whole time and
     * nobody was reading it.
     */
    await page.goto("/#tour");
    const panel = page.locator("#tour-panel");
    for (const label of ["Timesheet", "Insights", "Security", "Goals"]) {
      await page.locator("#tour").getByRole("tab", { name: label, exact: true }).click();
      await expect(panel.locator("h3")).toHaveCount(1);
      await expect(panel.locator("img")).toHaveCount(1);
    }
  });

  test("the tour tabs are one tab stop, then arrow keys", async ({ page }) => {
    // Twelve pills that each take a Tab press is an obstacle between a keyboard user and the rest
    // of the page, which is the reason for the roving tabindex this asserts.
    await page.goto("/#tour");
    // Scoped to #tour: the "A day in TimeSphere" section is a tablist too, with its own tab stop.
    const tour = page.locator("#tour");
    await expect(tour.locator('[role="tab"][tabindex="0"]')).toHaveCount(1);
    await tour.getByRole("tab", { selected: true }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(tour.getByRole("tab", { name: "Tickets", exact: true })).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("End");
    await expect(tour.getByRole("tab", { selected: true })).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Home");
    await expect(tour.getByRole("tab", { name: "Dashboard", exact: true })).toHaveAttribute("aria-selected", "true");
  });

  test("the pricing comparison modal opens and closes", async ({ page }) => {
    // The hero used to carry a "Compare plans" button; the approved hero replaced it with Start free /
    // Take the tour, so the opener is now the pricing section's "Compare all features".
    await page.goto("/");
    await page.getByRole("button", { name: /compare plans|compare all features|full feature comparison/i }).first().click();

    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: /compare plans/i })).toBeVisible();
    // A row that only exists in the modal, proving the full table rendered rather than an empty shell.
    await expect(dialog.getByText(/dedicated database, never shared/i)).toBeVisible();

    // Two controls legitimately share the name "Close": Radix's icon button (absolutely positioned
    // top-right, label in an sr-only span) and the footer's explicit one. Excluding the positioned
    // one targets the footer button without depending on DOM order.
    await dialog.locator("button:not(.absolute)", { hasText: /^Close$/ }).click();
    await expect(page.getByRole("dialog")).toBeHidden();

    // The icon button is the other way out, and it's the one keyboard users reach first.
    await page.getByRole("button", { name: /compare plans|compare all features|full feature comparison/i }).first().click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toBeHidden();
  });

  test("the pitch deck renders end to end", async ({ page }) => {
    const failed: string[] = [];
    page.on("response", (res) => {
      const path = new URL(res.url()).pathname;
      if (res.status() < 400) return;
      // Both session probes 401 for a signed-out visitor BY DESIGN — App.tsx's two auth bootstraps
      // ask the server whether a session exists, and "no" is the expected answer on a public page.
      // Nothing else is excused: /favicon.ico used to land here and fail the test for a reason
      // unrelated to anything it checks, and the fix was to ship a favicon, not to widen this list.
      if (path.includes("/auth/refresh") || path.includes("/auth/me")) return;
      failed.push(`${res.status()} ${path}`);
    });

    await page.goto("/pitch");
    await expect(page.getByRole("heading", { level: 1 })).toContainText(/Prove it/i);
    // The closing slide — if this is visible, every slide between rendered without throwing.
    await expect(page.getByRole("heading", { name: /whose AI you can prove is getting better/i })).toBeVisible();
    expect(failed, "no request on the pitch page should fail").toEqual([]);
  });

  test("the landing and pitch pages link to each other and to sign-in", async ({ page }) => {
    await page.goto("/");
    // The approved closing section has two buttons (Start free / Take the tour) and no "Read the full
    // story" link, so the way to the pitch deck from the landing page is the footer's "Why we built it".
    await page.locator("footer").getByRole("link", { name: /why we built it/i }).click();
    await expect(page).toHaveURL(/\/pitch/);

    await page.getByRole("link", { name: /back to the product page/i }).click();
    await expect(page).toHaveURL(/\/$/);

    await page.getByRole("link", { name: /^sign in$/i }).first().click();
    await expect(page).toHaveURL(/\/login/);
  });

  test("the capability filter narrows the grid and can be cleared", async ({ page }) => {
    // The grid is the longest section on the page, so the filter is the only thing making it
    // navigable. It is also the one control here that changes what a visitor believes ships:
    // a chip that silently matches nothing would read as "that capability doesn't exist".
    await page.goto("/#features");
    // The grid shows ONE group at a time now (it was a single wall of 45 cards behind an
    // "Everything" chip, which measured 3,119 words — sixty per cent of the whole page). So the
    // check that matters changed shape with it: every group tile states a count, and the grid it
    // opens must show exactly that many capabilities. A tile promising eleven and rendering none
    // is the failure this test exists to catch, and it is now caught per group rather than once.
    const tiles = page.locator("[data-feature-group]");
    await expect(tiles.first()).toBeVisible();
    const groups = await tiles.count();
    expect(groups).toBeGreaterThan(2);

    // Every capability card titles itself with an h3; the section's own heading is an h2.
    const cards = page.locator("#features h3");
    let seen = 0;
    for (let i = 0; i < groups; i++) {
      const tile = tiles.nth(i);
      await tile.click();
      await expect(tile).toHaveAttribute("aria-pressed", "true");
      const claimed = Number((await tile.innerText()).match(/(\d+)/)?.[1] ?? "0");
      expect(claimed, "a group tile must state how many capabilities it holds").toBeGreaterThan(0);
      await expect(cards).toHaveCount(claimed);
      seen += claimed;
    }
    // Together the groups account for the whole catalogue the heading advertises.
    expect(seen).toBeGreaterThan(10);
  });

  test("the phone menu opens, navigates, and closes behind it", async ({ page }) => {
    // Below xl the section links collapse into this menu, so without it a phone visitor has no
    // way to reach pricing except by scrolling the entire page.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");

    const toggle = page.getByRole("button", { name: /open the menu/i });
    await expect(toggle).toBeVisible();
    await toggle.click();
    await expect(page.getByRole("button", { name: /close the menu/i })).toBeVisible();

    await page.locator("#mobile-nav").getByRole("link", { name: "Pricing" }).click();
    await expect(page).toHaveURL(/#pricing/);
    // Choosing a destination has to dismiss the menu, or it covers the section just jumped to.
    await expect(page.getByRole("button", { name: /open the menu/i })).toBeVisible();
  });

  test("the pitch deck's slide rail jumps to a slide", async ({ page }) => {
    await page.goto("/pitch");
    await page.getByRole("navigation", { name: "Slides" }).getByRole("link", { name: /Revenue/ }).click();
    await expect(page).toHaveURL(/#revenue/);
    await expect(page.getByRole("heading", { name: /AI markup deliberately left on the table/i })).toBeInViewport();
  });

  test("sign-in shows the brand panel on desktop and hides it on a phone", async ({ page }) => {
    await page.goto("/login");
    // The form is what matters at any width, so it's asserted first and unconditionally.
    await expect(page.getByRole("heading", { name: /welcome back/i })).toBeVisible();

    const brandHeading = page.getByRole("heading", { name: /the hours, the tickets, and the proof/i });
    await expect(brandHeading).toBeVisible();

    // Below lg the decorative half must disappear entirely rather than stacking above the form
    // and pushing the email field off-screen.
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(brandHeading).toBeHidden();
    await expect(page.getByRole("heading", { name: /welcome back/i })).toBeVisible();
  });

  test("no element overflows the viewport on the public pages at phone width", async ({ page }) => {
    // MEASURED PER ELEMENT, deliberately. The obvious version of this test —
    // `documentElement.scrollWidth - clientWidth` — CANNOT FAIL in this app: index.css sets
    // `overflow-x: clip` on both html and body, so the document has no horizontal scroll area and
    // the delta is always 0 no matter how far a child overflows. responsive.spec.ts documents the
    // same trap. A section that blows past 390px would be silently clipped and unreachable while
    // the page-level check stayed green.
    await page.setViewportSize({ width: 390, height: 844 });

    for (const path of ["/", "/pitch", "/login"]) {
      await page.goto(path);
      // Wait for the lazy route chunk to resolve, otherwise this measures the Suspense skeleton.
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      await page.waitForLoadState("networkidle");

      const offenders = await page.evaluate(() => {
        const limit = document.documentElement.clientWidth;

        /** True when some ancestor clips horizontally, so this element cannot widen the page.
         *  Without this the hero's decorative blur orbs — deliberately positioned at -left-32
         *  inside a `relative overflow-hidden` section — read as overflow when they're clipped
         *  and invisible. */
        const isClippedByAncestor = (el: HTMLElement) => {
          for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
            if (getComputedStyle(node).overflowX !== "visible") return true;
          }
          return false;
        };

        return [...document.querySelectorAll<HTMLElement>("body *")]
          .filter((el) => {
            const rect = el.getBoundingClientRect();
            if (rect.width === 0 && rect.height === 0) return false;
            // 1px of slack absorbs sub-pixel rounding on fractional layouts.
            return rect.right > limit + 1 || rect.left < -1;
          })
          .filter((el) => {
            const style = getComputedStyle(el);
            // `position: fixed` elements are viewport-anchored and can't scroll the document;
            // hidden and unrendered ones (the closed mobile drawer, sr-only text) are parked
            // off-screen on purpose.
            if (style.position === "fixed" || style.visibility === "hidden" || el.offsetParent === null) return false;
            return !isClippedByAncestor(el);
          })
          .slice(0, 5)
          .map((el) => `${el.tagName.toLowerCase()}.${el.className?.toString().split(" ").slice(0, 3).join(".")}`);
      });

      expect(offenders, `${path} has elements wider than a 390px viewport`).toEqual([]);
    }
  });
});
