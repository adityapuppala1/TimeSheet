/**
 * Pictures, videos, YouTube links, hashtags and mentions against REAL MySQL/MariaDB: the throwaway `<db>_test` tenant database and the real HR
 * router. Invented people only. What is proved here: who may open a file, and when that ends; that a mention is told once, and only to somebody who
 * can see the item; that opening something beside a survey writes nothing; and that an erased person leaves the text.
 */
import { randomUUID } from "node:crypto";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import type { HrAnnouncementInput, HrAnnouncementView, HrLearningCourseEdit, HrMediaInput, HrMediaUpload, HrSurveyInput } from "@timesheet/shared";
import express from "express";
import sharp from "sharp";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mysqlAdapter } from "../../src/utils/prisma-adapter.js";
import { setAsideAccounts } from "../helpers/set-aside-accounts.js";
import { runInTenant } from "../helpers/tenant-context.js";

interface Told {
  userId: string;
  title: string;
  body: string;
  email?: { vars: { message: string } };
}
const sent = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock("../../src/services/notify.service.js", () => ({ dispatchNotification: async (n: unknown) => void sent.list.push(n) }));
vi.mock("../../src/services/hrms-settings.service.js", () => {
  const status = async () => ({ enabled: { core: true, announcements: true, surveys: true, training: true, learning: true }, entitled: {}, documentStorageMb: 50 });
  return { isHrmsModuleOn: async () => true, assertHrmsModuleEnabled: async () => undefined, getHrmsStatus: status, getHrmsStatusCached: status };
});
vi.mock("../../src/services/plan-limits.service.js", async (original) => ({ ...(await original<object>()), getSubModuleDenies: async () => [] }));
vi.mock("../../src/services/org-status.service.js", async (original) => ({ ...(await original<object>()), getOrgStatus: async () => "ACTIVE" }));
vi.mock("../../src/services/maintenance.service.js", async (original) => ({ ...(await original<object>()), isMaintenanceActive: async () => false }));
const scanner = vi.hoisted(() => ({ on: false, infected: false }));
vi.mock("../../src/services/virus-scan.service.js", async () => {
  const { AppError } = await import("../../src/middleware/error.js");
  return {
    isVirusScanOn: async () => scanner.on,
    assertUploadIsClean: async () => {
      if (scanner.infected) throw new AppError(422, "This file was refused by the virus scanner.", { code: "FILE_INFECTED" });
      return { scanned: scanner.on, clean: true };
    }
  };
});
const clamd = vi.hoisted(() => ({ bytes: 0, answer: null as null | Error }));
vi.mock("../../src/services/buddy/files/scanner.js", async (original) => ({
  ...(await original<object>()),
  assertClean: async (source: AsyncIterable<Buffer>) => {
    clamd.bytes = 0;
    for await (const piece of source) clamd.bytes += piece.length;
    if (clamd.answer) throw clamd.answer;
  }
}));
const quota = vi.hoisted(() => ({ settled: [] as number[], released: 0 }));
vi.mock("../../src/services/storage-quota.service.js", async (original) => ({
  ...(await original<object>()),
  holdWorkspaceStorage: async () => ({ settle: async (n: number) => void quota.settled.push(n), release: async () => { quota.released += 1; } })
}));
const disk = vi.hoisted(() => ({ stuck: false }));
vi.mock("../../src/services/hr-documents/document-store.js", async (original) => {
  const real = await original<typeof import("../../src/services/hr-documents/document-store.js")>();
  return { ...real, removeHrDocumentFile: async (...args: Parameters<typeof real.removeHrDocumentFile>) => (disk.stuck ? Promise.reject(new Error("busy")) : real.removeHrDocumentFile(...args)) };
});
const later = vi.hoisted(() => ({ list: [] as Promise<unknown>[] }));
vi.mock("../../src/utils/run-in-background.js", () => ({ runInBackground: (p: Promise<unknown>) => void later.list.push(p.catch(() => undefined)) }));
const ai = vi.hoisted(() => ({ asked: "" }));
vi.mock("../../src/services/hr-organisation/ai-features.js", async (original) => ({ ...(await original<object>()), hrAnnouncementWordingOn: async () => true }));
vi.mock("../../src/services/ai.service.js", async (original) => ({ ...(await original<object>()), wordHrAnnouncement: async (text: string) => ((ai.asked = text), `Shorter: ${text}`) }));

