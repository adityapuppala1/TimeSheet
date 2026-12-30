/**
 * HRMS phase 8, Task 2 (plan 8 D2-D5, D7): the data access log service against an in-memory AuditLog that EVALUATES the where
 * it is given (tests/helpers/access-log-world.ts), so these pin which rows come back, not the shape of a query.
 *
 * Pinned: the D2 allowlist (nothing outside it, a category narrows and never widens); own=exclude by default; the subject filter
 * (a converted candidate's document opens included, workspace rows left out); names ("Deleted user", a non-person actor's
 * label, "Candidate: ...", "Former candidate"); the range and cursor refusals; paging (newest first, 50 a page, no overlap, a
 * bounded scan when own rows dominate); exactly one hr.access_log_viewed per first page, with filter* keys only; the caller's
 * hrAuditWhere (an HR_ADMIN never sees a reveal about their own pending termination; document rows need
 * hr:documents:sensitive); and NO VALUE ever reaches a row. Invented data only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HR_ACCESS_LOG_PAGE_SIZE, permissions } from "@timesheet/shared";
import { accessLogWorld } from "../helpers/access-log-world.js";

const world = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("../../src/config/prisma.js", () => ({
  prisma: new Proxy({}, { get: (_t, key) => (world.client as Record<string | symbol, unknown>)[key] })
}));

const w = accessLogWorld();
world.client = w.client;

const { listHrAccessLog, HR_ACCESS_LOG_SCAN_CAP } = await import("../../src/services/hr-access-report/access-report.service.js");
const { hrAuditWhere } = await import("../../src/utils/hr-audit-visibility.js");

const HR_ADMIN_PERMS = [
  permissions.HR_VIEW,
  permissions.HR_MANAGE,
  permissions.HR_APPROVE,
  permissions.HR_SENSITIVE_VIEW,
  permissions.HR_DOCUMENTS_SENSITIVE,
  permissions.HR_CONFIG,
  permissions.HR_PAYROLL
] as string[];
const ME = "caller-admin";
const caller = (perms: string[] = HR_ADMIN_PERMS) => ({ id: ME, role: "HR_ADMIN", permissions: perms, ip: "198.51.100.4" });
/** Mid-day UTC, so "today" is 2026-12-15 in any server zone from UTC-11 to UTC+11. */
const NOW = new Date("2026-12-15T12:00:00.000Z");
const list = (query: Record<string, unknown> = {}, who = caller()) => listHrAccessLog(who, query, NOW);
const refusal = async (query: Record<string, unknown>) => {
  try {
    await list(query);
  } catch (error) {
    return error as { statusCode: number; code: string; message: string };
  }
  throw new Error("expected a refusal");
};
const viewedRows = () => w.state.audit.filter((r) => r.action === "hr.access_log_viewed");

beforeEach(() => {
  w.reset();
  w.state.users.push({ id: "asha", name: "Asha Test" }, { id: "ravi", name: "Ravi Test" }, { id: "actor-hr", name: "Meera Test" }, { id: ME, name: "Kiran Test" });
});

