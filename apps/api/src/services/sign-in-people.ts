/**
 * WHO ELSE COULD BE SIGNED IN AS SOMEBODY. Whoever sets another person's password or address, points the workspace's mails at themselves, or sets up a sign-in provider
 * could be that person from then on, without any limit in time. Each of these is written down (sign-in-record.ts) with everybody who could have done it, and never cleared or
 * changed. Investigations go by it; nobody's ordinary sign-in asks.
 *
 * WITH EVERYBODY WHO COULD HAVE DONE IT (`behind`): an administrator who acts as a colleague would otherwise leave only that colleague's name.
 *
 * A PERSON'S OWN CHANGE of their password proves nothing here, although it asks for the present one: whoever set that one knows it. A reset by somebody else
 * does, because the earlier password is worth nothing after it. So does an emailed link, as far as nobody else changed the mails, or the address it went to.
 *
 * NOTHING HERE COMPARES PEOPLE. Whether two of them could be one person is decided in separate-people.ts alone.
 */
import type { Prisma } from "@prisma/client";
import { controlPrisma } from "../config/control-prisma.js";
import { prisma } from "../config/prisma.js";
import { requireTenantContext, tenantContext } from "../config/tenant-context.js";
import { AppError } from "../middleware/error.js";
import { isHrLockContention, isOutOfConnections } from "../utils/lock-contention.js";
import { cameByPassword, DEVICE_KEY_METHOD } from "./session-method.js";
import { UNKNOWN, type By } from "./sign-in-record.js";

export { gainsPower, NOBODY_KNOWN, noteSignIn, storedPeople, UNKNOWN, type By, type PersonChange, type WorkspaceChange } from "./sign-in-record.js";

type Db = Prisma.TransactionClient;
/** Mails with a link that signs somebody in, and the one that tells of all this. */
export const SIGN_IN_MAILS: ReadonlySet<string> = new Set(["reset", "workspace.join_approved", "user.invite", "buddy.investigation"]);

type Row = { byId: string | null; behind: string };
/** Everybody who could have done what a row says. For this file and separate-people.ts. */
export const peopleOf = ({ byId, behind }: Row): string[] => [byId ?? UNKNOWN, ...(JSON.parse(behind) as string[])];
const without = (userId: string, people: Iterable<string>): string[] => [...new Set(people)].filter((id) => id !== userId);

const ROW = { byId: true, behind: true } as const satisfies Prisma.SignInChangeSelect;
const rowsOf = (db: Db, where: Prisma.SignInChangeWhereInput) => db.signInChange.findMany({ where, orderBy: { id: "asc" }, select: { ...ROW, what: true, fresh: true } });

/** Everybody who ever changed one of these providers. Only a row from when there was nothing before it says that nobody else did. */
async function providerPeople(db: Db, providers: readonly string[]): Promise<string[]> {
  const rows = await rowsOf(db, { ofId: null, what: { in: [...providers] } });
  return [...rows.flatMap(peopleOf), ...(providers.every((p) => rows.some((r) => r.what === p && r.fresh)) ? [] : [UNKNOWN])];
}
/** Everybody who could read or redirect the workspace's mails. The deployment's own mail server is nobody's here. */
async function mailPeople(db: Db): Promise<string[]> {
  const [rows, server, texts] = await Promise.all([
    rowsOf(db, { ofId: null, what: { in: ["MAIL_SERVER", "MAIL_TEXT"] } }),
    db.globalMailSettings.findUnique({ where: { id: "global" }, select: { host: true, updatedById: true } }),
    db.emailTemplate.findMany({ where: { key: { in: [...SIGN_IN_MAILS] } }, select: { updatedById: true } })
  ]);
  return [...rows.flatMap(peopleOf), ...(server?.host ? [server.updatedById ?? UNKNOWN] : []), ...texts.map((t) => t.updatedById ?? UNKNOWN)];
}

/** PASSWORD_BEFORE: set by somebody before this table was there. */
const PASSWORDS = ["PASSWORD", "RESET_LINK", "PASSWORD_BEFORE"];
/** Who else could know this person's password. */
async function behindPassword(db: Db, userId: string): Promise<string[]> {
  const last = await db.signInChange.findFirst({ where: { ofId: userId, what: { in: PASSWORDS } }, orderBy: { id: "desc" }, select: ROW });
  return last ? without(userId, peopleOf(last)) : [];
}

