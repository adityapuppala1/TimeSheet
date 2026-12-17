/**
 * HRMS gap fix C3 (2026-12-16): the candidate export. A candidate (HrPreJoiner) has no account and TimeSphere never emails one
 * (plan 4b D2), so Download my data cannot reach them; their right of access is answered by HR with this file, handed over by
 * hand. GET /api/hr/exports/candidates/:preJoinerId?format=json|pdf (hr-export.controller.ts).
 *
 * THE SAME RULES AS THE PERSON EXPORT (export.service.ts, plan 6 D12, D13), through the same builder pieces (hrExportParts):
 *   - who: hr:view AND hr:manage (the route checks both, and so does this file); the person export's limiter bucket;
 *   - what: every row's keys come from the subject inventory's exportHr columns (the HR edition: it is HR who reads it first,
 *     "Read it before handing it over"), id columns written as what they name, codes as their labels; the same MASKS (a
 *     candidate holds none of the masked fields today: no PAN, bank or Aadhaar before joining); restricted-type documents only
 *     with hr:documents:sensitive, else a count line; never a file's bytes, storage key, hash or data key;
 *   - the sections: About, Candidate record (HrPreJoiner), Documents (theirs, not purged), Checklists and Checklist tasks (the
 *     joining checklist started for them), HR history (the hr.* rows about the candidate: entity HrPreJoiner, and their own
 *     documents, runs and tasks by entity id, as the viewer's own visibility allows: hrAuditWhere);
 *   - audited hr.data_exported { preJoinerId, edition: "candidate", format } against entity HrPreJoiner (ids and codes only).
 *
 * REFUSED: an unknown id (404 HR_PRE_JOINER_NOT_FOUND, malformed ids the same: no oracle); a candidate who JOINED (userId set:
 * 409 HR_EXPORT_USE_PERSON, their record is in the person's export, Before joining section); a bad format (422). An ERASED
 * candidate exports what is left ("Former candidate", no contact details): reads stay open (D20).
 *
 * NEVER SENT: nothing here mails or notifies anyone. Plain reads, no locks (D14). Nothing AI, search or analytics imports this
 * folder (D15).
 */
import type { Prisma } from "@prisma/client";
import { isRestrictedHrDocumentType, permissions, type HrDocumentCategory, type HrExportFormat, type HrExportSection, type HrSubjectExport } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { AppError } from "../../middleware/error.js";
import { hrAuditWhere } from "../../utils/hr-audit-visibility.js";
import { audit } from "../audit.service.js";
import type { HrActor } from "../hr-change/registry.js";
import { hrExitToday } from "../hr-offboarding/exit-views.js";
import { hrPreJoinerNotFound } from "../hr-pre-joiners/pre-joiner-lock.js";
import { hrAuditRowsAboutSubjectWhere } from "../hr-retention/audit-scrub.js";
import { hrAuditActionText, hrExportColumns, hrExportDayText, hrExportParts, type HrExportFile, type HrExportNames, type HrExportSectionDef } from "./export.service.js";
import { HR_EXPORT_HISTORY_MAX, loadHrOwnAuditRefs, readHrSubjectHistory } from "./subject-audit.js";

type Row = Record<string, unknown>;

const ID_MAX = 191;
const { rowOf, section, selectOf, plainCell, fileOf, parseFormat, idsOf, PERSON_COLUMNS } = hrExportParts;

export const HR_CANDIDATE_EXPORT_SECTIONS: readonly HrExportSectionDef[] = Object.freeze([
  { key: "about", title: "About this file", model: null },
  { key: "candidate", title: "Candidate record", model: "HrPreJoiner" },
  { key: "documents", title: "Documents", model: "HrDocument" },
  { key: "checklists", title: "Checklists", model: "HrChecklistRun" },
  { key: "checklistTasks", title: "Checklist tasks", model: "HrChecklistTask", derived: { hr: ["checklist"] } },
  { key: "history", title: "HR history", model: "AuditLog" }
]);