describe("the D2 allowlist and the category filter", () => {
  it("shows only the listed actions: a policy view, a retention preview, a payroll changes view and a non-HR row never appear", async () => {
    w.add({ action: "hr.profile_revealed", entity: "EmployeeProfile", entityId: "asha", metadata: { subjectUserId: "asha", field: "pan" } });
    w.add({ action: "hr.policy_viewed", entity: "HrCompanyPolicy", entityId: "p-1", metadata: { policyId: "p-1" } });
    w.add({ action: "hr.retention_previewed", entity: "HrRetentionCase", entityId: "c-1", metadata: { counts: 3 } });
    w.add({ action: "hr.payroll_changes_viewed", entity: "PayrollMonthLock", entityId: "2026-11", metadata: { month: "2026-11" } });
    w.add({ action: "user.updated", entity: "User", entityId: "asha", metadata: { subjectUserId: "asha" } });
    const page = await list();
    expect(page.rows.map((r) => r.label)).toEqual(["Revealed a profile field"]);
    expect(page.rows[0]).toMatchObject({ category: "REVEAL", detail: "PAN", sensitive: false, ownData: false, ip: "203.0.113.7" });
  });

  it("a category narrows to its own actions and can never widen past the allowlist; an unknown category is refused", async () => {
    w.add({ action: "hr.profile_revealed", entity: "EmployeeProfile", entityId: "asha", metadata: { subjectUserId: "asha", field: "bank" } });
    w.add({ action: "hr.payroll_exported", entity: "PayrollReport", entityId: "2026-11", metadata: { month: "2026-11", version: 1, profile: "GENERIC", rows: 12, corrections: false } });
    w.add({ action: "hr.payroll_sensitive_exported", entity: "PayrollReport", entityId: "2026-11", metadata: { month: "2026-11", version: 1, profile: "KEKA", rows: 12 } });
    const payroll = await list({ category: "PAYROLL" });
    expect(payroll.rows.map((r) => r.category)).toEqual(["PAYROLL", "PAYROLL"]);
    expect(payroll.rows.map((r) => r.sensitive)).toEqual([false, true]);
    expect(payroll.rows.map((r) => r.holds)).toEqual([null, "BANK_PAN"]);
    expect(payroll.rows[1]).toMatchObject({ label: "Downloaded a payroll file with bank and PAN", subject: { kind: "workspace", rows: 12 }, detail: "November 2026 · Keka · version 1" });
    // The where narrows inside the allowlist: action IN (the payroll actions) only.
    const actionClause = JSON.stringify(w.state.reads.at(-1));
    expect(actionClause).toContain('"in":["hr.payroll_exported","hr.payroll_sensitive_exported","hr.payroll_fnf_exported","hr.payroll_pay_exported","hr.payroll_benefits_exported","hr.salary_compared","hr.salary_file_made","hr.salary_file_numbers"]');
    for (const bad of ["POLICY", "hr.policy_viewed", "reveal"]) {
      const error = await refusal({ category: bad });
      expect(error.statusCode, bad).toBe(422);
      expect(error.code, bad).toBe("HR_ACCESS_LOG_INVALID");
      expect(error.message).not.toContain(bad);
    }
  });
});

describe("what a row shows was opened", () => {
  it("pay has its own mark: it is neither bank nor PAN", async () => {
    w.add({ action: "hr.pay_viewed", entity: "User", entityId: "asha", metadata: { subjectUserId: "asha" } });
    w.add({ action: "hr.pay_review_viewed", entity: "HrPayRound", entityId: "r-1", metadata: { rows: 3 } });
    w.add({ action: "hr.pay_review_exported", entity: "HrPayRound", entityId: "r-1", metadata: { rows: 3 } });
    w.add({ action: "hr.payroll_pay_exported", entity: "PayrollReport", entityId: "2026-11", metadata: { month: "2026-11", version: 1, profile: "KEKA", rows: 12 } });
    const { rows } = await list({}, caller([...HR_ADMIN_PERMS, permissions.HR_PAY]));
    expect(rows.map((r) => [r.sensitive, r.holds])).toEqual(Array(4).fill([true, "PAY"]));
  });
});

describe("own data (D3)", () => {
  it("leaves out rows where the actor is the subject by default, and marks them '(their own data)' with own=include", async () => {
    w.add({ action: "hr.data_exported", actorId: "asha", entityId: "asha", metadata: { subjectUserId: "asha", edition: "self", format: "pdf" } });
    w.add({ action: "hr.data_exported", actorId: "actor-hr", entityId: "asha", metadata: { subjectUserId: "asha", edition: "hr", format: "json" } });
    // The subject id compares case-insensitively (the id column's collation).
    w.add({ action: "hr.profile_revealed", actorId: "RAVI", entity: "EmployeeProfile", entityId: "ravi", metadata: { subjectUserId: "ravi", field: "uan" } });
    const byDefault = await list();
    expect(byDefault.rows.map((r) => [r.actor.name, r.detail, r.ownData])).toEqual([["Meera Test", "HR copy · JSON", false]]);
    const all = await list({ own: "include" });
    expect(all.rows.map((r) => [r.detail, r.ownData])).toEqual([
      ["Their own copy · PDF", true],
      ["HR copy · JSON", false],
      ["UAN", true]
    ]);
  });
});