/** How this session was signed in to. null: nobody wrote it down, or it is not theirs. */
async function methodOf(db: Db, userId: string, sessionId: string | undefined): Promise<string | null> {
  const session = sessionId === undefined ? null : await db.session.findUnique({ where: { id: sessionId }, select: { authMethod: true, userId: true } });
  return session?.userId === userId ? session.authMethod : null;
}
/** Only a session that says so. One whose way in nobody knows is none, also where no provider is set up. */
export const isByPassword = async (db: Db, userId: string, sessionId: string | undefined): Promise<boolean> => (await methodOf(db, userId, sessionId)) === "PASSWORD";
/** With a phone's key (device-keys/). It was added with the password, so whoever could know that one is behind it as well. */
export const isByDeviceKey = async (db: Db, userId: string, sessionId: string | undefined): Promise<boolean> => (await methodOf(db, userId, sessionId)) === DEVICE_KEY_METHOD;

/** The providers a session could have come through. An unknown way in counts as every one that is or was set up. */
async function providersOf(db: Db, userId: string, sessionId: string | undefined): Promise<string[]> {
  const method = await methodOf(db, userId, sessionId);
  if (cameByPassword(method)) return [];
  if (method !== null) return [method];
  const [now, ever] = await Promise.all([
    controlPrisma.orgSsoConfig.findMany({ where: { organizationId: requireTenantContext().orgId }, select: { providerType: true } }),
    db.signInChange.findMany({ where: { ofId: null, what: { startsWith: "SSO_" } }, distinct: ["what"], select: { what: true } })
  ]);
  return [...new Set([...now.map((c) => `SSO_${c.providerType}`), ...ever.map((r) => r.what)])];
}

/** Who else could be the one in this session. */
export async function behindSession(db: Db, userId: string, sessionId: string | undefined): Promise<string[]> {
  const providers = await providersOf(db, userId, sessionId);
  if (providers.length === 0) return behindPassword(db, userId);
  // A provider signs in whoever has the address.
  const addresses = await rowsOf(db, { ofId: userId, what: "EMAIL" });
  return without(userId, [...(await providerPeople(db, providers)), ...addresses.flatMap(peopleOf), ...(await behindPassword(db, userId))]);
}
const byOf = async (db: Db, userId: string, sessionId: string | undefined): Promise<By> => ({ id: userId, behind: await behindSession(db, userId, sessionId) });

/** Whoever this request comes from. `role`: the active one it was judged by, where that matters. `sessionId`: the request's own, when left out. */
export interface Actor {
  id: string;
  role?: string;
  sessionId?: string;
}
/** For every transaction that begins with `lockActor`: what is read after a lock is what was committed before it was given. */
export const ACTOR_TX = { isolationLevel: "ReadCommitted" } as const;
const signedOut = () => new AppError(401, "You were signed out, so nothing was changed. Sign in and try again.", { code: "SIGNED_OUT" });

/**
 * WHOEVER MAKES A CHANGE, ASKED AGAIN IN THE TRANSACTION OF THE CHANGE, before anything else in it. What was found out when the request came in may be over: they were signed
 * out, their password was reset, their account or their role was taken away. Then nothing is changed.
 *
 * `changed`: the accounts this transaction writes to, or whose rows its writes reach, also their own. They are locked for writing and the actor's for reading, always in the order of
 * their ids; the session after them, for writing as well when their own account is among `changed`: such a change ends sessions, and one that held this row only for reading would wait
 * for the stamp of when it was last used, which waits for it. `read`: others whose rows its writes only refer to, such as a manager. Whoever sets a password holds the same row and ends the sessions in the same transaction, so a change is either before that, or refused here.
 *
 * Gives back who was behind it, worked out while the locks are held. A request without a session (none of the web app's) is judged by the account alone, and its way in counts as unknown.
 */
