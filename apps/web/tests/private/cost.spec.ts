import { BEN, expect, test } from "./help.ts";

test("size, time and memory to open", async ({ browser, browserName, seat, site }) => {
  test.setTimeout(240_000);
  const ben = await seat(BEN, "B1");
  for (const slower of browserName === "chromium" ? [1, 6] : [1]) {
    const context = await browser.newContext();
    const page = await context.newPage();
    if (slower > 1) await (await context.newCDPSession(page)).send("Emulation.setCPUThrottlingRate", { rate: slower });
    const user = `u${20 + slower}`;
    site.loaded.length = 0;
    const round = async () => {
      await page.goto(site.origin);
      await page.waitForFunction(() => window.openChat);
      return page.evaluate(async (me) => { const start = performance.now(); window.chat = await window.openChat({ workspace: "w1", me, device: "A1" }); return Math.round(performance.now() - start); }, user);
    };
    const timed = (work: string, ...args: unknown[]) => page.evaluate(async ([name, list]) => { const start = performance.now(); await window.chat[name as string](...(list as unknown[])); return Math.round(performance.now() - start); }, [work, args] as const);
    const firstOpen = await round();
    const files = site.loaded.filter((file) => /crypto|chat/.test(file.path)).map((file) => `${file.path.replace(/.*\//, "")} ${file.bytes}`);
    const bytes = site.loaded.filter((file) => /crypto|chat/.test(file.path)).reduce((sum, file) => sum + file.bytes, 0);
    await timed("makeIdentity");
    await timed("send", BEN, "hello", [{ person: BEN, device: "B1" }]);
    const send = await timed("send", BEN, "hello again", [{ person: BEN, device: "B1" }]);
    await ben.receive();
    for (let i = 0; i < 20; i++) await ben.send(user, `answer ${i}`, [{ person: user, device: "A1" }]);
    const receive20 = await timed("receive");
    const again = await round();
    console.log(JSON.stringify({ browserName, slower, firstOpen, again, send, receive20, bytes, files }));
    expect(bytes).toBeLessThan(2_100_000);
    await context.close();
  }
});