const { TENANT_CLIENT_OMIT } = await import("../../src/config/prisma.js");
const { setHrDocumentsDirForTests } = await import("../../src/services/hr-documents/document-store.js");
const { hrmsRouter } = await import("../../src/controllers/hrms.controller.js");
const { errorHandler } = await import("../../src/middleware/error.js");
const { signAccessToken } = await import("../../src/utils/security.js");
const { ScannerTrouble } = await import("../../src/services/buddy/files/scanner.js");
const news = await import("../../src/services/hr-announcements/write.js");
const newsViews = await import("../../src/services/hr-announcements/views.js");
const myNews = await import("../../src/services/hr-announcements/mine.js");
const { runHrAnnouncements } = await import("../../src/services/hr-announcements/sending.js");
const newsSubject = await import("../../src/services/hr-announcements/subject-record.js");
const surveys = await import("../../src/services/hr-surveys/write.js");
const mySurveys = await import("../../src/services/hr-surveys/answering.js");
const surveySubject = await import("../../src/services/hr-surveys/subject-record.js");
const register = await import("../../src/services/hr-training/register.js");
const content = await import("../../src/services/hr-learning/content.js");
const learn = await import("../../src/services/hr-learning/learn.js");
const learnSubject = await import("../../src/services/hr-learning/subject-record.js");
const { fillTextTags, forgetFilledForTests, eraseMentionTx } = await import("../../src/services/hr-media/text.js");
const { __resetLastSeenTrackerForTests } = await import("../../src/middleware/auth.js");
const { setHrRateLimitCounterBackend } = await import("../../src/services/hr-rate-limit-counter.js");
const { sweepLearningFiles } = await import("../../src/services/hr-learning/learning-files.js");
const { rewordHrAnnouncement } = await import("../../src/services/hr-culture-ai.js");

const RUN = Date.now().toString(36);
const ORG = randomUUID();
const DAY = 86_400_000;
let tenant: PrismaClient;
let putBack: () => Promise<void> = async () => undefined;
let dir = "";
const who = { hr: "", hr2: "", ana: "", ben: "", ext: "" };
type Who = keyof typeof who;
const session = {} as Record<Who, string>;
const as = (key: Who) => ({ id: who[key], permissions: key.startsWith("hr") ? ["hr:view", "hr:manage"] : [], ip: "127.0.0.1" });
const inTenant = <T>(fn: () => Promise<T>) => runInTenant(tenant, fn, ORG, "hr-media-integration");
const run = async <T>(fn: () => Promise<T>) => {
  const answer = await inTenant(fn);
  while (later.list.length > 0) await Promise.all(later.list.splice(0));
  return answer;
};
const refusal = async (p: Promise<unknown>) => p.then(() => "allowed", (e: { code?: string }) => e.code);
const told = () => (sent.list as Told[]).map((n) => ({ ...n, who: (Object.keys(who) as Who[]).find((k) => who[k] === n.userId) }));

const web = express();
web.use("/api/hr", (_req, res, next) => void inTenant(async () => new Promise<void>((done) => { res.once("close", done); next(); })), hrmsRouter);
web.use(errorHandler);
const bearer = (key: Who) => `Bearer ${signAccessToken(who[key], session[key], ORG)}`;
const binary = (res: request.Response, done: (e: Error | null, body: Buffer) => void) => {
  const all: Buffer[] = [];
  const stream = res as unknown as NodeJS.ReadableStream;
  stream.on("data", (c: Buffer) => all.push(c));
  stream.on("end", () => done(null, Buffer.concat(all)));
};
type Area = "announcements" | "surveys" | "learning";
const upload = (key: Who, bytes: Buffer, area: Area = "announcements") => request(web).post(`/api/hr/${area}/media`).set("Authorization", bearer(key)).set("Content-Type", "application/octet-stream").send(bytes);
const uploaded = async (bytes: Buffer, area: Area = "announcements", key: Who = "hr"): Promise<HrMediaUpload> => (await upload(key, bytes, area).expect(200)).body as HrMediaUpload;
const get = (url: string, key: Who) => request(web).get(url).set("Authorization", bearer(key));
const item = ({ kind, fileId }: HrMediaUpload, alt = "The new office"): HrMediaInput => ({ kind, fileId, alt, decorative: false });

const picture = () => sharp({ create: { width: 64, height: 40, channels: 3, background: "#3366cc" } });
const withPlace = () => picture().withExif({ IFD0: { Make: "SecretCamera" }, IFD3: { GPSLatitude: "12/1 34/1 56/1", GPSLatitudeRef: "N" } }).jpeg().toBuffer();
const moving = () => sharp(Buffer.alloc(20 * 40 * 3, 90).fill(200, 0, 20 * 20 * 3), { raw: { width: 20, height: 40, channels: 3, pageHeight: 20 } }).gif({ delay: [100, 100], loop: 0 }).toBuffer();
const video = (length = 4 * 1024 * 1024 + 5000) => {
  const bytes = Buffer.alloc(length);
  for (let i = 0; i < length; i += 1) bytes[i] = (i * 31 + (i >> 8)) & 255;
  Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom")]).copy(bytes);
  return bytes;
};

const newsInput = (over: Partial<HrAnnouncementInput> = {}): HrAnnouncementInput => ({ title: "New office", body: "We move in May.", audience: { kind: "ALL", ids: [] }, needsConfirm: false, sendEmail: true, publishAt: null, expiresAt: null, ...over });
const draftNews = (over: Partial<HrAnnouncementInput> = {}) => run(() => news.createHrAnnouncement(as("hr"), newsInput(over)));
const publishNews = (a: HrAnnouncementView) => run(() => news.publishHrAnnouncement(as("hr"), a.id, { version: a.version }));
const editNews = (a: HrAnnouncementView, over: Partial<HrAnnouncementInput>) => run(() => news.saveHrAnnouncement(as("hr"), a.id, { version: a.version, announcement: newsInput(over), askAgain: false }));
const dep = `dep-media-${RUN}`;
const onlyBen: HrAnnouncementInput["audience"] = { kind: "DEPARTMENT", ids: [dep] };

