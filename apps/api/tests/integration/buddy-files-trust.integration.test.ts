/** When a virus scanner is believed (services/buddy/files/scanner.ts), what happens to what a bad one passed, and what one person can take of a server: parts, paused uploads,
 *  space, turns. "Another server" is what writes to the same database: noteScanner and the tables. */
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import http from "node:http";
import net, { type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { controlPrisma } from "../../src/config/control-prisma.js";
import { backUpWorkspaceFiles } from "../../src/services/backup-files.service.js";
import { checkNext } from "../../src/services/buddy/files/check.js";
import { cleanFiles } from "../../src/services/buddy/files/clean.js";
import { rescanNext, withdraw } from "../../src/services/buddy/files/rescan.js";
import { assertScannerReady, checkScanner, closeDoubted, noteScanner, type ScannerFound } from "../../src/services/buddy/files/scanner.js";
import { heldByFiles, sealedBytes } from "../../src/services/buddy/files/space.js";
import { dropTemps } from "../../src/services/buddy/files/store.js";
import { setPartTimeForTests } from "../../src/services/buddy/files/upload.js";
import { getWorkspaceKey } from "../../src/services/buddy/workspace-key.js";
import { eicar } from "../../src/services/virus-scan-samples.js";
import { runSql } from "../../src/utils/prisma-adapter.js";
import { checked, checkNow, clamd, closeFilesWorld, codeOf, content, fileRow, finish, freshFiles, MB, mind, onDisk, openFilesWorld, PART, partOf, pathOnDisk, pending, put, putPart, quiet, scannerIs, sendFiles, sentFile, space, start, token, upload } from "../helpers/buddy-files-world.js";
import { app, call, group, ids, inOrg, messages, ORG, settings, tenant, type Who } from "../helpers/buddy-world.js";
import { docx, mp4, pdf } from "../helpers/sample-files.js";

const DAY = 86_400_000;
const ago = (ms: number) => new Date(Date.now() - ms);
const code = (r: { status: number; body: { code?: string } }) => [r.status, r.body.code];
const state = () => tenant.buddyFileState.findFirstOrThrow();
const BLIND: ScannerFound = { state: "FAILED", message: "It finds nothing.", version: "ClamAV 1", blind: true };
const GOOD: ScannerFound = { state: "OK", message: null, version: "ClamAV 1" };
const otherServer = (found: ScannerFound, began?: Date) => inOrg(() => noteScanner(found, began && { mb: 250, began }));
/** The next minute's test is due. */
const due = (over: object = {}) => tenant.buddyFileState.updateMany({ data: { testedAt: ago(DAY), ...over } });
const waits = async (id: string) => expect(await fileRow(id)).toMatchObject({ state: "WAITING", tries: 0, leaseId: null, problem: null });

beforeAll(openFilesWorld, 120_000);
beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  await freshFiles();
});
afterAll(closeFilesWorld);

