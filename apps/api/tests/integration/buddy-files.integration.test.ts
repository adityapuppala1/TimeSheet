/** Files in Buddy Chat over HTTP (services/buddy/files/): who may do what at every step, uploading in parts, the check, sending, and opening. The scanner is a stand-in that speaks
 *  clamd's protocol (helpers/fake-clamd.ts); the real one is tests/integration/buddy-files-clamav.integration.test.ts. */
import { randomUUID } from "node:crypto";
import { readFileSync, truncateSync, writeFileSync } from "node:fs";
import type { BuddyLibraryPage, BuddyMessageView, BuddyUpload } from "@timesheet/shared";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { controlPrisma } from "../../src/config/control-prisma.js";
import { sealedBytes } from "../../src/services/buddy/files/space.js";
import { eicar, tinyZip } from "../../src/services/virus-scan-samples.js";
import { allBytes, checked, checkNow, clamd, closeFilesWorld, codeOf, content, fetched, fileRow, finish, freshFiles, MB, onDisk, openFilesWorld, PART, partOf, pathOnDisk, pending, put, putPart, quiet, scannerIs, sendFiles, sentFile, space, start, token, upload } from "../helpers/buddy-files-world.js";
import { anonymously, call, contact, denyRole, direct, events, fromOtherWorkspace, group, ids, lastEvent, list, messages, ORG, sent, setAccount, setStatus, settings, tenant, view, type Who } from "../helpers/buddy-world.js";
import { docx, mp4, pdf, zipOf } from "../helpers/sample-files.js";

beforeAll(openFilesWorld, 120_000);
beforeEach(() => freshFiles());
afterAll(closeFilesWorld);

const code = (r: { status: number; body: { code?: string } }) => [r.status, r.body.code];
const jpg = (width = 640, height = 480) =>
  sharp({ create: { width, height, channels: 3, background: { r: 200, g: 30, b: 30 } } })
    .withExif({ IFD0: { Make: "SecretCamera" } })
    .jpeg()
    .toBuffer();
const library = async (who: Who, chatId: number, query: string): Promise<BuddyLibraryPage> => (await call(who, "get", `/chats/${chatId}/library?${query}`).expect(200)).body;

