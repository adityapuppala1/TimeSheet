/**
 * Files in Buddy Chat against a REAL clamd with the settings of docker-compose.yml. Skipped unless BUDDY_CLAMAV_PORT names its port on this machine. The only harmful sample is the
 * EICAR test file, made in memory.
 *   docker run -d --name clam -p 127.0.0.1:33862:3310 --tmpfs /tmp:size=2g,mode=1777 -e CLAMD_CONF_AlertEncrypted=yes -e CLAMD_CONF_AlertExceedsMax=yes \
 *     -e CLAMD_CONF_StreamMaxLength=260M -e CLAMD_CONF_MaxFileSize=260M -e CLAMD_CONF_MaxScanSize=1000M -e CLAMD_CONF_MaxScanTime=240000 clamav/clamav:stable
 * BUDDY_CLAMAV_BAD_PORT names one without any CLAMD_CONF_ settings, which answers "OK" to what it did not look into.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { controlPrisma } from "../../src/config/control-prisma.js";
import { env } from "../../src/config/env.js";
import { definitionsOf, trySamples } from "../../src/services/buddy/files/scanner.js";
import { eicar, tinyZip } from "../../src/services/virus-scan-samples.js";
import { checked, closeFilesWorld, content, freshFiles, MB, mind, onDisk, openFilesWorld, put, quiet, scannerIs, sendFiles, start, upload } from "../helpers/buddy-files-world.js";
import { group, tenant } from "../helpers/buddy-world.js";
import { docx, mp4, pdf, zipOf } from "../helpers/sample-files.js";

const port = Number(process.env.BUDDY_CLAMAV_PORT ?? 0);
const badPort = Number(process.env.BUDDY_CLAMAV_BAD_PORT ?? 0);

describe.runIf(badPort > 0)("a real clamd with settings that are not enough", () => {
  beforeAll(async () => {
    await openFilesWorld();
    Object.assign(env, { CLAMAV_HOST: "127.0.0.1", CLAMAV_PORT: badPort });
  }, 120_000);
  beforeEach(() => freshFiles());
  afterAll(closeFilesWorld);

  it("fails the test and says what to set, passes nothing, and what it passed before is closed", async () => {
    expect(await trySamples(100)).toMatchObject({ state: "FAILED", blind: true, message: expect.stringContaining("AlertEncrypted yes") });
    const chatId = await group("ana", ["ben"]);
    // As if it had been good until now.
    const passed = await checked("ana", chatId, "Before.pdf", pdf());
    expect(passed.state).toBe("CLEAN");
    await sendFiles("ana", chatId, [passed.id]).expect(201);
    await scannerIs({ scanner: "AWAY" });
    const waits = await put("ana", chatId, "Waits.pdf", pdf());
    await mind();
    expect(await tenant.buddyFileState.findFirstOrThrow()).toMatchObject({ scanner: "FAILED", failures: 1 });
    expect((await upload("ana", chatId, waits)).state).toBe("WAITING");
    expect((await start("ana", chatId, "New.pdf", 10)).body.code).toBe("BUDDY_SCANNER_FAILED");
    expect((await content("ben", chatId, passed.id)).status).toBe(503);
    expect(onDisk()).toHaveLength(2);
  }, 300_000);
});

describe.runIf(port > 0)("a real clamd", () => {
  beforeAll(async () => {
    await openFilesWorld();
    Object.assign(env, { CLAMAV_HOST: "127.0.0.1", CLAMAV_PORT: port });
  }, 120_000);
  beforeEach(() => freshFiles({ maxFileMb: 250 }));
  afterAll(closeFilesWorld);

  it("passes the test that switching on asks for, with the largest size", async () => {
    const found = await trySamples(250);
    expect(found).toMatchObject({ state: "OK", message: null });
    expect(definitionsOf(found.version)).toBeInstanceOf(Date);
  }, 300_000);

  it("lets ordinary files through and stops the rest", async () => {
    const chatId = await group("ana", ["ben"]);
    const cases: [string, Buffer, string | null][] = [
      ["Fine.pdf", pdf(), null],
      ["Fine.docx", docx(), null],
      ["Fine.mp4", mp4(20 * MB), null],
      ["Fine.zip", zipOf([{ name: "notes.txt", data: "Hello" }]), null],
      ["Bad.txt", eicar(), "INFECTED"],
      ["Bad.zip", tinyZip("a.txt", eicar()), "INFECTED"],
      ["Packed.zip", zipOf([{ name: "inner.zip", data: tinyZip("a.txt", eicar()) }]), "INFECTED"],
      ["Letter.docx", docx([{ name: "word/embeddings/a.txt", data: eicar() }]), "INFECTED"],
      // In the second part of the file, inside a ZIP: the parts are scanned as one file.
      ["Late.zip", zipOf([{ name: "pad.txt", data: Buffer.alloc(9 * MB, 66), packed: false }, { name: "z.txt", data: eicar(), packed: false }]), "INFECTED"],
      ["Locked.zip", tinyZip("a.txt", Buffer.from("x"), { locked: true }), "LOCKED"]
    ];
    for (const [name, bytes, problem] of cases) {
      const file = await checked("ana", chatId, name, bytes);
      expect([name, file.state, file.problem]).toEqual([name, problem === null ? "CLEAN" : "REFUSED", problem]);
    }
  }, 600_000);

  it("250 MB, from the first part to the last byte of the download", async () => {
    await controlPrisma.planTierLimit.update({ where: { tier: "TEAM" }, data: { buddyMaxFileMb: 250 } });
    const chatId = await group("ana", ["ben"]);
    const film = mp4(250 * MB);
    const id = await put("ana", chatId, "Long.mp4", film);
    await quiet();
    expect(await upload("ana", chatId, id)).toMatchObject({ state: "CLEAN" });
    await sendFiles("ana", chatId, [id]).expect(201);
    const at = 249 * MB;
    const end = await content("ben", chatId, id, { Range: `bytes=${at}-` });
    expect([end.status, film.subarray(at).equals(end.body)]).toEqual([206, true]);
  }, 900_000);
});