describe("only a scanner that passed its test makes a file clean", () => {
  it("never tested: files wait, none is sent to it, and the first minute tests it", async () => {
    await tenant.buddyFileState.deleteMany({});
    const chatId = await group("ana", ["ben"]);
    const asked = clamd.asked();
    const id = await put("ana", chatId, "A.pdf", pdf());
    await checkNow();
    expect(clamd.asked()).toBe(asked);
    await waits(id);
    expect(await upload("ana", chatId, id)).toMatchObject({ state: "WAITING", scannerAway: true });
    await mind();
    expect((await fileRow(id))!.state).toBe("CLEAN");
    expect((await state()).goodAt).toBeInstanceOf(Date);
  });

  it("a file waits, and then the scanner turns out to find nothing: it goes on waiting, and is refused when the scanner works", async () => {
    const chatId = await group("ana", ["ben"]);
    await clamd.close();
    const id = await put("ana", chatId, "A.txt", eicar());
    await quiet();
    expect((await state()).scanner).toBe("AWAY");
    // Back, but blind. Its test was good a moment ago, before it went away.
    await clamd.open();
    clamd.mode = "BLIND";
    for (let i = 0; i < 2; i += 1) {
      await mind();
      expect((await state()).scanner).toBe("FAILED");
      await checkNow();
      await waits(id);
    }
    // It works again: known only after the next test, ten minutes later.
    clamd.mode = "SCANS";
    await mind();
    await waits(id);
    await due();
    await mind();
    expect(await fileRow(id)).toMatchObject({ state: "REFUSED", problem: "INFECTED" });
  });

  it("a file is on its way, and then the scanner turns out to find nothing: it arrives, waits, and is not sent", async () => {
    const chatId = await group("ana", ["ben"]);
    const { id } = (await start("ana", chatId, "A.txt", eicar().length).expect(201)).body;
    clamd.mode = "BLIND";
    await otherServer(BLIND, new Date());
    await putPart("ana", chatId, id, 1, eicar()).expect(204);
    await finish("ana", chatId, id).expect(200);
    await sendFiles("ana", chatId, [id]).expect(202);
    await checkNow();
    await waits(id);
    expect((await messages("ben", chatId)).messages.flatMap((m) => m.files ?? [])).toEqual([]);
    expect(code(await start("ana", chatId, "B.pdf", 10))).toEqual([503, "BUDDY_SCANNER_FAILED"]);
  });

  it("an answer that comes after another server's test failed counts for nothing, also when a later test was good again", async () => {
    const chatId = await group("ana", ["ben"]);
    for (const goodAgain of [false, true]) {
      await scannerIs();
      clamd.mode = "KEEPS";
      const id = await put("ana", chatId, "A.pdf", pdf());
      await vi.waitFor(async () => expect((await fileRow(id))!.leaseId).not.toBeNull());
      await otherServer(BLIND, new Date());
      if (goodAgain) await otherServer(GOOD, new Date(Date.now() + 1));
      expect((await state()).scanner).toBe(goodAgain ? "OK" : "FAILED");
      await vi.waitFor(() => expect(clamd.answer()).toBe(1), 10_000);
      await quiet();
      await waits(id);
      clamd.mode = "SCANS";
      await tenant.buddyFile.deleteMany({});
    }
  });

  it("two servers that see different things: that it answers proves nothing, and a good test that began before a failed one does not end it", async () => {
    const long = ago(60_000);
    await otherServer(BLIND, new Date());
    await otherServer(GOOD);
    await otherServer(GOOD, long);
    expect(await state()).toMatchObject({ scanner: "FAILED", failures: 1, message: "It finds nothing." });
    // Away for the other one: that does not end it either.
    await otherServer({ state: "AWAY", message: "Away.", version: null });
    expect((await state()).scanner).toBe("FAILED");
    await otherServer(GOOD, new Date(Date.now() + 1));
    expect(await state()).toMatchObject({ scanner: "OK", failures: 1, message: null, since: null });
    await otherServer({ state: "AWAY", message: "Away.", version: null });
    await otherServer(GOOD);
    expect((await state()).scanner).toBe("AWAY");
  });

  it("switching on with a scanner that is not good is refused, and files that wait already are tested for at once", async () => {
    clamd.mode = "BLIND";
    await expect(inOrg(() => assertScannerReady(100))).rejects.toMatchObject({ code: "BUDDY_SCANNER_NOT_READY" });
    await mind();
    expect((await state()).scanner).toBe("FAILED");
  });
});