describe("from the first byte to the message", () => {
  it("a file in several parts, in any order and after a lost connection, arrives as it was; nothing on the disk can be read", async () => {
    const chatId = await group("ana", ["ben"]);
    const film = mp4(2 * PART + 1_234_567);
    const { id, parts, partBytes, stored, state } = (await start("ana", chatId, "C:\\Videos\\Team day.MP4", film.length).expect(201)).body as BuddyUpload;
    expect([parts, partBytes, stored, state]).toEqual([3, PART, [], "UPLOADING"]);
    await putPart("ana", chatId, id, 3, partOf(film, 3)).expect(204);
    expect(code(await finish("ana", chatId, id))).toEqual([409, "BUDDY_FILE_INCOMPLETE"]);
    await putPart("ana", chatId, id, 1, partOf(film, 1)).expect(204);
    expect((await upload("ana", chatId, id)).stored).toEqual([1, 3]);
    // Twice, once with other bytes: what is there stays.
    await putPart("ana", chatId, id, 1, Buffer.alloc(PART, 7)).expect(204);
    const twice = await Promise.all([putPart("ana", chatId, id, 2, partOf(film, 2)), putPart("ana", chatId, id, 2, partOf(film, 2))]);
    // At the same time only one is read. The other is told to wait, unless it came a moment later.
    expect(twice.map((r) => r.status).sort()).toEqual([204, expect.toSatisfy((status: number) => status === 204 || status === 429)]);
    await finish("ana", chatId, id).expect(200);
    await finish("ana", chatId, id).expect(200);
    await quiet();
    expect(await upload("ana", chatId, id)).toMatchObject({ state: "CLEAN", name: "Team day.MP4", problem: null });
    expect(clamd.seen()).toBe(film.length);
    // Never changed after the check.
    await putPart("ana", chatId, id, 2, Buffer.alloc(PART, 7)).expect(204);

    const before = await lastEvent();
    const answer = await sendFiles("ana", chatId, [id], { html: "<p>Look</p>" }).expect(201);
    expect(answer.body.message.files).toEqual([{ id, name: "Team day.MP4", kind: "VIDEO", type: "video/mp4", bytes: film.length, shown: "VIDEO", width: null, height: null, preview: false, withdrawn: false }]);
    expect((await events(chatId, before))[0]).toMatch(/^message/);
    const seen = (await messages("ben", chatId)).messages.at(-1)!;
    expect([seen.html, seen.files?.[0].id]).toEqual(["<p>Look</p>", id]);
    expect((await list("ben")).chats[0].lastMessage).toMatchObject({ files: [{ kind: "VIDEO", name: "Team day.MP4" }] });
    const got = await content("ben", chatId, id).expect(200);
    expect(film.equals(got.body)).toBe(true);
    expect(got.headers).toMatchObject({ "content-type": "video/mp4", "x-content-type-options": "nosniff", "cache-control": "private, no-cache, no-transform" });

    expect(onDisk()).toHaveLength(3);
    const stored_ = allBytes();
    expect(stored_.length).toBe(sealedBytes(film.length));
    for (const piece of [film.subarray(0, 32), film.subarray(PART + 64, PART + 96)]) expect(stored_.includes(piece)).toBe(false);
    const rows = JSON.stringify([await tenant.buddyFile.findMany(), await tenant.buddyBlob.findMany()], (_k, v) => (v instanceof Uint8Array ? Buffer.from(v).toString("latin1") : v));
    expect(rows).not.toContain("Team day");
  }, 60_000);

  it("a picture is drawn anew: where and with what it was taken is gone, and the original as well", async () => {
    const chatId = await group("ana", ["ben"]);
    const original = await jpg(2000, 1000);
    expect(original.includes("SecretCamera")).toBe(true);
    const { file } = await sentFile("ana", chatId, "Beach.jpg", original);
    expect(file).toMatchObject({ kind: "PICTURE", shown: "PICTURE", width: 2000, height: 1000, preview: true });
    const got = (await content("ben", chatId, file.id).expect(200)).body as Buffer;
    expect([got.includes("SecretCamera"), (await sharp(got).metadata()).exif]).toEqual([false, undefined]);
    const small = await content("ben", chatId, file.id, {}, "preview").expect(200);
    expect(small.headers["content-type"]).toBe("image/webp");
    expect((await sharp(small.body).metadata()).width).toBeLessThan(1000);
    // The new picture and the small one; the original's part is gone.
    expect([await tenant.buddyBlob.count(), onDisk().length]).toEqual([2, 2]);
  });

  it("the message waits for its files without anybody else knowing, and is sent once", async () => {
    clamd.mode = "SILENT";
    const chatId = await group("ana", ["ben"]);
    const last = (await view("ben", chatId)).lastMessage!.seq;
    await clamd.close();
    const id = await put("ana", chatId, "Plan.pdf", pdf());
    const clientId = randomUUID();
    const before = await lastEvent();
    const first = await sendFiles("ana", chatId, [id], { clientId, html: "<p>The plan</p>" }).expect(202);
    expect(first.body.pending).toMatchObject({ clientId, html: "<p>The plan</p>", state: "WAITING", files: [{ id, state: "WAITING" }] });
    const again = await Promise.all([0, 1, 2].map(() => sendFiles("ana", chatId, [id], { clientId })));
    expect(again.map((r) => [r.status, r.body.pending?.id])).toEqual(Array(3).fill([202, first.body.pending.id]));
    expect(await tenant.buddyPendingSend.count()).toBe(1);
    expect(await events(chatId, before)).toEqual(["files ana"]);
    expect((await view("ben", chatId)).lastMessage!.seq).toBe(last);
    expect(await pending("ben", chatId)).toEqual([]);
    expect(code(await call("ben", "delete", `/chats/${chatId}/pending/${first.body.pending.id}`))).toEqual([404, "BUDDY_PENDING_NOT_FOUND"]);
    for (const who of ["ana", "ben"] as const) expect([(await content(who, chatId, id)).status, (await library(who, chatId, "kind=DOCUMENTS")).files]).toEqual([404, []]);
    // A message without files goes past it.
    expect((await sent("ana", chatId, "Meanwhile")).seq).toBe(last + 1);

    clamd.mode = "SCANS";
    await clamd.open();
    await scannerIs();
    await Promise.all([checkNow(), checkNow()]);
    expect(await pending("ana", chatId)).toEqual([]);
    const all = (await messages("ben", chatId)).messages.filter((m) => m.files?.length);
    expect(all.map((m) => [m.seq, m.html, m.files![0].name, m.clientId ?? null].slice(0, 3))).toEqual([[last + 2, "<p>The plan</p>", "Plan.pdf"]]);
    // The same request after it was sent.
    const late = await sendFiles("ana", chatId, [id], { clientId }).expect(200);
    expect(late.body.message.seq).toBe(last + 2);
    expect(code(await sendFiles("ana", chatId, [id]))).toEqual([409, "BUDDY_FILE_USED"]);
  });

  it("refused files: the others are sent on request, or everything is deleted", async () => {
    const chatId = await group("ana", ["ben"]);
    await clamd.close();
    const [good, bad] = [await put("ana", chatId, "Good.pdf", pdf()), await put("ana", chatId, "Bad.txt", eicar())];
    const { body } = await sendFiles("ana", chatId, [bad, good], { html: "<p>Two</p>" }).expect(202);
    await clamd.open();
    await scannerIs();
    await checkNow();
    const [waits] = await pending("ana", chatId);
    expect([waits.state, waits.files.map((f) => [f.name, f.state, f.problem])]).toEqual(["REFUSED", [["Bad.txt", "REFUSED", "INFECTED"], ["Good.pdf", "CLEAN", null]]]);
    expect(await fileRow(bad)).toMatchObject({ wrappedKey: null, blobId: null });
    const rest = await call("ana", "post", `/chats/${chatId}/pending/${body.pending.id}/rest`).expect(200);
    expect(rest.body.message.files.map((f: { name: string }) => f.name)).toEqual(["Good.pdf"]);
    expect([await tenant.buddyFile.count(), await tenant.buddyPendingSend.count(), onDisk().length]).toEqual([1, 0, 1]);

    await clamd.close();
    const other = await put("ana", chatId, "Other.pdf", pdf());
    const second = await sendFiles("ana", chatId, [other]).expect(202);
    expect(code(await call("ana", "delete", `/chats/${chatId}/files/${other}`))).toEqual([409, "BUDDY_FILE_WAITS"]);
    await call("ana", "delete", `/chats/${chatId}/pending/${second.body.pending.id}`).expect(204);
    await quiet();
    await clamd.open();
    expect([await tenant.buddyFile.count(), onDisk().length]).toEqual([1, 1]);
  });
});