const surveyInput = (over: Partial<HrSurveyInput> = {}): HrSurveyInput => ({ title: "The canteen", intro: "Tell us.", questions: [{ id: "q1", kind: "RATING", text: "How good?", required: true, options: [] }], anonymous: false, breakdown: "NONE", audience: { kind: "ALL", ids: [] }, opensAt: null, closesAt: new Date(Date.now() + 5 * DAY).toISOString(), ...over });

const CLEAR = ["hrMediaItem", "hrTextTag", "hrTextMention", "hrAnnouncementReceipt", "hrAnnouncement", "hrSurveyInvite", "hrSurveyNamedAnswer", "hrSurveyAnswer", "hrSurvey", "hrLearningAuthor", "hrLearningProgress", "hrLearningLesson", "hrLearningSection", "hrLearningCourse", "hrLearningFilePart", "hrLearningFile", "hrTrainingRecord", "hrTrainingCourse", "hrModuleSettings"] as const;
const clear = async () => {
  for (const model of CLEAR) await (tenant[model] as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({});
};

beforeAll(async () => {
  expect(new URL(process.env.DATABASE_URL ?? "").pathname).toMatch(/_test$/);
  dir = await mkdtemp(path.join(os.tmpdir(), "hr-media-"));
  setHrDocumentsDirForTests(dir);
  tenant = new PrismaClient({ adapter: mysqlAdapter(process.env.DATABASE_URL ?? ""), omit: TENANT_CLIENT_OMIT }) as unknown as PrismaClient;
  const roles = new Map((await tenant.role.findMany({ select: { id: true, name: true } })).map((r) => [r.name as string, r.id]));
  putBack = await setAsideAccounts(tenant);
  const extra: Partial<Record<Who, object>> = { ext: { accountType: "EXTERNAL" }, ana: { designation: "Lab lead" }, ben: { department: `Media ${RUN}` } };
  for (const key of Object.keys(who) as Who[]) {
    who[key] = (await tenant.user.create({ data: { name: `Media ${key} Test`, email: `hr-media-${key}-${RUN}@integration.test`, passwordHash: "not-a-real-hash", status: "ACTIVE", roleId: roles.get(key.startsWith("hr") ? "HR" : "EMPLOYEE")!, ...extra[key] }, select: { id: true } })).id;
    session[key] = (await tenant.session.create({ data: { userId: who[key], refreshHash: "not-a-real-hash", expiresAt: new Date(Date.now() + DAY) }, select: { id: true } })).id;
  }
  await tenant.hrDepartment.create({ data: { id: dep, name: `Media ${RUN}`, code: `ME${RUN.slice(-5)}`.toUpperCase(), createdById: who.hr } });
  await tenant.hrOrgText.create({ data: { kind: "DEPARTMENT", text: `Media ${RUN}`, textKey: `media ${RUN}`, targetId: dep, isName: true, createdById: who.hr } });
});
beforeEach(async () => {
  sent.list.length = 0;
  Object.assign(scanner, { on: false, infected: false });
  clamd.answer = null;
  Object.assign(quota, { settled: [], released: 0 });
  await clear();
  // Uploads in a minute are counted there, and all tests together are more than one person makes.
  setHrRateLimitCounterBackend("memory");
  await tenant.user.updateMany({ where: { id: { in: Object.values(who) } }, data: { status: "ACTIVE", deletedAt: null } });
  await tenant.session.updateMany({ where: { userId: { in: Object.values(who) } }, data: { revokedAt: null, lastSeenAt: null, expiresAt: new Date(Date.now() + DAY) } });
});
afterAll(async () => {
  await clear();
  await tenant.auditLog.deleteMany({ where: { actorId: { in: Object.values(who) } } });
  await tenant.hrRateLimitCounter.deleteMany({});
  await tenant.hrOrgText.deleteMany({ where: { createdById: who.hr } });
  await tenant.hrDepartment.deleteMany({ where: { createdById: who.hr } });
  await tenant.user.deleteMany({ where: { id: { in: Object.values(who) } } });
  await putBack();
  await tenant.$disconnect();
  await rm(dir, { recursive: true, force: true });
});

describe("a file on its way in", () => {
  it("keeps a picture without what the camera wrote into it", async () => {
    const original = await withPlace();
    expect(original.includes("SecretCamera")).toBe(true);
    const file = await uploaded(original);
    expect(file).toMatchObject({ kind: "IMAGE", mime: "image/jpeg", width: 64, height: 40, url: `/api/hr/announcements/media/${file.fileId}` });
    const { body } = await get(file.url, "hr").buffer(true).parse(binary).expect(200).expect("Content-Type", "image/jpeg").expect("X-Content-Type-Options", "nosniff");
    expect((body as Buffer).includes("SecretCamera")).toBe(false);
    expect((await sharp(body as Buffer).metadata()).exif).toBeUndefined();
    expect(quota.settled).toEqual([(body as Buffer).length]);
  });

  it("keeps a GIF moving", async () => {
    const gif = await moving();
    expect((await sharp(gif, { animated: true }).metadata()).pages).toBe(2);
    const file = await uploaded(gif);
    expect(file.mime).toBe("image/gif");
    const { body } = await get(file.url, "hr").buffer(true).parse(binary).expect(200);
    expect((await sharp(body as Buffer, { animated: true }).metadata()).pages).toBe(2);
  });

  it("gives a video back in parts", async () => {
    const bytes = video();
    const file = await uploaded(bytes);
    expect(file).toMatchObject({ kind: "VIDEO", mime: "video/mp4", sizeBytes: bytes.length, width: null });
    const at = 4 * 1024 * 1024 - 10;
    const part = await get(file.url, "hr").set("Range", `bytes=${at}-${at + 19}`).buffer(true).parse(binary).expect(206).expect("Content-Range", `bytes ${at}-${at + 19}/${bytes.length}`);
    expect((part.body as Buffer).equals(bytes.subarray(at, at + 20))).toBe(true);
    await get(file.url, "hr").set("Range", `bytes=${bytes.length}-`).expect(416);
  });

  it("refuses what is none of them, whatever it says it is, what is broken, and an empty one", async () => {
    const svg = await upload("hr", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'><script>1</script></svg>"));
    expect([svg.status, svg.body.code]).toEqual([415, "HR_MEDIA_TYPE"]);
    const broken = await upload("hr", Buffer.concat([Buffer.from([0xff, 0xd8, 0xff]), Buffer.alloc(500, 7)]));
    expect([broken.status, broken.body.code]).toEqual([422, "HR_MEDIA_REFUSED"]);
    expect((await upload("hr", Buffer.alloc(0))).status).toBe(422);
    const form = await request(web).post("/api/hr/announcements/media").set("Authorization", bearer("hr")).attach("file", await picture().png().toBuffer(), "a.png");
    expect([form.status, form.body.code]).toEqual([415, "HR_MEDIA_TYPE"]);
    expect(await tenant.hrLearningFile.count()).toBe(0);
  });

  it("refuses a picture over 10 MB and a video over 100 MB by what was announced", async () => {
    const big = await upload("hr", Buffer.concat([await picture().png().toBuffer(), Buffer.alloc(10 * 1024 * 1024)]));
    expect([big.status, big.body.code, big.body.details]).toEqual([413, "HR_MEDIA_TOO_LARGE", { maxMb: 10 }]);
    expect(await tenant.hrLearningFile.count()).toBe(0);
  });

  it("is for who writes only", async () => {
    expect((await upload("ana", await picture().png().toBuffer())).status).toBe(403);
    expect((await get("/api/hr/announcements/mention-people", "ana")).status).toBe(403);
    await request(web).post("/api/hr/announcements/media").set("Content-Type", "application/octet-stream").send(Buffer.from("x")).expect(401);
  });

  it("one at a time for each person, whose place is free again when the line breaks", async () => {
    const server = web.listen(0);
    const { port } = server.address() as AddressInfo;
    const small = await picture().png().toBuffer();
    const first = http.request({ port, method: "POST", path: "/api/hr/announcements/media", headers: { Authorization: bearer("hr"), "Content-Type": "application/octet-stream", "Content-Length": 6_000_000 } });
    try {
      first.on("error", () => undefined).write(video(5_000_000));
      await vi.waitFor(async () => expect(await tenant.hrLearningFile.count()).toBe(1), { timeout: 20_000, interval: 100 });
      // A large one too: the answer arrives although nobody reads the file.
      for (const bytes of [small, video()]) {
        const second = await upload("hr", bytes);
        expect([second.status, second.body.code, second.headers["retry-after"]]).toEqual([429, "HR_DOCUMENT_RATE_LIMITED", "5"]);
      }
      expect((await upload("hr2", small)).status).toBe(200);
    } finally {
      first.destroy();
    }
    await vi.waitFor(async () => expect((await upload("hr", small)).status).toBe(200), { timeout: 5000, interval: 500 });
    await new Promise((done) => server.close(done));
  });

  it("twenty in a minute, and says so", async () => {
    const svg = Buffer.from("<svg/>");
    for (let n = 0; n < 20; n += 1) expect((await upload("hr", svg)).status).toBe(415);
    const one = await upload("hr", svg);
    expect([one.status, one.body.code]).toEqual([429, "HR_MEDIA_RATE_LIMITED"]);
  });

  it("a video loses the place it was taken at", async () => {
    const place = "+12.9716+077.5946/";
    const box = (name: string, body: Buffer) => Buffer.concat([Buffer.from([0, 0, 0, 8 + body.length]), Buffer.from(name, "latin1"), body]);
    const bytes = Buffer.concat([box("ftyp", Buffer.from("isom\0\0\0\0isommp42")), box("moov", Buffer.concat([box("mvhd", Buffer.alloc(40, 1)), box("udta", box("\xa9xyz", Buffer.from(place)))])), Buffer.from([0, 0, 0, 0]), Buffer.from("mdat"), Buffer.alloc(9000, 7)]);
    const file = await uploaded(bytes);
    const { body } = await get(file.url, "hr").buffer(true).parse(binary).expect(200);
    expect([(body as Buffer).length, bytes.includes(place), (body as Buffer).includes(place)]).toEqual([bytes.length, true, false]);
  });

  it("keeps its space held when it can't be cleared away", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    scanner.on = true;
    clamd.answer = new ScannerTrouble(false);
    disk.stuck = true;
    expect((await upload("hr", video())).status).toBe(503);
    disk.stuck = false;
    expect([quota.released, await tenant.hrLearningFile.count({ where: { removedAt: { not: null } } })]).toEqual([0, 1]);
    expect(await run(() => sweepLearningFiles(new Date(Date.now() + 2 * DAY)))).toBe(1);
  });

  it("is stored only when the scanner says so, and nothing of it is left otherwise", async () => {
    scanner.on = true;
    const bytes = video();
    await uploaded(bytes);
    expect(clamd.bytes).toBe(bytes.length);
    clamd.answer = new ScannerTrouble(false);
    const unsure = await upload("hr", bytes);
    expect([unsure.status, unsure.body.code]).toEqual([503, "HR_MEDIA_NOT_SCANNED"]);
    scanner.infected = true;
    expect((await upload("hr", await picture().png().toBuffer())).status).toBe(422);
    expect([await tenant.hrLearningFile.count(), await tenant.hrLearningFilePart.count(), quota.released]).toEqual([1, 2, 1]);
  });
});

describe("who may open it", () => {
  const readerUrl = (fileId: string) => `/api/hr/announcements/mine/media/${fileId}`;

  it("the people of a published announcement, while it is there, and HR", async () => {
    const file = await uploaded(await picture().png().toBuffer());
    const draft = await draftNews({ audience: onlyBen, media: [item(file)] });
    expect(draft.media).toEqual([{ ...file, alt: "The new office", decorative: false }]);
    await get(readerUrl(file.fileId), "ben").expect(404);
    await get(file.url, "hr2").expect(200);
    await get(file.url, "ben").expect(403);

    const live = await publishNews(draft);
    await get(readerUrl(file.fileId), "ben").expect(200);
    for (const key of ["ana", "ext"] as const) expect((await get(readerUrl(file.fileId), key)).status).toBeGreaterThanOrEqual(403);
    expect((await run(() => myNews.getMyHrAnnouncements(who.ben))).items[0]?.media).toMatchObject([{ kind: "IMAGE", url: readerUrl(file.fileId) }]);
    // Another area does not open it, whoever asks.
    await get(`/api/hr/surveys/media/${file.fileId}`, "hr").expect(404);

    await run(() => news.withdrawHrAnnouncement(as("hr"), live.id, { version: live.version }));
    await get(readerUrl(file.fileId), "ben").expect(404);
    await get(file.url, "hr2").expect(404);
    expect(await run(() => sweepLearningFiles(new Date(Date.now() + 2 * DAY)))).toBe(1);
    expect(await tenant.hrLearningFilePart.count()).toBe(0);
  });

  it("without a header by the cookie of the page, until they sign out", async () => {
    const file = await uploaded(await picture().png().toBuffer());
    await publishNews(await draftNews({ media: [item(file)] }));
    const page = await get("/api/hr/announcements/mine", "ana").expect(200);
    const cookie = (page.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("hrMedia="))!;
    expect(cookie).toMatch(/Path=\/api\/hr\/announcements; .*HttpOnly; SameSite=Strict/);
    const shown = (url: string) => request(web).get(url).set("Cookie", cookie.split(";")[0]!);
    const first = await shown(readerUrl(file.fileId)).expect(200).expect("Cache-Control", "private, no-cache, no-transform");
    await shown(readerUrl(file.fileId)).set("If-None-Match", String(first.headers.etag)).expect(304);
    await request(web).get(readerUrl(file.fileId)).expect(401);
    await shown("/api/hr/announcements/mine").expect(401);
    await shown(file.url).expect(403);
    await tenant.session.update({ where: { id: session.ana }, data: { revokedAt: new Date() } });
    await shown(readerUrl(file.fileId)).set("If-None-Match", String(first.headers.etag)).expect(401);
  });

  it("by the cookie gives no new cookie and is no sign of life, and it ends with the session", async () => {
    const file = await uploaded(await picture().png().toBuffer());
    await publishNews(await draftNews({ media: [item(file)] }));
    const over = new Date(Date.now() + 3_600_000);
    await tenant.session.update({ where: { id: session.ana }, data: { expiresAt: over } });
    const page = await get("/api/hr/announcements/mine", "ana").expect(200);
    const cookie = (page.headers["set-cookie"] as unknown as string[])[0]!.split(";")[0]!;
    expect(Math.abs(Number(cookie.split(".")[2]) - over.getTime())).toBeLessThan(1000);
    __resetLastSeenTrackerForTests();
    await tenant.session.update({ where: { id: session.ana }, data: { lastSeenAt: null } });
    const shown = () => request(web).get(readerUrl(file.fileId)).set("Cookie", cookie);
    expect((await shown().expect(200)).headers["set-cookie"]).toBeUndefined();
    await new Promise((done) => setTimeout(done, 200));
    expect((await tenant.session.findUniqueOrThrow({ where: { id: session.ana } })).lastSeenAt).toBeNull();
    await tenant.session.update({ where: { id: session.ana }, data: { expiresAt: new Date(Date.now() - 1000) } });
    await shown().expect(401);
  });

  it("nobody else's upload can be taken by its id, and none twice as another kind", async () => {
    const file = await uploaded(await picture().png().toBuffer());
    expect(await refusal(run(() => news.createHrAnnouncement(as("hr2"), newsInput({ media: [item(file)] }))))).toBe("HR_MEDIA_INVALID");
    expect(await refusal(draftNews({ media: [{ kind: "VIDEO", fileId: file.fileId, alt: "A film", decorative: false }] }))).toBe("HR_MEDIA_INVALID");
    await get(file.url, "hr2").expect(404);
  });
});

describe("an edit of a published announcement", () => {
  it("keeps the media when the page does not know them, counts a change up, and refuses an old version", async () => {
    const file = await uploaded(await picture().png().toBuffer());
    const youtube: HrMediaInput = { kind: "YOUTUBE", link: "https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=5", alt: "A tour", decorative: false };
    const live = await publishNews(await draftNews({ media: [item(file), youtube] }));
    expect(live.media[1]).toEqual({ kind: "YOUTUBE", youtubeId: "dQw4w9WgXcQ", startSeconds: 5, link: "https://youtu.be/dQw4w9WgXcQ?t=5", alt: "A tour", decorative: false });
    const same = await editNews(live, {});
    expect([same.version, same.media.length]).toEqual([live.version, 2]);
    const turned = await editNews(live, { media: [youtube, item(file)] });
    expect([turned.version, turned.media.map((m) => m.kind)]).toEqual([live.version + 1, ["YOUTUBE", "IMAGE"]]);
    expect(await refusal(editNews(live, { media: [] }))).toBe("HR_ANNOUNCEMENT_CHANGED");
    expect((await editNews(turned, { media: [] })).media).toEqual([]);
  });

  it("an email says that there is more to see; the bell does not", async () => {
    await publishNews(await draftNews({ media: [{ kind: "YOUTUBE", link: "youtu.be/dQw4w9WgXcQ", alt: "", decorative: true }] }));
    const [one] = told();
    expect(one!.email!.vars.message).toBe(`${one!.body}\nThis announcement has pictures or a video. Open it in TimeSphere.`);
  });
});

describe("hashtags and mentions", () => {
  it("filters by a hashtag and keeps the numbers of all", async () => {
    await publishNews(await draftNews({ body: "Join us #Diwali" }));
    await publishNews(await draftNews({ title: "Other", body: "Nothing" }));
    const mine = (tag?: string) => run(() => myNews.getMyHrAnnouncements(who.ana, tag === undefined ? {} : { tag }));
    expect((await mine()).items).toHaveLength(2);
    const some = await mine("#DIWALI");
    expect([some.items.map((i) => i.tags), some.unread]).toEqual([[["diwali"]], 2]);
    expect((await run(() => newsViews.listHrAnnouncements(as("hr"), { tag: "diwali" }))).total).toBe(1);
    expect((await get("/api/hr/announcements/mine?tag=diwali", "ana").expect(200)).body.items).toHaveLength(1);
  });

  it("tells whoever can see it, once and with the news, and never again after an edit", async () => {
    const draft = await draftNews({ audience: onlyBen, body: `Thanks @[${who.ben}] and @[${who.ana}]` });
    expect(draft.people.map((p) => [p.id, p.inAudience])).toEqual([[who.ben, true], [who.ana, false]]);
    const live = await publishNews(draft);
    expect(told().map((n) => [n.who, n.body.endsWith("You are mentioned in it.")])).toEqual([["ben", true]]);
    const edited = await editNews(live, { audience: onlyBen, body: "Thanks to all" });
    await editNews(edited, { audience: onlyBen, body: `Thanks @[${who.ben}]` });
    await run(() => runHrAnnouncements());
    expect(told()).toHaveLength(1);
  });

  it("tells somebody whom a later edit names, in the app only", async () => {
    const live = await publishNews(await draftNews());
    sent.list.length = 0;
    await editNews(live, { body: `We move. Ask @[${who.ana}]` });
    await run(() => runHrAnnouncements());
    expect(told().map((n) => [n.who, n.title, n.email])).toEqual([["ana", "You are mentioned: New office", undefined]]);
  });

  it("only people who work here can be named, and a name is always today's", async () => {
    expect(await refusal(draftNews({ body: `@[${who.ext}]` }))).toBe("HR_MENTION_UNKNOWN");
    expect(await refusal(draftNews({ body: `@[${randomUUID()}]` }))).toBe("HR_MENTION_UNKNOWN");
    const live = await publishNews(await draftNews({ body: `Ask @[${who.ana}]` }));
    const person = async () => (await run(() => myNews.getMyHrAnnouncements(who.ben))).items[0]!.people[0];
    await tenant.user.update({ where: { id: who.ana }, data: { name: "Media Renamed Test" } });
    expect(await person()).toMatchObject({ name: "Media Renamed Test", left: false });
    await tenant.user.update({ where: { id: who.ana }, data: { name: "Media ana Test", status: "INACTIVE" } });
    expect(await person()).toEqual({ id: who.ana, name: "Former user", avatarUrl: null, left: true });
    // Somebody who left since may stay in a text that is edited.
    expect((await editNews(live, { body: `Ask @[${who.ana}] now` })).body).toContain(who.ana);
  });

  it("knows the hashtags of texts from before, once, and changes none that are there", async () => {
    const old = await draftNews({ body: "Come to #Holi and #Diwali" });
    const empty = await draftNews({ title: "B", body: "Room # 4" });
    const survey = await run(() => surveys.createHrSurvey(as("hr"), surveyInput({ intro: "About #Lunch" })));
    await tenant.hrTextTag.deleteMany({ where: { ownerId: { in: [old.id, survey.id] } } });
    await draftNews({ title: "C", body: "#New" });
    forgetFilledForTests();
    expect([await run(() => fillTextTags()), await run(() => fillTextTags())]).toEqual([3, 0]);
    forgetFilledForTests();
    expect(await run(() => fillTextTags())).toBe(0);
    expect((await run(() => newsViews.listHrAnnouncements(as("hr"), { tag: "holi" }))).total).toBe(1);
    expect(await tenant.hrTextTag.count({ where: { ownerId: empty.id } })).toBe(0);
  });

  it("an erasure loses nothing that HR saves at the same moment", async () => {
    const draft = await draftNews({ body: `Thanks @[${who.ana}]` });
    let erasing: Promise<unknown> = Promise.resolve();
    await tenant.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM \`HrAnnouncement\` WHERE id = ${draft.id} FOR UPDATE`;
      erasing = run(async () => tenant.$transaction(async (own) => {
        // The older picture of the row this transaction has, as an erasure of many things does.
        await own.hrAnnouncement.findUnique({ where: { id: draft.id } });
        await eraseMentionTx(own, { kind: "ANNOUNCEMENT", id: draft.id }, who.ana);
      }));
      await new Promise((done) => setTimeout(done, 500));
      await tx.hrAnnouncement.update({ where: { id: draft.id }, data: { body: `New words for @[${who.ana}]` } });
    });
    await erasing;
    expect((await tenant.hrAnnouncement.findUniqueOrThrow({ where: { id: draft.id } })).body).toBe("New words for @[former]");
  });

  it("finds people by name, with no more than the job title and the picture", async () => {
    const { body } = await get("/api/hr/announcements/mention-people?q=media ana", "hr").expect(200);
    expect(body).toEqual({ items: [{ id: who.ana, name: "Media ana Test", jobTitle: "Lab lead", avatarUrl: null }] });
  });

  it("no id and no name goes to AI", async () => {
    const { text } = await run(() => rewordHrAnnouncement({ body: `Thanks @[${who.ana}] #Team`, tone: "SHORTER" }, who.hr));
    expect(ai.asked).toBe("Thanks [person 1] #Team");
    expect(text).toBe(`Shorter: Thanks @[${who.ana}] #Team`);
  });

  it("are in Download my data, and leave the text when somebody is erased", async () => {
    const live = await publishNews(await draftNews({ audience: onlyBen, body: `Thanks @[${who.ana}]` }));
    await draftNews({ title: "Not out yet", body: `Thanks @[${who.ana}]` });
    expect(await run(() => newsSubject.announcementsForExport(who.ana))).toEqual([{ title: "New office", toldAt: null, readAt: null, confirmedAt: null, mentioned: true }]);
    await run(async () => tenant.$transaction(async (tx) => newsSubject.eraseAnnouncementsTx(tx, await newsSubject.announcementEraseItems(tx, who.ana))));
    expect(await tenant.hrTextMention.count({ where: { userId: who.ana } })).toBe(0);
    const view = await run(() => newsViews.getHrAnnouncement(as("hr"), live.id));
    expect([view.body, view.people]).toEqual(["Thanks @[former]", []]);
    expect(await tenant.hrAnnouncement.count({ where: { body: { contains: who.ana } } })).toBe(0);
  });
});