describe("the subject and actor filters (D4)", () => {
  beforeEach(() => {
    w.state.preJoiners.push({ id: "pj-1", name: "Asha Candidate", erasedAt: null, userId: "asha" }, { id: "pj-2", name: "Former candidate", erasedAt: new Date("2026-06-01"), userId: null }, { id: "pj-3", name: "Ravi Candidate", erasedAt: null, userId: null });
    w.state.documents.push({ id: "doc-a", typeId: "t-pan" }, { id: "doc-p", typeId: "t-offer" });
    w.state.documentTypes.push({ id: "t-pan", name: "PAN card" }, { id: "t-offer", name: "Offer letter" });
  });

  it("matches metadata.subjectUserId and a converted candidate's document opens, and leaves workspace and log rows out", async () => {
    w.add({ action: "hr.profile_revealed", entity: "EmployeeProfile", entityId: "asha", metadata: { subjectUserId: "asha", field: "pan" } });
    w.add({ action: "hr.profile_revealed", entity: "EmployeeProfile", entityId: "ravi", metadata: { subjectUserId: "ravi", field: "pan" } });
    w.add({ action: "hr.document_viewed", entity: "HrDocument", entityId: "doc-a", metadata: { subjectUserId: "asha", documentId: "doc-a" } });
    w.add({ action: "hr.document_viewed", entity: "HrDocument", entityId: "doc-p", metadata: { preJoinerId: "pj-1", documentId: "doc-p" } });
    w.add({ action: "hr.payroll_fnf_exported", entity: "PayrollReport", entityId: "2026-11", metadata: { month: "2026-11", rows: 2 } });
    w.add({ action: "hr.access_log_viewed", entity: "HrAccessLog", metadata: { from: "2026-11-01", to: "2026-11-30", category: "ALL", own: "exclude", filterSubjectUserId: "asha" } });
    const page = await list({ subjectUserId: "asha" });
    expect(page.rows.map((r) => [r.label, r.detail])).toEqual([
      ["Revealed a profile field", "PAN"],
      ["Opened an HR document", "PAN card"],
      ["Opened an HR document", "Offer letter"]
    ]);
    // The converted candidate's document is shown as the person they became.
    expect(page.rows[2].subject).toEqual({ kind: "person", userId: "asha", name: "Asha Test", linkable: true });
  });

  it("filters by actor", async () => {
    w.add({ action: "hr.profile_revealed", actorId: "actor-hr", entity: "EmployeeProfile", entityId: "asha", metadata: { subjectUserId: "asha", field: "pan" } });
    w.add({ action: "hr.profile_revealed", actorId: "ravi", entity: "EmployeeProfile", entityId: "asha", metadata: { subjectUserId: "asha", field: "uan" } });
    const page = await list({ actorId: "ravi" });
    expect(page.rows.map((r) => r.detail)).toEqual(["UAN"]);
  });

  it("names: Deleted user, a non-person actor's label, Candidate, Former candidate, Deleted document, Whole workspace", async () => {
    w.add({ action: "hr.profile_revealed", actorId: null, entity: "EmployeeProfile", entityId: "gone", metadata: { subjectUserId: "gone-user", field: "legalName" } });
    w.add({ action: "hr.transfer_exported", actorId: null, actorType: "SYSTEM", actorLabel: "email-intake", entity: "Workspace", entityId: "attendance", metadata: { dataset: "attendance" } });
    w.add({ action: "hr.document_viewed", entity: "HrDocument", entityId: "doc-x", metadata: { preJoinerId: "pj-2", documentId: "doc-x" } });
    w.add({ action: "hr.document_viewed", entity: "HrDocument", entityId: "doc-p", metadata: { preJoinerId: "pj-3", documentId: "doc-p" } });
    const page = await list();
    expect(page.rows.map((r) => [r.actor, r.subject, r.detail])).toEqual([
      [{ userId: null, name: "Deleted user" }, { kind: "person", userId: "gone-user", name: "Deleted user", linkable: false }, "Legal name"],
      [{ userId: null, name: "email-intake" }, { kind: "workspace", rows: null }, "Attendance"],
      [{ userId: "actor-hr", name: "Meera Test" }, { kind: "candidate", name: "Former candidate" }, "Deleted document"],
      [{ userId: "actor-hr", name: "Meera Test" }, { kind: "candidate", name: "Ravi Candidate" }, "Offer letter"]
    ]);
  });

  it("a bad person id in a filter is refused with fixed copy that never quotes it", async () => {
    const error = await refusal({ subjectUserId: "x' OR 1=1 --" });
    expect(error).toMatchObject({ statusCode: 422, code: "HR_ACCESS_LOG_INVALID" });
    expect(error.message).not.toContain("OR 1=1");
  });
});

