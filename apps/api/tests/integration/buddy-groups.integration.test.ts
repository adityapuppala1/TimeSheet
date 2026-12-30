/** What a group has besides its messages: a picture that is checked like every file, who may add people, and a list of people to begin a group with. Invented people only. */
import { randomUUID } from "node:crypto";
import { BUDDY_LIMITS, type BuddyGroupPeople, type BuddyGroupPictureWaiting, type BuddyGroupSources, type BuddyUpload } from "@timesheet/shared";
import sharp from "sharp";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { checkAll } from "../../src/services/buddy/files/check.js";
import { withdraw } from "../../src/services/buddy/files/rescan.js";
import { runBuddyNight } from "../../src/services/buddy/retention.js";
import { buddyEraseItems, buddyForExport, eraseBuddyTx } from "../../src/services/buddy/subject-record.js";
import { eicar } from "../../src/services/virus-scan-samples.js";
import { checkNow, clamd, closeFilesWorld, content, fetched, fileRow, finish, freshFiles, onDisk, openFilesWorld, partOf, putPart, quiet, scannerIs, sendFiles, sentFile, space, token, upload } from "../helpers/buddy-files-world.js";
import { anonymously, call, contact, denyRole, direct, events, fromOtherWorkspace, group, ids, inOrg, lastEvent, list, messages, ORG, setAccount, setStatus, settings, tenant, view, type Who } from "../helpers/buddy-world.js";

const DAY = 86_400_000;
const noHolds = () => tenant.hrRetentionCase.deleteMany({ where: { subjectUserId: { in: Object.values(ids) } } });
const hold = (who: Who) => tenant.hrRetentionCase.create({ data: { subjectKind: "USER", subjectUserId: ids[who], status: "HELD", exitDay: new Date(Date.now() - 10 * DAY), nextDueOn: new Date(Date.now() + 300 * DAY), holdUntil: null }, select: { id: true } });

beforeAll(openFilesWorld, 120_000);
beforeEach(async () => {
  await noHolds();
  await freshFiles();
  await tenant.user.updateMany({ where: { id: { in: Object.values(ids) } }, data: { department: null, joinDate: null } });
});
afterAll(async () => {
  await noHolds();
  await tenant.project.deleteMany({ where: { code: { startsWith: CODE } } });
  await closeFilesWorld();
});
const CODE = `BG${Date.now().toString(36).toUpperCase()}`;

const said = (r: { status: number; body: { code?: string } }) => [r.status, r.body.code];
/** Left red, middle green, right blue: what is cut away can be seen. */
const photo = async (width = 900, height = 300, format: "jpeg" | "png" = "jpeg") => {
  const band = (color: string) => sharp({ create: { width: width / 3, height, channels: 3, background: color } }).png().toBuffer();
  const [left, middle, right] = await Promise.all(["#ff0000", "#00ff00", "#0000ff"].map(band));
  const whole = sharp({ create: { width, height, channels: 3, background: "#000" } }).composite([{ input: left, left: 0, top: 0 }, { input: middle, left: width / 3, top: 0 }, { input: right, left: (2 * width) / 3, top: 0 }]);
  return whole.withExif({ IFD0: { Make: "SecretCamera" }, IFD3: { GPSLatitudeRef: "N" } })[format]().toBuffer();
};
const startPicture = (who: Who, chatId: number, name: string, bytes: number) => call(who, "post", `/chats/${chatId}/picture`, { name, bytes });
/** Uploaded, not yet checked for certain. */
async function choose(who: Who, chatId: number, bytes: Buffer, name = "Team.jpg"): Promise<string> {
  const { id, parts } = (await startPicture(who, chatId, name, bytes.length).expect(201)).body as BuddyUpload;
  for (let part = 1; part <= parts; part += 1) await putPart(who, chatId, id, part, partOf(bytes, part)).expect(204);
  await finish(who, chatId, id).expect(200);
  return id;
}
async function putUp(who: Who, chatId: number, bytes?: Buffer): Promise<string> {
  const id = await choose(who, chatId, bytes ?? (await photo()));
  await quiet();
  expect((await view(who, chatId)).pictureId).toBe(id);
  return id;
}
const waiting = async (who: Who, chatId: number): Promise<BuddyGroupPictureWaiting["upload"]> => (await call(who, "get", `/chats/${chatId}/picture`).expect(200)).body.upload;
const look = (who: Who, chatId: number, id: string, piece = "content") => fetched(`/api/buddy/chats/${chatId}/picture/${id}/${piece}`, { Authorization: `Bearer ${token(who)}` });
const notes = async (who: Who, chatId: number) => (await messages(who, chatId)).messages.flatMap((m) => (m.system && m.system.event !== "CREATED" ? [m.system] : []));
const owner = (who: Who, chatId: number, by: Who = "ana") => call(by, "patch", `/chats/${chatId}/members/${ids[who]}`, { role: "OWNER" }).expect(200);