describe("who may", () => {
  /** Every address of an unsent and of a sent file, as `who`. */
  async function everything(who: Who, chatId: number, unsent: string, sentId: string, seq: number, to: number) {
    const at = `/chats/${chatId}`;
    const json = await Promise.all([
      start(who, chatId, "A.pdf", 10),
      putPart(who, chatId, unsent, 1, pdf()),
      call(who, "get", `${at}/files/${unsent}`),
      finish(who, chatId, unsent),
      call(who, "delete", `${at}/files/${unsent}`),
      sendFiles(who, chatId, [unsent]),
      call(who, "post", `${at}/files/${sentId}/play`),
      call(who, "get", `${at}/library?kind=MEDIA`),
      call(who, "get", `${at}/pending`),
      call(who, "post", `${at}/pending/${randomUUID()}/rest`),
      call(who, "delete", `${at}/pending/${randomUUID()}`),
      call(who, "post", `${at}/messages/${seq}/forward`, { clientId: randomUUID(), toChatId: to }),
      call(who, "put", `${at}/messages/${seq}/pin`, { on: true })
    ]);
    const bytes = await Promise.all([content(who, chatId, sentId), content(who, chatId, sentId, { Range: "bytes=0-9" }), content(who, chatId, sentId, {}, "preview"), content(who, chatId, unsent)]);
    return [...json.map((r) => r.status), ...bytes.map((r) => r.status)];
  }
  const ALL = 17;

  it("somebody who is not in the chat, a super admin included, gets the same answer at every step as for a chat that does not exist", async () => {
    const chatId = await group("ana", ["ben"]);
    const { file, message } = await sentFile("ana", chatId, "A.jpg", await jpg());
    const { id } = (await start("ana", chatId, "B.pdf", pdf().length).expect(201)).body;
    for (const who of ["zed", "sup"] as const) {
      const own = await group(who, ["cara"]);
      expect(await everything(who, chatId, id, file.id, message.seq, own), who).toEqual(Array(ALL).fill(404));
      // Through a chat they are in.
      expect((await content(who, own, file.id)).status).toBe(404);
      expect(code(await sendFiles(who, own, [id]))).toEqual([404, "BUDDY_FILE_NOT_FOUND"]);
    }
    for (const path of [`/chats/${chatId}/files/${file.id}/content`, `/chats/${chatId}/library?kind=MEDIA`]) {
      expect((await anonymously("get", path)).status).toBe(401);
      expect((await fromOtherWorkspace("get", path)).status).toBe(401);
    }
    expect(await tenant.buddyFile.count()).toBe(2);
  });

  it("an outside account and one that was switched off are refused at every step", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    const { file, message } = await sentFile("ana", chatId, "A.jpg", await jpg());
    const { id } = (await start("ben", chatId, "B.pdf", pdf().length).expect(201)).body;
    await setAccount("ben", "EXTERNAL");
    expect(await everything("ben", chatId, id, file.id, message.seq, chatId)).toEqual(Array(ALL).fill(403));
    await setAccount("ben", "EMPLOYEE");
    await setStatus("ben", "INACTIVE");
    expect(await everything("ben", chatId, id, file.id, message.seq, chatId)).toEqual(Array(ALL).fill(401));
  });

  it("somebody who is taken out keeps what they could see, and nothing after it: not one more part, no later file, no message that waited", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    const { file: early } = await sentFile("ana", chatId, "Early.pdf", pdf());
    const film = mp4(PART + 10);
    const { id } = (await start("ben", chatId, "Film.mp4", film.length).expect(201)).body;
    await putPart("ben", chatId, id, 1, partOf(film, 1)).expect(204);
    await clamd.close();
    const waits = await put("ben", chatId, "Waits.pdf", pdf());
    await sendFiles("ben", chatId, [waits]).expect(202);
    await call("ana", "delete", `/chats/${chatId}/members/${ids.ben}`).expect(200);
    await clamd.open();
    const last = (await view("ana", chatId)).lastMessage!.seq;

    for (const refused of [await start("ben", chatId, "X.pdf", 10), await putPart("ben", chatId, id, 2, partOf(film, 2)), await finish("ben", chatId, id), await sendFiles("ben", chatId, [id])]) expect([403, 404, 409]).toContain(refused.status);
    expect((await tenant.buddyFile.findUniqueOrThrow({ where: { id } })).state).toBe("UPLOADING");
    await scannerIs();
    await checkNow();
    expect((await view("ana", chatId)).lastMessage!.seq).toBe(last);
    expect((await pending("ben", chatId)).map((p) => [p.state, typeof p.reason])).toEqual([["FAILED", "string"]]);
    const { file: late } = await sentFile("ana", chatId, "Late.pdf", pdf());
    expect([(await content("ben", chatId, early.id)).status, (await content("ben", chatId, late.id)).status, (await content("ben", chatId, late.id, { Range: "bytes=0-3" })).status]).toEqual([200, 404, 404]);
    expect((await library("ben", chatId, "kind=DOCUMENTS")).files.map((f) => f.file.name)).toEqual(["Early.pdf"]);
    // Somebody who came later sees no file from before.
    await call("ana", "post", `/chats/${chatId}/members`, { userIds: [ids.zed] }).expect(200);
    expect([(await content("zed", chatId, early.id)).status, (await library("zed", chatId, "kind=DOCUMENTS")).files]).toEqual([404, []]);
  });

  it("a block ends uploading and sending in both directions, in the middle of a file too", async () => {
    const chatId = await direct("ana", "ben");
    const film = mp4(PART + 10);
    const { id } = (await start("ana", chatId, "Film.mp4", film.length).expect(201)).body;
    await putPart("ana", chatId, id, 1, partOf(film, 1)).expect(204);
    await clamd.close();
    const waits = await put("ana", chatId, "Waits.pdf", pdf());
    await sendFiles("ana", chatId, [waits]).expect(202);
    await contact("ben", "ana", "BLOCK").expect(200);
    await clamd.open();
    for (const who of ["ana", "ben"] as const) expect((await start(who, chatId, "X.pdf", 10)).status, who).toBe(403);
    expect([(await putPart("ana", chatId, id, 2, partOf(film, 2))).status, (await finish("ana", chatId, id)).status]).toEqual([403, 403]);
    await scannerIs();
    await checkNow();
    expect((await pending("ana", chatId)).map((p) => p.state)).toEqual(["FAILED"]);
    expect((await messages("ben", chatId)).messages.filter((m) => m.files?.length)).toEqual([]);
    // Giving up is always possible, and frees the space.
    await call("ana", "delete", `/chats/${chatId}/files/${id}`).expect(204);
  });

  it("a colleague in the same chat can't use, see, finish or delete somebody's unsent file", async () => {
    const chatId = await group("ana", ["ben"]);
    const { id } = (await start("ana", chatId, "A.pdf", pdf().length).expect(201)).body;
    const other = await group("ana", ["ben"]);
    const refused = [await putPart("ben", chatId, id, 1, pdf()), await call("ben", "get", `/chats/${chatId}/files/${id}`), await finish("ben", chatId, id), await call("ben", "delete", `/chats/${chatId}/files/${id}`), await sendFiles("ben", chatId, [id]), await putPart("ana", other, id, 1, pdf()), await sendFiles("ana", other, [id])];
    expect(refused.map(code)).toEqual(Array(7).fill([404, "BUDDY_FILE_NOT_FOUND"]));
    expect(onDisk()).toEqual([]);
  });

  it("the switch, the plan and the role end it, for a message that waits too; what was sent stays open to everybody", async () => {
    const chatId = await group("ana", ["ben"]);
    const { file } = await sentFile("ana", chatId, "A.pdf", pdf());
    const id = await put("ana", chatId, "B.pdf", pdf());
    await quiet();
    await settings({ filesEnabled: false });
    expect([code(await start("ana", chatId, "C.pdf", 10)), code(await sendFiles("ana", chatId, [id]))]).toEqual(Array(2).fill([403, "BUDDY_FILES_OFF"]));
    expect((await content("ben", chatId, file.id)).status).toBe(200);
    await settings({ filesEnabled: true });
    await controlPrisma.planTierLimit.update({ where: { tier: "TEAM" }, data: { buddyFilesEnabled: false } });
    await denyRole(null);
    expect(code(await start("ana", chatId, "C.pdf", 10))).toEqual([403, "BUDDY_FILES_OFF"]);
    await controlPrisma.planTierLimit.update({ where: { tier: "TEAM" }, data: { buddyFilesEnabled: true } });
    await tenant.globalNotificationSettings.updateMany({ data: { roleModuleDenies: { "buddy.files": ["EMPLOYEE"] } } });
    const { clearModuleRulesFor } = await import("../../src/services/module-access.service.js");
    clearModuleRulesFor(ORG);
    expect([code(await start("ana", chatId, "C.pdf", 10)), code(await sendFiles("ana", chatId, [id]))]).toEqual(Array(2).fill([403, "BUDDY_FILES_ROLE"]));
    expect((await content("ana", chatId, file.id)).status).toBe(200);
  });
});

