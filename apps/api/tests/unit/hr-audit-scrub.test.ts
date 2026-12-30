/**
 * HRMS phase 6 (plan 6 Task 5; D11; spec section 7 (2): "a minimal audit stub with no PII").
 *
 * 1. A SOURCE SCAN of every audit()/auditTx() call with an hr.* action: each metadata key must be an id, a code, a count,
 *    a day or a field name (SAFE_KEYS, or a literal / UPPER_CASE constant value, or a per-action code key), or a key the
 *    erase removes (HR_AUDIT_FREE_TEXT_KEYS). A metadata value that is not an object literal is allowed only when listed
 *    in REVIEWED with the reason it is safe. So a new free-text key cannot reach the audit log without the erase knowing.
 * 2. The scrub itself: listed keys removed, the stub (action, entity, ids, time) kept, idempotent, pre-joiner rows
 *    reached through their ids, the subject's own IP and device (gap fix A1) cleared, someone else's row untouched.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { HR_AUDIT_FREE_TEXT_KEYS, countHrAuditRowsToScrub, hrAuditRowsAboutSubjectWhere, hrAuditRowsWrittenByWhere, scrubHrAuditRowsTx } from "../../src/services/hr-retention/audit-scrub.js";
import { emptyHrWorld, hrWorldClient } from "../helpers/hr-change-world.js";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src");

/** Ids, codes, counts, days and field names. */
const SAFE_KEYS = new Set([
  "id",
  "caseId",
  "subjectUserId",
  "subjectKind",
  "exitId",
  "lineIds",
  "policyId",
  "versionId",
  "requestId",
  "runId",
  "taskId",
  "templateId",
  "templateVersion",
  "typeId",
  "preJoinerId",
  "documentId",
  "reviewId",
  "userId",
  "siteId",
  "makerId",
  "kind",
  "field",
  "fields",
  "type",
  "from",
  "to",
  "until",
  "number",
  "version",
  "counts",
  "tasks",
  "checkpointDays",
  "checklistStarted",
  "managerAccepted",
  "viaFallback",
  "flag",
  "dataset",
  "aborted",
  "changed",
  "switches",
  "sessionsEnded",
  "linkSent",
  "documents",
  "cause",
  // Plan 7 D16 (payroll): a month (YYYY-MM), counts, flags, ids and hashes; never a figure, a name, a note or a reason.
  "month",
  "rows",
  "newPeople",
  "leavers",
  "force",
  "forced",
  "corrections",
  "snapshotId",
  "preparedById",
  "contentHash",
  "exportSha256",
  // hr.salary_list_viewed: which list was opened, a fixed code (RUN_PEOPLE, LOAN, ...).
  "list",
  // hr.payroll_lock_enforced: the switch { from, to } as the settings audit writes it.
  "payrollLockEnabled",
  // Gap fix A2: hr.exit_viewed says whether the open showed the exit interview's answers (a boolean, never an answer).
  "interview",
  // Programme phase 2: POS-0001 and REQ-0001, a closed status, and the ids of what an approval is about.
  "code",
  "status",
  "subjectId",
  "stepId",
  // Programme phase 3: ids. A candidate is a stranger: only the id of their row, never a name or an address.
  "jobId",
  "requisitionId",
  "applicationId",
  "candidateId",
  "duplicateId",
  // Programme phase 4: ids of interviews, rounds of a plan, colleagues, offers and positions.
  "interviewId",
  "interviewerId",
  "interviewerIds",
  "addedIds",
  "removedIds",
  "roundId",
  "offerId",
  "positionId",
  // Programme phase 5: ids of an issue and of the keepers, and equipment numbers (AST-00001).
  "issueId",
  "keeperIds",
  "codes",
  "letterId",
  "questionId",
  // Programme phase 6: ids, the name of a part or step, and counts. Never a rating, a score or a reason.
  "cycleId",
  "changeId",
  "goalId",
  "part",
  "step",
  "added",
  "removed",
  "people",
  "ready",
  "missing",
  "unfinished",
  "fileId",
  // Programme phase 8: ids, days, counts and switches. Never an amount, a pay part's figure or a note.
  "itemId",
  "lineId",
  "designationId",
  "effectiveFrom",
  "open",
  // Part F item 7: how many items a service still had to delete when it was disconnected.
  "leftToDelete",
  // Part F item 7: whether new keys of a service belong to the same account.
  "sameAccount",
  "forOwners",
  "sent",
  "notes",
  "lines",
  "withOwner",
  "managers",
  "applied",
  "leftOut",
  "replaced",
  // Announcements and training: whether everybody was asked to confirm again, and the names of the filters of a file, never what was chosen.
  "askedAgain",
  "filters",
  // Outside services: MANUAL or the code of the connected one.
  "provider"
]);

