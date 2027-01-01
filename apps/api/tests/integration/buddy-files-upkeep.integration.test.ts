/** What happens to files by themselves: the scanner that goes away and comes back, servers that stop, checking again, and the end of every byte: retention, holds, erasing, reports,
 *  and the night (services/buddy/files/). No mail can leave: nodemailer is a fake here. */
import { randomUUID } from "node:crypto";
import { utimesSync, writeFileSync } from "node:fs";
import type { BuddyDashboard, BuddyReportView } from "@timesheet/shared";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => Object.assign(process.env, { SMTP_HOST: "mail.invalid", SMTP_PORT: "1", SMTP_USER: "nobody@example.test", SMTP_PASS: "none" }));
vi.mock("nodemailer", () => {
  const createTransport = () => ({ verify: async () => true, close: () => undefined, sendMail: async () => ({ messageId: "fake", response: "250 fake" }) });
  return { default: { createTransport }, createTransport };
});

import { countsFinished, watchWorkspace } from "../../src/services/buddy/dashboard/watch.js";
import { cleanFiles } from "../../src/services/buddy/files/clean.js";
import { sweepsFinished } from "../../src/services/buddy/files/rows.js";
import { forgetScannerVersion } from "../../src/services/buddy/files/scanner.js";
import { runBuddyNight } from "../../src/services/buddy/retention.js";
import { buddyEraseItems, buddyForExport, eraseBuddyTx } from "../../src/services/buddy/subject-record.js";
import { getWorkspaceKey } from "../../src/services/buddy/workspace-key.js";
import { rescanNext } from "../../src/services/buddy/files/rescan.js";
import { eicar } from "../../src/services/virus-scan-samples.js";
import { checked, checkNow, clamd, closeFilesWorld, content, fetched, fileRow, finish, freshFiles, mind, onDisk, openFilesWorld, partOf, pathOnDisk, pending, put, putPart, quiet, scannerIs, sendFiles, sentFile, start, token, upload } from "../helpers/buddy-files-world.js";
import { call, events, group, ids, inOrg, lastEvent, messages, ORG, sent, settings, tenant, type Who } from "../helpers/buddy-world.js";
import { mp4, pdf } from "../helpers/sample-files.js";

const DAY = 86_400_000;
const ago = (ms: number) => new Date(Date.now() - ms);
const noHolds = () => tenant.hrRetentionCase.deleteMany({ where: { subjectUserId: { in: Object.values(ids) } } });
const hold = (who: Who) => tenant.hrRetentionCase.create({ data: { subjectKind: "USER", subjectUserId: ids[who], status: "HELD", exitDay: ago(10 * DAY), nextDueOn: ago(-300 * DAY), holdUntil: null }, select: { id: true } });
const night = async () => {
  const result = await inOrg(() => runBuddyNight(ORG));
  await quiet();
  return result;
};
const nothingLeft = async () => expect([await tenant.buddyFile.count(), await tenant.buddyBlob.count(), await tenant.buddyBlobPart.count(), onDisk()]).toEqual([0, 0, 0, []]);

beforeAll(openFilesWorld, 120_000);
beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  await noHolds();
  await tenant.notification.deleteMany({ where: { category: "buddy.alert" } });
  await freshFiles();
});
afterAll(async () => {
  await countsFinished();
  await noHolds();
  await tenant.notification.deleteMany({ where: { category: "buddy.alert" } });
  await closeFilesWorld();
});

