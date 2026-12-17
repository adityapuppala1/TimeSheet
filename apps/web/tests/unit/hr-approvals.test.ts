/** Task 9: the HR approvals inbox (pure helpers, api client, and wiring guards; component behaviour is in hr-approval-card.test.ts). */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HR_APPROVAL_ERROR_REFRESH, HR_CHANGE_STATUS_TEXT, HR_CHANGE_STATUS_TONE, HR_REASON_HELP, approvalErrorCode, approvalTabs, expiryLabel, isValidRejectNote } from "../../src/lib/hr-approvals";

const post = vi.fn();
const get = vi.fn();
vi.mock("../../src/services/api", () => ({ api: { post: (...a: unknown[]) => post(...a), get: (...a: unknown[]) => get(...a) } }));

const src = (p: string) => readFileSync(resolve(process.cwd(), "src", p), "utf8");
const counts = { waiting: 2, pending: 5, mine: 1 };

describe("expiryLabel", () => {
  const now = new Date("2026-12-14T10:00:00Z");
  it("counts whole days and says Expired after expiresAt", () => {
    expect(expiryLabel("2026-12-14T18:00:00Z", now)).toBe("Expires today");
    expect(expiryLabel("2026-12-15T12:00:00Z", now)).toBe("Expires in 1 day");
    expect(expiryLabel("2026-12-20T10:00:00Z", now)).toBe("Expires in 6 days");
    expect(expiryLabel("2026-12-14T09:00:00Z", now)).toBe("Expired");
  });
});

describe("approvalTabs", () => {
  it("shows 'Waiting for me' only to a checker, with counts", () => {
    const checker = approvalTabs(counts, true);
    expect(checker.map((t) => t.scope)).toEqual(["waiting", "pending", "mine", "decided"]);
    expect(checker[0]).toMatchObject({ label: "Waiting for me", count: 2 });
    const viewer = approvalTabs(counts, false);
    expect(viewer.map((t) => t.scope)).toEqual(["pending", "mine", "decided"]);
    expect(viewer.find((t) => t.scope === "decided")?.count).toBeNull();
  });
  it("shows no counts before the list has loaded", () => {
    expect(approvalTabs(undefined, true).every((t) => t.count === null)).toBe(true);
  });
});

describe("status and errors", () => {
  it("every status has text and a tone", () => {
    for (const s of ["PENDING", "APPROVED", "REJECTED", "CANCELLED", "EXPIRED"] as const) {
      expect(HR_CHANGE_STATUS_TEXT[s]).toBeTruthy();
      expect(HR_CHANGE_STATUS_TONE[s]).toBeTruthy();
    }
  });
  it("refreshes the list on the stale-request codes", () => {
    for (const c of ["HR_REQUEST_DECIDED", "HR_REQUEST_EXPIRED", "HR_PAYLOAD_CHANGED", "HR_BEFORE_CHANGED", "HR_REQUEST_NOT_FOUND"]) expect(HR_APPROVAL_ERROR_REFRESH.has(c)).toBe(true);
    for (const c of ["HR_REQUEST_BUSY", "HR_KEYS_MISSING", "HR_MAKER_INACTIVE"]) expect(HR_APPROVAL_ERROR_REFRESH.has(c)).toBe(false);
  });
  it("reads the code off an axios error", () => {
    expect(approvalErrorCode({ response: { data: { code: "HR_REQUEST_BUSY" } } })).toBe("HR_REQUEST_BUSY");
    expect(approvalErrorCode(new Error("x"))).toBeNull();
  });
  it("validates the reject note at 3 to 500 characters after trimming", () => {
    expect(isValidRejectNote("  ab ")).toBe(false);
    expect(isValidRejectNote("abc")).toBe(true);
    expect(isValidRejectNote("x".repeat(501))).toBe(false);
  });
  it("warns not to type the value in a reason", () => {
    expect(HR_REASON_HELP).toBe("Don't type the new value here; it is shown to everyone who can see requests.");
  });
});

describe("hrApprovalsApi", () => {
  beforeEach(() => {
    post.mockReset().mockResolvedValue({ data: {} });
    get.mockReset().mockResolvedValue({ data: {} });
  });
  it("approve posts the payloadHash", async () => {
    const { hrApprovalsApi } = await import("../../src/services/hr-api");
    const hash = "a".repeat(64);
    await hrApprovalsApi.approve("id1", hash, "ok");
    expect(post).toHaveBeenCalledWith("/hr/approvals/id1/approve", { payloadHash: hash, note: "ok" });
    await hrApprovalsApi.approve("id1", hash);
    expect(post).toHaveBeenLastCalledWith("/hr/approvals/id1/approve", { payloadHash: hash });
  });
  it("cancel posts the reason when there is one, an empty body otherwise (the API's strict { reason? })", async () => {
    const { hrApprovalsApi } = await import("../../src/services/hr-api");
    await hrApprovalsApi.cancel("id1", "Asked for the wrong field");
    expect(post).toHaveBeenCalledWith("/hr/approvals/id1/cancel", { reason: "Asked for the wrong field" });
    await hrApprovalsApi.cancel("id1");
    expect(post).toHaveBeenLastCalledWith("/hr/approvals/id1/cancel", {});
  });
  it("reveal posts an empty body", async () => {
    const { hrApprovalsApi } = await import("../../src/services/hr-api");
    await hrApprovalsApi.reveal("id1");
    expect(post).toHaveBeenCalledWith("/hr/approvals/id1/reveal", {});
  });
  it("list sends scope and cursor", async () => {
    const { hrApprovalsApi } = await import("../../src/services/hr-api");
    await hrApprovalsApi.list("mine", "c1");
    expect(get).toHaveBeenCalledWith("/hr/approvals", { params: { scope: "mine", cursor: "c1" } });
  });
});

describe("page wiring", () => {
  it("the approvals page no longer says Coming soon and mounts HrApprovalsInbox", () => {
    const page = src("pages/People.tsx");
    const fn = page.slice(page.indexOf("export function PeopleApprovalsPage"), page.indexOf("export function PeopleTemplatesPage"));
    expect(fn).not.toContain("Coming soon");
    expect(fn).toContain("HrApprovalsInbox");
  });
  it("the inbox hands the card's cancel reason to the api client", () => {
    const inbox = src("components/people/HrApprovalsInbox.tsx");
    expect(inbox).toContain("hrApprovalsApi.cancel(r.id, reason)");
    expect(inbox).toContain("onCancel={(reason) => cancel.mutateAsync({ r, reason })}");
  });
  it("the approvals route is not behind RequireHrms (D9: closable after a downgrade or switch-off); the other People pages are", () => {
    const app = src("App.tsx");
    const routeOf = (path: string) => app.split("\n").find((l) => l.includes(`path: "${path}"`)) ?? "";
    expect(routeOf("people/approvals")).toContain("permissions.HR_VIEW");
    expect(routeOf("people/approvals")).not.toContain("RequireHrms");
    expect(routeOf("people")).toContain("RequireHrms");
    // 4a Task 10: the templates editor stays reachable when onboarding is switched off (read-only, D12).
    expect(routeOf("people/templates")).not.toContain("RequireHrms");
  });
  it("the inbox and the settings card both show the HR_DATA_KEYS warning", () => {
    expect(src("lib/hr-approvals.ts")).toContain("HR_DATA_KEYS");
    expect(src("components/people/HrApprovalsInbox.tsx")).toContain("HR_KEYS_WARNING");
    expect(src("pages/settings/HrmsSettingsCard.tsx")).toContain("HR_KEYS_WARNING");
  });
});