describe("what is refused", () => {
  it("before a byte is sent: other kinds, switched off kinds, names that try something, and sizes", async () => {
    await settings({ filesEnabled: true, allowArchives: false, maxFileMb: 20 });
    const chatId = await group("ana", ["ben"]);
    const problem = async (name: string) => (await start("ana", chatId, name, 10)).body.details?.problem;
    expect([await problem("run.exe"), await problem("page.html"), await problem("logo.svg"), await problem("noending"), await problem("a.zip"), await problem("a.docm"), await problem("invoice.pdf.exe")]).toEqual(["TYPE", "TYPE", "TYPE", "TYPE", "KIND_OFF", "MACROS", "TYPE"]);
    expect(code(await start("ana", chatId, "a.pdf", 20 * MB + 1))).toEqual([413, "BUDDY_FILE_TOO_LARGE"]);
    expect((await start("ana", chatId, "a.pdf", 0)).status).toBe(422);
    expect((await start("ana", chatId, "a.pdf", 300 * MB)).status).toBe(422);
    expect(await tenant.buddyBlob.count()).toBe(0);
    // The plan's size is smaller than the setting.
    await settings({ filesEnabled: true, maxFileMb: 200 });
    await controlPrisma.planTierLimit.update({ where: { tier: "TEAM" }, data: { buddyMaxFileMb: 5 } });
    expect((await start("ana", chatId, "a.pdf", 6 * MB)).body.details).toEqual({ maxMb: 5 });
    await controlPrisma.planTierLimit.update({ where: { tier: "TEAM" }, data: { buddyMaxFileMb: 100 } });
  });

  it("a part that is longer or shorter than announced, of another type, or that does not exist", async () => {
    const chatId = await group("ana", ["ben"]);
    const { id } = (await start("ana", chatId, "a.txt", 100).expect(201)).body;
    const tries = [await putPart("ana", chatId, id, 1, Buffer.alloc(99, 65)), await putPart("ana", chatId, id, 1, Buffer.alloc(101, 65)), await putPart("ana", chatId, id, 1, Buffer.alloc(100, 65), "text/plain"), await putPart("ana", chatId, id, 2, Buffer.alloc(100, 65)), await putPart("ana", chatId, id, 0, Buffer.alloc(100, 65))];
    expect(tries.map(code)).toEqual([[400, "BUDDY_FILE_PART_SIZE"], [400, "BUDDY_FILE_PART_SIZE"], [415, "BUDDY_FILE_PART_TYPE"], [404, "BUDDY_FILE_PART_UNKNOWN"], [404, "BUDDY_FILE_NOT_FOUND"]]);
    expect(onDisk()).toEqual([]);
    expect((await upload("ana", chatId, id)).stored).toEqual([]);
  });

  it.each([
    ["harmful", "Notes.txt", () => eicar(), "INFECTED"],
    ["harmful in a ZIP", "Notes.zip", () => tinyZip("a.txt", eicar()), "INFECTED"],
    ["locked", "Notes.zip", () => tinyZip("a.txt", Buffer.from("x"), { locked: true }), "LOCKED"],
    ["a program with another name", "Photo.jpg", () => Buffer.concat([Buffer.from("MZ"), Buffer.alloc(200, 1)]), "NOT_AS_NAMED"],
    ["a page with another name", "Notes.pdf", () => Buffer.from("<html><script>alert(1)</script></html>"), "NOT_AS_NAMED"],
    ["a program in a ZIP", "Tools.zip", () => zipOf([{ name: "setup.exe", data: "MZ" }]), "PROGRAM_INSIDE"],
    ["macros", "Letter.docx", () => docx([{ name: "word/vbaProject.bin", data: "macro" }]), "MACROS"]
  ])("%s: refused, its key and bytes are gone, and it can't be sent or opened", async (_what, name, make, problem) => {
    const chatId = await group("ana", ["ben"]);
    const file = await checked("ana", chatId, name, make());
    expect([file.state, file.problem]).toEqual(["REFUSED", problem]);
    expect(await fileRow(file.id)).toMatchObject({ wrappedKey: null, blobId: null });
    expect([await tenant.buddyBlob.count(), onDisk()]).toEqual([0, []]);
    expect(code(await sendFiles("ana", chatId, [file.id]))).toEqual([409, "BUDDY_FILE_NOT_SENDABLE"]);
    expect((await content("ana", chatId, file.id)).status).toBe(404);
  });

  it("three uploads at a time, thirty unsent files, ten in a message", async () => {
    const chatId = await group("ana", ["ben"]);
    const started: string[] = [];
    for (let i = 0; i < 3; i += 1) started.push((await start("ana", chatId, `${i}.txt`, 5).expect(201)).body.id);
    expect(code(await start("ana", chatId, "4.txt", 5))).toEqual([409, "BUDDY_UPLOADS_BUSY"]);
    // One that nothing arrives for does not keep the others out.
    await tenant.buddyFile.update({ where: { id: started[0] }, data: { touchedAt: new Date(Date.now() - 11 * 60_000) } });
    await start("ana", chatId, "4.txt", 5).expect(201);
    const first = (await fileRow(started[0]))!;
    await tenant.buddyFile.updateMany({ data: { touchedAt: new Date(0) } });
    await tenant.buddyFile.createMany({ data: Array.from({ length: 26 }, () => ({ ...first, id: randomUUID(), state: "CLEAN" })) });
    expect(code(await start("ana", chatId, "31.txt", 5))).toEqual([409, "BUDDY_UPLOADS_FULL"]);
    expect((await sendFiles("ana", chatId, Array.from({ length: 11 }, () => randomUUID()))).status).toBe(422);
  });
});

