import { expect, test } from "@playwright/test";
import { signIn } from "./helpers/sign-in";
import { openSettingsSection } from "./helpers/settings-sections";
import { stubAttendance } from "./helpers/attendance-stubs";

/**
 * Settings, AI: the "Ask AI document search" switch and the embeddings-model selector under it.
 * GET and PATCH /settings/ai are stubbed (the real GET is merged with the test's overrides), so the
 * workspace's real settings are never touched.
 */
test.use({ storageState: { cookies: [], origins: [] } });

test("the document search switch and the embeddings model are sent to the settings API", async ({ page }) => {
  let state: Record<string, unknown> | null = null;
  const patches: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/settings\/ai(\?.*)?$/, async (route) => {
    if (route.request().method() === "PATCH") {
      const body = route.request().postDataJSON() as Record<string, unknown>;
      patches.push(body);
      state = { ...state, ...body };
      return route.fulfill({ json: state });
    }
    if (!state) {
      const real = await route.fetch();
      state = { ...(await real.json()), aiEnabled: true, documentSearchEnabled: false, documentSearchEmbeddingModel: "text-embedding-3-small" };
    }
    return route.fulfill({ json: state });
  });

  await stubAttendance(page); // keeps the punch-in pop-up closed
  await signIn(page);
  await page.goto("/app/settings");
  await page.getByRole("tab", { name: /^AI/ }).click();
  await openSettingsSection(page, /AI features/i);

  const row = page.locator("div.flex.items-start", { has: page.getByText("Ask AI document search", { exact: true }) }).first();
  const toggle = row.getByRole("switch");
  const model = page.getByRole("combobox", { name: "Document search embeddings model" });

  // Off: the model selector is disabled and nothing has been sent.
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(model).toBeDisabled();
  expect(patches).toHaveLength(0);

  await toggle.click();
  await expect.poll(() => patches.length).toBe(1);
  expect(patches[0]).toEqual({ documentSearchEnabled: true });
  await expect(model).toBeEnabled();
  await expect(model).toContainText("text-embedding-3-small");

  await model.click();
  await page.getByRole("option", { name: "text-embedding-3-large" }).click();
  await expect.poll(() => patches.length).toBe(2);
  expect(patches[1]).toEqual({ documentSearchEmbeddingModel: "text-embedding-3-large" });
  await expect(model).toContainText("text-embedding-3-large");
});