export async function lockActor(tx: Db, actor: Actor, changed: readonly string[] = [], read: readonly string[] = []): Promise<() => Promise<By>> {
  // The column ignores case.
  const [own, writes] = [actor.id.toLowerCase(), new Set(changed.map((id) => id.toLowerCase()))];
  for (const id of [...new Set([own, ...writes, ...read.map((id) => id.toLowerCase())])].sort((a, b) => (a < b ? -1 : 1))) {
    if (writes.has(id)) await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${id} FOR UPDATE`;
    else await tx.$queryRaw`SELECT id FROM \`User\` WHERE id = ${id} LOCK IN SHARE MODE`;
  }
  const here = tenantContext.getStore()?.session;
  const sessionId = actor.sessionId ?? (here?.userId.toLowerCase() === own ? here.id : undefined);
  if (sessionId !== undefined) {
    if (writes.has(own)) await tx.$queryRaw`SELECT id FROM \`Session\` WHERE id = ${sessionId} FOR UPDATE`;
    else await tx.$queryRaw`SELECT id FROM \`Session\` WHERE id = ${sessionId} LOCK IN SHARE MODE`;
    const session = await tx.session.findUnique({ where: { id: sessionId }, select: { userId: true, revokedAt: true } });
    if (session?.userId.toLowerCase() !== own || session.revokedAt !== null) throw signedOut();
  }
  const account = await tx.user.findUnique({ where: { id: actor.id }, select: { status: true, deletedAt: true, role: { select: { name: true } } } });
  if (account?.status !== "ACTIVE" || account.deletedAt !== null) throw signedOut();
  if (actor.role !== undefined && account.role.name !== actor.role) throw new AppError(403, "Your own role was changed, so nothing was done. Reload the page and try again.", { code: "ROLE_CHANGED" });
  let by: Promise<By> | undefined;
  return () => (by ??= byOf(tx, actor.id, sessionId));
}
/** Lost to somebody who changed the same accounts at the same moment: a 409 in the caller's words, never a 500. */
export const orBusy = (message: string) => (error: unknown): never => {
  throw isHrLockContention(error) ? new AppError(409, message, { code: "USER_BUSY" }) : error;
};

const crowded = () => new AppError(503, "Many people are signing in. Try again in a moment.", { code: "SIGN_IN_CROWDED" });
/** `work`, unless no connection became free in time: that is nobody's account, and says so. */
export const unlessCrowded = async <T>(work: () => Promise<T>, begun: () => boolean = () => true): Promise<T> => {
  try {
    return await work();
  } catch (error) {
    throw isOutOfConnections(error, begun()) ? crowded() : error;
  }
};
/**
 * For signing in, and for a person's own change of how they do. In the morning many come at once and a workspace has few connections, so it waits longer for one than
 * Prisma does by itself (2 seconds, and 5 for the work). None in that time is a 503. `busy` is said only when the same account really is being changed.
 */
export async function signInTransaction<T>(busy: string, work: (tx: Db) => Promise<T>): Promise<T> {
  let begun = false;
  const run = (tx: Db) => {
    begun = true;
    return work(tx);
  };
  return unlessCrowded(() => prisma.$transaction(run, { ...ACTOR_TX, maxWait: 15_000, timeout: 20_000 }), () => begun).catch(orBusy(busy));
}

/** Whoever used an emailed link: the person, or somebody who could have it. */
export async function byResetLink(db: Db, userId: string): Promise<By> {
  const addresses = await rowsOf(db, { ofId: userId, what: "EMAIL" });
  return { id: userId, behind: without(userId, [...(await mailPeople(db)), ...addresses.flatMap(peopleOf)]) };
}

export interface SignInMarks {
  /** The last change of any kind, also by the person themselves with an emailed link. */
  changedAt: Date | null;
  /** The last one that somebody else made or could have made. */
  takenAt: Date | null;
}
export async function signInMarks(db: Db, userIds: readonly string[]): Promise<(userId: string) => SignInMarks> {
  const rows = await db.signInChange.findMany({ where: { ofId: { in: [...userIds] }, what: { notIn: ["CREATED", "ROLE", "TYPE"] } }, orderBy: { at: "asc" }, select: { ...ROW, ofId: true, at: true } });
  return (userId) => {
    const mine = rows.filter((r) => r.ofId === userId);
    return { changedAt: mine.at(-1)?.at ?? null, takenAt: mine.filter((r) => without(userId, peopleOf(r)).length > 0).at(-1)?.at ?? null };
  };
}
/** Of each person, the last change of the workspace's ways to sign in after `from` that somebody else made or could have made. */
export async function workspaceMarks(db: Db, from: Date): Promise<(userId: string) => Date | null> {
  const rows = await db.signInChange.findMany({ where: { ofId: null, at: { gt: from } }, orderBy: { at: "asc" }, select: { ...ROW, at: true } });
  return (userId) => rows.filter((r) => without(userId, peopleOf(r)).length > 0).at(-1)?.at ?? null;
}
