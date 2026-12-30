/**
 * Three made-up people use Private chat on the product's real screens, through the real server: Asha on three devices, one in each browser, Ben and Chen on one. Every text has a mark
 * of its own. What they leave behind is searched by search.spec.ts. Started by run.mjs.
 */
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { serve } from "../server/http.ts";
import { ADMIN, cast, othersThan, type BrowserName, type Person } from "./cast.ts";
import { at, marks, newMark, noteSecret, readLines, type Kind } from "./evidence.ts";
import { Seat } from "./seat.ts";

const { WHOLE_FRONT: FRONT } = process.env;
test.skip(!FRONT, "needs the real server: node tests/private/whole/run.mjs");
test.use({ actionTimeout: 60_000 });

let site: Awaited<ReturnType<typeof serve>>;
test.beforeAll(async () => {
  site = await serve(join(import.meta.dirname, "../dist/whole-app"), FRONT);
});
const seats: Seat[] = [];
test.afterEach(async () => {
  if (test.info().status === "passed") return;
  for (const one of seats) await one.page?.screenshot({ path: at(`failed-${one.id}.png`), timeout: 10_000 }).catch(() => {});
});
test.afterAll(() => site?.stop());

test("the story", async ({ playwright, browserName }) => {
  test.setTimeout(1_500_000);
  const turn = browserName as BrowserName;
  const { asha, ben, chen } = cast(turn);
  const [second, third] = othersThan(turn);
  const seat = (name: string, person: Person, browser: BrowserName) => {
    seats.push(new Seat(`${turn}-${name}`, person, browser, playwright[browser], site.origin));
    return seats.at(-1)!;
  };
  const text = (what: string, kind: Kind = "PRIVATE") => {
    const mark = newMark(`${turn}: ${what}`, kind);
    return { words: `About ${what}: ${mark}`, mark };
  };

  const a1 = await (await seat("asha-1", asha, turn).open("")).signIn();
  const b = await (await seat("ben", ben, second).open("")).signIn();
  const c = await (await seat("chen", chen, third).open("")).signIn();

  await test.step("set up", async () => {
    for (const one of [a1, b, c]) await one.setUp();
  });

  const [first, answer] = [text("the first message"), text("the answer")];
  await test.step("before anybody compared, both ways", async () => {
    await b.chatWith(asha);
    await b.write(first.words);
    await a1.chatWith(ben);
    await a1.sees(first.mark);
    await a1.write(answer.words);
    await b.sees(answer.mark);
  });

  await test.step("compare", async () => {
    const [there, here] = [await b.numbers(), await a1.numbers()];
    expect(there).toMatch(/^\d{5}( \d{5}){11}$/);
    expect(here).toBe(there);
    await b.match();
    await a1.match();
  });

  const a2 = await (await seat("asha-2", asha, second).open("")).signIn();
  const a3 = await (await seat("asha-3", asha, third).open("")).signIn();
  await test.step("two more devices join", async () => {
    for (const one of [a2, a3]) {
      await one.setUp();
      await one.joinWith(a1);
    }
  });

  const [toThree, fromSecond] = [text("something for three devices"), text("something from the second device")];
  await test.step("everything new comes to all devices, and what was before does not", async () => {
    await b.write(toThree.words);
    for (const one of [a1, a2, a3]) {
      await one.chatWith(ben);
      await one.sees(toThree.mark);
    }
    await expect(a2.message(first.mark)).toHaveCount(0);
    await a2.write(fromSecond.words);
    for (const one of [a1, a3, b]) await one.sees(fromSecond.mark);
  });

  const [reply, wrong] = [text("a reply"), text("something that is taken back")];
  await test.step("reply, and delete for both", async () => {
    await b.menu(fromSecond.mark, "Reply");
    await b.write(reply.words);
    for (const one of [a1, a2, a3]) await one.sees(reply.mark);
    await a1.write(wrong.words);
    await b.sees(wrong.mark);
    await a1.menu(wrong.mark, "Delete for both");
    await a1.page.getByRole("alertdialog").getByRole("button", { name: "Delete for both" }).click();
    for (const one of [a1, b, a3]) await expect(one.page.getByText(/deleted a message\./).first()).toBeVisible();
    await expect(b.message(wrong.mark)).toHaveCount(0);
  });

  const inTheMiddle = text("a message before a reload");
  await test.step("reload in the middle", async () => {
    // As soon as it has left, before there is an answer. (Before that: waiting.spec.ts and the last test of lies.spec.ts.)
    const left = b.page.waitForRequest((request) => request.method() === "POST" && /\/chats\/\d+\/messages$/.test(request.url()));
    await b.write(inTheMiddle.words);
    await left;
    await b.page.reload();
    await b.chatWith(asha);
    await a1.sees(inTheMiddle.mark);
    await b.sees(inTheMiddle.mark);
  });

  const [offline, offlineToo, waited] = [text("the first one while offline"), text("the second one while offline"), text("one that waited here")];
  await test.step("offline, and back", async () => {
    await c.chatWith(asha);
    await c.write(text("hello from Chen").words);
    await a1.chatWith(chen);
    await c.context.setOffline(true);
    await a1.write(offline.words);
    await a1.write(offlineToo.words);
    await a1.sees(offlineToo.mark);
    await c.write(waited.words);
    await c.context.setOffline(false);
    // A dead live connection is noticed only after 2 x 25 seconds without a sound. Coming back online looks in the inbox at once.
    const since = Date.now();
    await c.sees(offlineToo.mark, 20_000);
    console.log(`Back online: the messages were there after ${Math.round((Date.now() - since) / 1000)} seconds (${c.browser}).`);
    await c.sees(offline.mark);
    await a1.sees(waited.mark);
  });

  const [beside, reported] = [text("one beside the reported one"), text("the reported one", "REPORTED")];
  const seesAll = await (await seat("reviewer", { name: "Reviewer", email: ADMIN }, turn).open("")).signIn();
  await test.step("report one message", async () => {
    await a1.write(beside.words);
    await a1.write(reported.words);
    await c.sees(reported.mark);
    await c.menu(reported.mark, "Report");
    const dialog = c.page.getByRole("dialog", { name: "Report this message" });
    await dialog.getByRole("radio", { name: "Threat" }).check();
    await dialog.getByRole("button", { name: "Send report" }).click();
    await expect(c.page.getByText("Report sent.")).toBeVisible();
    await seesAll.go("/app/chat/safety");
    // The newest one: the other turns made one each.
    await expect(async () => {
      for (const one of await seesAll.page.locator("[data-report]").all()) {
        await one.click();
        if (await seesAll.page.getByText(reported.mark).isVisible({ timeout: 3000 }).catch(() => false)) return;
        await seesAll.page.waitForTimeout(1500);
        if (await seesAll.page.getByText(reported.mark).isVisible()) return;
      }
      throw new Error("not there yet");
    }).toPass({ timeout: 60_000 });
    await expect(seesAll.page.getByText(/^Proven: this is what Asha's device sent\./).first()).toBeVisible();
    await expect(seesAll.page.getByText(beside.mark)).toHaveCount(0);
  });

  const [blocked, unblocked] = [text("one while blocked"), text("one after the block")];
  await test.step("blocked, and let in again", async () => {
    const { id } = await a1.api("GET", "/auth/me");
    await b.api("POST", `/buddy/contacts/${id}`, { action: "BLOCK" });
    await a1.chatWith(ben);
    await a1.write(blocked.words);
    // It stays here, and Ben sees nothing of it.
    await a1.page.waitForTimeout(4000);
    await expect(b.message(blocked.mark)).toHaveCount(0);
    await b.api("POST", `/buddy/contacts/${id}`, { action: "UNBLOCK" });
    await a1.page.reload();
    await a1.chatWith(ben);
    const again = a1.page.getByRole("button", { name: "Try again" });
    if (await again.first().isVisible().catch(() => false)) await again.first().click();
    await a1.write(unblocked.words);
    await b.page.reload();
    await b.chatWith(asha);
    await b.sees(unblocked.mark);
  });

  const afterLoss = text("one after a device was lost");
  await test.step("a lost device is removed", async () => {
    await a1.go("/app/profile?tab=account&private-devices");
    const { hereId } = await a3.api("GET", "/buddy/private/state");
    const { devices } = await a1.api("GET", "/buddy/private/state");
    const name = devices.find((one: { id: string }) => one.id === hereId).name as string;
    await a1.page.getByRole("button", { name: `Remove ${name}`, exact: true }).first().click();
    await a1.page.getByRole("alertdialog").getByRole("button", { name: "Remove device" }).click();
    await expect(a1.page.getByRole("alertdialog")).toBeHidden();
    await expect(a3.page.getByText("This device was removed from Private chat.")).toBeVisible();
    await b.write(afterLoss.words);
    await a1.chatWith(ben);
    await a1.sees(afterLoss.mark);
    await expect(a3.message(afterLoss.mark)).toHaveCount(0);
  });

  await test.step("a draft that is never sent, and all browsers are closed", async () => {
    await c.box.fill(text("a draft that was never sent").words);
    await c.page.waitForTimeout(1000);
    for (const one of [a1, a2, a3, b, c]) await one.close("closed");
    await seesAll.close("closed");
  });

  const later = text("one after everything was closed");
  await test.step("opened again: everything is there", async () => {
    for (const one of [a1, a2, b, c]) await one.open();
    await b.chatWith(asha);
    await b.sees(first.mark);
    await b.write(later.words);
    await a1.chatWith(ben);
    await a1.sees(later.mark);
  });

  const [anew, back] = [text("one after starting again"), text("the answer to the new identity")];
  const c2 = await (await seat("chen-2", chen, turn).open("")).signIn();
  await test.step("start again on another device: the others are warned", async () => {
    await c2.setUp();
    await c2.startAgain();
    await a1.chatWith(chen);
    await expect(a1.page.locator("[data-changed]").first()).toBeVisible({ timeout: 60_000 });
    await a1.page.getByRole("button", { name: "Go on without comparing" }).first().click();
    await a1.write(anew.words);
    await c2.chatWith(asha);
    await c2.sees(anew.mark);
    await c2.write(back.words);
    await a1.sees(back.mark);
    await expect(c.message(anew.mark)).toHaveCount(0);
  });

  await test.step("sign out and in: the sealed store opens again for the same person", async () => {
    await a2.signOut();
    await expect(a2.page.getByText(toThree.mark)).toHaveCount(0);
    await a2.signIn();
    const last = text("one after signing in again");
    await b.write(last.words);
    await a2.chatWith(ben);
    await a2.sees(last.mark);
    await a2.sees(toThree.mark);
  });

  await test.step("everybody but Ben signs out, and the files are kept", async () => {
    await a3.open("/app/chat");
    for (const one of [a1, a2, a3, c, c2]) {
      if (!one.page.url().includes("/login")) await one.signOut();
      await one.close("signed-out");
    }
    await b.close("left-signed-in");
  });

  await test.step("the same browsers with something put into every place on purpose", async () => {
    for (const one of [a1, a2, a3]) {
      const where = (store: string) => newMark(`plant: ${turn}, ${one.browser}, ${store}`, "PLANT");
      const all = { address: where("history"), local: where("localStorage"), session: where("sessionStorage"), indexed: where("IndexedDB, text"), bytes: where("IndexedDB, bytes"), cached: where("Cache Storage"), http: where("HTTP cache"), typed: where("typed, not sent") };
      const key = Buffer.from(all.bytes.padEnd(32, "0")).toString("hex");
      noteSecret({ what: "half", hex: key, seat: "plant" });
      await one.open("");
      await one.page.goto(`${site.origin}/app/chat?${all.address}`);
      await one.page.evaluate(async (all) => {
        localStorage.setItem("plant", all.local);
        sessionStorage.setItem("plant", all.session);
        await new Promise<void>((done, fail) => {
          const opening = indexedDB.open("plant", 1);
          opening.onupgradeneeded = () => opening.result.createObjectStore("held");
          opening.onerror = () => fail(opening.error);
          opening.onsuccess = () => {
            const writing = opening.result.transaction("held", "readwrite");
            const store = writing.objectStore("held");
            store.put({ words: all.indexed.repeat(1) }, 1);
            store.put(new TextEncoder().encode(all.bytes.padEnd(32, "0")), 2);
            // Long enough to be squeezed.
            store.put({ words: `${"noise and more noise. ".repeat(400)}${all.indexed}` }, 3);
            writing.oncomplete = () => done();
          };
        });
        // One of the app's own files, which may be kept for a year, under an address of its own.
        await (await fetch(`${document.querySelector<HTMLScriptElement>("script[src]")!.src}?${all.http}`)).text();
        await (await caches.open("plant")).put("/plant", new Response(all.cached));
      }, all);
      await one.page.goto(`${site.origin}/login`);
      await one.page.getByLabel("Email", { exact: true }).fill(all.typed);
      await one.page.waitForTimeout(1500);
      await one.close("planted");
    }
  });
  expect(marks().filter((one) => one.id.startsWith(turn)).length).toBeGreaterThan(18);
  // The API was asked through the recorder, all the time.
  expect(readLines("wire.jsonl").length).toBeGreaterThan(500);
});