describe("the range (D4)", () => {
  it("defaults to the last 30 days ending today (server zone) and says so", async () => {
    const page = await list();
    expect(page).toMatchObject({ from: "2026-11-16", to: "2026-12-15" });
  });

  it("refuses a start after the end, more than 366 days, a non-date or a non-day, with one fixed message", async () => {
    for (const query of [
      { from: "2026-12-10", to: "2026-12-01" },
      { from: "2025-12-14", to: "2026-12-15" },
      { from: "2026-02-30" },
      { to: "15/12/2026" },
      { from: ["2026-12-01", "2026-12-02"] }
    ]) {
      const error = await refusal(query);
      expect(error, JSON.stringify(query)).toMatchObject({ statusCode: 422, code: "HR_ACCESS_LOG_RANGE_INVALID", message: "Choose dates no more than a year apart, with the start date first." });
    }
    // 366 days, both ends included, is allowed; one end alone fills the other.
    expect(await list({ from: "2025-12-15", to: "2026-12-15" })).toMatchObject({ from: "2025-12-15", to: "2026-12-15" });
    expect(await list({ to: "2026-06-30" })).toMatchObject({ from: "2026-06-01", to: "2026-06-30" });
    expect(await list({ from: "2026-12-01" })).toMatchObject({ from: "2026-12-01", to: "2026-12-15" });
  });

  it("only rows inside the range come back", async () => {
    w.add({ action: "hr.profile_revealed", entity: "EmployeeProfile", metadata: { subjectUserId: "asha", field: "pan" }, createdAt: new Date("2026-12-05T12:00:00Z") });
    w.add({ action: "hr.profile_revealed", entity: "EmployeeProfile", metadata: { subjectUserId: "asha", field: "uan" }, createdAt: new Date("2026-10-05T12:00:00Z") });
    expect((await list({ from: "2026-12-01", to: "2026-12-10" })).rows.map((r) => r.detail)).toEqual(["PAN"]);
    expect((await list({ from: "2026-10-01", to: "2026-10-10" })).rows.map((r) => r.detail)).toEqual(["UAN"]);
  });
});

describe("paging and the cursor (D4)", () => {
  it("50 a page, newest first, no overlap, then the last page with no cursor; turning pages writes no further log row", async () => {
    for (let i = 0; i < 120; i++) w.add({ action: "hr.profile_revealed", entity: "EmployeeProfile", metadata: { subjectUserId: "asha", field: "pan" } });
    const first = await list({ category: "REVEAL" });
    expect(first.rows).toHaveLength(HR_ACCESS_LOG_PAGE_SIZE);
    expect(first.nextCursor).toMatch(/^[A-Za-z0-9_-]+$/);
    const second = await list({ category: "REVEAL", cursor: first.nextCursor });
    const third = await list({ category: "REVEAL", cursor: second.nextCursor });
    expect(second.rows).toHaveLength(50);
    expect(third.rows).toHaveLength(20);
    expect(third.nextCursor).toBeNull();
    const keys = [...first.rows, ...second.rows, ...third.rows].map((r) => r.key);
    expect(new Set(keys).size).toBe(120);
    const times = [...first.rows, ...second.rows, ...third.rows].map((r) => Date.parse(r.at));
    expect([...times].sort((a, b) => b - a)).toEqual(times);
    expect(viewedRows()).toHaveLength(1);
  });

  it("a malformed or tampered cursor is 422 HR_ACCESS_LOG_CURSOR_INVALID", async () => {
    const forged = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
    for (const cursor of ["abc", forged({ t: "not a date", i: "x" }), forged({ t: "2026-12-01T00:00:00.000Z" }), forged({ t: "2026-12-01T00:00:00.000Z", i: "a b" }), forged([1, 2]), "a".repeat(401), "bad cursor!"]) {
      const error = await refusal({ cursor });
      expect(error, cursor).toMatchObject({ statusCode: 422, code: "HR_ACCESS_LOG_CURSOR_INVALID", message: "This page link has expired. Start again from the first page." });
    }
    expect(viewedRows()).toHaveLength(0);
  });

  it("when own rows fill the scan, the page is short (even empty) and still has a cursor; the next page goes on past them", async () => {
    w.add({ action: "hr.profile_revealed", actorId: "actor-hr", entity: "EmployeeProfile", metadata: { subjectUserId: "asha", field: "bank" }, createdAt: new Date("2026-12-01T00:00:00Z") });
    for (let i = 0; i < HR_ACCESS_LOG_SCAN_CAP + 100; i++) w.add({ action: "hr.data_exported", actorId: "ravi", metadata: { subjectUserId: "ravi", edition: "self", format: "json" } });
    const first = await list({ category: "EXPORT" });
    expect(first.rows).toHaveLength(0);
    expect(first.nextCursor).not.toBeNull();
    const second = await list({ cursor: first.nextCursor });
    expect(second.rows.map((r) => r.detail)).toEqual(["Bank account"]);
    expect(second.nextCursor).toBeNull();
  });
});