/** Keys whose value is a closed code list (an enum parsed by zod), per action. */
const CODE_KEYS: Record<string, string[]> = {
  // Programme phase 8: enums of the contract.
  "hr.exit_area_cleared": ["state"],
  "hr.pay_record_added": ["reason", "source"],
  "hr.payroll_pay_exported": ["profile"],
  "hr.payroll_benefits_exported": ["profile"],
  // Programme phase 9: the key of a report, or the code of a fact on the dashboard.
  "hr.report_opened": ["report"],
  "hr.report_downloaded": ["report"],
  "hr.report_delivery_removed": ["report"],
  "hr.report_delivery_stopped": ["report"],
  "hr.reminder_sent": ["fact"],
  // The chain before and after: approver and condition codes, days and person ids, parsed by hrApprovalChainInputSchema. No text.
  "hr.approval_chain_updated": ["before", "after"],
  // Programme phase 7: ADDED, CHANGED, REMOVED or SETTINGS.
  "hr.committee_changed": ["what"],
  "hr.pre_joiner_withdrawn": ["reason"],
  "hr.retention_held": ["reason"],
  // Plan 6 D12: "json" or "pdf", parsed against z.enum(hrExportFormats) before the service runs.
  "hr.data_exported": ["format"],
  // Plan 7 D9: the export format, checked against the provider profile list before the service runs (422 otherwise).
  "hr.payroll_exported": ["profile"],
  "hr.payroll_sensitive_exported": ["profile"],
  // Plan 8 D7: the CSV file's sha256 (64 hex characters computed by the service from the file it sends), never input or text.
  "hr.access_log_exported": ["sha256"]
};

