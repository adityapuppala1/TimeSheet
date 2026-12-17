/**
 * HRMS phase 4a test fixtures for the checklist engine (plan 4a Tasks 3-6), over the in-memory tenant of
 * hr-change-world.ts: the document types the seeded template names, the "Standard joining" template as
 * the migration seeds it, and runs with tasks written straight into the world (for the read views, the
 * task actions, the sync and the digest). Invented names and ids only.
 */
import { randomUUID } from "node:crypto";
import type { HrChangeWorld } from "./hr-change-world.js";

/** The migration's fixed id for "Standard joining". */
export const SEED_TEMPLATE_ID = "8d3f6b2a-4c1e-4a7d-9b5f-2e6c8a0d4f17";

/** Document type ids (UUIDs: the shared schemas require one for a required document type). */
export const TYPE = {
  pan: "11111111-1111-4111-8111-111111111111",
  addr: "22222222-2222-4222-8222-222222222222",
  degree: "33333333-3333-4333-8333-333333333333",
  medical: "44444444-4444-4444-8444-444444444444",
  ack: "55555555-5555-4555-8555-555555555555"
} as const;

export function addDocType(world: HrChangeWorld, id: string, code: string | null, category: string, name: string): void {
  world.hrDocumentType.push({
    id,
    code,
    name,
    category,
    description: null,
    uploadNotice: null,
    employeeCanUpload: true,
    requiresVerification: true,
    hasExpiry: false,
    maskedCopyOnly: false,
    sensitive: category === "MEDICAL",
    retentionYearsAfterExit: 8,
    sortOrder: 0,
    archivedAt: null,
    updatedById: null,
    createdAt: new Date("2026-12-01T00:00:00Z"),
    updatedAt: new Date("2026-12-01T00:00:00Z")
  });
}

/** The types the seeded template requires, plus a health type and the policy type (neither may ever be required). */
export function addChecklistDocTypes(world: HrChangeWorld): void {
  addDocType(world, TYPE.pan, "PAN_CARD", "IDENTITY", "PAN card");
  addDocType(world, TYPE.addr, "ADDRESS_PROOF", "ADDRESS", "Address proof");
  addDocType(world, TYPE.degree, "DEGREE_CERTIFICATE", "EDUCATION", "Degree certificate");
  addDocType(world, TYPE.medical, null, "MEDICAL", "Test fitness certificate");
  addDocType(world, TYPE.ack, "COMPANY_POLICY", "POLICY_ACK", "Company policy");
}

/** [title, owner, offset, required, document type] in the migration's order. */
export const SEEDED_TASKS: ReadonlyArray<readonly [string, string, number, boolean, string | null]> = [
  ["Send the welcome email and first-day plan", "HR", -3, true, null],
  ["Prepare the laptop and work accounts", "IT", -2, true, null],
  ["Set up building access and the ID card", "ADMIN", 0, true, null],
  ["Share your PAN card", "EMPLOYEE", 0, true, TYPE.pan],
  ["Fill in your bank and emergency contact details in My HR profile", "EMPLOYEE", 3, true, null],
  ["First-week check-in", "MANAGER", 5, true, null],
  ["Share your address proof", "EMPLOYEE", 7, true, TYPE.addr],
  ["Read and accept the company policies", "EMPLOYEE", 7, true, null],
  ["Add to payroll and statutory registrations (PF and ESI where they apply)", "FINANCE", 7, true, null],
  ["Share your degree certificate", "EMPLOYEE", 14, false, TYPE.degree],
  ["30-day check-in", "MANAGER", 30, false, null]
];

/** What the migration seeds: the template under its fixed id and its eleven tasks. */
export function seedStandardJoining(world: HrChangeWorld): void {
  world.hrChecklistTemplate.push({
    id: SEED_TEMPLATE_ID,
    code: "STANDARD_JOINING",
    kind: "ONBOARDING",
    name: "Standard joining",
    description: "The usual steps for a new employee's first month.",
    version: 1,
    archivedAt: null,
    createdById: null,
    updatedById: null,
    createdAt: new Date("2026-12-15T00:00:00Z"),
    updatedAt: new Date("2026-12-15T00:00:00Z")
  });
  SEEDED_TASKS.forEach(([title, ownerRole, offsetDays, required, requiresDocumentTypeId], i) =>
    world.hrChecklistTemplateTask.push({
      id: `seed-task-${i + 1}`,
      templateId: SEED_TEMPLATE_ID,
      title,
      description: null,
      ownerRole,
      ownerUserId: null,
      offsetDays,
      required,
      requiresDocumentTypeId,
      sortOrder: i + 1
    })
  );
}

