/**
 * AI help in Buddy Chat (shared buddy-ai.ts). Runs only when a person presses a button, on what that person can read, and answers only them.
 *
 * THE ORDER, for every helper: may they use Buddy Chat, are they in this chat, may they use this helper, is their last request done, are they within their
 * limit, and then the AI layer's own switch and budget. When the model has answered, the first questions are asked again, about the account as it is then.
 *
 * THE TEXT GOES WHERE THE SCREEN SAID: the request names the receiver the person read, and another one is a refusal (receiver.ts).
 * WHEN THE PERSON LEAVES, IT ENDS: `signal` is asked before each step and stops the model.
 *
 * NOTHING IS KEPT: no text goes into a table, a log, a live event or an error (services/ai.service.ts, withoutChatText).
 * NOTHING IS DONE: an answer is text for a screen. Sending a message or creating a ticket is a request of its own that a person makes.
 */
import {
  BUDDY_AI_LIMITS,
  buddyImproveSchema,
  buddySummarySchema,
  buddyTicketDraftSchema,
  buddyTranslateSchema,
  permissions,
  type BuddyAiHelper,
  type BuddyAiReceiver,
  type BuddyImproved,
  type BuddySummary,
  type BuddyTicketDraft,
  type BuddyTranslated
} from "@timesheet/shared";
import { prisma } from "../../../config/prisma.js";
import { AppError } from "../../../middleware/error.js";
import { AI_PROVIDER_CHANGED, aiCallStopped, askBuddyHelp } from "../../ai.service.js";
import { accessOf, hasModule } from "../../module-access.service.js";
import type { BuddyAccess } from "../access.js";
import { assertMayUseAi, buddyWriter, type BuddyCaller, type BuddyUser } from "../gate.js";
import { aloneWithAi, countAi } from "../limits.js";
import { namePeople } from "../people.js";
import { readPoints, readText, readTicket } from "./answer.js";
import { nameBook, newMarks, type Marks, type NameBook } from "./marks.js";
import { improvePrompt, summaryPrompt, ticketPrompt, translatePrompt, type Prompt, type PromptMessage } from "./prompts.js";
import { aiReceiver, assertReceiver, mayReceive, receiverChanged } from "./receiver.js";
import { chosenMessage, discussionOf, isAsRead, missedMessages, openForAi, type SourceMessage } from "./source.js";

export interface AiAsker extends BuddyUser {
  permissions?: readonly string[];
}

/** Everybody who can be named in a text: also people of other teams, and those who left. */
const NAMES_MOST = 20_000;
const workspaceNames = async (): Promise<NameBook> => nameBook((await prisma.user.findMany({ select: { name: true }, take: NAMES_MOST })).map((user) => user.name));

/** Whoever is in the chat now. */
async function memberNames(caller: BuddyCaller, access: BuddyAccess): Promise<string[]> {
  const members = await prisma.buddyChatMember.findMany({ where: { chatId: access.chat.id, leftAt: null }, select: { userId: true } });
  return (await namePeople(caller.orgId, members.map((member) => member.userId))).map((person) => person.name);
}

/** The account as it is now, with what its role may do now: nothing from the beginning of this request (middleware/auth.ts asks the same). */
async function askerNow(id: string): Promise<AiAsker> {
  const user = await prisma.user.findUnique({ where: { id }, select: { status: true, deletedAt: true, accountType: true, isAgent: true, role: { select: { name: true, permissions: { select: { permission: { select: { key: true } } } } } } } });
  if (!user || user.deletedAt || user.status !== "ACTIVE") throw new AppError(401, "Invalid session");
  const access = await accessOf(user.role.name, user.role.permissions.map((row) => row.permission.key), false, user.accountType);
  return { id, role: user.role.name, accountType: user.accountType, isAgent: user.isAgent, permissions: access.permissions, deniedModules: access.deniedModules };
}
function assertMayMakeTickets(user: AiAsker): void {
  if (!user.permissions?.includes(permissions.TICKETS_WRITE) || !hasModule(user, "tickets.items")) throw new AppError(403, "You can't create tickets.", { code: "BUDDY_AI_NO_TICKETS" });
}

interface Request {
  caller: BuddyCaller;
  helper: BuddyAiHelper;
  /** What the screen said. */
  receiver: BuddyAiReceiver;
  signal: AbortSignal;
}
const stillThere = (signal: AbortSignal) => {
  if (signal.aborted) throw aiCallStopped();
};

async function answerOf({ caller, helper, receiver, signal }: Request, prompt: Prompt): Promise<Record<string, unknown> | null> {
  try {
    return await askBuddyHelp({ helper, ...prompt, userId: caller.id, signal, mayReceive: mayReceive(receiver) });
  } catch (error) {
    if (!(error instanceof AppError) || error.code !== AI_PROVIDER_CHANGED) throw error;
    throw receiverChanged(await aiReceiver(), "The AI service was changed in the meantime. The text did not go to the new one. Read where it goes now, then try again.");
  }
}