describe("what a bad scanner passed", () => {
  it("is closed until a good one has looked at it: the harmful goes, the rest opens again; what was passed before the last good test stays open", async () => {
    const [chatId, two] = [await group("ana", ["ben"]), await group("ana", ["cara"])];
    const { file: early } = await sentFile("ana", chatId, "Early.pdf", pdf());
    await tenant.buddyBlob.updateMany({ data: { scannedAt: ago(3 * DAY) } });
    await tenant.buddyFileState.updateMany({ data: { goodAt: ago(2 * DAY) } });
    clamd.mode = "BLIND";
    const { message, file: bad } = await sentFile("ana", chatId, "Bad.txt", eicar());
    const forwarded = (await call("ana", "post", `/chats/${chatId}/messages/${message.seq}/forward`, { clientId: randomUUID(), toChatId: two }).expect(201)).body.message.files[0];
    const { file: fine } = await sentFile("ana", chatId, "Fine.pdf", pdf());
    const { file: beach } = await sentFile("ana", chatId, "Beach.png", await sharp({ create: { width: 90, height: 60, channels: 3, background: "blue" } }).png().toBuffer());
    const unsent = await checked("ana", chatId, "Unsent.txt", eicar());
    const looks = async () => {
      const all = [content("ben", chatId, early.id), content("ben", chatId, bad.id), content("cara", two, forwarded.id), content("ben", chatId, fine.id), content("ben", chatId, beach.id), content("ben", chatId, beach.id, {}, "preview")];
      return (await Promise.all(all)).map((r) => (r.status === 200 ? 200 : `${r.status} ${codeOf(r.body)}`));
    };
    expect(await looks()).toEqual([200, 200, 200, 200, 200, 200]);

    await due();
    await mind();
    const closed = "503 BUDDY_FILES_UNAVAILABLE";
    expect(await looks()).toEqual([200, closed, closed, closed, closed, closed]);

    clamd.mode = "SCANS";
    await due();
    await mind();
    expect(await looks()).toEqual([200, "404 BUDDY_FILE_NOT_FOUND", "404 BUDDY_FILE_NOT_FOUND", 200, 200, 200]);
    expect((await fileRow(unsent.id))!.state).toBe("WITHDRAWN");
    expect((await state()).infectedAt).toBeInstanceOf(Date);
    expect(await tenant.buddyBlob.count({ where: { doubtAt: { not: null } } })).toBe(0);
  }, 60_000);

  it("a look at it that ends after the next failed test leaves it closed", async () => {
    const chatId = await group("ana", ["ben"]);
    const { file } = await sentFile("ana", chatId, "A.pdf", pdf());
    await tenant.buddyBlob.updateMany({ data: { doubtAt: ago(1_000) } });
    clamd.mode = "KEEPS";
    const again = inOrg(async () => rescanNext({ orgId: ORG, workspaceKey: await getWorkspaceKey(ORG) }));
    const before = clamd.asked();
    await vi.waitFor(() => expect(clamd.asked()).toBe(before + 1), 10_000);
    await otherServer(BLIND, new Date());
    await otherServer(GOOD, new Date(Date.now() + 1));
    expect(clamd.answer()).toBe(1);
    await again;
    expect((await content("ben", chatId, file.id)).status).toBe(503);
  });

  it("is not in doubt when the scanner only refuses large files, and one that can't be looked into goes without an alarm", async () => {
    const chatId = await group("ana", ["ben"]);
    const { file } = await sentFile("ana", chatId, "A.pdf", pdf());
    await otherServer({ state: "FAILED", message: "Too large.", version: "ClamAV 1" }, new Date());
    expect((await content("ben", chatId, file.id)).status).toBe(200);
    await inOrg(async () => withdraw(ORG, (await fileRow(file.id))!.blobId!, false));
    expect((await content("ben", chatId, file.id)).status).toBe(404);
    expect((await state()).infectedAt).toBeNull();
  });
});

