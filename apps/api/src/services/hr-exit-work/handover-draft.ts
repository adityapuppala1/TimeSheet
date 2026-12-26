/** "Draft notes" (programme phase 8 D25): only items of this handover, and only those the reader may open. Nothing is saved. */
import { HR_HANDOVER_NOTE_MAX, hrHandoverDraftSchema, type HrHandoverDraft } from "@timesheet/shared";
import { prisma } from "../../config/prisma.js";
import { htmlToPlainText } from "../../utils/sanitize.js";
import { audit } from "../audit.service.js";
import { draftHandoverNotes } from "../hr-exit-ai/index.js";
import type { HrHandoverFacts } from "../hr-exit-prompts.js";
import { ipOf } from "../hr-organisation/org-shared.js";
import { assertHrmsModuleEnabled } from "../hrms-settings.service.js";
import { loadHandoverSight } from "./access.js";
import { exitForbidden, exitState } from "./errors.js";
import { heldItems } from "./handover-lines.js";
import { openableProjects, plansHandover } from "./handover-view.js";
import type { HrExitActor } from "./settings.js";

type Item = { kind: "TICKET" | "PROJECT"; itemId: string };

/** The items in the order asked for. One that is not the leaver's, or that this reader cannot open, is left out. */
async function factsOf(viewer: HrExitActor, leaverId: string, items: readonly Item[]): Promise<Array<{ item: Item; facts: HrHandoverFacts }>> {
  const idsOf = (kind: Item["kind"]) => items.filter((i) => i.kind === kind).map((i) => i.itemId);
  const opens = await openableProjects(viewer);
  const tickets = await heldItems(prisma, leaverId, "TICKET", items.length, idsOf("TICKET"));
  const projects = await heldItems(prisma, leaverId, "PROJECT", items.length, idsOf("PROJECT"));
  const ticketRows = await prisma.ticket.findMany({ where: { id: { in: tickets } }, select: { id: true, title: true, status: true, priority: true, description: true, projectId: true } });
  const projectRows = await prisma.project.findMany({ where: { id: { in: projects.filter(opens) } }, select: { id: true, name: true } });
  return items.flatMap((item): Array<{ item: Item; facts: HrHandoverFacts }> => {
    if (item.kind === "PROJECT") {
      const project = projectRows.find((p) => p.id === item.itemId);
      return project ? [{ item, facts: { kind: "PROJECT", title: project.name } }] : [];
    }
    const t = ticketRows.find((r) => r.id === item.itemId);
    if (!t || !opens(t.projectId)) return [];
    return [{ item, facts: { kind: "TICKET", title: t.title, status: t.status, priority: t.priority, text: htmlToPlainText(t.description ?? "").trim().slice(0, 500) } }];
  });
}

const counted = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;
function sourceOf(sent: ReadonlyArray<{ item: Item }>): string {
  const tickets = sent.filter((s) => s.item.kind === "TICKET").length;
  const projects = sent.length - tickets;
  const parts = [...(tickets > 0 ? [counted(tickets, "ticket")] : []), ...(projects > 0 ? [counted(projects, "project")] : [])];
  return `Written from ${parts.join(" and ")}. Names were left out.`;
}

export async function draftExitHandover(actor: HrExitActor, exitId: string, body: unknown): Promise<HrHandoverDraft> {
  const { items } = hrHandoverDraftSchema.parse(body);
  const sight = await loadHandoverSight(actor, exitId);
  if (!plansHandover(sight)) throw exitForbidden();
  await assertHrmsModuleEnabled("offboarding");
  const sent = await factsOf(actor, sight.leaver.id, items);
  if (sent.length === 0) throw exitState("None of these lines can be read for a draft. Choose lines you can open.");
  const people = await prisma.user.findMany({ where: { isAgent: false }, select: { name: true } });
  const notes = await draftHandoverNotes(sent.map((s) => s.facts), people.map((p) => p.name), HR_HANDOVER_NOTE_MAX, actor.id);
  await audit(actor.id, "hr.exit_handover_drafted", "HrExit", exitId, { exitId, subjectUserId: sight.exit.userId, sent: sent.length, notes: notes.size }, ipOf(actor));
  return { notes: [...notes].map(([i, note]) => ({ ...sent[i].item, note })), source: sourceOf(sent) };
}