describe("the log records its own use (D7)", () => {
  it("one hr.access_log_viewed per first page, with the range, the filters as filter* keys, the caller and the IP", async () => {
    await list({ from: "2026-12-01", to: "2026-12-14", actorId: "ravi", subjectUserId: "asha", category: "REVEAL", own: "include" });
    expect(viewedRows()).toHaveLength(1);
    const row = viewedRows()[0];
    expect(row).toMatchObject({ actorId: ME, entity: "HrAccessLog", ipAddress: "198.51.100.4" });
    expect(row.metadata).toEqual({ from: "2026-12-01", to: "2026-12-14", category: "REVEAL", own: "include", filterActorId: "ravi", filterSubjectUserId: "asha" });
    // Never subjectUserId: the own-row rule and the log's subject filter would read a filter as an access to that person.
    expect(Object.keys(row.metadata!)).not.toContain("subjectUserId");
    await list();
    expect(viewedRows()[1].metadata).toEqual({ from: "2026-11-16", to: "2026-12-15", category: "ALL", own: "exclude" });
  });

  it("the log shows its own rows: who looked, the range as the detail, no subject", async () => {
    w.add({ action: "hr.access_log_viewed", actorId: "actor-hr", entity: "HrAccessLog", metadata: { from: "2026-12-01", to: "2026-12-14", category: "ALL", own: "exclude", filterSubjectUserId: "asha" } });
    w.add({ action: "hr.access_log_exported", actorId: "actor-hr", entity: "HrAccessLog", metadata: { from: "2026-12-01", to: "2026-12-14", category: "ALL", own: "exclude", rows: 12, sha256: "a".repeat(64) } });
    const page = await list({ category: "LOG" });
    expect(page.rows.map((r) => [r.label, r.subject, r.detail])).toEqual([
      ["Looked at this log", { kind: "none" }, "1 Dec 2026 to 14 Dec 2026"],
      ["Downloaded this log", { kind: "none" }, "1 Dec 2026 to 14 Dec 2026 · 12 rows"]
    ]);
    expect(JSON.stringify(page)).not.toContain("aaaaaaaa");
  });
});