/** Non-literal metadata, each read and found safe. Key: "<file>|<expression>". */
const REVIEWED: Record<string, string> = {
  "services/hr-insights/deliveries.service.ts|facts(input)": "the report's key, how often, and how many people",
  "services/hr-insights/deliveries.service.ts|detail": "the same, or the report's key alone",
  "services/hr-exit-work/clearance.ts|meta": "hr.exit_clearance_started: exitId, subjectUserId and the area codes",
  "services/hr-exit-work/clearance.ts|metaOf(sight, area)": "exitId, subjectUserId and the area code",
  "services/hr-exit-work/clearance.ts|...metaOf(sight, area)": "as above",
  "services/hr-exit-work/handover.ts|...subjectMeta(sight)": "exitId and subjectUserId",
  "services/hr-pay/round-lines.ts|...extra": "{ decision }: a closed code",
  "services/hr-private-cases/committee.ts|...(personId ? { subjectUserId: personId } : {})": "the member's id",
  "services/hr-private-cases/committee.ts|...(changed ? { changed: [...changed] } : {})": "kinds of report, or setting names: closed codes",
  "services/hr-change/hr-change.service.ts|metadata": "hr.change_expired: kind, field, subjectUserId and the two masks (masks listed for the erase)",
  "services/hr-documents/document-type.service.ts|metadata": "hr.document_type_updated: typeId and the changed field names",
  "services/hr-documents/document.service.ts|auditMetaOf(owner, id)": "ids only: subjectUserId or preJoinerId, documentId, typeId",
  "services/hr-documents/document.service.ts|auditMetaOf(owner, row.id)": "as above",
  "services/hr-documents/document.service.ts|auditMetaOf(current.owner, current.row.id)": "as above",
  "services/hr-documents/document.service.ts|auditMetaOf(again.owner, again.row.id)": "as above (round 3: version restored)",
  "services/hr-checklists/task.service.ts|ids": "runId and taskId",
  "services/hr-checklists/task.service.ts|...ids": "runId and taskId",
  "services/hr-joining/background.ts|...hrJoiningSubjectMeta(held)": "ids only: preJoinerId or subjectUserId",
  "services/hr-joining/background.ts|...hrJoiningSubjectMeta(person)": "as above",
  "services/hr-joining/plan.ts|...hrJoiningSubjectMeta(person)": "as above",
  "services/hr-letters/letters.service.ts|...hrJoiningSubjectMeta(person)": "as above",
  "services/data-transfer.service.ts|...(RANGED.has(dataset) ? range : {})": "from and to: two days",
  // Plan 8 D7: the data access log's own rows.
  "services/hr-access-report/access-report.service.ts|selfAuditMeta(query, range)":
    "hr.access_log_viewed: from and to (two validated days), category (a closed code or ALL), own (exclude/include), filterActorId and filterSubjectUserId (id-shaped, validated)",
  "services/hr-access-report/access-report.service.ts|...selfAuditMeta(query, range)": "as above, for hr.access_log_exported (plus rows, a count, and sha256)"
};

/* ------------------------------ the scanner ------------------------------ */

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (p.endsWith(".ts")) out.push(p);
  }
  return out;
}

/** The top-level comma-separated pieces between the bracket at `open` and its partner. */
function split(src: string, open: number): string[] {
  let depth = 0;
  let cur = "";
  let quote: string | null = null;
  const out: string[] = [];
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (quote) {
      cur += c;
      if (c === "\\") cur += src[++i];
      else if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      quote = c;
      cur += c;
      continue;
    }
    if (c === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if ("([{".includes(c)) {
      depth++;
      if (depth === 1) continue;
    }
    if (")]}".includes(c)) {
      depth--;
      if (depth === 0) {
        if (cur.trim()) out.push(cur.trim());
        return out;
      }
    }
    if (c === "," && depth === 1) {
      out.push(cur.trim());
      cur = "";
      continue;
    }
    cur += c;
  }
  return out;
}

interface Call {
  where: string;
  file: string;
  actions: string[];
  metadata: string;
  provenance?: string;
}

