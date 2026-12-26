/** Whose turn it is to send a zip: only somebody who may add it takes one, one for each workspace, and nobody keeps it by sending slowly. Real sockets. */
import express from "express";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { tenantContext } from "../../src/config/tenant-context.js";
import { AppError, errorHandler } from "../../src/middleware/error.js";

const service = vi.hoisted(() => ({ may: vi.fn(), add: vi.fn() }));
vi.mock("../../src/services/hr-hiring/bulk/batches.service.js", () => ({ assertTakesHrResumeZip: service.may, addHrResumeZip: service.add }));
vi.mock("../../src/middleware/hr-shared-rate-limit.js", () => ({ hrRateLimitKey: () => "k", hrSharedRateLimit: () => (_req: unknown, _res: unknown, next: () => void) => next() }));

const { HR_ZIP_RECEIVE_MS, HR_ZIPS_AT_ONCE, hrResumeBatchesRouter } = await import("../../src/controllers/hr-resume-batches.controller.js");

const BATCH = "3f0c2f3e-6f6b-4d0a-9a51-0c7f4a1f7a12";
const HEAD = '--b\r\nContent-Disposition: form-data; name="zip"; filename="a.zip"\r\nContent-Type: application/zip\r\n\r\nPK';
let server: http.Server;
const open: http.ClientRequest[] = [];

beforeAll(async () => {
  const app = express().disable("x-powered-by");
  app.use((req, _res, next) => {
    req.user = { id: String(req.headers["x-user"]), role: "RECRUITER", permissions: [] } as never;
    tenantContext.run({ orgId: String(req.headers["x-org"]), orgSlug: "s", client: {} as never }, () => next());
  });
  app.use("/", hrResumeBatchesRouter([], async () => undefined));
  app.use(errorHandler);
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
});
beforeEach(async () => {
  vi.useRealTimers();
  open.splice(0).forEach((r) => r.destroy());
  service.may.mockReset().mockImplementation(async (actor: { id: string }) => {
    if (actor.id !== "owner") throw new AppError(404, "Gone", { code: "HR_RESUME_BATCH_NOT_FOUND" });
  });
  service.add.mockReset().mockImplementation(async (_a: unknown, _b: unknown, _buf: Buffer, done: () => void) => (done(), { received: true }));
  // The turns of the test before are given back as its connections close.
  await new Promise((resolve) => setTimeout(resolve, 30));
});

interface Answer { status: number; code?: string }
/** Sends the start of a zip; `finish` sends the rest. */
function send(user: string, org: string) {
  const req = http.request({ port: (server.address() as AddressInfo).port, host: "127.0.0.1", method: "POST", path: `/${BATCH}/zip`, headers: { "x-user": user, "x-org": org, "content-type": "multipart/form-data; boundary=b", "transfer-encoding": "chunked" } });
  open.push(req);
  req.on("error", () => undefined);
  const answer = new Promise<Answer>((resolve) => {
    req.on("response", (res) => {
      let text = "";
      res.on("data", (chunk) => (text += String(chunk)));
      res.on("error", () => undefined);
      res.on("end", () => resolve({ status: res.statusCode!, code: (JSON.parse(text) as { code?: string }).code }));
    });
  });
  req.write(HEAD);
  return { answer, finish: () => req.end("\r\n--b--\r\n") };
}
const whole = (user: string, org: string) => {
  const sent = send(user, org);
  sent.finish();
  return sent.answer;
};
const arrived = () => new Promise((resolve) => setTimeout(resolve, 80));

describe("the turn to send a zip", () => {
  it("somebody else's upload is refused before a turn is taken, however slowly they send", async () => {
    const slow = Array.from({ length: HR_ZIPS_AT_ONCE + 1 }, () => send("stranger", "org-1"));
    expect(await Promise.all(slow.map((s) => s.answer))).toEqual(slow.map(() => ({ status: 404, code: "HR_RESUME_BATCH_NOT_FOUND" })));
    expect(await whole("owner", "org-1")).toMatchObject({ status: 200 });
  });

  it("one for each workspace: another workspace is not held up, and there is a total", async () => {
    for (let i = 1; i < HR_ZIPS_AT_ONCE; i++) send("owner", `org-${i}`);
    await arrived();
    expect(await whole("owner", "org-1")).toEqual({ status: 503, code: "HR_DOCUMENT_BUSY" });
    expect(await whole("owner", "org-free")).toMatchObject({ status: 200 });
    send("owner", "org-last");
    await arrived();
    expect(await whole("owner", "org-free")).toEqual({ status: 503, code: "HR_DOCUMENT_BUSY" });
  });

  /** Time moves by hand; waitFor also moves it a little, hence the seconds to spare. */
  async function sendWhileTimeStands() {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const before = vi.getTimerCount();
    const sent = send("owner", "org-1");
    await vi.waitFor(() => expect(vi.getTimerCount()).toBeGreaterThan(before));
    return sent;
  }
  it("a zip still arriving after 90 seconds is stopped, and the next one is taken", async () => {
    await sendWhileTimeStands();
    vi.advanceTimersByTime(HR_ZIP_RECEIVE_MS - 5000);
    vi.useRealTimers();
    expect(await whole("owner", "org-1")).toMatchObject({ status: 503 });
    open[0]!.destroy();
    await arrived();
    const slower = await sendWhileTimeStands();
    vi.advanceTimersByTime(HR_ZIP_RECEIVE_MS);
    expect(await slower.answer).toEqual({ status: 408, code: "HR_RESUME_ZIP_SLOW" });
    vi.useRealTimers();
    await arrived();
    expect(await whole("owner", "org-1")).toMatchObject({ status: 200 });
    expect(service.add).toHaveBeenCalledOnce();
  });

  it("is kept while the zip is unpacked, and given back when that ends or fails", async () => {
    let done = () => {};
    service.add.mockImplementationOnce(async (_a: unknown, _b: unknown, _buf: Buffer, over: () => void) => ((done = over), { received: true }));
    expect(await whole("owner", "org-1")).toMatchObject({ status: 200 });
    expect(await whole("owner", "org-1")).toMatchObject({ status: 503 });
    done();
    service.add.mockRejectedValueOnce(new AppError(422, "bad", { code: "HR_RESUME_ZIP_INVALID" }));
    expect(await whole("owner", "org-1")).toMatchObject({ status: 422 });
    expect(await whole("owner", "org-1")).toMatchObject({ status: 200 });
  });
});