describe("one in doubt that nobody can look into any more", () => {
  const again = () => inOrg(async () => rescanNext({ orgId: ORG, workspaceKey: await getWorkspaceKey(ORG) }));
  const doubt = (where: object = {}) => tenant.buddyBlob.updateMany({ where, data: { doubtAt: ago(1_000), scannedBy: "blind" } });
  /** Never called clean, and nothing is left that would be looked at again and again. */
  const closedForGood = async (blobId: string) => {
    const blob = await tenant.buddyBlob.findUnique({ where: { id: blobId } });
    if (blob) expect(blob).toMatchObject({ scannedBy: "blind", infectedAt: expect.any(Date) });
    expect(await tenant.buddyBlob.count({ where: { doubtAt: { not: null }, infectedAt: null, releasedAt: null } })).toBe(0);
  };

  const closedForGoodExcept = async (blobId: string, waiting: number) => {
    expect((await tenant.buddyBlob.findUnique({ where: { id: blobId } }))?.scannedBy ?? "blind").toBe("blind");
    expect(await tenant.buddyBlob.count({ where: { doubtAt: { not: null }, infectedAt: null } })).toBe(waiting);
  };

  it("its chat may not be read by the server: it is closed for good and never passed, without an alarm, and the next one gets its turn", async () => {
    const [chatId, other] = [await group("ana", ["ben"]), await group("ana", ["cara"])];
    const { file } = await sentFile("ana", chatId, "A.pdf", pdf());
    const { file: fine } = await sentFile("ana", other, "Fine.pdf", pdf());
    const blobId = (await fileRow(file.id))!.blobId!;
    await tenant.buddyChat.update({ where: { id: chatId }, data: { kind: "PRIVATE" }, select: { id: true } });
    await doubt();
    await tenant.buddyBlob.update({ where: { id: blobId }, data: { doubtAt: ago(5_000) } });
    const asked = clamd.asked();
    expect(await again()).toBe(true);
    await quiet();
    expect(clamd.asked()).toBe(asked);
    await closedForGoodExcept(blobId, 1);
    expect(await fileRow(file.id)).toMatchObject({ state: "WITHDRAWN", wrappedKey: null, blobId: null });
    // Also when the chat could be read again: the file does not open.
    await tenant.buddyChat.update({ where: { id: chatId }, data: { kind: "GROUP" }, select: { id: true } });
    expect((await content("ben", chatId, file.id)).status).toBe(404);
    expect((await state()).infectedAt).toBeNull();
    await again();
    expect((await content("cara", other, fine.id)).status).toBe(200);
    await closedForGood(blobId);
  });
  it("on legal hold: it stays, closed", async () => {
    const chatId = await group("ana", ["cara"]);
    const { file } = await sentFile("ana", chatId, "A.pdf", pdf());
    const blobId = (await fileRow(file.id))!.blobId!;
    const { id: holdId } = await tenant.hrRetentionCase.create({ data: { subjectKind: "USER", subjectUserId: ids.cara, status: "HELD", exitDay: ago(10 * DAY), nextDueOn: ago(-300 * DAY), holdUntil: null }, select: { id: true } });
    try {
      await tenant.buddyChat.update({ where: { id: chatId }, data: { kind: "PRIVATE" }, select: { id: true } });
      await doubt();
      await again();
      await quiet();
      await closedForGood(blobId);
      expect(await fileRow(file.id)).toMatchObject({ state: "WITHDRAWN", blobId });
      expect(onDisk()).toHaveLength(1);
    } finally {
      await tenant.hrRetentionCase.delete({ where: { id: holdId } });
    }
  });

  it("no file names it any more: its bytes go", async () => {
    const chatId = await group("ana", ["ben"]);
    const { file } = await sentFile("ana", chatId, "A.pdf", pdf());
    const blobId = (await fileRow(file.id))!.blobId!;
    await tenant.buddyFile.deleteMany({});
    await doubt();
    await again();
    await quiet();
    await closedForGood(blobId);
    expect(onDisk()).toEqual([]);
  });

  it("another file of a chat that can be read still has its key: it is checked with that one", async () => {
    const [one, two] = [await group("ana", ["ben"]), await group("ana", ["cara"])];
    const { message, file } = await sentFile("ana", one, "A.pdf", pdf());
    const forwarded = (await call("ana", "post", `/chats/${one}/messages/${message.seq}/forward`, { clientId: randomUUID(), toChatId: two }).expect(201)).body.message.files[0];
    for (const [closed, open, who, id] of [[one, two, "cara", forwarded.id], [two, one, "ben", file.id]] as const) {
      await tenant.buddyChat.update({ where: { id: closed }, data: { kind: "PRIVATE" }, select: { id: true } });
      await doubt();
      const asked = clamd.asked();
      await again();
      expect(clamd.asked()).toBe(asked + 1);
      expect((await content(who, open, id)).status).toBe(200);
      await tenant.buddyChat.update({ where: { id: closed }, data: { kind: "GROUP" }, select: { id: true } });
    }
  });

  it("the small preview of a picture is looked at like everything else, and closes its picture when something is found", async () => {
    const chatId = await group("ana", ["ben"]);
    const { file } = await sentFile("ana", chatId, "Beach.png", await sharp({ create: { width: 90, height: 60, channels: 3, background: "blue" } }).png().toBuffer());
    const thumbId = (await fileRow(file.id))!.thumbId!;
    await doubt({ id: thumbId });
    const asked = clamd.asked();
    await again();
    expect(clamd.asked()).toBe(asked + 1);
    expect((await content("ben", chatId, file.id, {}, "preview")).status).toBe(200);
    await inOrg(() => withdraw(ORG, thumbId));
    await quiet();
    expect(await fileRow(file.id)).toMatchObject({ state: "WITHDRAWN", blobId: null, thumbId: null });
    expect(onDisk()).toEqual([]);
  });

  it("a key that does not open says nothing: it stays closed, and is tried again later", async () => {
    const chatId = await group("ana", ["ben"]);
    const { file } = await sentFile("ana", chatId, "A.pdf", pdf());
    await tenant.buddyFile.update({ where: { id: file.id }, data: { wrappedKey: "broken" } });
    await doubt();
    expect(await again()).toBe(true);
    const [blob] = await tenant.buddyBlob.findMany();
    expect(blob).toMatchObject({ scannedBy: "blind", infectedAt: null });
    expect(blob.doubtAt!.getTime()).toBeGreaterThan(Date.now());
    expect(await again()).toBe(false);
  });
});

