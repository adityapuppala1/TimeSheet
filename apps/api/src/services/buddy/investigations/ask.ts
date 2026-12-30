/**
 * Asking for an investigation. The chats are looked up now and kept by number, so that nothing which is named later can fall into the request.
 *
 * WHETHER A CHAT WAS FOUND IS TOLD TO NOBODY here: a request must not work as a way to test who talks to whom. The answer is the same for a chat that exists,
 * one that does not, and a name that two groups have. It is shown after the second approval (view.ts).
 * The one thing that is refused is a chat the asker is or was in. A person they name may have left it before they came, so even that answer can say something: it
 * is given only after the request was counted (limits.ts), and is the same whichever of the named chats it is.
 *
 * EVERYBODY IN A CHAT THAT FITS IS INVOLVED from now on (people.ts), also when several groups fit and none can be read. Their names are kept without saying in which
 * group, and are shown to nobody.
 */
import { randomUUID } from "node:crypto";
import { BUDDY_INVESTIGATION_LIMITS, buddyInvestigationPeopleQuery, buddyInvestigationSchema, type BuddyInvestigationCreated, type BuddyInvestigationPeople, type BuddyInvestigationResult } from "@timesheet/shared";
import { serverTimezone } from "../../../config/env.js";
import { prisma } from "../../../config/prisma.js";
import { AppError } from "../../../middleware/error.js";
import { zonedWallTimeToUtc } from "../../../utils/recipient-time.js";
import { runInBackground } from "../../../utils/run-in-background.js";
import { hrChecklistToday } from "../../hr-checklists/run-views.js";
import { SERVER_READABLE_KINDS, serverMayRead } from "../access.js";
import { SYSTEM_ACCOUNT_DOMAIN } from "../../workspace-metrics.js";
import { cleanLine } from "../body.js";
import { directKeyOf } from "../direct.js";
import { investigationsAreOn, investigationWriter, type BuddyCaller, type BuddyUser } from "../gate.js";
import { CHAT_ITEM, chatCipher, memberItem } from "../keys.js";
import { countInvestigation } from "../limits.js";
import { rememberOpenReports } from "../reports/open-in.js";
import { buddyTx } from "../tx.js";
import { separatePeople } from "../../separate-people.js";
import { addEntry, dbNow } from "./log.js";
import { approverOf, assertByPassword, assertKnownAsker, counted, investigationNotFound, mayAsk, readStandings } from "./people.js";
import { DAY_MS, DETAILS, namedItem, newInvestigationCipher, sealScope, type Details, type InvolvedPerson, type Named } from "./scope.js";
import { mailNotices, tellAsked, writeNotices } from "./tell.js";

type Asked = ReturnType<(typeof buddyInvestigationSchema)["parse"]>;
type NamedChat = Asked["chats"][number];

const notAllowed = () => new AppError(403, "Only super admins and approvers can ask for an investigation.", { code: "BUDDY_INVESTIGATION_NOT_ALLOWED" });
const ownChat = () => new AppError(409, "You can't ask for a chat you take part in.", { code: "BUDDY_INVESTIGATION_OWN_CHAT" });

const peopleIn = (chat: NamedChat): string[] => (chat.kind === "DIRECT" ? chat.personIds : [chat.personId]);