describe("visibility inside the log (D5)", () => {
  it("ANDs in the caller's hrAuditWhere (keys, id, own refs) in the database query", async () => {
    w.state.exits.push({ id: "exit-me", userId: ME });
    await list();
    const where = JSON.stringify(w.state.reads.at(-1));
    expect(where).toContain(JSON.stringify(hrAuditWhere(HR_ADMIN_PERMS, ME, { exitIds: ["exit-me"], retentionCaseIds: [], hiddenDocumentIds: [], backgroundCheckIds: [] })));
  });

  it("an HR_ADMIN never sees a reveal about a pending termination of themselves, and does see the same row about someone else", async () => {
    w.add({ action: "hr.change_revealed", entity: "HrChangeRequest", entityId: "req-me", metadata: { requestId: "req-me", kind: "EXIT_INITIATE", field: "lastWorkingDate", subjectUserId: ME } });
    w.add({ action: "hr.change_revealed", entity: "HrChangeRequest", entityId: "req-asha", metadata: { requestId: "req-asha", kind: "EXIT_INITIATE", field: "lastWorkingDate", subjectUserId: "asha" } });
    const page = await list({ own: "include" });
    expect(page.rows.map((r) => [r.subject.kind === "person" ? r.subject.name : null, r.detail])).toEqual([["Asha Test", "Exit started by HR"]]);
  });

  it("document opens need hr:documents:sensitive", async () => {
    w.state.documents.push({ id: "doc-a", typeId: "t-pan" });
    w.state.documentTypes.push({ id: "t-pan", name: "PAN card" });
    w.add({ action: "hr.document_viewed", entity: "HrDocument", entityId: "doc-a", metadata: { subjectUserId: "asha", documentId: "doc-a" } });
    expect((await list()).rows).toHaveLength(1);
    expect((await list({}, caller(HR_ADMIN_PERMS.filter((p) => p !== permissions.HR_DOCUMENTS_SENSITIVE)))).rows).toHaveLength(0);
  });
});

describe("no value, free text or shown id ever reaches a row (D3)", () => {
  it("drops extra metadata, unknown fields, unknown datasets and bad months; the detail comes only from fixed label maps", async () => {
    w.add({ action: "hr.profile_revealed", entity: "EmployeeProfile", entityId: "asha", metadata: { subjectUserId: "asha", field: "bank", value: "1234-5678-9012" } });
    w.add({ action: "hr.profile_revealed", entity: "EmployeeProfile", entityId: "asha", metadata: { subjectUserId: "asha", field: "secretField" } });
    w.add({ action: "hr.change_revealed", entity: "HrChangeRequest", entityId: "req-1", metadata: { requestId: "req-1", kind: "PROFILE_SENSITIVE", field: "bank", subjectUserId: "asha", after: "HDFC0001234" } });
    w.add({ action: "hr.change_revealed", entity: "HrChangeRequest", entityId: "req-2", metadata: { requestId: "req-2", kind: "DOCUMENT_PURGE", field: "doc-secret-id", subjectUserId: "asha" } });
    w.add({ action: "hr.change_revealed", entity: "HrChangeRequest", entityId: "req-3", metadata: { requestId: "req-3", kind: "PAYROLL_REOPEN", field: "2026-11" } });
    w.add({ action: "hr.transfer_exported", entity: "Workspace", entityId: "x", metadata: { dataset: "=HYPERLINK(evil)" } });
    w.add({ action: "hr.payroll_exported", entity: "PayrollReport", entityId: "x", metadata: { month: "2026-13", version: "two", profile: "EVIL", rows: -1, corrections: "yes", exportSha256: "f".repeat(64) } });
    w.add({ action: "hr.data_exported", entityId: "asha", metadata: { subjectUserId: "asha", edition: "everything", format: "xml", note: "private note" } });
    const page = await list();
    const json = JSON.stringify(page);
    for (const secret of ["1234", "HDFC", "secretField", "doc-secret-id", "HYPERLINK", "EVIL", "two", "ffffffff", "private note", "xml", "everything", "req-1"]) {
      expect(json, secret).not.toContain(secret);
    }
    expect(page.rows.map((r) => r.detail)).toEqual([
      "Bank account",
      null,
      "Profile change · Bank account",
      "Document purge",
      "Payroll month re-open",
      null,
      null,
      null
    ]);
    // A workspace-scope request counts as the whole workspace; a negative row count is no count.
    expect(page.rows[4].subject).toEqual({ kind: "workspace", rows: null });
    expect(page.rows[6].subject).toEqual({ kind: "workspace", rows: null });
    // The React key is opaque: not the audit row's id.
    for (const row of page.rows) expect(w.state.audit.some((a) => a.id === row.key)).toBe(false);
  });
});