describe("the storage limit", () => {
  it("many uploads at once never get past it, in the plan's space for chats or in the workspace's", async () => {
    const chatId = await group("ana", ["ben", "cara", "dev", "zed"]);
    const people: Who[] = ["ana", "ben", "cara", "dev", "zed"];
    const tenAtOnce = () => Promise.all(people.flatMap((who) => [0, 1].map((i) => start(who, chatId, `${i}.pdf`, 3 * MB))));
    await space(10);
    const answers = await tenAtOnce();
    expect(answers.filter((r) => r.status === 201)).toHaveLength(3);
    expect(answers.filter((r) => r.status !== 201).map(code)).toEqual(Array(7).fill([409, "BUDDY_STORAGE_FULL"]));
    const used = async () => (await controlPrisma.orgStorageUsage.findUniqueOrThrow({ where: { organizationId: ORG } })).usedBytes;
    // What was refused holds nothing.
    expect(await used()).toBe(3 * sealedBytes(3 * MB));
    await tenant.buddyFile.deleteMany({});
    await tenant.buddyBlob.deleteMany({});
    await controlPrisma.orgStorageUsage.deleteMany({ where: { organizationId: ORG } });
    await space(10_000, 10);
    const second = await tenAtOnce();
    expect(second.filter((r) => r.status === 201)).toHaveLength(3);
    expect(second.filter((r) => r.status !== 201).map(code)).toEqual(Array(7).fill([409, "STORAGE_LIMIT_REACHED"]));
  });
});

