/**
 * Peer feedback (programme phase 6 D13).
 *
 * ANONYMOUS means: no view, export, error, notice, audit row, telemetry row or log line says who wrote what, or that somebody
 * answered, declined or opened their request (request-telemetry.ts, log-redact.ts, reminders.ts). Texts and their
 * number appear only after the due date and with at least `minimum` answers, without a date, in an order made from a hash. People
 * can only be added, so nobody can take one off to see which answer goes. The table holds the author for their own draft and
 * their own export. Nobody who can read the answers is asked for one, and whoever wrote one is never shown the others.
 * With names, the audit row of an answer names the cycle, never the entry.
 */
import { createHash } from "node:crypto";
import {
  hrPerfPeerContentSchema,
  hrPerfPeerProblems,
  hrPerfPeerSaveSchema,
  hrPerfPeersSchema,
  hrPerfVersionSchema,
  permissions,
  type HrPerfPeerContent,
  type HrPerfPeerRequestView,
  type HrPerfPeerRules,
  type HrPerfPeerSummary,
  type HrPerfSaved
} from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { HR_ORG_PERSON_WHERE, hrOrgPersonOf, loadHrOrgPeople } from "../hr-organisation/org-shared.js";
import { grants, holdsRoleWhere } from "../hr-recipients.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { assertNotErased, lockEntries, perfChanged, perfIncomplete, perfInvalid, perfPersonInvalid, perfReadsAnswers, perfRequestNotFound, perfTransaction, saveUnderEntry, type HrPerfActor, type Tx } from "./core.js";
import { actOnEntry, assertOpen, assertPerfMay, assertVersion, auditCycle, auditEntry, findEntry } from "./entry-access.js";
import { perfNotices, tellEach } from "./notices.js";
import { loadRecord, relationTo, type PerfRecord } from "./records.js";
import { isOver, peerAnswerBlock, peersBlock } from "./rules.js";

export interface StoredPeer extends HrPerfPeerContent {
  id: string;
  authorId: string;
  status: string;
}

export async function loadPeers(db: Tx, entryId: string): Promise<StoredPeer[]> {
  const rows = await db.hrPerfPeerRequest.findMany({ where: { entryId }, select: { id: true, authorId: true, status: true, strengths: true, improvements: true } });
  return rows.map((r) => ({ ...r, strengths: r.strengths ?? "", improvements: r.improvements ?? "" }));
}

const hashOf = (id: string) => createHash("sha256").update(`peer-order:${id}`).digest("hex");
const byHash = (a: StoredPeer, b: StoredPeer) => hashOf(a.id).localeCompare(hashOf(b.id));

export type PeerShown = HrPerfPeerSummary["shown"];
/** May the texts be shown at all? Never says how many are missing. */
export function peersShown(rules: HrPerfPeerRules, answered: number, due: boolean): PeerShown {
  if (!rules.anonymous) return "YES";
  if (!due) return "HIDDEN_UNTIL_DUE";
  return answered >= rules.minimum ? "YES" : "TOO_FEW";
}

/** Pure: what anybody who may see this entry's feedback gets. `asked`: with who was asked (the reviewer and hr:config). */
export function peerSummary(rules: HrPerfPeerRules, rows: readonly StoredPeer[], due: boolean, personOf: (id: string) => HrPerfPeerSummary["answers"][number]["by"], withAsked: boolean): HrPerfPeerSummary {
  const answered = rows.filter((r) => r.status === "SUBMITTED");
  const shown = peersShown(rules, answered.length, due);
  const visible = shown === "YES" ? [...answered].sort(byHash) : [];
  return {
    anonymous: rules.anonymous,
    asked: withAsked
      ? rows
          .flatMap((r) => {
            const person = personOf(r.authorId);
            return person ? [{ person, answered: rules.anonymous ? null : r.status === "SUBMITTED", declined: rules.anonymous ? null : r.status === "DECLINED" }] : [];
          })
          .sort((a, b) => a.person.name.localeCompare(b.person.name))
      : null,
    received: shown === "YES" ? answered.length : null,
    shown,
    minimum: rules.anonymous ? rules.minimum : null,
    answers: visible.map((r) => ({ strengths: r.strengths, improvements: r.improvements, by: rules.anonymous ? null : personOf(r.authorId) }))
  };
}