describe("gap fix A1: the device", () => {
  it("shows the recorded user agent decoded on the server, never raw; no user agent reads as null", async () => {
    w.add({
      action: "hr.profile_revealed",
      entity: "EmployeeProfile",
      entityId: "asha",
      metadata: { subjectUserId: "asha", field: "pan" },
      userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    });
    w.add({ action: "hr.profile_revealed", entity: "EmployeeProfile", entityId: "ravi", metadata: { subjectUserId: "ravi", field: "pan" }, userAgent: "curl/8.4.0" });
    w.add({ action: "hr.profile_revealed", entity: "EmployeeProfile", entityId: "ravi", metadata: { subjectUserId: "ravi", field: "uan" } });
    const page = await list();
    expect(page.rows.map((r) => r.device)).toEqual(["Chrome on Windows 10/11", "Unknown device", null]);
    expect(JSON.stringify(page)).not.toContain("Mozilla");
    expect(JSON.stringify(page)).not.toContain("curl");
  });
});

describe("gap fix A2: opened records", () => {
  beforeEach(() => {
    w.state.preJoiners.push({ id: "pj-1", name: "Asha Candidate", erasedAt: null, userId: "asha" }, { id: "pj-3", name: "Ravi Candidate", erasedAt: null, userId: null });
  });

  it("lists the person page, candidate and exit opens under VIEW, with their own labels and whose data", async () => {
    w.add({ action: "hr.profile_viewed", entity: "EmployeeProfile", entityId: "asha", metadata: { subjectUserId: "asha" } });
    w.add({ action: "hr.pre_joiner_viewed", entity: "HrPreJoiner", entityId: "pj-3", metadata: { preJoinerId: "pj-3" } });
    w.add({ action: "hr.exit_viewed", entity: "HrExit", entityId: "exit-r", metadata: { exitId: "exit-r", subjectUserId: "ravi", interview: true } });
    w.add({ action: "hr.exit_viewed", entity: "HrExit", entityId: "exit-a", metadata: { exitId: "exit-a", subjectUserId: "asha", interview: false } });
    w.add({ action: "hr.profile_revealed", entity: "EmployeeProfile", entityId: "asha", metadata: { subjectUserId: "asha", field: "pan" } });
    const page = await list({ category: "VIEW" });
    expect(page.rows.map((r) => [r.category, r.label, r.subject.kind === "person" || r.subject.kind === "candidate" ? r.subject.name : r.subject.kind, r.detail])).toEqual([
      ["VIEW", "Opened a person's HR profile", "Asha Test", null],
      ["VIEW", "Opened a candidate's details", "Ravi Candidate", null],
      ["VIEW", "Opened an exit record", "Ravi Test", "Including the exit interview"],
      ["VIEW", "Opened an exit record", "Asha Test", null]
    ]);
    expect(page.rows[1].subject).toEqual({ kind: "candidate", name: "Ravi Candidate" });
  });

  it("the subject filter finds a converted candidate's opened details too", async () => {
    w.add({ action: "hr.pre_joiner_viewed", entity: "HrPreJoiner", entityId: "pj-1", metadata: { preJoinerId: "pj-1" } });
    w.add({ action: "hr.pre_joiner_viewed", entity: "HrPreJoiner", entityId: "pj-3", metadata: { preJoinerId: "pj-3" } });
    const page = await list({ subjectUserId: "asha" });
    expect(page.rows.map((r) => [r.label, r.subject])).toEqual([["Opened a candidate's details", { kind: "person", userId: "asha", name: "Asha Test", linkable: true }]]);
  });

  it("Lane C3: a candidate export shows its candidate (or the person they became) and says 'Candidate copy'; the subject filter finds it", async () => {
    w.add({ action: "hr.data_exported", entity: "HrPreJoiner", entityId: "pj-3", metadata: { preJoinerId: "pj-3", edition: "candidate", format: "pdf" } });
    w.add({ action: "hr.data_exported", entity: "HrPreJoiner", entityId: "pj-1", metadata: { preJoinerId: "pj-1", edition: "candidate", format: "json" } });
    w.add({ action: "hr.data_exported", entityId: "ravi", metadata: { subjectUserId: "ravi", edition: "hr", format: "json" } });
    const page = await list({ category: "EXPORT" });
    expect(page.rows.map((r) => [r.label, r.subject, r.detail])).toEqual([
      ["Downloaded HR data", { kind: "candidate", name: "Ravi Candidate" }, "Candidate copy · PDF"],
      ["Downloaded HR data", { kind: "person", userId: "asha", name: "Asha Test", linkable: true }, "Candidate copy · JSON"],
      ["Downloaded HR data", { kind: "person", userId: "ravi", name: "Ravi Test", linkable: true }, "HR copy · JSON"]
    ]);
    const asha = await list({ subjectUserId: "asha" });
    expect(asha.rows.map((r) => r.detail)).toEqual(["Candidate copy · JSON"]);
  });
});