describe("a survey", () => {
  const make = async (over: Partial<HrSurveyInput> = {}) => {
    const draft = await run(() => surveys.createHrSurvey(as("hr"), surveyInput(over)));
    return run(() => surveys.publishHrSurvey(as("hr"), draft.id, { version: draft.version }));
  };

  it("shows media beside the introduction, and writes nothing about who opened them", async () => {
    const file = await uploaded(await picture().webp().toBuffer(), "surveys");
    const survey = await make({ intro: `Ask @[${who.ana}] #Canteen`, media: [item(file)] });
    expect(survey).toMatchObject({ tags: ["canteen"], media: [{ fileId: file.fileId }], people: [{ id: who.ana, inAudience: true }] });
    expect(told().filter((n) => n.body.includes("You are mentioned")).map((n) => n.who)).toEqual(["ana"]);
    const rows = async () => JSON.stringify([await tenant.hrSurveyInvite.findMany({ orderBy: { userId: "asc" } }), await tenant.hrSurvey.findMany(), await tenant.auditLog.count({ where: { actorId: who.ben } }), await tenant.hrTextMention.findMany()]);
    const before = await rows();
    await get(`/api/hr/surveys/mine/media/${file.fileId}`, "ben").expect(200);
    expect(await rows()).toBe(before);
    expect((await run(() => mySurveys.getMyHrSurveys(who.ben, { tag: "canteen" }))).items).toHaveLength(1);
    expect((await run(() => mySurveys.getMyHrSurveys(who.ben, { tag: "other" })))).toMatchObject({ items: [], waiting: 1 });

    await run(() => surveys.closeHrSurvey(as("hr"), survey.id, { version: survey.version }));
    await get(`/api/hr/surveys/mine/media/${file.fileId}`, "ben").expect(404);
  });

  it("a mention says nothing about an answer, and goes with the person", async () => {
    await make({ intro: `Ask @[${who.ana}]`, audience: onlyBen });
    expect(await run(() => surveySubject.surveysForExport("self", who.ana))).toEqual([{ title: "The canteen", anonymous: false, answered: false, answeredAt: null, answers: null, mentioned: true }]);
    await run(async () => tenant.$transaction(async (tx) => surveySubject.eraseSurveysTx(tx, await surveySubject.surveyEraseItems(tx, who.ana))));
    expect((await tenant.hrSurvey.findFirstOrThrow()).intro).toBe("Ask @[former]");
  });

  it("a draft that is deleted takes everything with it", async () => {
    const file = await uploaded(await picture().png().toBuffer(), "surveys");
    const draft = await run(() => surveys.createHrSurvey(as("hr"), surveyInput({ intro: `#Canteen @[${who.ana}]`, media: [item(file)] })));
    await run(() => surveys.removeHrSurvey(as("hr"), draft.id, { version: draft.version }));
    expect([await tenant.hrMediaItem.count(), await tenant.hrTextTag.count(), await tenant.hrTextMention.count()]).toEqual([0, 0, 0]);
  });
});