export const peersDue = (record: PerfRecord) => isOver(record.facts.phases.PEER, record.facts.today);

/* ---------- Asking ---------- */

export async function askPerfPeers(actor: HrPerfActor, entryId: string, body: unknown): Promise<void> {
  const { version, peerIds } = hrPerfPeersSchema.parse(body);
  assertPerfMay(relationTo(actor, await findEntry(entryId)), "REVIEWER_OR_HR");
  await assertHrmsModuleEnabled("performance");
  const { record, added } = await actOnEntry(actor, entryId, "REVIEWER_OR_HR", async (tx, r) => {
    const rules = r.cycle.config.peer;
    assertOpen(peersBlock(r.facts, rules));
    assertVersion(r.entry.version, version);
    const now = await tx.hrPerfPeerRequest.findMany({ where: { entryId: r.entry.id }, select: { id: true, authorId: true, status: true } });
    const wanted = new Set(peerIds);
    const news = peerIds.filter((id) => !now.some((n) => n.authorId === id));
    const gone = now.filter((n) => !wanted.has(n.authorId));
    if (rules?.anonymous && gone.length > 0) throw perfInvalid("In an anonymous round people can be added, but not taken off.");
    if (rules?.anonymous && peerIds.length < rules.minimum) throw perfInvalid(`Ask at least ${rules.minimum} people, so that nobody can be recognised.`);
    if (gone.some((n) => n.status !== "OPEN")) throw perfInvalid("Somebody who has answered cannot be taken off.");
    const active = await tx.user.findMany({ where: { id: { in: news }, ...HR_ORG_PERSON_WHERE }, select: { id: true } });
    const known = new Set(active.map((a) => a.id));
    if (news.some((id) => !known.has(id) || id === r.entry.userId || id === r.entry.reviewerId)) throw perfPersonInvalid();
    // hr:config reads every answer: with their own among them they would know which are not theirs.
    if (rules?.anonymous && (await tx.user.count({ where: { AND: [{ id: { in: news } }, holdsRoleWhere(grants(permissions.HR_CONFIG))] } })) > 0) throw perfReadsAnswers();
    if (gone.length > 0) {
      // Still OPEN when it goes, or somebody answered in this moment: then nothing is written.
      const removed = await tx.hrPerfPeerRequest.deleteMany({ where: { id: { in: gone.map((g) => g.id) }, status: "OPEN" } });
      if (removed.count !== gone.length) throw perfChanged();
    }
    if (news.length > 0) await tx.hrPerfPeerRequest.createMany({ data: news.map((authorId) => ({ entryId: r.entry.id, cycleId: r.cycle.id, authorId, status: "OPEN" })) });
    await tx.hrPerfEntry.update({ where: { id: r.entry.id }, data: { version: { increment: 1 } }, select: { id: true } });
    await auditEntry(tx, actor, "peers_asked", r, { added: news.length, removed: gone.length });
    return { record: r, added: news };
  });
  const requests = await prisma.hrPerfPeerRequest.findMany({ where: { entryId: record.entry.id, authorId: { in: added } }, select: { id: true, authorId: true } });
  tellEach(requests.map((q) => ({ userId: q.authorId, notice: perfNotices.peerAsked(record.cycle.name, q.id) })));
}

/* ---------- The peer's own side ---------- */

const REQUEST = { id: true, entryId: true, cycleId: true, authorId: true, status: true, version: true, strengths: true, improvements: true } as const;

async function requestOf(db: Tx, actor: HrPerfActor, id: string) {
  const row = await db.hrPerfPeerRequest.findUnique({ where: { id }, select: REQUEST });
  if (row?.authorId !== actor.id) throw perfRequestNotFound();
  const record = await loadRecord(db, row.entryId);
  if (!record) throw perfRequestNotFound();
  return { row, record };
}