describe("what is in doubt is closed for certain", () => {
  const passed = (count: number, scannedAt = new Date()) =>
    tenant.buddyBlob.createMany({ data: Array.from({ length: count }, () => ({ id: randomUUID(), bytes: 1, heldBytes: 1, parts: 1, createdAt: scannedAt, scannedAt, scannedBy: "ClamAV 1" })) });
  const open = () => tenant.buddyBlob.count({ where: { doubtAt: null } });

  it("a scanner that finds nothing, seen while files are switched on again: what it passed before is closed until a good one has looked at it", async () => {
    const chatId = await group("ana", ["ben"]);
    clamd.mode = "BLIND";
    const { file: bad } = await sentFile("ana", chatId, "Bad.txt", eicar());
    const { file: fine } = await sentFile("ana", chatId, "Fine.pdf", pdf());
    await settings({ filesEnabled: false, allowArchives: true });
    await expect(inOrg(() => assertScannerReady(100))).rejects.toMatchObject({ statusCode: 409, code: "BUDDY_SCANNER_NOT_READY" });
    clamd.mode = "SCANS";
    await inOrg(() => assertScannerReady(100));
    await settings({ filesEnabled: true, allowArchives: true });
    expect((await state()).scanner).toBe("OK");
    for (const { id } of [bad, fine]) {
      const closed = await content("ben", chatId, id);
      expect([closed.status, codeOf(closed.body)]).toEqual([503, "BUDDY_FILES_UNAVAILABLE"]);
    }
    await mind();
    expect((await content("ben", chatId, bad.id)).status).toBe(404);
    expect((await content("ben", chatId, fine.id)).status).toBe(200);
  }, 60_000);

  it("switching on that fails for the size alone closes nothing, and does not make a failed scanner look untested", async () => {
    await passed(1);
    await tenant.buddyFileState.updateMany({ data: { scanner: "FAILED" } });
    await clamd.close();
    await expect(inOrg(() => assertScannerReady(100))).rejects.toMatchObject({ code: "BUDDY_SCANNER_NOT_READY" });
    await clamd.open();
    expect((await state()).testedAt).toBeInstanceOf(Date);
    expect(await open()).toBe(1);
  });

  it("the failed test is noted although closing fails, the next minute closes the rest, also with files switched off, and until then no test makes it good", async () => {
    await passed(1_201);
    await passed(3, ago(3 * DAY));
    const goodAt = (await state()).goodAt!;
    const sql = (statement: string) => runSql(process.env.DATABASE_URL ?? "", [statement], { database: true });
    await sql("CREATE TRIGGER tsf_stop BEFORE UPDATE ON BuddyBlob FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'stopped'");
    try {
      await expect(otherServer(BLIND, new Date())).rejects.toThrow();
      expect(await state()).toMatchObject({ scanner: "FAILED", failures: 1, closeFrom: new Date(goodAt.getTime() - 600_000) });
      await expect(otherServer(GOOD, new Date(Date.now() + 1))).rejects.toThrow();
      expect((await state()).scanner).toBe("FAILED");
      expect(await open()).toBe(1_204);
    } finally {
      await sql("DROP TRIGGER tsf_stop");
    }
    await settings({ filesEnabled: false, allowArchives: true });
    await mind();
    expect(await open()).toBe(3);
    expect((await state()).closeFrom).toBeNull();
    await otherServer(GOOD, new Date(Date.now() + 1));
    expect((await state()).scanner).toBe("OK");
  }, 60_000);

  it("never tested well before: everything is closed", async () => {
    await passed(2, ago(300 * DAY));
    await tenant.buddyFileState.updateMany({ data: { goodAt: null } });
    await otherServer(BLIND, new Date());
    expect(await open()).toBe(0);
    await inOrg(() => closeDoubted());
  });
});

describe("a scanner that takes connections and says nothing", () => {
  it("is waited for once a minute and not by each workspace; a good test of its own counts more", async () => {
    clamd.mode = "DIES";
    const minute = (mb = 100) => inOrg(async () => (await checkScanner(mb)).scanner);
    await due({ goodAt: ago(DAY) });
    expect(await minute()).toBe("FAILED");
    const asked = clamd.asked();
    for (let i = 0; i < 3; i += 1) {
      // As the next workspace finds it.
      await due({ scanner: "OK", since: null, goodAt: ago(DAY) });
      expect(await minute(25)).toBe("FAILED");
    }
    expect(clamd.asked()).toBe(asked);
    clamd.mode = "SCANS";
    await due({ scanner: "OK", since: null, goodAt: new Date() });
    expect(await minute()).toBe("OK");
    expect(clamd.asked()).toBeGreaterThan(asked);
  });
  it("also when it is only asked whether it is there", async () => {
    await clamd.close();
    const version = vi.spyOn(net, "createConnection");
    const calls = async () => {
      await scannerIs({ goodAt: ago(DAY) });
      version.mockClear();
      expect((await inOrg(() => checkScanner(100))).scanner).toBe("AWAY");
      return version.mock.calls.length;
    };
    expect([await calls() > 0, await calls(), await calls()]).toEqual([true, 0, 0]);
    version.mockRestore();
    await clamd.open();
  });
  it("one that refuses only large files is tried again for a workspace that allows smaller ones", async () => {
    await due({ goodAt: ago(DAY) });
    clamd.most = 50 * MB;
    expect((await inOrg(() => checkScanner(100))).scanner).toBe("FAILED");
    await due({ goodAt: ago(DAY) });
    expect((await inOrg(() => checkScanner(25))).scanner).toBe("OK");
  });
});