/** A day key as the Date a @db.Date column holds (UTC midnight). */
export const day = (key: string) => new Date(`${key}T00:00:00Z`);

export interface FixtureTask {
  id?: string;
  title?: string;
  description?: string | null;
  ownerRole?: string;
  assigneeId?: string | null;
  assigneeSource?: "AUTO" | "MANUAL";
  offsetDays?: number;
  dueDate: string;
  required?: boolean;
  requiresDocumentTypeId?: string | null;
  status?: "TODO" | "DONE" | "SKIPPED" | "BLOCKED";
  note?: string | null;
  doneById?: string | null;
  doneAt?: Date | null;
  lastRemindedOn?: string | null;
}

export interface FixtureRun {
  id?: string;
  kind?: string;
  /** The user subject; for a pre-joiner's run (4b D10) pass preJoinerId and leave this out. */
  subjectUserId?: string;
  preJoinerId?: string;
  anchorDate: string;
  status?: "OPEN" | "DONE" | "CANCELLED";
  templateId?: string;
  templateName?: string;
  templateVersion?: number;
  startedById?: string;
  createdAt?: Date;
  cancelReason?: string | null;
  tasks: FixtureTask[];
}

/** The open key a run of `kind` holds while OPEN: the pre-joiner form for a pre-joiner's run, else the user form. */
const openKeyOf = (kind: string, r: FixtureRun) => (r.preJoinerId ? `${kind}:prejoiner:${r.preJoinerId}` : `${kind}:user:${r.subjectUserId}`);

/** A run and its tasks written straight into the world (openKey set while OPEN: the user form, or the pre-joiner form for a
 *  pre-joiner's run). Returns the run id and the task ids in order. */
export function addRun(world: HrChangeWorld, r: FixtureRun): { runId: string; taskIds: string[] } {
  const runId = r.id ?? randomUUID();
  const kind = r.kind ?? "ONBOARDING";
  const status = r.status ?? "OPEN";
  const createdAt = r.createdAt ?? new Date("2026-12-10T09:00:00Z");
  world.hrChecklistRun.push({
    id: runId,
    templateId: r.templateId ?? SEED_TEMPLATE_ID,
    templateVersion: r.templateVersion ?? 1,
    templateName: r.templateName ?? "Standard joining",
    kind,
    subjectUserId: r.subjectUserId ?? null,
    preJoinerId: r.preJoinerId ?? null,
    anchorDate: day(r.anchorDate),
    status,
    openKey: status === "OPEN" ? openKeyOf(kind, r) : null,
    startedById: r.startedById ?? "hal",
    cancelledById: status === "CANCELLED" ? "hal" : null,
    cancelReason: r.cancelReason ?? null,
    completedAt: status === "DONE" ? new Date("2026-12-12T09:00:00Z") : null,
    cancelledAt: status === "CANCELLED" ? new Date("2026-12-12T09:00:00Z") : null,
    createdAt,
    updatedAt: createdAt
  });
  const taskIds = r.tasks.map((t, i) => {
    const id = t.id ?? randomUUID();
    world.hrChecklistTask.push({
      id,
      runId,
      title: t.title ?? `Test task ${i + 1}`,
      description: t.description ?? null,
      ownerRole: t.ownerRole ?? "EMPLOYEE",
      assigneeId: t.assigneeId === undefined ? null : t.assigneeId,
      assigneeSource: t.assigneeSource ?? "AUTO",
      offsetDays: t.offsetDays ?? 0,
      dueDate: day(t.dueDate),
      required: t.required ?? true,
      requiresDocumentTypeId: t.requiresDocumentTypeId ?? null,
      sortOrder: i + 1,
      status: t.status ?? "TODO",
      note: t.note ?? null,
      doneById: t.doneById ?? null,
      doneAt: t.doneAt ?? null,
      lastRemindedOn: t.lastRemindedOn ? day(t.lastRemindedOn) : null,
      createdAt,
      updatedAt: createdAt
    });
    return id;
  });
  return { runId, taskIds };
}