export function peerStatus(status: string, record: PerfRecord): HrPerfPeerRequestView["status"] {
  if (status === "SUBMITTED" || status === "DECLINED") return status;
  const block = peerAnswerBlock(record.facts, record.cycle.config.peer);
  return block && block.code !== "HR_PERF_NOT_STARTED" ? "CLOSED" : "OPEN";
}

export async function getPerfPeerRequest(actor: HrPerfActor, id: string): Promise<HrPerfPeerRequestView> {
  const { row, record } = await requestOf(prisma, actor, id);
  const { peer, phases } = record.cycle.config;
  if (!peer || !phases.PEER) throw perfRequestNotFound();
  const status = peerStatus(row.status, record);
  const open = status === "OPEN";
  return {
    id: row.id,
    version: row.version,
    person: record.person,
    cycle: record.cycle.name,
    dueOn: phases.PEER.dueOn,
    status,
    rules: peer,
    content: { strengths: row.strengths ?? "", improvements: row.improvements ?? "" },
    can: { edit: open && peerAnswerBlock(record.facts, peer) === null, decline: open }
  };
}

/** A draft save (D21). */
export async function savePerfPeer(actor: HrPerfActor, id: string, body: unknown): Promise<HrPerfSaved> {
  const { version, content } = hrPerfPeerSaveSchema.parse(body);
  const { row, record } = await requestOf(prisma, actor, id);
  assertNotErased(record.entry);
  assertOpen(peerAnswerBlock(record.facts, record.cycle.config.peer));
  await saveUnderEntry(row.entryId, (tx) => tx.hrPerfPeerRequest.updateMany({ where: { id: row.id, version, status: "OPEN" }, data: { ...content, version: version + 1 } }));
  return { version: version + 1, savedAt: new Date().toISOString() };
}

async function answer(actor: HrPerfActor, id: string, body: unknown, status: "SUBMITTED" | "DECLINED"): Promise<HrPerfPeerRequestView> {
  const { version } = hrPerfVersionSchema.parse(body);
  const { row: found } = await requestOf(prisma, actor, id);
  await perfTransaction(async (tx) => {
    await lockEntries(tx, found.cycleId, [found.entryId]);
    const { row, record } = await requestOf(tx, actor, id);
    assertNotErased(record.entry);
    if (status === "SUBMITTED") assertOpen(peerAnswerBlock(record.facts, record.cycle.config.peer));
    if (row.status !== "OPEN" || row.version !== version || peerStatus(row.status, record) !== "OPEN") throw perfChanged();
    if (status === "SUBMITTED") {
      const problems = hrPerfPeerProblems(hrPerfPeerContentSchema.parse({ strengths: row.strengths ?? "", improvements: row.improvements ?? "" }));
      if (problems.length > 0) throw perfIncomplete(problems);
    }
    const data = status === "DECLINED" ? { status, strengths: null, improvements: null } : { status };
    await tx.hrPerfPeerRequest.update({ where: { id: row.id }, data: { ...data, version: { increment: 1 } }, select: { id: true } });
    // No row at all in an anonymous round: its actor and time would say who answered, or who did not.
    if (record.cycle.config.peer?.anonymous === false) await auditCycle(tx, actor, status === "SUBMITTED" ? "peer_answered" : "peer_declined", row.cycleId);
  });
  return getPerfPeerRequest(actor, id);
}

export const submitPerfPeer = (actor: HrPerfActor, id: string, body: unknown) => answer(actor, id, body, "SUBMITTED");
export const declinePerfPeer = (actor: HrPerfActor, id: string, body: unknown) => answer(actor, id, body, "DECLINED");

export async function peerPeople(rows: readonly StoredPeer[]): Promise<(id: string) => ReturnType<typeof hrOrgPersonOf>> {
  const people = await loadHrOrgPeople(prisma, rows.map((r) => r.authorId));
  return (id) => hrOrgPersonOf(people, id);
}