describe("the picture of a group", () => {
  it("is drawn as an upright square without what was hidden in it, and everybody in the group sees it once it passed", async () => {
    const chatId = await group("ana", ["ben"]);
    const original = await photo();
    expect(original.includes("SecretCamera")).toBe(true);
    const before = await lastEvent();
    const id = await putUp("ana", chatId, original);
    expect((await list("ben")).chats[0].pictureId).toBe(id);
    expect(await events(chatId, before)).toEqual(expect.arrayContaining(["chat", "files ana"]));
    expect(await notes("ben", chatId)).toEqual([{ event: "PICTURE", byId: ids.ana, removed: false }]);
    const got = await look("ben", chatId, id).expect(200);
    expect(got.headers).toMatchObject({ "content-type": "image/webp", "x-content-type-options": "nosniff" });
    const drawn = await sharp(got.body).metadata();
    expect([drawn.width, drawn.height, drawn.exif, (got.body as Buffer).includes("SecretCamera")]).toEqual([512, 512, undefined, false]);
    // The middle of it.
    const { dominant } = await sharp(got.body).stats();
    expect(dominant.g).toBeGreaterThan(200);
    expect(Math.max(dominant.r, dominant.b)).toBeLessThan(60);
    const small = await sharp((await look("ben", chatId, id, "preview").expect(200)).body).metadata();
    expect([small.width, small.height]).toEqual([160, 160]);
    // Nothing of the original is left, and it is no file of the chat.
    expect([await tenant.buddyBlob.count({ where: { releasedAt: null } }), onDisk().length]).toEqual([2, 2]);
    expect((await call("ben", "get", `/chats/${chatId}/library?kind=MEDIA`).expect(200)).body.files).toEqual([]);
    expect((await content("ben", chatId, id)).status).toBe(404);
    expect(said(await sendFiles("ana", chatId, [id]))).toEqual([404, "BUDDY_FILE_NOT_FOUND"]);
    expect(await waiting("ana", chatId)).toBeNull();
  });
  it("lies on its side in the file and stands upright in the group; of a moving picture the first frame counts", async () => {
    const chatId = await group("ana", ["ben"]);
    // Orientation 6: turned a quarter to the right when shown, so the red left end is on top.
    const turned = await sharp(await photo(300, 300, "png")).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const id = await putUp("ana", chatId, turned);
    const corner = await sharp((await look("ben", chatId, id)).body).extract({ left: 400, top: 10, width: 60, height: 60 }).stats();
    expect(corner.dominant.r).toBeGreaterThan(200);
    const frames = Buffer.concat([Buffer.alloc(100 * 100 * 3, Buffer.from([255, 0, 0])), Buffer.alloc(100 * 100 * 3, Buffer.from([0, 0, 255]))]);
    const moving = await sharp(frames, { raw: { width: 100, height: 200, channels: 3, pageHeight: 100 } }).gif().toBuffer();
    const next = await choose("ana", chatId, moving, "Wave.gif");
    await quiet();
    const still = (await look("ben", chatId, next).expect(200)).body as Buffer;
    expect((await sharp(still).metadata()).pages ?? 1).toBe(1);
    expect((await sharp(still).stats()).dominant.r).toBeGreaterThan(200);
  });
  it("only owners set and remove it, also when the right is lost on the way", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    await call("ana", "patch", `/chats/${chatId}/members/${ids.ben}`, { role: "ADMIN" }).expect(200);
    for (const who of ["ben", "cara"] as const) {
      expect(said(await startPicture(who, chatId, "A.jpg", 100))).toEqual([403, "BUDDY_NOT_ALLOWED"]);
      expect(said(await call(who, "delete", `/chats/${chatId}/picture`))).toEqual([403, "BUDDY_NOT_ALLOWED"]);
    }
    expect((await startPicture("zed", chatId, "A.jpg", 100)).status).toBe(404);
    const one = await direct("ana", "ben");
    expect((await startPicture("ana", one, "A.jpg", 100)).status).toBeGreaterThanOrEqual(400);
    expect(await tenant.buddyFile.count()).toBe(0);
    // Not an owner any more, half way: no further byte, and nothing is put up.
    await owner("ben", chatId);
    const bytes = await photo();
    const { id } = (await startPicture("ben", chatId, "A.jpg", bytes.length).expect(201)).body as BuddyUpload;
    await call("ana", "patch", `/chats/${chatId}/members/${ids.ben}`, { role: "MEMBER" }).expect(200);
    expect(said(await putPart("ben", chatId, id, 1, bytes))).toEqual([403, "BUDDY_NOT_ALLOWED"]);
    await owner("ben", chatId);
    await putPart("ben", chatId, id, 1, bytes).expect(204);
    await call("ana", "patch", `/chats/${chatId}/members/${ids.ben}`, { role: "MEMBER" }).expect(200);
    expect(said(await finish("ben", chatId, id))).toEqual([403, "BUDDY_NOT_ALLOWED"]);
  });
  it("waits while there is no scanner, and is shown to nobody until then", async () => {
    const chatId = await group("ana", ["ben"]);
    await clamd.close();
    const id = await choose("ana", chatId, await photo());
    await quiet();
    expect((await view("ana", chatId)).pictureId).toBeNull();
    expect(await waiting("ana", chatId)).toMatchObject({ id, state: "WAITING" });
    expect(await waiting("ben", chatId)).toBeNull();
    for (const who of ["ana", "ben"] as const) expect((await look(who, chatId, id)).status).toBe(404);
    await clamd.open();
    await scannerIs();
    await checkNow();
    expect((await view("ben", chatId)).pictureId).toBe(id);
  });
  it("refuses what is harmful, no picture, or not allowed here, and the old one stays", async () => {
    const chatId = await group("ana", ["ben"]);
    const old = await putUp("ana", chatId);
    const bad = await choose("ana", chatId, Buffer.concat([await photo(), eicar()]));
    await quiet();
    expect(await waiting("ana", chatId)).toMatchObject({ id: bad, state: "REFUSED", problem: "INFECTED" });
    await choose("ana", chatId, Buffer.from("no picture at all"));
    await quiet();
    expect(await waiting("ana", chatId)).toMatchObject({ state: "REFUSED" });
    // The harmful one went with the next choice.
    expect(await fileRow(bad)).toBeNull();
    expect((await view("ben", chatId)).pictureId).toBe(old);
    for (const name of ["Plan.pdf", "Film.mp4", "Drawing.svg", "Bitmap.bmp"]) expect((await startPicture("ana", chatId, name, 100)).status, name).toBe(422);
    await settings({ filesEnabled: false });
    expect(said(await startPicture("ana", chatId, "A.jpg", 100))).toEqual([403, "BUDDY_FILES_OFF"]);
    // Switching files off takes nothing away.
    await look("ben", chatId, old).expect(200);
  });
  it("replacing deletes the old one, removing goes back to the initials; both are said in the chat", async () => {
    const chatId = await group("ana", ["ben"]);
    const first = await putUp("ana", chatId);
    const second = await putUp("ana", chatId, await photo(600, 600));
    expect([await fileRow(first), (await look("ben", chatId, first)).status, onDisk().length]).toEqual([null, 404, 2]);
    const { body } = await call("ana", "delete", `/chats/${chatId}/picture`).expect(200);
    expect(body.pictureId).toBeNull();
    await call("ana", "delete", `/chats/${chatId}/picture`).expect(200);
    await quiet();
    expect([await fileRow(second), onDisk(), await tenant.buddyBlob.count()]).toEqual([null, [], 0]);
    expect((await notes("ben", chatId)).map((n) => (n.event === "PICTURE" ? n.removed : n.event))).toEqual([false, false, true]);
  });
  it("counts against the space of the workspace", async () => {
    const chatId = await group("ana", ["ben"]);
    await space(1);
    expect(said(await startPicture("ana", chatId, "A.jpg", 2 * 1024 * 1024))[0]).toBeGreaterThanOrEqual(400);
    await putUp("ana", chatId);
    const held = await tenant.buddyBlob.aggregate({ _sum: { bytes: true } });
    expect(Number(held._sum.bytes)).toBeGreaterThan(0);
  });
  it("only people who are in the group now open it: not after leaving, not from outside, not signed out", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    const id = await putUp("ana", chatId);
    await look("cara", chatId, id).expect(200);
    await call("cara", "post", `/chats/${chatId}/leave`, {}).expect(200);
    for (const who of ["cara", "zed", "sup"] as const) expect((await look(who, chatId, id)).status, who).toBe(404);
    expect((await list("cara")).chats.find((c) => c.id === chatId)?.pictureId ?? null).toBeNull();
    expect((await view("cara", chatId)).pictureId).toBeNull();
    // By another chat they are in.
    const other = await group("zed", ["ana"]);
    expect((await look("ana", other, id)).status).toBe(404);
    expect((await anonymously("get", `/chats/${chatId}/picture/${id}/content`)).status).toBe(401);
    expect((await fromOtherWorkspace("get", `/chats/${chatId}/picture/${id}/content`)).status).toBeGreaterThanOrEqual(401);
    await setAccount("ben", "EXTERNAL");
    expect((await look("ben", chatId, id)).status).toBe(403);
  });
  it("two owners at once: the one who chose last counts, whichever check ends first", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    await owner("ben", chatId);
    await clamd.close();
    const [early, late] = [await photo(300, 300), await photo(600, 600)];
    const first = await choose("ana", chatId, early);
    await new Promise((done) => setTimeout(done, 20));
    const second = await choose("ben", chatId, late);
    await quiet();
    // The later one is through first.
    await tenant.buddyFile.updateMany({ where: { chatId }, data: { nextTryAt: null } });
    await tenant.buddyFile.update({ where: { id: first }, data: { nextTryAt: new Date(Date.now() + DAY) }, select: { id: true } });
    await clamd.open();
    await scannerIs();
    await checkAll(ORG);
    await quiet();
    expect([(await view("cara", chatId)).pictureId, (await fileRow(first))?.state]).toEqual([second, "WAITING"]);
    await checkNow();
    expect((await view("cara", chatId)).pictureId).toBe(second);
    expect(await fileRow(first)).toBeNull();
    expect((await tenant.buddyFile.findMany({ where: { chatId } })).map((f) => f.id)).toEqual([second]);
    expect(onDisk()).toHaveLength(2);
  });
  it("really at the same time, again and again: one picture is left, and nothing without an owner", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    await owner("ben", chatId);
    await owner("cara", chatId);
    const bytes = await photo(300, 300);
    await Promise.all((["ana", "ben", "cara"] as const).map((who) => choose(who, chatId, bytes)));
    await quiet();
    await checkNow();
    const { pictureId } = await view("ana", chatId);
    expect((await tenant.buddyFile.findMany({ where: { chatId }, select: { id: true } })).map((f) => f.id)).toEqual([pictureId]);
    expect(onDisk()).toHaveLength(2);
  });
  it("taking it away while a new one is checked: the new one, chosen before that, doesn't come back", async () => {
    const chatId = await group("ana", ["ben"]);
    await owner("ben", chatId);
    clamd.mode = "KEEPS";
    const id = await choose("ana", chatId, await photo());
    await new Promise((done) => setTimeout(done, 20));
    await call("ben", "delete", `/chats/${chatId}/picture`).expect(200);
    clamd.mode = "SCANS";
    clamd.answer();
    await quiet();
    await checkNow();
    expect([(await view("ana", chatId)).pictureId, await fileRow(id), onDisk()]).toEqual([null, null, []]);
  });
  it("whoever is no owner, left, or lost the right to send files during the check puts up nothing; nor in an archived group or one that is gone", async () => {
    const chances: [string, (chatId: number) => Promise<unknown>][] = [
      ["no owner any more", (chatId) => call("ana", "patch", `/chats/${chatId}/members/${ids.ben}`, { role: "MEMBER" }).expect(200)],
      ["taken out", (chatId) => call("ana", "delete", `/chats/${chatId}/members/${ids.ben}`).expect(200)],
      ["account switched off", () => setStatus("ben", "INACTIVE")],
      ["files switched off", () => settings({ filesEnabled: false })],
      ["archived", (chatId) => call("ana", "patch", `/chats/${chatId}`, { archived: true }).expect(200)],
      ["deleted", (chatId) => tenant.buddyChat.update({ where: { id: chatId }, data: { wrappedKey: null }, select: { id: true } })]
    ];
    for (const [name, happens] of chances) {
      await freshFiles();
      const chatId = await group("ana", ["ben", "cara"]);
      await owner("ben", chatId);
      clamd.mode = "KEEPS";
      const id = await choose("ben", chatId, await photo(300, 300));
      await happens(chatId);
      clamd.mode = "SCANS";
      clamd.answer();
      await quiet();
      await checkNow();
      const chat = await tenant.buddyChat.findUniqueOrThrow({ where: { id: chatId }, select: { pictureId: true } });
      expect(chat.pictureId, name).toBeNull();
      if (name === "deleted") await inOrg(() => runBuddyNight(ORG));
      await quiet();
      expect([await fileRow(id), onDisk()], name).toEqual([null, []]);
    }
  }, 60_000);
  it("on legal hold the old picture is kept, closed, and goes when the hold is over", async () => {
    const chatId = await group("ana", ["ben"]);
    const first = await putUp("ana", chatId);
    await hold("ben");
    const second = await putUp("ana", chatId, await photo(300, 300));
    await call("ana", "delete", `/chats/${chatId}/picture`).expect(200);
    await inOrg(() => runBuddyNight(ORG));
    for (const id of [first, second]) {
      expect(await fileRow(id)).toMatchObject({ state: "CLEAN", wrappedKey: expect.any(String) });
      expect((await look("ana", chatId, id)).status).toBe(404);
    }
    await noHolds();
    await inOrg(() => runBuddyNight(ORG));
    await quiet();
    expect([await tenant.buddyFile.count(), onDisk()]).toEqual([0, []]);
  });
  it("stays over the nights while somebody is in the group, and goes once nobody was for as long as messages are kept", async () => {
    await settings({ filesEnabled: true, retentionDays: 30 });
    const chatId = await group("ana", ["ben"]);
    const id = await putUp("ana", chatId);
    await tenant.buddyFile.update({ where: { id }, data: { createdAt: new Date(Date.now() - 90 * DAY), touchedAt: new Date(Date.now() - 90 * DAY) }, select: { id: true } });
    const night = async () => {
      await inOrg(() => runBuddyNight(ORG));
      await quiet();
      return (await fileRow(id)) !== null;
    };
    expect(await night()).toBe(true);
    await tenant.buddyChatMember.updateMany({ where: { chatId }, data: { leftAt: new Date(Date.now() - 29 * DAY) } });
    expect(await night()).toBe(true);
    await tenant.buddyChatMember.updateMany({ where: { chatId }, data: { leftAt: new Date(Date.now() - 31 * DAY) } });
    expect(await night()).toBe(false);
    expect([onDisk(), (await tenant.buddyChat.findUniqueOrThrow({ where: { id: chatId } })).pictureId]).toEqual([[], null]);
  });
  it("goes with the owner who is erased, and stands in their export", async () => {
    const chatId = await group("ana", ["ben"]);
    await owner("ben", chatId);
    const id = await putUp("ben", chatId);
    const { rows } = await inOrg(() => buddyForExport("self", ids.ben));
    expect(rows.filter((r) => r.kind === "Picture for the group").map((r) => r.text)).toEqual(["[File: Team.jpg]"]);
    expect((await inOrg(() => buddyForExport("self", ids.ana))).rows.filter((r) => r.kind === "Picture for the group")).toEqual([]);
    expect(await tenant.$transaction((tx) => buddyEraseItems(tx, ids.ben))).toEqual(["all"]);
    const before = await lastEvent();
    await inOrg(() => tenant.$transaction((tx) => eraseBuddyTx(tx, ids.ben, new Date())));
    await inOrg(() => runBuddyNight(ORG));
    await quiet();
    expect([await fileRow(id), (await view("ana", chatId)).pictureId, onDisk()]).toEqual([null, null, []]);
    expect(await events(chatId, before)).toContain("chat");
  });
  it("harmful after all: closed at once, and the group is back to its initials", async () => {
    const chatId = await group("ana", ["ben"]);
    const id = await putUp("ana", chatId);
    const { blobId } = (await fileRow(id))!;
    await inOrg(() => withdraw(ORG, blobId!));
    await quiet();
    expect([(await view("ben", chatId)).pictureId, (await look("ben", chatId, id)).status, onDisk()]).toEqual([null, 404, []]);
  });
  it("is never in a phone notification or in the text of one", async () => {
    const chatId = await group("ana", ["ben"]);
    const id = await putUp("ana", chatId);
    const { file } = await sentFile("ana", chatId, "Beach.jpg", await photo());
    const { seq } = (await messages("ben", chatId)).messages.at(-1)!;
    const { body } = await call("ben", "get", `/chats/${chatId}/messages/${seq}/notice`);
    expect(JSON.stringify(body)).not.toContain(id);
    expect(file.id).not.toBe(id);
  });
});