function hrAuditCalls(): Call[] {
  const calls: Call[] = [];
  for (const abs of walk(SRC)) {
    const file = path.relative(SRC, abs).split(path.sep).join("/");
    const src = fs.readFileSync(abs, "utf8");
    const re = /(?<![.\w])(auditTx|audit)\(/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(src))) {
      if (/function\s+$/.test(src.slice(Math.max(0, m.index - 20), m.index))) continue;
      const args = split(src, m.index + m[1].length);
      const shift = m[1] === "auditTx" ? 1 : 0;
      const action = args[1 + shift] ?? "";
      const actions = [...action.matchAll(/["'`](hr\.[a-z_.]+)["'`]/g)].map((x) => x[1]);
      const hrFile = /hr-|hrms|probation/.test(file);
      const literal = /^["'`]/.test(action);
      if (actions.length === 0 && !(hrFile && !literal && action !== "")) continue;
      calls.push({
        where: `${file}:${src.slice(0, m.index).split("\n").length}`,
        file,
        actions,
        metadata: (args[4 + shift] ?? "").replace(/\s+/g, " "),
        provenance: (args[5 + shift] ?? "").replace(/\s+/g, " ")
      });
    }
  }
  return calls;
}

const LITERAL_VALUE = /^(["'`][^"'`$]*["'`]|-?\d+(\.\d+)?|true|false|null|[A-Z][A-Z0-9_]*|\[[^\]]*\])$/;

/** Every problem in one call, "" when none. */
function problemsOf(call: Call): string[] {
  const problems: string[] = [];
  const meta = call.metadata;
  if (meta === "" || meta === "undefined") return problems;
  if (!meta.startsWith("{")) {
    if (!REVIEWED[`${call.file}|${meta}`]) problems.push(`${call.where}: metadata "${meta}" is not an object literal and not reviewed`);
    return problems;
  }
  for (const entry of split(meta, 0)) {
    if (entry.startsWith("...")) {
      if (!REVIEWED[`${call.file}|${entry}`]) problems.push(`${call.where}: spread "${entry}" not reviewed`);
      continue;
    }
    const colon = entry.indexOf(":");
    const key = (colon === -1 ? entry : entry.slice(0, colon)).trim().replace(/^["']|["']$/g, "");
    const value = colon === -1 ? key : entry.slice(colon + 1).trim();
    if (SAFE_KEYS.has(key) || LITERAL_VALUE.test(value)) continue;
    // A non-literal action (a variable) is held to the strict rule: no free-text allowance.
    const allowed = call.actions.length > 0 && call.actions.every((a) => (HR_AUDIT_FREE_TEXT_KEYS[a] ?? []).includes(key) || (CODE_KEYS[a] ?? []).includes(key));
    if (!allowed) problems.push(`${call.where}: key "${key}" (${call.actions.join(" / ") || "non-literal action"}) is neither safe nor erased`);
  }
  return problems;
}

describe("every hr.* audit call writes ids, codes, counts, days and field names, or keys the erase removes", () => {
  const calls = hrAuditCalls();

  it("finds the hr.* audit calls (the scan is not silently empty)", () => {
    expect(calls.length).toBeGreaterThan(50);
    const actions = new Set(calls.flatMap((c) => c.actions));
    for (const a of ["hr.probation_confirmed", "hr.probation_extended", "hr.change_requested", "hr.retention_erased", "hr.retention_held", "hr.pre_joiner_withdrawn"]) expect(actions).toContain(a);
  });

  it("no call writes an unlisted free-text key", () => {
    expect(calls.flatMap(problemsOf)).toEqual([]);
  });

  it("the scanner catches a free-text key, a non-literal metadata value and a spread", () => {
    const bad = (metadata: string, actions = ["hr.exit_requested"]) => problemsOf({ where: "x.ts:1", file: "services/hr-x.ts", actions, metadata });
    expect(bad("{ exitId: e.id, reason: input.reason }")).toHaveLength(1);
    expect(bad("{ note: body.note }", ["hr.probation_confirmed"])).toEqual([]);
    expect(bad("{ note: body.note }", [])).toHaveLength(1);
    expect(bad("details")).toHaveLength(1);
    expect(bad("{ exitId, ...rest }")).toHaveLength(1);
    expect(bad('{ exitId, cause: "manual", reason: SITE_REMOVED }')).toEqual([]);
  });

  it("no hr.* call passes AuditLog.before / after (the provenance is an IP, a system actor or nothing), so the scrub has nothing there to clear", () => {
    // ipOf(...), a constant (SWEEP_ACTOR, ...), `x.ip ? { ipAddress: x.ip } : undefined`, or a literal of actorType /
    // actorLabel / ipAddress; `provenance` is hr.change_flagged's own pass-through of ipOf(actor). Plan 7: payroll-render.ts's
    // provenanceOf(actor) is `actor.ip ? { ipAddress: actor.ip } : undefined`; plan 4 D12's system checklist start writes
    // `{ actorType: "SYSTEM", actorLabel }` or ipOf(input.ip).
    // Phase 4: an offer's answer carries `by.provenance`: ipOf(actor) from HR, or the fixed SYSTEM actor for the candidate's own click.
    const allowed =
      /^(?:provenance|by\.provenance|provenanceOf\(actor\)|input\.system \? \{ actorType: "SYSTEM", actorLabel: input\.system\.label \} : ipOf\(input\.ip\)|by === null \? WORKER : ipOf\(\{ id: by\.actorId, ip: by\.ip \}\)|ipOf\([\w.]+\)|[A-Z][A-Z0-9_]*|[\w.]+\.ip \? \{ ipAddress: [\w.]+\.ip \} : undefined|\{( ?(actorType|actorLabel|ipAddress): [^,}]+,?)+ ?\})?$/;
    const bad = calls.filter((c) => /\b(before|after)\b/.test(c.provenance ?? "") || !allowed.test(c.provenance ?? ""));
    expect(bad.map((c) => `${c.where}: ${c.provenance}`)).toEqual([]);
  });

  it("every reviewed expression still exists (a stale entry is removed, not kept)", () => {
    const seen = new Set(calls.flatMap((c) => [`${c.file}|${c.metadata}`, ...(c.metadata.startsWith("{") ? split(c.metadata, 0).map((e) => `${c.file}|${e}`) : [])]));
    expect(Object.keys(REVIEWED).filter((k) => !seen.has(k))).toEqual([]);
  });
});

describe("the scrub", () => {
  const ASHA = "a7000000-0000-4000-8000-000000000001";
  const PJ = "a7000000-0000-4000-8000-0000000000aa";

  function seeded() {
    const world = emptyHrWorld();
    const row = (id: string, action: string, entity: string, entityId: string, metadata: Record<string, unknown>, over: Record<string, unknown> = {}) =>
      world.auditLog.push({ id, actorId: "hal", action, entity, entityId, metadata, ipAddress: "10.0.0.1", createdAt: new Date("2024-01-01T00:00:00Z"), ...over });
    row("a1", "hr.probation_confirmed", "User", ASHA, { note: "Asha Test did well" });
    row("a2", "hr.probation_extended", "User", ASHA, { from: "2024-01-01", to: "2024-03-01", reason: "Asha Test needs time" });
    row("a3", "hr.pre_joiner_created", "HrPreJoiner", PJ, { preJoinerId: PJ });
    row("a4", "hr.policy_acknowledged", "HrCompanyPolicy", "p1", { policyId: "p1" }, { actorId: ASHA, ipAddress: "10.1.2.3" });
    row("a5", "hr.probation_confirmed", "User", "someone-else", { note: "Someone's own note" });
    row("a6", "hr.change_approved", "HrChangeRequest", "r1", { kind: "RETENTION_ERASE", field: "c1", beforeMasked: "case c1", afterMasked: "Erased under the retention policy" }, { entity: "User", entityId: ASHA });
    row("a7", "login", "User", ASHA, { note: "not an hr row" });
    // Asha was an HR approver: what she wrote about Bea is about Bea. Only her IP on it goes (review BLOCKER).
    row("a8", "hr.probation_confirmed", "User", "bea", { note: "Bea Test did well" }, { actorId: ASHA, ipAddress: "10.1.2.4" });
    row("a9", "hr.change_approved", "HrChangeRequest", "r-bea", { kind: "PROFILE_SENSITIVE", field: "pan", subjectUserId: "bea", beforeMasked: "XXXX1234", afterMasked: "XXXX5678" }, { actorId: ASHA, ipAddress: "10.1.2.4" });
    // Gap fix A1: a row Asha wrote that carries only her device (no IP): the device is her personal data too.
    row("a10", "hr.profile_viewed", "EmployeeProfile", "bea", { subjectUserId: "bea" }, { actorId: ASHA, ipAddress: null, userAgent: "Mozilla/5.0 (X11; Linux x86_64) Firefox/133.0" });
    const { client } = hrWorldClient(world);
    return { world, client: client as any };
  }

  const about = hrAuditRowsAboutSubjectWhere(null, [PJ], { User: [ASHA], HrCompanyPolicy: [] });

  it("removes the listed keys and the subject's own IP, keeps the stub, and is idempotent", async () => {
    const { world, client } = seeded();
    // a1, a2: text about Asha. a4, a8, a9, a10: rows Asha wrote (only the IP and the device). The pre-joiner row (a3) has
    // nothing to scrub.
    expect(await countHrAuditRowsToScrub(client, about, [ASHA])).toBe(6);
    expect(await scrubHrAuditRowsTx(client, about, [ASHA])).toBe(6);
    const get = (id: string) => world.auditLog.find((r) => r.id === id)!;
    expect(get("a1")).toMatchObject({ action: "hr.probation_confirmed", entity: "User", entityId: ASHA, actorId: "hal", metadata: {} });
    expect(get("a1").createdAt).toEqual(new Date("2024-01-01T00:00:00Z"));
    expect(get("a2").metadata).toEqual({ from: "2024-01-01", to: "2024-03-01" });
    expect(get("a3").metadata).toEqual({ preJoinerId: PJ });
    expect(get("a4")).toMatchObject({ ipAddress: null, metadata: { policyId: "p1" } });
    expect(get("a10")).toMatchObject({ ipAddress: null, userAgent: null, metadata: { subjectUserId: "bea" } });
    // Fixed text of an erase request, someone else's row, a non-hr row: untouched.
    expect(get("a6").metadata).toMatchObject({ beforeMasked: "case c1", afterMasked: "Erased under the retention policy" });
    expect(get("a5").metadata).toEqual({ note: "Someone's own note" });
    expect(get("a7").metadata).toEqual({ note: "not an hr row" });
    expect(get("a1").ipAddress).toBe("10.0.0.1");
    expect(await scrubHrAuditRowsTx(client, about, [ASHA])).toBe(0);
    expect(await countHrAuditRowsToScrub(client, about, [ASHA])).toBe(0);
  });

  it("erasing approver Asha leaves the note and the masks on Bea's rows intact; only Asha's IP goes", async () => {
    const { world, client } = seeded();
    await scrubHrAuditRowsTx(client, about, [ASHA]);
    const get = (id: string) => world.auditLog.find((r) => r.id === id)!;
    expect(get("a8")).toMatchObject({ entityId: "bea", actorId: ASHA, ipAddress: null, metadata: { note: "Bea Test did well" } });
    expect(get("a9")).toMatchObject({ actorId: ASHA, ipAddress: null, metadata: { subjectUserId: "bea", beforeMasked: "XXXX1234", afterMasked: "XXXX5678" } });
  });

  it("reaches rows written before joining through the pre-joiner ids, and the person's rows through metadata.subjectUserId", () => {
    expect(hrAuditRowsAboutSubjectWhere(null, [PJ], {})).toEqual({ AND: [{ action: { startsWith: "hr." } }, { OR: [{ entity: "HrPreJoiner", entityId: { in: [PJ] } }] }] });
    const full = hrAuditRowsAboutSubjectWhere(ASHA, [PJ], { HrExit: ["x1"], HrDocument: [] });
    expect(full).toEqual({
      AND: [
        { action: { startsWith: "hr." } },
        {
          OR: [
            { entity: "User", entityId: ASHA },
            { metadata: { path: "$.subjectUserId", equals: ASHA } },
            { entity: "HrPreJoiner", entityId: { in: [PJ] } },
            { entity: "HrExit", entityId: { in: ["x1"] } }
          ]
        }
      ]
    });
    expect(hrAuditRowsAboutSubjectWhere(null, [], {})).toEqual({ id: { in: [] } });
    // The rows the person wrote are a separate set, used for their IP only: never an actor branch in the subject set.
    expect(JSON.stringify(full)).not.toContain("actorId");
    expect(hrAuditRowsWrittenByWhere([ASHA])).toEqual({
      AND: [{ action: { startsWith: "hr." } }, { actorId: { in: [ASHA] } }, { OR: [{ ipAddress: { not: null } }, { userAgent: { not: null } }] }]
    });
    expect(hrAuditRowsWrittenByWhere([])).toEqual({ id: { in: [] } });
  });
});