describe("opening", () => {
  it("in ranges, unchanged, and as a download", async () => {
    const chatId = await group("ana", ["ben"]);
    const film = mp4(PART + 300_000);
    const { file } = await sentFile("ana", chatId, "Über „uns“.mp4", film);
    const range = (r: string, more: Record<string, string> = {}) => content("ben", chatId, file.id, { Range: r, ...more });
    for (const [asked, from, to] of [["bytes=0-1", 0, 2], [`bytes=${PART - 5}-${PART + 4}`, PART - 5, PART + 5], ["bytes=-7", film.length - 7, film.length], [`bytes=${film.length - 3}-`, film.length - 3, film.length], [`bytes=65530-${2 * 65536 + 3}`, 65_530, 2 * 65_536 + 4]] as const) {
      const got = await range(asked);
      expect([asked, got.status, got.headers["content-range"], film.subarray(from, to).equals(got.body)]).toEqual([asked, 206, `bytes ${from}-${to - 1}/${film.length}`, true]);
    }
    expect((await range(`bytes=${film.length}-`)).status).toBe(416);
    const whole = await content("ben", chatId, file.id);
    expect(decodeURIComponent(/filename\*=UTF-8''(.*)$/.exec(whole.headers["content-disposition"])![1])).toBe(file.name);
    expect((await content("ben", chatId, file.id, { "If-None-Match": whole.headers.etag })).status).toBe(304);
    expect((await range("bytes=0-1", { "If-Range": '"another"' })).status).toBe(200);
    expect(whole.headers["content-disposition"]).toMatch(/^inline/);
    expect((await fetched(`/api/buddy/chats/${chatId}/files/${file.id}/content?download=1`, { Authorization: `Bearer ${token("ben")}` })).headers["content-disposition"]).toMatch(/^attachment/);
    const { file: letter } = await sentFile("ana", chatId, "Letter.docx", docx());
    expect((await content("ben", chatId, letter.id)).headers["content-disposition"]).toMatch(/^attachment/);
  }, 60_000);

  it("a block that was swapped, cut off, changed or lost never comes out as if nothing happened", async () => {
    const quietLog = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const chatId = await group("ana", ["ben"]);
    const film = mp4(2 * PART);
    const { file } = await sentFile("ana", chatId, "A.mp4", film);
    const [one, two] = onDisk().sort((a, b) => Number(a.split(".")[1]) - Number(b.split(".")[1]));
    const [first, second] = [readFileSync(pathOnDisk(one)), readFileSync(pathOnDisk(two))];
    const heal = () => {
      writeFileSync(pathOnDisk(one), first);
      writeFileSync(pathOnDisk(two), second);
    };
    const opens = async (range?: string) => {
      const got = await content("ben", chatId, file.id, range ? { Range: range } : {}).catch(() => null);
      return got !== null && got.status < 300 && got.body.length === Number(got.headers["content-length"]);
    };
    expect(await opens()).toBe(true);
    writeFileSync(pathOnDisk(one), second);
    writeFileSync(pathOnDisk(two), first);
    expect([await opens(), await opens("bytes=0-9")]).toEqual([false, false]);
    heal();
    const changed = Buffer.from(second);
    changed[500_000] ^= 1;
    writeFileSync(pathOnDisk(two), changed);
    expect([await opens(), await opens(`bytes=${PART + 499_000}-${PART + 499_010}`), await opens("bytes=0-9")]).toEqual([false, false, true]);
    heal();
    truncateSync(pathOnDisk(two), second.length - 65_536 - 28);
    expect([await opens(), await opens("bytes=-5")]).toEqual([false, false]);
    heal();
    expect(await opens()).toBe(true);
    await tenant.buddyBlobPart.deleteMany({ where: { part: 2 } });
    const lost = await content("ben", chatId, file.id, { Range: "bytes=0-9" });
    expect([lost.status, codeOf(lost.body)]).toEqual([500, "BUDDY_FILE_DAMAGED"]);
    quietLog.mockRestore();
  }, 60_000);

  it("a player gets a cookie for one file that ends with the session, the chat or the message", async () => {
    const chatId = await group("ana", ["ben"]);
    const film = mp4(300_000);
    const [{ file, message }, { file: other }, { file: paper }] = [await sentFile("ana", chatId, "A.mp4", film), await sentFile("ana", chatId, "B.mp4", film), await sentFile("ana", chatId, "C.pdf", pdf())];
    const { id: sessionId } = await tenant.session.create({ data: { userId: ids.ben, refreshHash: "x", expiresAt: new Date(Date.now() + 3_600_000) }, select: { id: true } });
    const { default: request } = await import("supertest");
    const { app } = await import("../helpers/buddy-world.js");
    const play = (id: string, session?: string) => request(app).post(`/api/buddy/chats/${chatId}/files/${id}/play`).set({ Authorization: `Bearer ${token("ben", session)}` });
    expect(code(await play(paper.id, sessionId))).toEqual([409, "BUDDY_FILE_NOT_PLAYABLE"]);
    expect(code(await play(file.id))).toEqual([401, "BUDDY_PLAY_SESSION"]);
    const answer = await play(file.id, sessionId).expect(200);
    const [line] = answer.headers["set-cookie"] as unknown as string[];
    expect(line).toMatch(/HttpOnly/);
    expect(line).toMatch(/SameSite=Strict/);
    expect(line).toContain(`Path=${answer.body.url}`);
    const Cookie = line.split(";")[0];
    const got = await fetched(answer.body.url, { Cookie, Range: "bytes=10-19" });
    expect([got.status, film.subarray(10, 20).equals(got.body)]).toEqual([206, true]);
    // Nothing else opens with it: another file, the same one in another place, a changed one, or another route.
    const no = [await fetched(`/api/buddy/chats/${chatId}/files/${other.id}/content`, { Cookie }), await fetched(answer.body.url, { Cookie: `${Cookie.slice(0, -9)}${Cookie.at(-9) === "A" ? "B" : "A"}${Cookie.slice(-8)}` }), await fetched(answer.body.url, { Cookie: Cookie.replace(ids.ben, ids.ana) }), await fetched(`/api/buddy/chats/${chatId}/messages`, { Cookie }), await fetched(answer.body.url, {})];
    expect(no.map((r) => r.status)).toEqual([401, 401, 401, 401, 401]);
    await tenant.session.update({ where: { id: sessionId }, data: { revokedAt: new Date() } });
    expect((await fetched(answer.body.url, { Cookie })).status).toBe(401);
    await tenant.session.update({ where: { id: sessionId }, data: { revokedAt: null } });
    await call("ana", "delete", `/chats/${chatId}/messages/${message.seq}`).expect(200);
    expect((await fetched(answer.body.url, { Cookie })).status).toBe(404);
  });

  it("deleting the message takes the file from everybody, and its bytes from the disk", async () => {
    const chatId = await group("ana", ["ben"]);
    const { message, file } = await sentFile("ana", chatId, "A.jpg", await jpg());
    await call("ana", "delete", `/chats/${chatId}/messages/${message.seq}`).expect(200);
    await quiet();
    expect((await content("ben", chatId, file.id)).status).toBe(404);
    expect((await library("ben", chatId, "kind=MEDIA")).files).toEqual([]);
    expect([await tenant.buddyFile.count(), await tenant.buddyBlob.count(), onDisk()]).toEqual([0, 0, []]);
  });
});