async function ask<T>(request: Request, prompt: Prompt, readAnswer: (raw: Record<string, unknown> | null) => T | null, source?: { chatId: number; messages: readonly SourceMessage[] }): Promise<T> {
  const { caller, helper, receiver, signal } = request;
  await assertReceiver(receiver);
  stillThere(signal);
  return aloneWithAi(caller, async () => {
    stillThere(signal);
    await countAi(caller);
    const raw = await answerOf(request, prompt);
    stillThere(signal);
    const user = await askerNow(caller.id);
    const now = await buddyWriter(user);
    await assertMayUseAi(user, now, helper);
    if (helper === "draftTicket") assertMayMakeTickets(user);
    if (source) await isAsRead(now, source.chatId, source.messages);
    const answer = readAnswer(raw);
    if (answer === null) throw new AppError(502, "The AI gave no usable answer. Try again.", { code: "BUDDY_AI_FAILED" });
    return answer;
  });
}

/** Names by id, as this workspace writes them. */
async function sendersOf(caller: BuddyCaller, messages: readonly SourceMessage[]): Promise<(message: SourceMessage) => string> {
  const names = new Map((await namePeople(caller.orgId, messages.map((message) => message.senderId))).map((person) => [person.id, person.name]));
  return (message) => names.get(message.senderId ?? "") ?? "Former user";
}
/** Numbered from 1: the model learns nothing of the chat's own numbers. */
const numbered = (messages: readonly SourceMessage[], marks: Marks, senderOf: (message: SourceMessage) => string): PromptMessage[] =>
  messages.map((message, i) => ({ n: i + 1, from: marks.person(senderOf(message)), text: marks.hide(message.text) }));

export async function summarise(user: AiAsker, body: unknown, signal: AbortSignal): Promise<BuddySummary> {
  const caller = await buddyWriter(user);
  const { chatId, afterSeq, receiver } = buddySummarySchema.parse(body);
  const access = await openForAi(caller, chatId);
  await assertMayUseAi(user, caller, "catchUp");
  const { messages, newestOnly } = await missedMessages(caller, access, afterSeq);
  if (messages.length < BUDDY_AI_LIMITS.summaryMin && !newestOnly) return { state: "TOO_FEW" };
  const [book, members, senderOf] = await Promise.all([workspaceNames(), memberNames(caller, access), sendersOf(caller, messages)]);
  const marks = newMarks(book, { members, texts: messages.map((message) => message.text) });
  const sent = numbered(messages, marks, senderOf);
  const points = await ask({ caller, helper: "catchUp", receiver, signal }, summaryPrompt(sent), (raw) => readPoints(raw, marks, new Set(sent.map(({ n }) => n))), { chatId, messages });
  const from = (n: number) => {
    const message = messages[n - 1];
    return { seq: message.seq, threadSeq: message.threadSeq, sender: senderOf(message), sentAt: message.sentAt.toISOString() };
  };
  return { state: "DONE", messages: messages.length, fromAt: messages[0].sentAt.toISOString(), newestOnly, points: points.map((point) => ({ text: point.text, from: point.messages.map(from) })), used: messages.map(({ seq, editChangeSeq }) => ({ seq, editChangeSeq })) };
}

/** Of the text somebody is writing. It is no message yet, so there is no chat to open. */
export async function improveText(user: AiAsker, body: unknown, signal: AbortSignal): Promise<BuddyImproved> {
  const caller = await buddyWriter(user);
  const { text, how, receiver } = buddyImproveSchema.parse(body);
  await assertMayUseAi(user, caller, "improveText");
  const marks = newMarks(await workspaceNames(), "AS_WRITTEN");
  return { text: await ask({ caller, helper: "improveText", receiver, signal }, improvePrompt(marks.hide(text), how), (raw) => readText(raw, marks)) };
}

export async function translateMessage(user: AiAsker, body: unknown, signal: AbortSignal): Promise<BuddyTranslated> {
  const caller = await buddyWriter(user);
  const { chatId, seq, language, receiver } = buddyTranslateSchema.parse(body);
  const access = await openForAi(caller, chatId);
  await assertMayUseAi(user, caller, "translate");
  const message = await chosenMessage(caller, access, seq);
  const marks = newMarks(await workspaceNames(), "AS_WRITTEN");
  const text = await ask({ caller, helper: "translate", receiver, signal }, translatePrompt(marks.hide(message.text), language), (raw) => readText(raw, marks), { chatId, messages: [message] });
  return { text, language };
}

/** The title and description of a ticket, for the form. Whoever could not create the ticket gets no draft of one. */
export async function draftTicket(user: AiAsker, body: unknown, signal: AbortSignal): Promise<BuddyTicketDraft> {
  const caller = await buddyWriter(user);
  const { chatId, seq, receiver } = buddyTicketDraftSchema.parse(body);
  const access = await openForAi(caller, chatId);
  await assertMayUseAi(user, caller, "draftTicket");
  assertMayMakeTickets(user);
  const chosen = await chosenMessage(caller, access, seq);
  const messages = await discussionOf(caller, access, chosen);
  const [book, members, senderOf] = await Promise.all([workspaceNames(), memberNames(caller, access), sendersOf(caller, messages)]);
  const marks = newMarks(book, { members, texts: messages.map((message) => message.text) });
  const sent = numbered(messages, marks, senderOf);
  const draft = await ask({ caller, helper: "draftTicket", receiver, signal }, ticketPrompt(sent, messages.findIndex((message) => message.seq === seq) + 1), (raw) => readTicket(raw, marks), { chatId, messages });
  return { ...draft, messages: messages.length, fromAt: messages[0].sentAt.toISOString(), toAt: messages.at(-1)!.sentAt.toISOString() };
}