describe("the scanner", () => {
  it("is away: files wait and nothing counts against them; it comes back, and the message is sent by itself", async () => {
    const chatId = await group("ana", ["ben"]);
    await clamd.close();
    const id = await put("ana", chatId, "A.pdf", pdf());
    await sendFiles("ana", chatId, [id]).expect(202);
    for (let i = 0; i < 7; i += 1) await checkNow();
    expect(await fileRow(id)).toMatchObject({ state: "WAITING", tries: 0, leaseId: null });
    expect((await pending("ana", chatId))[0].files[0]).toMatchObject({ state: "WAITING", scannerAway: true });
    await start("ana", chatId, "B.pdf", 10).expect(201);
    // Administrators are told after five minutes, and that it is over.
    const problems = async () => ((await call("sup", "get", "/dashboard?days=7").expect(200)).body as BuddyDashboard).problems.map((p) => p.code);
    await inOrg(() => watchWorkspace(ORG, new Date()));
    expect(await problems()).not.toContain("SCANNER");
    await tenant.buddyFileState.updateMany({ data: { since: ago(6 * 60_000) } });
    await inOrg(() => watchWorkspace(ORG, new Date(Date.now() + 61_000)));
    expect(await problems()).toContain("SCANNER");
    const { files } = (await call("sup", "get", "/dashboard?days=7").expect(200)).body as BuddyDashboard;
    expect(files).toMatchObject({ scanner: "AWAY", waiting: "FEW", message: expect.stringContaining("CLAMAV_HOST") });

    // It answers again. That is not enough: it can be another one.
    await clamd.open();
    await checkNow();
    expect((await fileRow(id))!.state).toBe("WAITING");
    await mind();
    expect((await messages("ben", chatId)).messages.at(-1)!.files!.map((f) => f.name)).toEqual(["A.pdf"]);
    expect((await tenant.buddyFileState.findFirstOrThrow()).scanner).toBe("OK");
  });

  it("answers and finds nothing: no new file is taken, until its daily test is good again", async () => {
    const chatId = await group("ana", ["ben"]);
    clamd.mode = "BLIND";
    await scannerIs({ testedAt: ago(DAY) });
    await mind();
    const refused = await start("ana", chatId, "A.pdf", 10);
    expect([refused.status, refused.body.code]).toEqual([503, "BUDDY_SCANNER_FAILED"]);
    clamd.mode = "SCANS";
    await tenant.buddyFileState.updateMany({ data: { testedAt: ago(11 * 60_000) } });
    await mind();
    await start("ana", chatId, "A.pdf", 10).expect(201);
  });

  it("ends without an answer every time: five tries, and then the file is refused and not let through", async () => {
    const chatId = await group("ana", ["ben"]);
    clamd.mode = "DIES";
    const id = await put("ana", chatId, "A.pdf", pdf());
    await quiet();
    for (let i = 0; i < 6; i += 1) await checkNow();
    expect(await fileRow(id)).toMatchObject({ state: "REFUSED", problem: "NOT_CHECKED", wrappedKey: null });
    expect([(await sendFiles("ana", chatId, [id])).status, onDisk()]).toEqual([409, []]);
  });

  it("has newer definitions: files of the last days are looked at again, and a harmful one is closed everywhere", async () => {
    const [one, two] = [await group("ana", ["ben"]), await group("ana", ["cara"])];
    clamd.mode = "BLIND";
    const { message, file } = await sentFile("ana", one, "Old.txt", eicar());
    const forwarded = (await call("ana", "post", `/chats/${one}/messages/${message.seq}/forward`, { clientId: randomUUID(), toChatId: two }).expect(201)).body.message.files[0];
    const { file: fine } = await sentFile("ana", one, "Fine.pdf", pdf());
    expect((await content("ben", one, file.id)).status).toBe(200);
    clamd.mode = "SCANS";
    const again = async () => {
      const workspaceKey = await inOrg(() => getWorkspaceKey(ORG));
      while (await inOrg(() => rescanNext({ orgId: ORG, workspaceKey })));
      await quiet();
    };
    // The same definitions: nothing is done.
    await tenant.buddyBlob.updateMany({ data: { scannedAt: ago(DAY) } });
    const asked = clamd.asked();
    await again();
    expect(clamd.asked()).toBe(asked);
    const version = clamd.version;
    clamd.version = version.replace("28210", "28211");
    forgetScannerVersion();
    const before = await lastEvent();
    await again();
    clamd.version = version;
    expect(clamd.asked()).toBe(asked + 2);
    for (const [who, chatId, id] of [["ben", one, file.id], ["cara", two, forwarded.id]] as const) {
      expect((await content(who, chatId, id)).status).toBe(404);
      expect((await messages(who, chatId)).messages.flatMap((m) => m.files ?? []).find((f) => f.id === id)).toMatchObject({ withdrawn: true, preview: false });
    }
    expect(await events(one, before)).toEqual([`change ${message.seq}`]);
    expect((await content("ben", one, fine.id)).status).toBe(200);
    expect(onDisk()).toHaveLength(1);
  });
});

