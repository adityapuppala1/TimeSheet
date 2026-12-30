/** How a change of Private chat ends when the database is crowded (services/buddy/private/rows.ts): tried again, and then said in words a browser can act on. Never a 500. */
import { beforeEach, expect, it, vi } from "vitest";

const db = vi.hoisted(() => ({ $transaction: vi.fn() }));
const announced = vi.hoisted(() => vi.fn());
vi.mock("../../src/config/prisma.js", () => ({ prisma: db }));
vi.mock("../../src/config/tenant-context.js", () => ({ requireTenantContext: () => ({ orgId: "acme" }), tenantContext: { getStore: () => undefined } }));
vi.mock("../../src/services/buddy/live/bus.js", () => ({ announceCommit: announced }));

const { privateTx } = await import("../../src/services/buddy/private/rows.js");
const { errorHandler } = await import("../../src/middleware/error.js");

const lost = () => Object.assign(new Error("Deadlock found"), { code: "P2034" });
const begins = async (work: (tx: object) => Promise<unknown>) => work({});
beforeEach(() => {
  db.$transaction.mockReset();
  announced.mockReset();
});

it("a change that lost against another one is tried again, and told once", async () => {
  db.$transaction.mockRejectedValueOnce(lost()).mockImplementation(begins);
  expect(await privateTx(() => Promise.resolve("done"))).toBe("done");
  expect([db.$transaction.mock.calls.length, announced.mock.calls]).toEqual([2, [["acme"]]]);
});
it("three times, and then it says that the devices are being changed", async () => {
  db.$transaction.mockRejectedValue(lost());
  await expect(privateTx(() => Promise.resolve("done"))).rejects.toMatchObject({ statusCode: 503, code: "BUDDY_BUSY" });
  expect(db.$transaction).toHaveBeenCalledTimes(3);
  expect(announced).not.toHaveBeenCalled();
});
it("without a free connection it does not wait in line again: 503 SERVER_BUSY, without an entry in the error log", async () => {
  db.$transaction.mockRejectedValue(Object.assign(new Error("Unable to start a transaction"), { code: "P2028" }));
  const error = await privateTx(() => Promise.resolve("done")).catch((thrown: unknown) => thrown);
  expect(error).toMatchObject({ statusCode: 503, code: "SERVER_BUSY" });
  expect(db.$transaction).toHaveBeenCalledTimes(1);
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() };
  errorHandler(error, { originalUrl: "/api/buddy/private/devices", method: "POST" } as never, res as never, vi.fn());
  expect(res.status).toHaveBeenCalledWith(503);
  expect(log).not.toHaveBeenCalled();
  log.mockRestore();
});
it("any other fault is not hidden", async () => {
  db.$transaction.mockRejectedValue(new Error("a mistake"));
  await expect(privateTx(() => Promise.resolve("done"))).rejects.toThrow("a mistake");
  expect(db.$transaction).toHaveBeenCalledTimes(1);
});