const defOf = (key: string): HrExportSectionDef => HR_CANDIDATE_EXPORT_SECTIONS.find((d) => d.key === key)!;
const asRows = (v: unknown) => v as Row[];
const lower = (id: string) => id.toLowerCase();

const candidateExportForbidden = () => new AppError(403, "Forbidden");
const usePerson = () => new AppError(409, "This candidate has joined. Download their data from their HR record instead.", { code: "HR_EXPORT_USE_PERSON" });

/** The candidate's row with every exportHr column, plus the link that decides the refusal. */
async function loadCandidate(preJoinerId: unknown): Promise<Row & { id: string; userId: string | null }> {
  if (typeof preJoinerId !== "string" || preJoinerId === "" || preJoinerId.length > ID_MAX) throw hrPreJoinerNotFound();
  const row = await prisma.hrPreJoiner.findFirst({
    where: { id: preJoinerId },
    select: selectOf(hrExportColumns("HrPreJoiner", "hr"), ["id", "userId"]) as Prisma.HrPreJoinerSelect
  });
  if (!row) throw hrPreJoinerNotFound();
  return row as unknown as Row & { id: string; userId: string | null };
}

interface Loaded {
  documents: Row[];
  restrictedHidden: number;
  runs: Row[];
  tasks: Row[];
}

async function loadAll(preJoinerId: string, viewer: HrActor, names: HrExportNames): Promise<Loaded> {
  const [documents, runs] = await Promise.all([
    prisma.hrDocument.findMany({
      where: { preJoinerId, purgedAt: null },
      select: selectOf(hrExportColumns("HrDocument", "hr"), ["id", "typeId"]) as Prisma.HrDocumentSelect,
      orderBy: { createdAt: "asc" }
    }),
    prisma.hrChecklistRun.findMany({
      where: { preJoinerId },
      select: selectOf(hrExportColumns("HrChecklistRun", "hr"), ["id"]) as Prisma.HrChecklistRunSelect,
      orderBy: { createdAt: "asc" }
    })
  ]);
  const docRows = asRows(documents);
  const typeIds = [...new Set(idsOf(docRows, "typeId"))];
  const types = typeIds.length > 0 ? await prisma.hrDocumentType.findMany({ where: { id: { in: typeIds } }, select: { id: true, name: true, sensitive: true, category: true } }) : [];
  for (const t of types) names.types.set(t.id, { name: t.name, sensitive: t.sensitive, category: t.category as HrDocumentCategory });
  const restricted = (r: Row) => {
    const type = names.types.get(String(r.typeId));
    return !type || isRestrictedHrDocumentType(type);
  };
  const sees = viewer.permissions.includes(permissions.HR_DOCUMENTS_SENSITIVE);
  const runIds = idsOf(asRows(runs));
  const tasks =
    runIds.length > 0
      ? await prisma.hrChecklistTask.findMany({
          where: { runId: { in: runIds } },
          select: selectOf(hrExportColumns("HrChecklistTask", "hr"), ["id", "runId"]) as Prisma.HrChecklistTaskSelect,
          orderBy: [{ runId: "asc" }, { sortOrder: "asc" }]
        })
      : [];
  return {
    documents: sees ? docRows : docRows.filter((r) => !restricted(r)),
    restrictedHidden: sees ? 0 : docRows.filter(restricted).length,
    runs: asRows(runs),
    tasks: asRows(tasks)
  };
}

async function loadHistory(preJoinerId: string, loaded: Loaded, viewer: HrActor) {
  const about = hrAuditRowsAboutSubjectWhere(null, [preJoinerId], {
    HrDocument: idsOf(loaded.documents),
    HrChecklistRun: idsOf(loaded.runs),
    HrChecklistTask: idsOf(loaded.tasks)
  });
  return readHrSubjectHistory({ AND: [about, hrAuditWhere(viewer.permissions, viewer.id, await loadHrOwnAuditRefs(viewer.id))] });
}