describe("parts on their way", () => {
  let server: http.Server;
  beforeAll(async () => {
    server = http.createServer(app);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  });
  beforeEach(() => setPartTimeForTests(null));
  afterAll(() => {
    setPartTimeForTests(null);
    server.closeAllConnections();
    server.close();
  });

  /** Sends a little of a part and then nothing. */
  function slowly(who: Who, chatId: number, id: string, part: number) {
    const agent = new http.Agent({ keepAlive: true });
    const request = http.request({ agent, port: (server.address() as AddressInfo).port, host: "127.0.0.1", method: "PUT", path: `/api/buddy/chats/${chatId}/files/${id}/parts/${part}`, headers: { Authorization: `Bearer ${token(who)}`, "Content-Type": "application/octet-stream", "Content-Length": PART } });
    const answer = new Promise<{ status: number; code?: string; connection?: string }>((resolve, reject) => {
      request.on("error", reject);
      request.on("response", (res) => {
        let text = "";
        res.on("data", (chunk) => (text += chunk));
        res.on("end", () => resolve({ status: res.statusCode!, code: text ? (JSON.parse(text) as { code?: string }).code : undefined, connection: res.headers.connection }));
      });
    });
    answer.catch(() => undefined);
    request.write(Buffer.alloc(100_000, 1));
    return { answer, stop: () => (request.destroy(), agent.destroy()) };
  }
  const temps = () => onDisk().filter((name) => name.startsWith(".tmp-"));

  it("six of one person at once, each only once; nobody else is kept waiting, and what was cut off leaves nothing", async () => {
    const chatId = await group("ana", ["ben"]);
    const [film, id] = [mp4(7 * PART), (await start("ana", chatId, "Film.mp4", 7 * PART).expect(201)).body.id as string];
    const going = [slowly("ana", chatId, id, 1)];
    await vi.waitFor(() => expect(temps()).toHaveLength(1), 10_000);
    expect(code(await putPart("ana", chatId, id, 1, partOf(film, 1)))).toEqual([429, "BUDDY_TOO_MANY"]);
    going.push(...[2, 3, 4, 5, 6].map((part) => slowly("ana", chatId, id, part)));
    await vi.waitFor(() => expect(temps()).toHaveLength(6), 10_000);
    const refused = [await putPart("ana", chatId, id, 1, partOf(film, 1)), await putPart("ana", chatId, id, 7, partOf(film, 7))];
    expect(refused.map(code)).toEqual([[429, "BUDDY_TOO_MANY"], [429, "BUDDY_TOO_MANY"]]);
    expect(refused[1].body.details).toEqual({ retryAfterSeconds: 5 });
    expect(temps()).toHaveLength(6);
    await put("ben", chatId, "B.pdf", pdf());
    for (const one of going) one.stop();
    await vi.waitFor(() => expect(temps()).toHaveLength(0), 10_000);
    await putPart("ana", chatId, id, 1, partOf(film, 1)).expect(204);
    expect((await upload("ana", chatId, id)).stored).toEqual([1]);
  }, 60_000);

  it("one that takes too long is ended with an answer, and can be sent again", async () => {
    const chatId = await group("ana", ["ben"]);
    const film = mp4(2 * PART);
    const { id } = (await start("ana", chatId, "Film.mp4", film.length).expect(201)).body;
    setPartTimeForTests(300);
    const { answer, stop } = slowly("ana", chatId, id, 1);
    expect(await answer).toEqual({ status: 408, code: "BUDDY_FILE_PART_SLOW", connection: "close" });
    stop();
    expect(onDisk()).toEqual([]);
    setPartTimeForTests(null);
    await putPart("ana", chatId, id, 1, partOf(film, 1)).expect(204);
  }, 60_000);

  it("what a stopped server left half written goes after an hour", async () => {
    const chatId = await group("ana", ["ben"]);
    await checked("ana", chatId, "A.pdf", pdf());
    const later = Date.now() + 2 * 3_600_000;
    const [old, young] = [".tmp-0123456789abcdef", ".tmp-fedcba9876543210"].map(pathOnDisk);
    for (const name of [old, young]) writeFileSync(name, "x");
    utimesSync(young, new Date(later), new Date(later));
    await dropTemps(ORG, later);
    expect([existsSync(old), existsSync(young), onDisk().length]).toEqual([false, true, 2]);
  });
});