describe("who may add people", () => {
  const add = (who: Who, chatId: number, other: Who) => call(who, "post", `/chats/${chatId}/members`, { userIds: [ids[other]] });
  it("is owners and admins, as it was, until an owner changes it", async () => {
    const chatId = await group("ana", ["ben", "cara"]);
    // As every group was before there was a choice.
    expect((await tenant.buddyChat.findUniqueOrThrow({ where: { id: chatId } })).whoCanAdd).toBe("ADMINS");
    await call("ana", "patch", `/chats/${chatId}/members/${ids.ben}`, { role: "ADMIN" }).expect(200);
    const may = async (who: Who) => [(await view(who, chatId)).whoCanAdd, (await view(who, chatId)).can.addPeople];
    expect([await may("ana"), await may("ben"), await may("cara")]).toEqual([["ADMINS", true], ["ADMINS", true], ["ADMINS", false]]);
    expect(said(await add("cara", chatId, "zed"))).toEqual([403, "BUDDY_NOT_ALLOWED"]);

    for (const who of ["ben", "cara"] as const) expect(said(await call(who, "patch", `/chats/${chatId}`, { whoCanAdd: "EVERYONE" }))).toEqual([403, "BUDDY_NOT_ALLOWED"]);
    await call("ana", "patch", `/chats/${chatId}`, { whoCanAdd: "EVERYONE" }).expect(200);
    expect(await may("cara")).toEqual(["EVERYONE", true]);
    await add("cara", chatId, "zed").expect(200);

    await call("ana", "patch", `/chats/${chatId}`, { whoCanAdd: "OWNERS" }).expect(200);
    await call("ana", "patch", `/chats/${chatId}`, { whoCanAdd: "OWNERS" }).expect(200);
    for (const who of ["ben", "cara"] as const) expect(said(await add(who, chatId, "dev")), who).toEqual([403, "BUDDY_NOT_ALLOWED"]);
    await add("ana", chatId, "dev").expect(200);
    expect((await notes("ben", chatId)).filter((n) => n.event === "ADDERS")).toEqual([{ event: "ADDERS", byId: ids.ana, whoCanAdd: "EVERYONE" }, { event: "ADDERS", byId: ids.ana, whoCanAdd: "OWNERS" }]);
  });
  it("gives a member no other right, and none after leaving or in an archived group", async () => {
    const chatId = await group("ana", ["ben", "cara"], { whoCanAdd: "EVERYONE" });
    expect((await view("ben", chatId)).whoCanAdd).toBe("EVERYONE");
    expect(said(await call("ben", "delete", `/chats/${chatId}/members/${ids.cara}`))).toEqual([403, "BUDDY_NOT_ALLOWED"]);
    expect(said(await call("ben", "patch", `/chats/${chatId}/members/${ids.cara}`, { role: "ADMIN" }))).toEqual([403, "BUDDY_NOT_ALLOWED"]);
    // Blocks and accounts as before.
    await contact("zed", "ben", "BLOCK").expect(200);
    expect(said(await add("ben", chatId, "zed"))).toEqual([422, "BUDDY_PERSON_INVALID"]);
    await call("cara", "post", `/chats/${chatId}/leave`, {}).expect(200);
    expect((await add("cara", chatId, "dev")).status).toBeGreaterThanOrEqual(403);
    expect((await view("cara", chatId)).can.addPeople).toBe(false);
    await call("ana", "patch", `/chats/${chatId}`, { archived: true }).expect(200);
    expect((await add("ben", chatId, "dev")).status).toBeGreaterThanOrEqual(400);
    expect((await call("ana", "post", "/groups", { name: "A", userIds: [ids.ben], whoCanAdd: "NOBODY" })).status).toBe(422);
  });
  it("many at once never pass the size of a group", async () => {
    await settings({ maxGroupSize: 4 });
    const chatId = await group("ana", ["ben", "cara"], { whoCanAdd: "EVERYONE" });
    const answers = await Promise.all([add("ana", chatId, "dev"), add("ben", chatId, "zed"), add("cara", chatId, "sup")]);
    expect(answers.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(await tenant.buddyChatMember.count({ where: { chatId, leftAt: null } })).toBe(4);
  });
  it("an owner who takes the right away at the same moment is not overtaken", async () => {
    for (let i = 0; i < 5; i += 1) {
      const chatId = await group("ana", ["ben"], { whoCanAdd: "EVERYONE" });
      const [added] = await Promise.all([add("ben", chatId, "zed"), call("ana", "patch", `/chats/${chatId}`, { whoCanAdd: "OWNERS" }).expect(200)]);
      const events_ = (await notes("ana", chatId)).map((n) => n.event);
      // Whoever was let in was let in before the change.
      if (added.status === 200) expect(events_.indexOf("ADDED")).toBeLessThan(events_.indexOf("ADDERS"));
      else expect(said(added)).toEqual([403, "BUDDY_NOT_ALLOWED"]);
    }
  });
});

describe("a group from a department, a project, or who joined lately", () => {
  const sources = async (who: Who): Promise<BuddyGroupSources> => (await call(who, "get", "/groups/sources").expect(200)).body;
  const from = (who: Who, input: object) => call(who, "post", "/groups/people", input);
  const found = async (who: Who, input: object): Promise<string[]> => {
    const { people, total } = (await from(who, input).expect(200)).body as BuddyGroupPeople;
    expect(total).toBe(people.length);
    return people.map((p) => p.name.split(" ")[0].toLowerCase());
  };
  const put = (who: Who, data: object) => tenant.user.update({ where: { id: ids[who] }, data, select: { id: true } });
  const project = async (name: string, people: Who[], over: object = {}) =>
    (await tenant.project.create({ data: { name, code: `${CODE}${randomUUID().slice(0, 6).toUpperCase()}`, assignments: { create: people.map((who) => ({ userId: ids[who] })) }, ...over } as never, select: { id: true } })).id;
  const DEPARTMENT = `Kitchen ${CODE}`;

  it("a department lists its active employees who can use Buddy Chat, without oneself, by name", async () => {
    for (const who of ["ana", "ben", "cara", "dev", "zed"] as const) await put(who, { department: DEPARTMENT });
    expect((await sources("ana")).departments).toContain(DEPARTMENT);
    const asked = { from: "DEPARTMENT", department: DEPARTMENT };
    expect(await found("ana", asked)).toEqual(["ben", "cara", "dev", "zed"]);
    await setStatus("ben", "INACTIVE");
    await setAccount("cara", "EXTERNAL");
    await denyRole("MANAGER");
    expect(await found("ana", asked)).toEqual(["zed"]);
    expect(await found("ana", { from: "DEPARTMENT", department: "No such department" })).toEqual([]);
  });
  it("a project lists its people to whoever sees the project, and is unknown to everybody else", async () => {
    const mine = await project("Summer menu", ["ana", "ben"]);
    const theirs = await project("Winter menu", ["ben", "cara"]);
    const over = await project("Old menu", ["ana", "ben"], { status: "ARCHIVED" });
    const gone = await project("Lost menu", ["ana", "ben"], { deletedAt: new Date() });
    const names = (await sources("ana")).projects.map((p) => p.id);
    expect(names).toContain(mine);
    for (const id of [theirs, over, gone]) expect(names).not.toContain(id);
    expect(await found("ana", { from: "PROJECT", projectId: mine })).toEqual(["ben"]);
    for (const id of [theirs, over, gone, randomUUID()]) expect(said(await from("ana", { from: "PROJECT", projectId: id }))).toEqual([404, "BUDDY_PROJECT_NOT_FOUND"]);
    expect(await found("sup", { from: "PROJECT", projectId: theirs })).toEqual(["ben", "cara"]);
  });
  it("who joined lately is offered and answered only to whoever sees joining dates, and no date is in the answer", async () => {
    const day = (ago: number) => new Date(new Date(Date.now() - ago * DAY).toISOString().slice(0, 10));
    await put("ben", { joinDate: day(10) });
    await put("cara", { joinDate: day(45) });
    await put("zed", { joinDate: day(80) });
    await put("dev", { joinDate: day(-7) });
    for (const who of ["ana", "dev"] as const) {
      expect((await sources(who)).joinedDays, who).toEqual([]);
      expect(said(await from(who, { from: "JOINED", days: 30 })), who).toEqual([403, "BUDDY_NOT_ALLOWED"]);
    }
    expect((await sources("sup")).joinedDays).toEqual([30, 60, 90]);
    const mine = async (days: number) => (await found("sup", { from: "JOINED", days })).filter((name) => ["ana", "ben", "cara", "dev", "zed"].includes(name));
    expect([await mine(30), await mine(60), await mine(90)]).toEqual([["ben"], ["ben", "cara"], ["ben", "cara", "zed"]]);
    expect((await from("sup", { from: "JOINED", days: 90 })).text).not.toMatch(/join|\d{4}-\d{2}-\d{2}/i);
    for (const days of [1, 365, "30"]) expect((await from("sup", { from: "JOINED", days })).status).toBe(422);
  });
  it("is only for those who may create groups, and shows whom one blocked, and leaves out who blocked without a word", async () => {
    for (const who of ["ben", "cara", "zed"] as const) await put(who, { department: DEPARTMENT });
    await contact("ana", "ben", "BLOCK").expect(200);
    await contact("cara", "ana", "BLOCK").expect(200);
    const asked = { from: "DEPARTMENT", department: DEPARTMENT };
    const { people, total } = (await from("ana", asked).expect(200)).body as BuddyGroupPeople;
    expect([people.map((p) => [p.id, p.relation]), total]).toEqual([[[ids.ben, "BLOCKED"], [ids.zed, "NONE"]], 2]);
    // The list as it came makes a group: nobody in it blocked the caller. By hand, creating asks everything again.
    const create = (userIds: string[]) => call("ana", "post", "/groups", { name: DEPARTMENT, userIds });
    await create(people.map((p) => p.id)).expect(201);
    expect(said(await create([ids.zed, ids.cara]))).toEqual([422, "BUDDY_PERSON_INVALID"]);
    await settings({ groupCreators: "ADMINS" } as never);
    expect((await call("ana", "get", "/groups/sources")).status).toBe(403);
    expect(said(await from("ana", asked))).toEqual([403, "BUDDY_NOT_ALLOWED"]);
  });
  it("a full group and a used up day answer the same, whether the person blocked one or not", async () => {
    await contact("cara", "ana", "BLOCK").expect(200);
    const create = (...who: Who[]) => call("ana", "post", "/groups", { name: "Lunch", userIds: who.map((name) => ids[name]) });
    const { id } = (await create("ben", "dev").expect(201)).body;
    await settings({ maxGroupSize: 3 } as never);
    const add = async (who: Who) => said(await call("ana", "post", `/chats/${id}/members`, { userIds: [ids[who]] }));
    expect([await add("cara"), await add("zed")]).toEqual([[409, "BUDDY_GROUP_FULL"], [409, "BUDDY_GROUP_FULL"]]);
    // A refused try counts too, so nobody can go through the list of people.
    for (let made = 1; made < BUDDY_LIMITS.newGroupsPerDay; made += 1) expect((await create("cara")).status).toBe(422);
    expect([(await create("cara")).status, (await create("zed")).status]).toEqual([429, 429]);
  });
  it("the group stays as it was made when somebody comes to the department later", async () => {
    await put("ben", { department: DEPARTMENT });
    const people = (await from("ana", { from: "DEPARTMENT", department: DEPARTMENT })).body.people as { id: string }[];
    const { id } = (await call("ana", "post", "/groups", { name: "Kitchen", userIds: people.map((p) => p.id) }).expect(201)).body;
    await put("cara", { department: DEPARTMENT });
    await inOrg(() => runBuddyNight(ORG));
    expect((await view("ana", id)).memberCount).toBe(2);
    expect((await upload("ana", id, randomUUID()).catch(() => null))).toBeNull();
  });
});
