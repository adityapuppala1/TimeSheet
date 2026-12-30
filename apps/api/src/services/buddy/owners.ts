/**
 * A group whose owners can no longer use Buddy Chat (the account was closed, is no longer an Employee, or no role of it may) gets another one: the admin who
 * has been in it longest, else the member who has. A line in the chat says so. When nobody in it can use Buddy Chat it stays as it is.
 *
 * WHEN: a moment after the account changed on this server, and every night for whatever was missed (retention.ts).
 */
import type { Prisma } from "@prisma/client";
import type { AccountChange } from "../../config/account-change-hook.js";
import { prisma } from "../../config/prisma.js";
import { errorCodeOf } from "../../utils/error-code.js";
import type { BuddyWorkspaceKeyInUse } from "../../utils/buddy-crypto.js";
import { CHAT_SELECT } from "./access.js";
import { tell } from "./events.js";
import { chatCipher } from "./keys.js";
import { inWorkspace, lookUpWorkspace } from "./live/workspace.js";
import { activeOwners } from "./member-rows.js";
import { appendNote } from "./message-write.js";
import { mayUseWhere } from "./people.js";
import { readBuddyStored } from "./settings.js";
import { buddyTx, type BuddyDb } from "./tx.js";
import { getWorkspaceKey } from "./workspace-key.js";
import { isBuddyInUse } from "./in-use.js";

const PAGE = 500;
/** The change is written inside a transaction that may still be open. */
const AFTER_CHANGE_MS = 2_000;

/** What every group is asked with: the workspace's key, and who may use Buddy Chat. Both are read before any transaction. */
interface Holder {
  orgId: string;
  workspaceKey: BuddyWorkspaceKeyInUse;
  mayUse: Prisma.UserWhereInput;
}

async function longestStanding(tx: BuddyDb, chatId: number, mayUse: Prisma.UserWhereInput): Promise<string | null> {
  const members = await tx.buddyChatMember.findMany({ where: { chatId, leftAt: null }, orderBy: [{ joinedAt: "asc" }, { userId: "asc" }], select: { userId: true, role: true } });
  const users = await tx.user.findMany({ where: { AND: [{ id: { in: members.map((m) => m.userId) } }, mayUse] }, select: { id: true } });
  const reachable = new Set(users.map((u) => u.id));
  const possible = members.filter((m) => reachable.has(m.userId));
  return (possible.find((m) => m.role === "ADMIN") ?? possible[0])?.userId ?? null;
}

/** true when somebody was chosen. Safe to repeat: with an owner there is nothing to do. */
async function ensureOwner(holder: Holder, chatId: number): Promise<boolean> {
  return buddyTx(async (tx) => {
    await tx.$queryRaw`SELECT id FROM \`BuddyChat\` WHERE id = ${chatId} FOR UPDATE`;
    const chat = await tx.buddyChat.findUnique({ where: { id: chatId }, select: CHAT_SELECT });
    if (!chat || chat.kind !== "GROUP" || chat.wrappedKey === null || (await activeOwners(tx, chatId, holder.mayUse)).length > 0) return false;
    const next = await longestStanding(tx, chatId, holder.mayUse);
    if (next === null) return false;
    await tx.buddyChatMember.update({ where: { chatId_userId: { chatId, userId: next } }, data: { role: "OWNER" }, select: { userId: true } });
    const seq = await appendNote(tx, chatCipher(holder, chat), chat, { event: "NEW_OWNER", userIds: [next] });
    await tell(tx, [{ chatId, kind: "message", seq }, { chatId, kind: "chat" }]);
    return true;
  });
}

async function chooseIn(orgId: string, chatIds: readonly number[], mayUse: Prisma.UserWhereInput): Promise<number> {
  if (chatIds.length === 0) return 0;
  const holder = { orgId, workspaceKey: await getWorkspaceKey(orgId), mayUse };
  let chosen = 0;
  for (const chatId of chatIds) if (await ensureOwner(holder, chatId)) chosen += 1;
  return chosen;
}

/** Every group of the workspace. Answers how many got a new owner. */
export async function chooseMissingOwners(orgId: string): Promise<number> {
  let chosen = 0;
  const mayUse = await mayUseWhere();
  for (let after = 0; ; ) {
    const groups = await prisma.buddyChat.findMany({ where: { id: { gt: after }, kind: "GROUP", wrappedKey: { not: null } }, orderBy: { id: "asc" }, take: PAGE, select: { id: true } });
    if (groups.length === 0) return chosen;
    after = groups.at(-1)!.id;
    const owners = await prisma.buddyChatMember.findMany({ where: { chatId: { in: groups.map((g) => g.id) }, leftAt: null, role: "OWNER" }, select: { chatId: true, userId: true } });
    const users = await prisma.user.findMany({ where: { AND: [{ id: { in: [...new Set(owners.map((o) => o.userId))] } }, mayUse] }, select: { id: true } });
    const reachable = new Set(users.map((u) => u.id));
    const kept = new Set(owners.filter((o) => reachable.has(o.userId)).map((o) => o.chatId));
    chosen += await chooseIn(orgId, groups.map((g) => g.id).filter((id) => !kept.has(id)), mayUse);
  }
}

/** The groups these people own. */
async function chooseAfterLeaving(orgId: string, userIds: readonly string[]): Promise<void> {
  if (!(await readBuddyStored()).settings.enabled) return;
  const mayUse = await mayUseWhere();
  const still = await prisma.user.findMany({ where: { AND: [{ id: { in: [...userIds] } }, mayUse] }, select: { id: true } });
  const gone = userIds.filter((id) => !still.some((u) => u.id === id));
  if (gone.length === 0) return;
  const owned = await prisma.buddyChatMember.findMany({ where: { userId: { in: gone }, leftAt: null, role: "OWNER" }, orderBy: { chatId: "asc" }, select: { chatId: true } });
  await chooseIn(orgId, [...new Set(owned.map((m) => m.chatId))], mayUse);
}

/** Called for every change of an account, so it does nothing in a workspace that did not use Buddy Chat since this server started. */
export function chooseOwnersAfter({ orgId, userIds }: AccountChange): void {
  if (userIds.length === 0 || !isBuddyInUse(orgId)) return;
  const work = async () => {
    const workspace = await lookUpWorkspace(orgId);
    if (workspace) await inWorkspace(workspace, () => chooseAfterLeaving(orgId, userIds));
  };
  setTimeout(() => {
    work().catch((error: unknown) => console.error(`[buddy] choosing a new owner failed, the nightly job tries again: ${errorCodeOf(error)}`));
  }, AFTER_CHANGE_MS).unref();
}
