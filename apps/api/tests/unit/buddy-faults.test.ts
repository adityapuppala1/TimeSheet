/** Buddy Chat: somebody who goes away in the middle of an upload is not a fault of the server; every other error is, and is logged by its code only. */
import type { Request, Response } from "express";
import { afterEach, describe, expect, it, vi } from "vitest";
import { buddyFaults } from "../../src/controllers/buddy-chats.controller.js";

afterEach(() => vi.restoreAllMocks());

const reset = () => Object.assign(new Error("aborted: secret words"), { code: "ECONNRESET" });
function pass(error: unknown, readableAborted: boolean) {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const next = vi.fn();
  buddyFaults(error, { readableAborted } as Request, {} as Response, next);
  return { log, answer: next.mock.calls[0][0] as { statusCode: number; code?: string } };
}

describe("a failed request", () => {
  it("is no fault when the sender went away while sending", () => {
    const { log, answer } = pass(reset(), true);
    expect(answer).toMatchObject({ statusCode: 400, code: "BUDDY_CUT_OFF" });
    expect(log).not.toHaveBeenCalled();
  });
  it("is a fault when the lost connection was the server's own", () => {
    const { log, answer } = pass(reset(), false);
    expect(answer).toMatchObject({ statusCode: 500, code: "BUDDY_FAILED" });
    expect(log.mock.calls.flat().join(" ")).toBe("[buddy] a request failed: ECONNRESET");
  });
  it("is a fault when something else broke after the sender went away", () => {
    expect(pass(Object.assign(new Error("x"), { code: "ENOSPC" }), true).answer).toMatchObject({ statusCode: 500 });
  });
});