describe("what one person can take", () => {
  it("an upload without a new part for an hour is over, and its space is free; the others stay", async () => {
    const chatId = await group("ana", ["ben"]);
    const id = async (who: Who, name: string) => (await start(who, chatId, name, 20 * MB).expect(201)).body.id as string;
    const [paused, going] = [await id("ana", "Paused.mp4"), await id("ana", "Going.mp4")];
    await putPart("ana", chatId, paused, 1, partOf(mp4(20 * MB), 1)).expect(204);
    const done = await checked("ana", chatId, "Done.pdf", pdf());
    const age = (file: string, minutes: number) => tenant.buddyFile.update({ where: { id: file }, data: { touchedAt: ago(minutes * 60_000) } });
    await Promise.all([age(paused, 61), age(going, 59), age(done.id, 600)]);
    await mind();
    expect(code(await call("ana", "get", `/chats/${chatId}/files/${paused}`))).toEqual([404, "BUDDY_FILE_NOT_FOUND"]);
    expect(code(await putPart("ana", chatId, paused, 2, partOf(mp4(20 * MB), 2)))).toEqual([404, "BUDDY_FILE_NOT_FOUND"]);
    expect((await tenant.buddyFile.findMany()).map((f) => f.id).sort()).toEqual([going, done.id].sort());
    expect(onDisk()).toHaveLength(1);
  });

  it("one gigabyte that was not sent, however few files it is", async () => {
    const chatId = await group("ana", ["ben"]);
    const first = await checked("ana", chatId, "A.pdf", pdf());
    const row = (await fileRow(first.id))!;
    await tenant.buddyFile.createMany({ data: [0, 1].map(() => ({ ...row, id: randomUUID(), bytes: 500 * MB })) });
    await start("ana", chatId, "Fits.mp4", 20 * MB).expect(201);
    expect(code(await start("ana", chatId, "More.mp4", 20 * MB))).toEqual([409, "BUDDY_UPLOADS_FULL"]);
    await start("ben", chatId, "His.mp4", 20 * MB).expect(201);
  });

  it("space is counted right far above two gigabytes", async () => {
    const chatId = await group("ana", ["ben"]);
    const bytes = 1_500_000_000;
    await tenant.buddyBlob.createMany({ data: [0, 1, 2, 3].map(() => ({ id: randomUUID(), bytes, heldBytes: bytes, parts: 179, createdAt: new Date() })) });
    expect(await heldByFiles(tenant)).toBe(6_000_000_000);
    await space(5_730);
    await start("ana", chatId, "Fits.pdf", 5 * MB).expect(201);
    expect(code(await start("ana", chatId, "Not.pdf", 5 * MB))).toEqual([409, "BUDDY_STORAGE_FULL"]);
    // The workspace's own figure as well.
    expect((await controlPrisma.orgStorageUsage.findUniqueOrThrow({ where: { organizationId: ORG } })).usedBytes).toBe(6_000_000_000 + sealedBytes(5 * MB));
  });

  it("people take turns: whoever sent many files does not keep the others waiting", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    await scannerIs({ scanner: "UNKNOWN" });
    for (let i = 0; i < 4; i += 1) await put("ana", chatId, `${i}.pdf`, pdf());
    for (const who of ["ben", "cara"] as const) await put(who, chatId, "One.pdf", pdf());
    await scannerIs();
    const clean = async () => (await tenant.buddyFile.groupBy({ by: ["ownerId"], where: { state: "CLEAN" }, _count: true })).map((g) => [Object.entries(ids).find(([, id]) => id === g.ownerId)![0], g._count]).sort();
    for (let i = 0; i < 3; i += 1) expect(await inOrg(() => checkNext(ORG))).toBe(true);
    expect(await clean()).toEqual([["ana", 1], ["ben", 1], ["cara", 1]]);
    await checkNow();
    expect(await clean()).toEqual([["ana", 4], ["ben", 1], ["cara", 1]]);
  });
});