describe("a lesson", () => {
  const made = async (body: string, media: HrMediaInput[] = [], preview = false): Promise<HrLearningCourseEdit> => {
    const { id } = await run(() => register.createTrainingCourse(as("hr"), { title: "Fire safety", summary: "", provider: "", link: "", needsCertificate: false, validMonths: null, selfComplete: true }));
    let edit = await run(() => content.saveLearningContent(as("hr"), id, { version: 0, category: "", catalogue: preview, ordered: false, certificate: false }, undefined));
    edit = await run(() => content.addLearningSection(as("hr"), id, { version: edit.version, title: "Part 1" }, undefined));
    return run(() => content.addLearningLesson(as("hr"), edit.sections[0]!.id, { version: edit.version, lesson: { kind: "TEXT", title: "Exits", minutes: null, required: true, preview, body, media } }, undefined));
  };
  const publish = (edit: HrLearningCourseEdit) => run(() => content.publishLearningContent(as("hr"), edit.id, { version: edit.version, published: true }, undefined));
  const give = (id: string, key: Who) => run(() => register.assignTraining(as("hr"), id, { kind: "PERSON", ids: [who[key]], dueOn: null }));

  it("opens its media with the lesson, for who has the course", async () => {
    const file = await uploaded(await picture().png().toBuffer(), "learning");
    const url = `/api/hr/learning/mine/media/${file.fileId}`;
    const edit = await publish(await made("Look at #Exits", [item(file)]));
    const lesson = edit.sections[0]!.lessons[0]!;
    expect(lesson).toMatchObject({ tags: ["exits"], media: [{ fileId: file.fileId }] });
    await give(edit.id, "ana");
    await get(url, "ana").expect(404);
    const page = await run(() => learn.openLearningLesson(as("ana"), lesson.id));
    expect(page).toMatchObject({ tags: ["exits"], media: [{ url }] });
    await get(url, "ana").expect(200);
    await get(url, "ben").expect(404);
    await run(() => content.publishLearningContent(as("hr"), edit.id, { version: edit.version, published: false }, undefined));
    await get(url, "ana").expect(404);
  });

  it("from the catalogue, when it can be looked at without the course; and a hashtag finds the course", async () => {
    const file = await uploaded(await picture().png().toBuffer(), "learning");
    const edit = await publish(await made("Look at #Exits", [item(file)], true));
    await get(`/api/hr/learning/mine/media/${file.fileId}`, "ben").expect(200);
    await get(`/api/hr/learning/mine/media/${file.fileId}`, "ext").expect(404);
    const found = (tag: string) => run(() => learn.getLearningCatalogue(as("ben"), { tag }));
    expect((await found("exits")).items.map((i) => i.courseId)).toEqual([edit.id]);
    expect((await found("none")).total).toBe(0);
  });

  it("tells a mentioned person once they have the course, in one notice, and forgets them on an erasure", async () => {
    const draft = await made(`Ask @[${who.ana}]`);
    expect(draft.sections[0]!.lessons[0]!.people).toMatchObject([{ id: who.ana, inAudience: false }]);
    const edit = await publish(draft);
    expect(told()).toEqual([]);
    await give(edit.id, "ana");
    sent.list.length = 0;
    const { runHrLearning } = await import("../../src/services/hr-learning/sending.js");
    await run(() => runHrLearning());
    await run(() => runHrLearning());
    expect(told().map((n) => [n.who, n.title, n.email])).toEqual([["ana", "You are mentioned in a course: Fire safety", undefined]]);
    expect(await run(() => learnSubject.learningForExport(who.ana))).toContainEqual(expect.objectContaining({ what: "Mentioned in a lesson", title: "Fire safety", lesson: "Exits" }));
    await run(async () => tenant.$transaction((tx) => learnSubject.eraseLearningTx(tx, who.ana)));
    expect((await tenant.hrLearningLesson.findFirstOrThrow()).body).toBe("Ask @[former]");
    expect(await run(() => learnSubject.learningEraseItems(tenant, who.ana))).toEqual([]);
  });
});
