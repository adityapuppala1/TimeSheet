/** One browser of one made-up person, with a folder of its own on the disk, working on the product's real screens. */
import { cpSync, mkdirSync, rmSync } from "node:fs";
import { expect, type BrowserContext, type BrowserType, type Page } from "@playwright/test";
import type { BrowserName, Person } from "./cast.ts";
import { at } from "./evidence.ts";
import { watch } from "./watch.ts";

const { PRIVATE_REAL_PASSWORD: PASSWORD = "" } = process.env;
const LONG = 60_000;

export class Seat {
  page!: Page;
  context!: BrowserContext;
  constructor(
    readonly id: string,
    readonly person: Person,
    readonly browser: BrowserName,
    private readonly kind: BrowserType,
    private readonly origin: string
  ) {}
  private get folder() {
    return at("profiles", this.id);
  }

  /** Opens the browser with what it had. */
  async open(path = "/app/chat/private") {
    mkdirSync(this.folder, { recursive: true });
    // WebKit under Playwright loses its page as soon as a service worker has it, so there is none in that browser.
    const serviceWorkers = this.browser === "webkit" ? "block" : "allow";
    this.context = await this.kind.launchPersistentContext(this.folder, { viewport: { width: 1280, height: 900 }, colorScheme: "light", reducedMotion: "reduce", serviceWorkers });
    this.context.setDefaultTimeout(LONG);
    await watch(this.context, this.id);
    this.page = await this.context.newPage();
    if (path) await this.page.goto(`${this.origin}${path}`);
    return this;
  }
  /** Closes the browser and keeps a copy of everything it has on the disk. */
  async close(stage: string) {
    await this.context.close();
    // The last files are written as it ends.
    await new Promise((done) => setTimeout(done, 1500));
    const copy = at("files", `${this.id}.${this.browser}.${stage}`);
    rmSync(copy, { recursive: true, force: true });
    cpSync(this.folder, copy, { recursive: true });
  }
  go = (path: string) => this.page.goto(`${this.origin}${path}`, { waitUntil: "domcontentloaded" });

  async signIn() {
    await this.go("/login");
    await this.page.getByLabel("Email", { exact: true }).fill(this.person.email);
    await this.page.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await this.page.getByLabel("Remember me").check();
    await this.page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(this.page).toHaveURL(/\/app/, { timeout: LONG });
    return this;
  }
  async signOut() {
    await this.page.locator('[data-tour="user-menu"]').first().click();
    await this.page.getByRole("menuitem", { name: "Sign out" }).click();
    await expect(this.page).toHaveURL(/\/login/, { timeout: LONG });
  }
  /** Until it is a device, or asks to join. */
  async setUp() {
    await this.go("/app/chat/private");
    const button = this.page.getByRole("button", { name: /^Set up (on this device|anyway)$/ });
    const password = this.page.getByLabel("Your password");
    await button.click();
    const anyway = this.page.getByRole("button", { name: "Set up anyway" });
    await expect(anyway.or(password).first()).toBeVisible();
    if (!(await password.isVisible())) await button.click();
    await password.fill(PASSWORD);
    await button.click();
    await expect(this.newChat.or(this.page.getByRole("heading", { name: "Join Private chat" })).first()).toBeVisible({ timeout: LONG });
    return this;
  }
  get newChat() {
    return this.page.getByRole("button", { name: "New private chat" }).first();
  }
  /** This one asked to join; `main` lets it in, after the two numbers were compared. */
  async joinWith(main: Seat) {
    const ask = main.page.getByRole("dialog").filter({ hasText: "wants to join" });
    await expect(ask).toBeVisible({ timeout: LONG });
    const digits = (page: Page) => page.locator("[data-number] ol li").allInnerTexts();
    await expect.poll(async () => (await digits(main.page)).length).toBeGreaterThan(0);
    await expect.poll(async () => (await digits(this.page)).join()).toBe((await digits(main.page)).join());
    await ask.getByRole("button", { name: "They match" }).click();
    await main.page.getByRole("button", { name: "Done" }).click();
    await this.page.getByRole("button", { name: "They match" }).click();
    await expect(this.newChat).toBeVisible({ timeout: LONG });
  }