describe("a chat of a kind the server may not read", () => {
  it("its files are not opened: the file is refused, its bytes go, and the sender is told", async () => {
    const chatId = await group("ana", ["ben"]);
    // The first check has no result, so the file still waits.
    clamd.mode = "DIES";
    const id = await put("ana", chatId, "A.pdf", pdf());
    await sendFiles("ana", chatId, [id]).expect(202);
    await quiet();
    await tenant.buddyChat.update({ where: { id: chatId }, data: { kind: "PRIVATE" }, select: { id: true } });
    clamd.mode = "SCANS";
    await checkNow();
    expect(await fileRow(id)).toMatchObject({ state: "REFUSED", problem: "NOT_CHECKED", wrappedKey: null, blobId: null });
    expect((await pending("ana", chatId))[0]).toMatchObject({ state: "REFUSED", files: [{ problem: "NOT_CHECKED" }] });
    expect(onDisk()).toEqual([]);
  });
});

describe("a server that stops", () => {
  it("in the middle of a check: another one begins again once its time is over, and a late result of the first counts for nothing", async () => {
    const chatId = await group("ana", ["ben"]);
    await clamd.close();
    const id = await put("ana", chatId, "A.txt", eicar());
    await quiet();
    await clamd.open();
    await scannerIs();
    // Taken by a server that is gone: its lease still runs, so nobody else touches the file.
    await tenant.$executeRaw`UPDATE \`BuddyFile\` SET leaseId = ${randomUUID()}, leaseUntil = UTC_TIMESTAMP(3) + INTERVAL 60 SECOND, tries = 1, nextTryAt = NULL WHERE id = ${id}`;
    await checkNow();
    expect((await fileRow(id))!.state).toBe("WAITING");
    await tenant.$executeRaw`UPDATE \`BuddyFile\` SET leaseUntil = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE id = ${id}`;
    await checkNow();
    expect(await fileRow(id)).toMatchObject({ state: "REFUSED", problem: "INFECTED" });

    // The lease changes hands while the scanner thinks, and then its answer comes: neither a good nor a bad one counts.
    for (const [name, bytes] of [["B.pdf", pdf()], ["C.txt", eicar()]] as const) {
      clamd.mode = "KEEPS";
      const late = await put("ana", chatId, name, bytes);
      const other = randomUUID();
      await vi.waitFor(async () => {
        expect((await fileRow(late))!.leaseId).not.toBeNull();
        expect(await tenant.buddyFile.updateMany({ where: { id: late, leaseId: { not: null } }, data: { leaseId: other, leaseUntil: new Date(Date.now() + 60_000) } })).toEqual({ count: 1 });
        expect(clamd.answer()).toBe(1);
      }, 10_000);
      clamd.mode = "SCANS";
      await quiet();
      expect(await fileRow(late)).toMatchObject({ state: "WAITING", problem: null, leaseId: other });
    }
  }, 60_000);

  it("between the check and sending, or between a deletion and its bytes: the next minute goes on", async () => {
    const chatId = await group("ana", ["ben"]);
    await clamd.close();
    const id = await put("ana", chatId, "A.pdf", pdf());
    await sendFiles("ana", chatId, [id]).expect(202);
    await quiet();
    await clamd.open();
    await scannerIs();
    await tenant.buddyFile.update({ where: { id }, data: { state: "CLEAN", leaseId: null } });
    const { file, message } = await sentFile("ana", chatId, "B.pdf", pdf());
    await tenant.buddyFile.delete({ where: { id: file.id } });
    await tenant.buddyBlob.updateMany({ where: { id: { not: (await fileRow(id))!.blobId! } }, data: { releasedAt: new Date(), goneAt: new Date() } });
    expect(onDisk()).toHaveLength(2);
    await mind();
    expect((await messages("ben", chatId)).messages.at(-1)).toMatchObject({ seq: message.seq + 1, files: [{ id }] });
    expect(onDisk()).toHaveLength(1);
  });
});