async function loadPeople(candidate: Row, loaded: Loaded, history: ReadonlyArray<{ actorId: string | null }>, names: HrExportNames): Promise<void> {
  const ids = new Set<string>();
  for (const row of [candidate, ...loaded.runs, ...loaded.tasks]) {
    for (const [k, v] of Object.entries(row)) if (PERSON_COLUMNS.has(k) && typeof v === "string" && v !== "") ids.add(lower(v));
  }
  for (const h of history) if (h.actorId) ids.add(lower(h.actorId));
  if (ids.size === 0) return;
  const users = await prisma.user.findMany({ where: { id: { in: [...ids] } }, select: { id: true, name: true } });
  for (const u of users) names.people.set(lower(u.id), u.name);
}

/** Gap fix C3: the candidate's file as HrSubjectExport (the HR edition's shape). The caller has checked who may ask. */
export async function buildHrCandidateExport(preJoinerId: string, viewer: HrActor, now: Date = new Date()): Promise<HrSubjectExport> {
  return (await buildFor(preJoinerId, viewer, now)).data;
}

async function buildFor(preJoinerId: string, viewer: HrActor, now: Date): Promise<{ data: HrSubjectExport; id: string }> {
  const candidate = await loadCandidate(preJoinerId);
  if (candidate.userId !== null) throw usePerson();
  const names: HrExportNames = { people: new Map(), types: new Map(), policies: new Map(), versions: new Map() };
  const loaded = await loadAll(candidate.id, viewer, names);
  const history = await loadHistory(candidate.id, loaded, viewer);
  await loadPeople(candidate, loaded, history, names);
  const today = hrExitToday(now);
  const runName = new Map(loaded.runs.map((r) => [String(r.id), plainCell(r.templateName)]));
  const rows = (key: string, records: readonly Row[]) => records.map((r) => rowOf(defOf(key), "hr", r, names));
  const shown = history.slice(0, HR_EXPORT_HISTORY_MAX);
  const restrictedNote = loaded.restrictedHidden > 0 ? `${loaded.restrictedHidden} restricted documents are not listed: that needs restricted-documents access.` : null;
  const sections: HrExportSection[] = [
    {
      key: "about",
      title: defOf("about").title,
      rows: [],
      note: `Prepared by HR on ${hrExportDayText(today)} on the candidate's request. Read it before handing it over: TimeSphere never sends it to the candidate.`
    },
    section(defOf("candidate"), rows("candidate", [candidate])),
    section(defOf("documents"), rows("documents", loaded.documents), restrictedNote),
    section(defOf("checklists"), rows("checklists", loaded.runs)),
    section(
      defOf("checklistTasks"),
      loaded.tasks.map((t) => rowOf(defOf("checklistTasks"), "hr", t, names, { checklist: runName.get(String(t.runId)) ?? null }))
    ),
    section(
      defOf("history"),
      shown.map((h) => rowOf(defOf("history"), "hr", { action: hrAuditActionText(h.action), createdAt: h.createdAt, actorId: h.actorId }, names)),
      history.length > HR_EXPORT_HISTORY_MAX ? `Showing the latest ${HR_EXPORT_HISTORY_MAX} entries.` : null
    )
  ];
  return { data: { edition: "hr", generatedAt: now.toISOString(), sections }, id: candidate.id };
}

/** GET /exports/candidates/:preJoinerId (hr:view AND hr:manage). Audited after the build; nothing is sent to anyone. */
export async function exportCandidateHrData(actor: HrActor, preJoinerId: string, format: unknown, now: Date = new Date()): Promise<HrExportFile> {
  if (!actor.permissions.includes(permissions.HR_VIEW) || !actor.permissions.includes(permissions.HR_MANAGE)) throw candidateExportForbidden();
  const chosen: HrExportFormat = parseFormat(format);
  const { data, id } = await buildFor(preJoinerId, actor, now);
  const file = await fileOf(data, "candidate-record", chosen, hrExitToday(now));
  await audit(actor.id, "hr.data_exported", "HrPreJoiner", id, { preJoinerId: id, edition: "candidate", format: chosen }, actor.ip ? { ipAddress: actor.ip } : undefined);
  return file;
}