describe("gap fix A4: rows about the caller's own data are hidden from the caller", () => {
  it("hides every row whose subject is the caller (by user id or a converted candidate record), in the database query, for own=include too", async () => {
    w.state.preJoiners.push({ id: "pj-me", name: "Kiran Candidate", erasedAt: null, userId: ME });
    w.add({ action: "hr.profile_revealed", entity: "EmployeeProfile", entityId: ME, metadata: { subjectUserId: ME, field: "bank" } });
    w.add({ action: "hr.profile_viewed", entity: "EmployeeProfile", entityId: ME, metadata: { subjectUserId: ME } });
    w.add({ action: "hr.data_exported", actorId: ME, entityId: ME, metadata: { subjectUserId: ME, edition: "self", format: "pdf" } });
    w.add({ action: "hr.document_viewed", entity: "HrDocument", entityId: "doc-x", metadata: { preJoinerId: "pj-me", documentId: "doc-x" } });
    w.add({ action: "hr.pre_joiner_viewed", entity: "HrPreJoiner", entityId: "pj-me", metadata: { preJoinerId: "pj-me" } });
    // Kept: about someone else, and rows with no subject at all (a workspace file, this log's own rows, a candidate).
    w.add({ action: "hr.profile_revealed", entity: "EmployeeProfile", entityId: "asha", metadata: { subjectUserId: "asha", field: "bank" } });
    w.add({ action: "hr.payroll_exported", entity: "PayrollReport", entityId: "2026-11", metadata: { month: "2026-11", rows: 4 } });
    w.add({ action: "hr.access_log_viewed", entity: "HrAccessLog", metadata: { from: "2026-11-01", to: "2026-11-30", category: "ALL", own: "exclude" } });
    w.add({ action: "hr.change_revealed", entity: "HrChangeRequest", entityId: "req-ws", metadata: { requestId: "req-ws", kind: "PAYROLL_REOPEN", field: "2026-11" } });
    w.add({ action: "hr.pre_joiner_viewed", entity: "HrPreJoiner", entityId: "pj-9", metadata: { preJoinerId: "pj-9" } });
    for (const own of ["exclude", "include"]) {
      const page = await list({ own });
      expect(page.rows.map((r) => r.label), own).toEqual([
        "Revealed a profile field",
        "Downloaded a payroll file",
        "Looked at this log",
        "Revealed a value in an HR request",
        "Opened a candidate's details"
      ]);
      expect(JSON.stringify(page), own).not.toContain(ME);
    }
    // The same rows ARE shown to another admin.
    const other = await list({ own: "include" }, { id: "actor-hr", role: "HR_ADMIN", permissions: HR_ADMIN_PERMS, ip: "198.51.100.5" });
    expect(other.rows.filter((r) => r.subject.kind === "person" && r.subject.userId === ME).length).toBe(5);
    expect(other.rows.filter((r) => r.label === "Opened a candidate's details")).toHaveLength(2);
  });

  it("the CSV hides them too", async () => {
    w.add({ action: "hr.profile_revealed", entity: "EmployeeProfile", entityId: ME, metadata: { subjectUserId: ME, field: "bank" } });
    w.add({ action: "hr.profile_revealed", entity: "EmployeeProfile", entityId: "asha", metadata: { subjectUserId: "asha", field: "bank" } });
    const { exportHrAccessLog } = await import("../../src/services/hr-access-report/access-report.service.js");
    const file = await exportHrAccessLog(caller(), { own: "include" }, NOW);
    expect(file.rows).toBe(1);
    expect(file.body.toString("utf8")).not.toContain("Kiran Test");
  });
});