/** The groups with exactly this name that the person is or was in. Only this person's groups are opened for it. */
async function groupsNamed(caller: BuddyCaller, name: string, personId: string): Promise<number[]> {
  const rows = await prisma.buddyChatMember.findMany({
    where: { userId: personId, chat: { kind: { in: ["GROUP"].filter((kind) => SERVER_READABLE_KINDS.includes(kind)) } } },
    orderBy: { chatId: "asc" },
    select: { leftTitleEnc: true, chat: { select: { id: true, kind: true, wrappedKey: true, titleEnc: true } } }
  });
  return rows.flatMap(({ leftTitleEnc, chat }) => {
    if (!serverMayRead(chat)) return [];
    const words = chatCipher(caller, chat);
    const names = [words.tryOpen(chat.titleEnc, CHAT_ITEM, "title"), words.tryOpen(leftTitleEnc, memberItem(personId), "title")];
    return names.includes(name) ? [chat.id] : [];
  });
}
async function directBetween([a, b]: string[]): Promise<number[]> {
  const chat = await prisma.buddyChat.findUnique({ where: { directKey: directKeyOf(a, b) }, select: { id: true, kind: true, wrappedKey: true } });
  return chat && chat.kind === "DIRECT" && serverMayRead(chat) ? [chat.id] : [];
}

const RESULTS = ["NONE", "FOUND"] as const;
const resultOf = (found: number): BuddyInvestigationResult => RESULTS[found] ?? "SEVERAL";

