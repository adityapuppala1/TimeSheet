/**
 * Adding a person to a project: who may, and the write. For `POST /projects/:id/assignments` and for the handover of a leaver's projects
 * (HRMS programme phase 8 D12).
 *
 *  - SUPER_ADMIN / ADMIN: can assign anyone to any project
 *  - MANAGER / TEAM_LEAD: can assign themselves and their direct reports, only to projects they already belong to
 */
import type { Prisma, UserProjectAssignment } from "@prisma/client";
import { prisma } from "../config/prisma.js";

export const mayAssignToAnyProject = (role: string | undefined) => role === "SUPER_ADMIN" || role === "ADMIN";
export const mayAssignToSomeProject = (role: string | undefined) => mayAssignToAnyProject(role) || role === "MANAGER" || role === "TEAM_LEAD";

export async function mayAssignToProject(actor: { id: string; role?: string }, projectId: string, targetUserId: string, db: Prisma.TransactionClient = prisma): Promise<boolean> {
  if (mayAssignToAnyProject(actor.role)) return true;
  if (!mayAssignToSomeProject(actor.role)) return false;
  if ((await db.userProjectAssignment.findFirst({ where: { projectId, userId: actor.id } })) === null) return false;
  if (targetUserId === actor.id) return true;
  const target = await db.user.findUnique({ where: { id: targetUserId }, select: { managerId: true } });
  return target?.managerId === actor.id;
}

export function writeProjectAssignment(db: Prisma.TransactionClient, projectId: string, userId: string): Promise<UserProjectAssignment> {
  return db.userProjectAssignment.upsert({ where: { userId_projectId: { userId, projectId } }, update: {}, create: { userId, projectId } });
}