describe("the end of the bytes", () => {
  it("retention takes files with their messages, but nothing of a chat on legal hold; when the hold ends they go as well", async () => {
    await settings({ filesEnabled: true, retentionDays: 30 });
    const [free, held] = [await group("ana", ["ben"]), await group("ana", ["cara"])];
    const [a, b] = [await sentFile("ana", free, "A.pdf", pdf()), await sentFile("ana", held, "B.pdf", pdf())];
    await tenant.buddyMessage.updateMany({ data: { sentAt: ago(31 * DAY) } });
    await hold("cara");
    expect(await night()).toMatchObject({ ok: true, chatsHeld: 1 });
    expect([await fileRow(a.file.id), onDisk().length]).toEqual([null, 1]);
    expect((await content("cara", held, b.file.id)).status).toBe(200);
    // Its sender can't take it away either.
    expect((await call("ana", "delete", `/chats/${held}/messages/${b.message.seq}`)).status).toBe(409);
    await noHolds();
    await night();
    await nothingLeft();
  });

  it("something harmful in a chat on hold is closed for everybody and kept until the hold is over", async () => {
    const chatId = await group("ana", ["cara"]);
    clamd.mode = "BLIND";
    const { file } = await sentFile("ana", chatId, "A.txt", eicar());
    await hold("cara");
    clamd.mode = "SCANS";
    await tenant.buddyBlob.updateMany({ data: { scannedAt: ago(DAY), scannedBy: "older" } });
    await mind();
    expect((await content("cara", chatId, file.id)).status).toBe(404);
    expect(await fileRow(file.id)).toMatchObject({ state: "WITHDRAWN", wrappedKey: expect.any(String) });
    await night();
    expect(onDisk()).toHaveLength(1);
    await noHolds();
    await night();
    expect([await fileRow(file.id), onDisk()]).toMatchObject([{ state: "WITHDRAWN", wrappedKey: null, blobId: null }, []]);
  });

  it("erasing a person deletes what they sent and what they did not send; a hold refuses it; their own data names the files", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    const mine = await sentFile("ana", chatId, "Mine.pdf", pdf(), { html: "<p>Here</p>" });
    const theirs = await sentFile("ben", chatId, "Theirs.pdf", pdf());
    await call("ana", "put", `/chats/${chatId}/messages/${theirs.message.seq}/pin`, { on: true }).expect(200);
    await checked("ana", chatId, "Unsent.pdf", pdf());
    await start("ana", chatId, "Half.pdf", 10).expect(201);
    const own = await inOrg(() => buddyForExport("self", ids.ana));
    expect(own.rows.filter((r) => r.kind !== "Rules accepted").map((r) => r.text)).toEqual(["Here [File: Mine.pdf]", "[File: Unsent.pdf]", "[File: Half.pdf]"]);
    expect(JSON.stringify(await inOrg(() => buddyForExport("hr", ids.ana)))).not.toContain(".pdf");
    expect(await buddyEraseItems(tenant, ids.ana)).toEqual(["all"]);
    await hold("ben");
    const erase = () => tenant.$transaction((tx) => eraseBuddyTx(tx, ids.ana, new Date()));
    await expect(erase()).rejects.toMatchObject({ code: "HR_RETENTION_BLOCKED" });
    expect(await tenant.buddyFile.count()).toBe(4);
    await noHolds();
    await erase();
    await mind();
    expect((await tenant.buddyFile.findMany()).map((f) => f.id)).toEqual([theirs.file.id]);
    expect(onDisk()).toHaveLength(1);
    expect((await tenant.buddyPin.findFirstOrThrow()).byId).toBe("");
    expect((await content("ben", chatId, mine.file.id)).status).toBe(404);
    expect(await buddyEraseItems(tenant, ids.ana)).toEqual([]);
  });

  it("a report keeps the file for its reviewers when the message is deleted, writes down who opened it, and takes it along at its end", async () => {
    const chatId = await group("ana", ["ben"]);
    const { message, file } = await sentFile("ana", chatId, "Rude.pdf", pdf());
    await call("ben", "post", `/chats/${chatId}/messages/${message.seq}/report`, { reason: "HARASSMENT" }).expect(201);
    await call("ana", "delete", `/chats/${chatId}/messages/${message.seq}`).expect(200);
    await quiet();
    const { id } = await tenant.buddyReport.findFirstOrThrow();
    const open = (who: Who, place = "0") => fetched(`/api/buddy/reports/${id}/files/${place}/content`, { Authorization: `Bearer ${token(who)}` });
    const shown = (await call("dev", "get", `/reports/${id}`).expect(200)).body as BuddyReportView;
    expect(shown.message.files).toMatchObject([{ id: "0", name: "Rude.pdf", withdrawn: false }]);
    const opened = await tenant.buddyReportEvent.count();
    const got = await open("dev");
    expect([got.status, pdf().equals(got.body)]).toEqual([200, true]);
    // A player asks for one film in many pieces: one line, for each reviewer, and another one some minutes later.
    expect((await Promise.all([open("dev"), open("dev")])).map((r) => r.status)).toEqual([200, 200]);
    expect(await tenant.buddyReportEvent.count()).toBe(opened + 1);
    const later = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 6 * 60_000);
    await open("dev");
    later.mockRestore();
    expect(await tenant.buddyReportEvent.count()).toBe(opened + 2);
    expect([(await open("ana")).status, (await open("ben")).status, (await open("zed")).status, (await open("dev", "1")).status, (await content("ben", chatId, file.id)).status]).toEqual([403, 403, 403, 404, 404]);
    await call("dev", "post", `/reports/${id}/decision`, { decision: "KEEP", note: "Nothing to do" });
    await tenant.buddyReport.updateMany({ data: { state: "DECIDED", decidedAt: ago(366 * DAY) } });
    await night();
    await nothingLeft();
  });

  it("the night deletes what was not sent for a day, what lost its message and what no row names, also while files or Buddy Chat are off", async () => {
    const chatId = await group("ana", ["ben"]);
    const film = mp4(8 * 1024 * 1024 + 10);
    const { id } = (await start("ana", chatId, "Half.mp4", film.length).expect(201)).body;
    await putPart("ana", chatId, id, 1, partOf(film, 1)).expect(204);
    const ready = await checked("ana", chatId, "Ready.pdf", pdf());
    const { file, message } = await sentFile("ana", chatId, "Orphan.pdf", pdf());
    const kept = await sentFile("ana", chatId, "Kept.pdf", pdf());
    await night();
    expect(await tenant.buddyFile.count()).toBe(4);
    await tenant.buddyFile.updateMany({ where: { id: { in: [id, ready.id, file.id, kept.file.id] } }, data: { createdAt: ago(25 * 3_600_000) } });
    await tenant.buddyMessage.deleteMany({ where: { chatId, seq: message.seq } });
    const [stray, young, temp] = [`${randomUUID()}.1.0123456789abcdef`, `${randomUUID()}.1.0123456789abcdef`, ".tmp-0123456789abcdef"];
    for (const name of [stray, young, temp]) writeFileSync(pathOnDisk(name), "x");
    for (const name of [stray, temp]) utimesSync(pathOnDisk(name), ago(2 * DAY), ago(2 * DAY));
    await settings({ enabled: false, filesEnabled: false });
    expect(await night()).toBeNull();
    expect((await tenant.buddyFile.findMany()).map((f) => f.id)).toEqual([kept.file.id]);
    expect(onDisk().sort()).toEqual([young, ...onDisk().filter((n) => n !== young)].sort());
    expect(onDisk()).toHaveLength(2);
    // Once more does nothing.
    await inOrg(() => cleanFiles(ORG, new Date()));
    await sweepsFinished();
    expect(onDisk()).toHaveLength(2);
  }, 60_000);

  it("a file that waits for a week is given up, and its sender hears of it", async () => {
    const chatId = await group("ana", ["ben"]);
    await clamd.close();
    const id = await put("ana", chatId, "A.pdf", pdf());
    await sendFiles("ana", chatId, [id], { html: "<p>With words</p>" }).expect(202);
    await quiet();
    await tenant.buddyFile.updateMany({ data: { createdAt: ago(8 * DAY) } });
    await night();
    await clamd.open();
    const [waits] = await pending("ana", chatId);
    expect([waits.state, waits.files[0].problem, onDisk()]).toEqual(["REFUSED", "NOT_CHECKED", []]);
    // The words go without the file.
    expect((await call("ana", "post", `/chats/${chatId}/pending/${waits.id}/rest`).expect(200)).body.message.html).toBe("<p>With words</p>");
  });

  it("an edit keeps the files, and can't empty a message without any", async () => {
    const chatId = await group("ana", ["ben"]);
    const { message, file } = await sentFile("ana", chatId, "A.pdf", pdf(), { html: "<p>First</p>" });
    const edited = await call("ana", "patch", `/chats/${chatId}/messages/${message.seq}`, { html: "" }).expect(200);
    expect([edited.body.message.html, edited.body.message.files[0].id]).toEqual(["", file.id]);
    const plain = await sent("ana", chatId, "Only words");
    expect((await call("ana", "patch", `/chats/${chatId}/messages/${plain.seq}`, { html: "" })).status).toBe(422);
    const { id } = await checked("ana", chatId, "B.pdf", pdf());
    await finish("ana", chatId, id).expect(200);
    expect((await upload("ana", chatId, id)).state).toBe("CLEAN");
  });
});