/** The first and the last moment. A day that is not over ends now: nobody can listen in on what will be written. */
export function momentsOf(from: string, to: string, now: Date): { fromAt: Date; toAt: Date } {
  if (to > hrChecklistToday(now)) throw new AppError(422, "The last day can't be in the future.", { code: "BUDDY_INVESTIGATION_DATES" });
  const next = new Date(Date.parse(`${to}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
  const end = zonedWallTimeToUtc(next, 0, 0, null, serverTimezone).getTime() - 1;
  return { fromAt: zonedWallTimeToUtc(from, 0, 0, null, serverTimezone), toAt: new Date(Math.min(end, now.getTime())) };
}

/** Every id as it is stored: the column ignores case. */
async function assertPeopleExist(ids: string[]): Promise<void> {
  const known = new Set((await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true } })).map((u) => u.id));
  if (!ids.every((id) => known.has(id))) throw new AppError(422, "Choose people of this workspace.", { code: "BUDDY_PERSON_INVALID" });
}

/**
 * Somebody to name in a request, also a person who has left: the other searches find those only for administrators. Nothing but the name and that they have left, and
 * for nobody but whoever may ask now. It looks at accounts only, never at chats or requests, so it says nothing about either.
 */
export async function peopleToName(user: BuddyUser, query: unknown): Promise<BuddyInvestigationPeople> {
  const me = (await readStandings(prisma, user.id)).get(user.id);
  if (!me || !mayAsk(me, await dbNow(prisma)) || !(await investigationsAreOn(user))) throw investigationNotFound();
  const { q } = buddyInvestigationPeopleQuery.parse(query);
  const rows = await prisma.user.findMany({
    // "%" and "_" are letters here, not "anything".
    where: { id: { not: me.id }, isAgent: false, accountType: { not: "SYSTEM" }, status: { in: ["ACTIVE", "INACTIVE"] }, NOT: { email: { endsWith: SYSTEM_ACCOUNT_DOMAIN } }, name: { contains: q.replace(/[\\%_]/g, "\\$&") } },
    orderBy: [{ name: "asc" }, { id: "asc" }],
    take: BUDDY_INVESTIGATION_LIMITS.peopleMax,
    select: { id: true, name: true, status: true, deletedAt: true }
  });
  return { people: rows.map(({ id, name, status, deletedAt }) => ({ id, name, hasLeft: status !== "ACTIVE" || deletedAt !== null })) };
}

export async function askForInvestigation(user: BuddyUser, body: unknown): Promise<BuddyInvestigationCreated> {
  const caller = await investigationWriter(user);
  const standings = await readStandings(prisma);
  const [me, now] = [standings.get(caller.id), await dbNow(prisma)];
  if (!me || !mayAsk(me, now)) throw notAllowed();
  const input = buddyInvestigationSchema.parse(body);
  const { fromAt } = momentsOf(input.from, input.to, now);
  const people = [...new Set(input.chats.flatMap(peopleIn))].sort((a, b) => (a < b ? -1 : 1));
  if (people.includes(caller.id)) throw ownChat();
  await assertPeopleExist(people);
  await assertByPassword(prisma, caller.id, user.sessionId);
  // Said of all approvers in general. Whether one of them takes part in a chat is not said, here or later.
  const others = [...standings.values()].filter((s) => s.id !== caller.id && counted(s, now));
  if (others.length < BUDDY_INVESTIGATION_LIMITS.approvals) throw new AppError(409, "Two other approvers are needed who were chosen at least three days ago. Ask a super admin to choose more approvers in the settings.", { code: "BUDDY_INVESTIGATION_APPROVERS" });
  const separate = await separatePeople(prisma, [caller.id, ...others.map((s) => s.id)]);
  assertKnownAsker(separate, caller.id);
  if (!separate.enough({ id: caller.id }, others.map(approverOf), BUDDY_INVESTIGATION_LIMITS.approvals))
    throw new AppError(409, "There are no two approvers who don't depend on you or on each other: one person could have set their passwords, or made their accounts. Ask a super admin to look at the approvers in the settings. It says there what has to be done.", { code: "BUDDY_INVESTIGATION_APPROVERS" });

  await countInvestigation(caller);
  const id = randomUUID();
  const { wrappedKey, cipher } = newInvestigationCipher(caller, id);
  const candidates: number[] = [];
  const chats: { position: number; kind: string; result: string; chatId: number | null; namedEnc: Uint8Array<ArrayBuffer> }[] = [];
  for (const [n, chat] of input.chats.entries()) {
    const name = chat.kind === "GROUP" ? cleanLine(chat.name) : null;
    const found = chat.kind === "DIRECT" ? await directBetween(chat.personIds) : await groupsNamed(caller, name!, chat.personId);
    candidates.push(...found);
    const named: Named = { personIds: peopleIn(chat), name };
    chats.push({ position: n + 1, kind: chat.kind, result: resultOf(found.length), chatId: found.length === 1 ? found[0] : null, namedEnc: cipher.seal(JSON.stringify(named), namedItem(n + 1)) });
  }

  const told = await buddyTx(async (tx) => {
    const at = await dbNow(tx);
    const standing = (await readStandings(tx, caller.id)).get(caller.id);
    if (!standing || !mayAsk(standing, at)) throw notAllowed();
    const row = { id, askedById: caller.id, fromAt, toAt: momentsOf(input.from, input.to, at).toAt, days: input.days, createdAt: at, lapsesAt: new Date(at.getTime() + BUDDY_INVESTIGATION_LIMITS.waitDays * DAY_MS) };
    const inChats = (await tx.buddyChatMember.findMany({ where: { chatId: { in: candidates } }, distinct: ["userId"], select: { userId: true } })).map((m) => m.userId);
    if (inChats.includes(caller.id)) throw ownChat();
    const involved: InvolvedPerson[] = [...people.map((userId) => ({ userId, how: "NAMED" as const })), ...inChats.filter((userId) => !people.includes(userId)).map((userId) => ({ userId, how: "MEMBER" as const }))];
    await tx.buddyInvestigation.create({
      data: { ...row, askedBehind: (await separatePeople(tx, [caller.id])).behind(caller.id), wrappedKey, detailsEnc: cipher.seal(JSON.stringify({ title: input.title, reason: input.reason, from: input.from, to: input.to } satisfies Details), DETAILS), ...sealScope({ ...row, chats }, involved, cipher), chats: { create: chats }, people: { createMany: { data: involved } } },
      select: { id: true }
    });
    await addEntry(tx, { id, entries: 0, entriesMark: "" }, cipher, { what: "ASKED", byId: caller.id, at });
    return writeNotices(tx, [["YOU_ASKED", [caller.id]]]);
  }, true);
  mailNotices(told);
  rememberOpenReports(caller.orgId);
  // Not waited for: how long it takes would say how many approvers are left.
  runInBackground(tellAsked(id), "buddy-investigations");
  return { id };
}