  /** The chat with this person, begun if there is none. */
  async chatWith(other: Person) {
    if (!this.page.url().includes("/app/chat/private")) await this.go("/app/chat/private");
    await expect(this.newChat).toBeVisible({ timeout: LONG });
    if (await this.conversation(other).isVisible()) return;
    const row = this.page.locator("[data-private-row]").filter({ hasText: other.name }).first();
    if (await row.isVisible()) await row.click();
    else {
      await this.newChat.click();
      const dialog = this.page.getByRole("dialog");
      await dialog.getByLabel("Find a colleague by name").fill(other.name);
      await dialog.getByText(other.name, { exact: true }).click();
      // The chat may have come in meanwhile, from the other side: then it opens at once.
      const start = dialog.getByRole("button", { name: "Start chat" });
      await expect(this.conversation(other).or(dialog.locator("input:checked"))).toBeVisible();
      if (await start.isVisible()) await start.click();
    }
    await expect(this.conversation(other)).toBeVisible();
  }
  conversation = (other: Person) => this.page.getByRole("region", { name: `Private chat with ${other.name}` });
  get box() {
    return this.page.locator("[data-private-conversation] textarea");
  }
  async write(words: string) {
    await this.box.fill(words);
    await this.box.press("Enter");
  }
  message = (words: string) => this.page.getByRole("article").filter({ hasText: words });
  sees = (words: string, timeout = LONG) => expect(this.message(words).first()).toBeVisible({ timeout });
  sent = (words: string) => expect(this.message(words).first()).toContainText(words, { timeout: LONG });
  async menu(words: string, entry: string) {
    const one = this.message(words).first();
    await one.hover();
    await one.getByRole("button", { name: "More" }).click();
    await this.page.getByRole("menuitem", { name: entry }).click();
  }
  /** "They match", in the chat that is open. */
  async numbers() {
    await this.page.locator("[data-private-conversation]").getByRole("button", { name: /^Compare/ }).first().click();
    const dialog = this.page.getByRole("dialog", { name: /Compare security numbers/ });
    await expect.poll(async () => (await dialog.locator("[data-number] ol li").allInnerTexts()).length).toBeGreaterThan(0);
    return (await dialog.locator("[data-number] ol li").allInnerTexts()).join(" ");
  }
  async match() {
    const dialog = this.page.getByRole("dialog", { name: /Compare security numbers/ });
    await dialog.getByRole("button", { name: "They match" }).click();
    await expect(dialog).toBeHidden();
  }
  async startAgain() {
    await this.page.getByRole("button", { name: /^Lost your .* Start again$/ }).click();
    const dialog = this.page.getByRole("dialog", { name: /Start again/ });
    await dialog.getByLabel("Your password").fill(PASSWORD);
    await dialog.getByRole("button", { name: "Start again" }).click();
    await expect(this.newChat).toBeVisible({ timeout: LONG });
  }
  /** As the page itself asks the server, with this person's session. */
  api = (method: string, path: string, body?: unknown) =>
    this.page.evaluate(
      async ([method, path, body]) => {
        const { accessToken } = await (await fetch("/api/auth/refresh", { method: "POST", credentials: "include" })).json();
        const answer = await fetch(`/api${path}`, { method, headers: { "content-type": "application/json", authorization: `Bearer ${accessToken}` }, body: body === undefined ? undefined : JSON.stringify(body) });
        const text = await answer.text();
        if (!answer.ok) throw new Error(`${path}: ${answer.status} ${text}`);
        return text ? JSON.parse(text) : null;
      },
      [method, path, body] as const
    );
}