describe("settings that changed after the upload", () => {
  it("count when the file is sent, forwarded, or its message was waiting: macros too, not only the kind", async () => {
    await settings({ filesEnabled: true, allowMacros: true });
    const [chatId, two] = [await group("ana", ["ben"]), await group("ana", ["cara"])];
    const letter = () => docx([{ name: "word/vbaProject.bin", data: "macro" }]);
    const { message } = await sentFile("ana", chatId, "Sent.docm", letter());
    const ready = await checked("ana", chatId, "Ready.docm", letter());
    await scannerIs({ scanner: "UNKNOWN" });
    const late = await put("ana", chatId, "Late.docm", letter());
    await sendFiles("ana", chatId, [late]).expect(202);
    await settings({ filesEnabled: true, allowMacros: false });
    const macros = (r: { status: number; body: { code?: string; details?: unknown } }) => expect([r.status, r.body.code, r.body.details]).toEqual([422, "BUDDY_FILE_REFUSED", { problem: "MACROS" }]);
    macros(await sendFiles("ana", chatId, [ready.id]));
    macros(await call("ana", "post", `/chats/${chatId}/messages/${message.seq}/forward`, { clientId: randomUUID(), toChatId: two }));
    // The check itself passes it here, as it was when it was allowed: what sends it asks again.
    await tenant.buddyFile.update({ where: { id: late }, data: { state: "CLEAN" } });
    await scannerIs();
    await mind();
    expect((await pending("ana", chatId)).map((p) => p.state)).toEqual(["FAILED"]);
    expect((await messages("ben", chatId)).messages.filter((m) => m.files?.length)).toHaveLength(1);
  });
});

describe("the backup", () => {
  it("says so when files of Buddy Chat did not fit, and takes them when they do", async () => {
    const chatId = await group("ana", ["ben"]);
    await checked("ana", chatId, "Film.mp4", mp4(3 * MB));
    const none = mkdtempSync(path.join(tmpdir(), "buddy-backup-"));
    const trees = { documents: [path.join(none, "d")], avatars: path.join(none, "a"), branding: path.join(none, "b"), hr: path.join(none, "h"), face: path.join(none, "f"), staging: path.join(none, "s"), buddy: pathOnDisk("..") };
    const target = { put: vi.fn(async () => undefined), remove: vi.fn(async () => undefined) };
    const run = (mb: number) => backUpWorkspaceFiles({ orgId: ORG, dsn: process.env.DATABASE_URL!, dumpObjectKey: "x/x.sql", target, maxBytes: mb * MB, trees });
    try {
      expect(await run(1)).toMatchObject({ status: "SUCCEEDED", count: 0, note: expect.stringContaining("Files of Buddy Chat were left out") });
      const all = await run(100);
      expect(all).toMatchObject({ status: "SUCCEEDED", count: 1 });
      expect(all).not.toHaveProperty("note");
    } finally {
      rmSync(none, { recursive: true, force: true });
    }
  });
});

describe("the night", () => {
  it("deletes bytes without a row also when the database knows of no file at all", async () => {
    const chatId = await group("ana", ["ben"]);
    await checked("ana", chatId, "A.pdf", pdf());
    await tenant.buddyFile.deleteMany({});
    await tenant.buddyBlob.deleteMany({});
    const [left] = onDisk();
    await inOrg(() => cleanFiles(ORG, new Date()));
    expect(onDisk()).toEqual([left]);
    utimesSync(pathOnDisk(left), ago(2 * DAY), ago(2 * DAY));
    await inOrg(() => cleanFiles(ORG, new Date()));
    expect(onDisk()).toEqual([]);
  });

  it("reaches every closed file, also behind hundreds that a legal hold keeps", async () => {
    const [held, free] = [await group("ana", ["cara"]), await group("ana", ["ben"])];
    const { file } = await sentFile("ana", held, "Held.pdf", pdf());
    const { file: last } = await sentFile("ana", free, "Last.pdf", pdf());
    const [row, lastRow] = [(await fileRow(file.id))!, (await fileRow(last.id))!];
    const names = Array.from({ length: 205 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    await tenant.buddyBlob.createMany({ data: names.map((id) => ({ id, bytes: 1, heldBytes: 1, parts: 1, createdAt: new Date(), infectedAt: new Date() })) });
    await tenant.buddyFile.createMany({ data: names.map((blobId) => ({ ...row, id: randomUUID(), blobId, state: "WITHDRAWN" })) });
    await tenant.buddyBlob.update({ where: { id: lastRow.blobId! }, data: { infectedAt: new Date() } });
    await tenant.buddyFile.update({ where: { id: last.id }, data: { state: "WITHDRAWN" } });
    const { id: holdId } = await tenant.hrRetentionCase.create({ data: { subjectKind: "USER", subjectUserId: ids.cara, status: "HELD", exitDay: ago(10 * DAY), nextDueOn: ago(-300 * DAY), holdUntil: null }, select: { id: true } });
    try {
      await inOrg(() => cleanFiles(ORG, new Date()));
      expect(await fileRow(last.id)).toMatchObject({ wrappedKey: null, blobId: null });
      expect(await tenant.buddyFile.count({ where: { chatId: held, state: "WITHDRAWN", blobId: { not: null } } })).toBe(205);
    } finally {
      await tenant.hrRetentionCase.delete({ where: { id: holdId } });
    }
  }, 60_000);
});
