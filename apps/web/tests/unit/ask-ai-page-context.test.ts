import { describe, expect, it } from "vitest";
import { contextParam, pageContextFrom, parseContextParam } from "../../src/lib/ask-ai-page-context";

describe("Ask AI page context from the URL", () => {
  it("reads the ticket open in the Tickets drawer", () => {
    expect(pageContextFrom("/app/tickets", "?open=3f2a-uuid")).toEqual({ kind: "ticket", id: "3f2a-uuid" });
  });
  it("is null where no record is on screen", () => {
    expect(pageContextFrom("/app/tickets", "")).toBeNull();
    expect(pageContextFrom("/app/timesheet", "?open=abc")).toBeNull();
  });
  it("round-trips an explicit ?context= and rejects junk", () => {
    expect(parseContextParam(contextParam({ kind: "sprint", id: "s1" }))).toEqual({ kind: "sprint", id: "s1" });
    expect(pageContextFrom("/app/ask-ai", "?context=person%3Au1")).toEqual({ kind: "person", id: "u1" });
    expect(parseContextParam("invoice:1")).toBeNull();
    expect(parseContextParam("ticket:a b")).toBeNull();
    expect(parseContextParam("ticket:")).toBeNull();
  });
});
