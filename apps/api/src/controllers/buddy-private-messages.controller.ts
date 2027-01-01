/**
 * Private chat, chats, messages and the inbox. Mounted behind the door (buddy-private.controller.ts).
 *
 *   GET  /chats                     with whom, and when something was sent last
 *   POST /chats                     the chat with one person, made when there is none
 *   POST /chats/:chatId/messages    the sealed copies of one message, one for each device
 *   GET  /inbox                     what waits for the device of this browser
 *   POST /inbox/received            the device has these copies now, by their ids
 *
 * WHILE IT IS STOPPED the list and the inbox go on (privateReader).
 */
import { BUDDY_PRIVATE_LIMITS } from "@timesheet/shared";
import { Router } from "express";
import { answerPrivate, privatePoster, privateReader } from "../middleware/buddy-private-door.js";
import { buddyAllowance, buddyBrowserAllowance } from "../middleware/buddy-live-allowance.js";
import { listPrivateChats, openPrivateChat, privateChatId } from "../services/buddy/private/chats.js";
import { confirmReceived, readInbox } from "../services/buddy/private/inbox.js";
import { sendPrivate } from "../services/buddy/private/send.js";

export const buddyPrivateMessagesRouter = Router();
export const buddyPrivateChatsLimit = buddyAllowance("buddy-private-chats", 60);
/** Each open device asks for itself, and must not use up what the others may ask. */
const inboxLimit = buddyBrowserAllowance("buddy-private-inbox", BUDDY_PRIVATE_LIMITS.inboxPerMinute);
const receivedLimit = buddyBrowserAllowance("buddy-private-received", BUDDY_PRIVATE_LIMITS.inboxPerMinute);

buddyPrivateMessagesRouter.get("/chats", buddyPrivateChatsLimit, async (_req, res) => answerPrivate(res, await listPrivateChats(privateReader(res))));
buddyPrivateMessagesRouter.post("/chats", buddyPrivateChatsLimit, async (req, res) => answerPrivate(res, await openPrivateChat(await privatePoster(res), req.body ?? {})));
// 201 for a repeated one as well: it is the first answer.
buddyPrivateMessagesRouter.post("/chats/:chatId/messages", async (req, res) => answerPrivate(res, await sendPrivate(await privatePoster(res), privateChatId(String(req.params.chatId)), req.body ?? {}), 201));
buddyPrivateMessagesRouter.get("/inbox", inboxLimit, async (req, res) => answerPrivate(res, await readInbox(privateReader(res), req.query)));
buddyPrivateMessagesRouter.post("/inbox/received", receivedLimit, async (req, res) => {
  await confirmReceived(privateReader(res), req.body ?? {});
  res.status(204).end();
});
