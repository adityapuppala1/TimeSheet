/** The end of step 11: a private message is reported on the product's own screens, and the reviewer sees it proven, through the real server. Started by real.mjs. */
import { join } from "node:path";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { serve } from "./server/http.ts";

const { PRIVATE_REAL_API: API, PRIVATE_REAL_PASSWORD: PASSWORD = "", PRIVATE_SHOTS: SHOTS } = process.env;
test.skip(!API, "needs the real server: node tests/private/real.mjs");

test.use({ actionTimeout: 20_000, screenshot: "only-on-failure" });

let site: Awaited<ReturnType<typeof serve>>;
test.beforeAll(async () => { site = await serve(join(import.meta.dirname, "dist/real-app"), API); });
test.afterAll(() => site?.stop());

/** Pictures of the real screens, only when a folder is named. */
async function shoot(page: Page, name: string) {
  if (!SHOTS) return;
  for (const theme of ["light", "dark"]) {
    await page.evaluate((dark) => document.documentElement.classList.toggle("dark", dark), theme === "dark");
    await page.waitForTimeout(500);
    await page.screenshot({ path: join(SHOTS, `s11-real-${name}-1280-${theme}.png`) });
  }
  await page.evaluate(() => document.documentElement.classList.remove("dark"));
}

async function open(browser: Browser, email: string, path: string) {
  const page = await (await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: "light" })).newPage();
  await page.goto(`${site.origin}/login`);
  await page.getByLabel("Email", { exact: true }).fill(email);
  await page.getByLabel("Password", { exact: true }).fill(PASSWORD);
  // Private chat asks for it.
  await page.getByLabel("Remember me").check();
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/app/);
  await page.goto(`${site.origin}${path}`);
  return page;
}
async function setUp(browser: Browser, email: string) {
  const page = await open(browser, email, "/app/chat/private");
  const go = page.getByRole("button", { name: /^Set up (on this device|anyway)$/ });
  const password = page.getByLabel("Your password");
  await go.click();
  // A test browser may say that it won't keep the messages. Then one is asked, and then for the password.
  const anyway = page.getByRole("button", { name: "Set up anyway" });
  await expect(anyway.or(password).first()).toBeVisible();
  if (!(await password.isVisible())) await go.click();
  await password.fill(PASSWORD);
  await go.click();
  await expect(page.getByRole("button", { name: "New private chat" }).first()).toBeVisible();
  return page;
}
const write = async (page: Page, words: string) => {
  await page.locator("[data-private-conversation] textarea").fill(words);
  await page.keyboard.press("Enter");
};

test("a report on the product's own screens reaches the reviewer, proven", async ({ browser }) => {
  const [asha, ben] = [await setUp(browser, "asha@timesheet.local"), await setUp(browser, "ben@timesheet.local")];
  await asha.getByRole("button", { name: "New private chat" }).first().click();
  await asha.getByLabel("Find a colleague by name").fill("Ben");
  await asha.getByRole("dialog").getByText("Ben Thomas").click();
  await asha.getByRole("dialog").getByRole("button", { name: "Start chat" }).click();
  await write(asha, "Did you tell anyone?");
  await ben.locator("[data-private-row]").filter({ hasText: "Asha" }).first().click();
  await expect(ben.getByRole("article").filter({ hasText: "Did you tell anyone?" })).toBeVisible();
  await write(ben, "No. Why?");
  await expect(asha.getByRole("article").filter({ hasText: "No. Why?" })).toBeVisible();
  await write(asha, "You'd better keep quiet about Friday.");

  const threat = ben.getByRole("article").filter({ hasText: "keep quiet about Friday" });
  await threat.hover();
  await threat.getByRole("button", { name: "More" }).click();
  await shoot(ben, "menu");
  await ben.getByRole("menuitem", { name: "Report" }).click();
  const dialog = ben.getByRole("dialog", { name: "Report this message" });
  await dialog.getByRole("checkbox").first().check();
  await dialog.getByRole("radio", { name: "Threat" }).check();
  await shoot(ben, "dialog");
  await dialog.getByRole("button", { name: "Send report" }).click();
  await expect(ben.getByText("Report sent.")).toBeVisible();
  await expect(dialog).toBeHidden();

  const reviewer = await open(browser, "superadmin@timesheet.local", "/app/chat/safety");
  await reviewer.locator("[data-report]").filter({ hasText: "Threat" }).click();
  await expect(reviewer.getByText("You'd better keep quiet about Friday.")).toBeVisible();
  await expect(reviewer.getByText("Proven: this is what Asha's device sent.").first()).toBeVisible();
  // Chosen by Ben, so it is there. The one he didn't choose is not, and Asha isn't told.
  await expect(reviewer.getByText("No. Why?")).toBeVisible();
  await expect(reviewer.getByText("Did you tell anyone?")).toBeHidden();
  await expect(asha.getByText(/report/i)).toHaveCount(0);
  await shoot(reviewer, "reviewer");
});
