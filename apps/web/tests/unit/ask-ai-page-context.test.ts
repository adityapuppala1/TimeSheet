import { describe, expect, it } from "vitest";
import { contextParam, pageContextFrom, parseContextParam, publishedFor } from "../../src/lib/ask-ai-page-context";
import { useAskPageContextStore } from "../../src/store/ask-page-context";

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

describe("project, sprint and person pages publish their record", () => {
  const sprint = { path: "/app/sprints", context: { kind: "sprint" as const, id: "s-1" } };
  it("uses a record published on this path, for each kind", () => {
    expect(pageContextFrom("/app/sprints", "", sprint)).toEqual({ kind: "sprint", id: "s-1" });
    expect(pageContextFrom("/app/projects", "", { path: "/app/projects", context: { kind: "project", id: "p-1" } })).toEqual({ kind: "project", id: "p-1" });
    expect(pageContextFrom("/app/team", "", { path: "/app/team", context: { kind: "person", id: "u-1" } })).toEqual({ kind: "person", id: "u-1" });
    expect(pageContextFrom("/app/attendance/team", "", { path: "/app/attendance/team", context: { kind: "person", id: "u-2" } })).toEqual({ kind: "person", id: "u-2" });
  });
  it("never lets a published record follow the person to another page", () => {
    expect(pageContextFrom("/app/timesheet", "", sprint)).toBeNull();
    expect(publishedFor("/app/sprints/", sprint)).toBeNull();
  });
  it("the URL wins over a published record, and a malformed published id is dropped", () => {
    expect(pageContextFrom("/app/sprints", "?context=project%3Ap-9", sprint)).toEqual({ kind: "project", id: "p-9" });
    expect(publishedFor("/app/sprints", { path: "/app/sprints", context: { kind: "sprint", id: "x' OR 1=1" } })).toBeNull();
    expect(publishedFor("/app/sprints", { path: "/app/sprints", context: { kind: "invoice" as never, id: "s-1" } })).toBeNull();
  });
  it("the store starts empty and holds one published record", () => {
    expect(useAskPageContextStore.getState().published).toBeNull();
    useAskPageContextStore.getState().publish(sprint);
    expect(useAskPageContextStore.getState().published).toEqual(sprint);
    useAskPageContextStore.getState().publish(null);
    expect(useAskPageContextStore.getState().published).toBeNull();
  });
});