describe("the library, pins and forwarding", () => {
  it("shows what was shared, in pages, the newest first", async () => {
    const chatId = await group("ana", ["ben"]);
    for (let i = 0; i < 12; i += 1) await sentFile("ana", chatId, `${i}.pdf`, pdf());
    await sentFile("ben", chatId, "P.jpg", await jpg());
    await sent("ben", chatId, 'See <a href="https://example.test/a">this</a>');
    const first = await library("ben", chatId, "kind=DOCUMENTS&limit=10");
    const rest = await library("ben", chatId, `kind=DOCUMENTS&limit=10&cursor=${first.cursor}`);
    expect([...first.files, ...rest.files].map((f) => f.file.name)).toEqual(Array.from({ length: 12 }, (_, i) => `${11 - i}.pdf`));
    expect([rest.cursor, first.people.map((p) => p.id)]).toEqual([null, [ids.ana]]);
    expect((await library("ana", chatId, "kind=MEDIA")).files.map((f) => f.file.name)).toEqual(["P.jpg"]);
    expect((await library("ana", chatId, "kind=LINKS")).links.map((l) => [l.url, l.senderId])).toEqual([["https://example.test/a", ids.ben]]);
    expect(code(await call("ana", "get", `/chats/${chatId}/library?kind=MEDIA&cursor=x`))).toEqual([422, "BUDDY_CURSOR_INVALID"]);
  }, 60_000);

  it("a pin is there for everybody until it is taken away or the message is deleted", async () => {
    const chatId = await group("ana", ["ben"]);
    const [one, two] = [await sent("ana", chatId, "One"), await sent("ana", chatId, "Two")];
    const before = await lastEvent();
    for (const { seq } of [one, two]) await call("ben", "put", `/chats/${chatId}/messages/${seq}/pin`, { on: true }).expect(200);
    await call("ana", "put", `/chats/${chatId}/messages/${one.seq}/pin`, { on: true }).expect(200);
    expect(await events(chatId, before)).toEqual([`change ${one.seq}`, `change ${two.seq}`]);
    expect((await library("ana", chatId, "kind=PINNED")).messages.map((m) => m.seq).sort()).toEqual([one.seq, two.seq]);
    expect((await messages("ana", chatId)).messages.filter((m) => m.pinned).map((m) => m.seq)).toEqual([one.seq, two.seq]);
    await call("ana", "put", `/chats/${chatId}/messages/${one.seq}/pin`, { on: false }).expect(200);
    await call("ana", "delete", `/chats/${chatId}/messages/${two.seq}`).expect(200);
    expect([(await library("ana", chatId, "kind=PINNED")).messages, await tenant.buddyPin.count()]).toEqual([[], 0]);
  });

  it("a forwarded file is opened in the new chat only by its people, and lives on when the first message is deleted", async () => {
    const [from, to] = [await group("ana", ["ben"]), await group("ana", ["cara"])];
    const { message, file } = await sentFile("ana", from, "A.jpg", await jpg(), { html: "<p>Secret words</p>" });
    const clientId = randomUUID();
    const forward = (who: Who, over: object = {}) => call(who, "post", `/chats/${from}/messages/${message.seq}/forward`, { clientId, toChatId: to, withText: false, ...over });
    const answers = await Promise.all([forward("ana"), forward("ana")]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 201]);
    const made = answers[0].body.message as BuddyMessageView;
    expect([made.html, made.files!.map((f) => f.name)]).toEqual(["", ["A.jpg"]]);
    const copy = made.files![0];
    expect(copy.id).not.toBe(file.id);
    expect(onDisk()).toHaveLength(2);
    expect([(await content("cara", to, copy.id)).status, (await content("ben", to, copy.id)).status, (await content("cara", from, file.id)).status, (await content("cara", to, file.id)).status]).toEqual([200, 404, 404, 404]);
    // Not into a chat they are not in, and not a file of another message.
    expect((await forward("ben", { clientId: randomUUID() })).status).toBe(404);
    expect((await forward("ana", { clientId: randomUUID(), fileIds: [randomUUID()] })).status).toBe(404);
    await call("ana", "delete", `/chats/${from}/messages/${message.seq}`).expect(200);
    await quiet();
    expect((await content("cara", to, copy.id)).status).toBe(200);
    await call("ana", "delete", `/chats/${to}/messages/${made.seq}`).expect(200);
    await quiet();
    expect([await tenant.buddyBlob.count(), onDisk()]).toEqual([0, []]);
  });
});
