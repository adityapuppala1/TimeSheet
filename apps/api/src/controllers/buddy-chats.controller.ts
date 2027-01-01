/**
 * Buddy Chat's chats, messages, groups and buddies, under /api/buddy (docs/API.md). The live connection is in buddy-live.controller.ts.
 *
 * EVERY ROUTE begins with buddyReader or buddyWriter (services/buddy/gate.ts: may this person use Buddy Chat), and every route of a
 * chat goes through services/buddy/access.ts (may they read or write in this one). Bodies are parsed in the services.
 *
 * ANSWERS DO NOT PASS res.json. app.ts makes it turn every string that begins with "/uploads/" into a link that opens the file, and
 * here such a string can be something a person typed: a group's name would open any file it names. Pictures are signed in people.ts.
 */
import { Router, type ErrorRequestHandler, type Request, type RequestHandler, type Response } from "express";
import { ZodError } from "zod";
import { requireAuth } from "../middleware/auth.js";
import { buddyAllowance, tooManyRequests } from "../middleware/buddy-live-allowance.js";
import { AppError } from "../middleware/error.js";
import { hrSharedRateLimit } from "../middleware/hr-shared-rate-limit.js";
import { inStep } from "../middleware/in-step.js";
import { sendWithFiles, dropPending, listPending, sendRest, type SendAnswer } from "../services/buddy/files/send.js";
import { answerFile, openFile, type FilePiece } from "../services/buddy/files/download.js";
import { forwardMessage } from "../services/buddy/files/forward.js";
import { getLibrary } from "../services/buddy/files/library.js";
import { pinMessage } from "../services/buddy/files/pins.js";
import { contentPath, letPlay, PLAY_COOKIE, playerSession } from "../services/buddy/files/play.js";
import { fileNotFound } from "../services/buddy/files/rows.js";
import { openPicture, pictureWaiting, removePicture } from "../services/buddy/files/group-picture.js";
import { dropUpload, finishUpload, PART_SLOW, putPart, startPicture, startUpload, viewUpload } from "../services/buddy/files/upload.js";
import { openReportFile } from "../services/buddy/reports/files.js";
import { chatNotFound, messageNotFound } from "../services/buddy/access.js";
import { listChats, openDirect, viewChat } from "../services/buddy/chats.js";
import { changeContact, findColleagues, getContacts } from "../services/buddy/contacts.js";
import { buddyPoster, buddyReader, buddyWriter, type BuddyCaller } from "../services/buddy/gate.js";
import { changeGroup, createGroup } from "../services/buddy/groups.js";
import { groupPeople, groupSources } from "../services/buddy/group-start.js";
import { countSend } from "../services/buddy/live/health.js";
import { addMembers, changeRole, leaveGroup, listMembers, removeMember } from "../services/buddy/members.js";
import { getChanges, getMessages, getReactions, getThread } from "../services/buddy/message-read.js";
import { deleteMessage, editMessage, react } from "../services/buddy/message-write.js";
import { changeMine, getReads, markRead, saveDraft } from "../services/buddy/mine.js";
import { changeChoices, viewChoices } from "../services/buddy/notices/choices.js";
import { getNotice } from "../services/buddy/notices/notice.js";
import { decideReport } from "../services/buddy/reports/decide.js";
import { myReports, reportMessage } from "../services/buddy/reports/raise.js";
import { askForReporter, listReports, openReport, reportsWaiting } from "../services/buddy/reports/read.js";
import { acceptRules } from "../services/buddy/rules.js";
import { searchMessages } from "../services/buddy/search/find.js";
import { statusOfPeople } from "../services/buddy/status.js";
import { getUnread } from "../services/buddy/unread.js";
import { errorCodeOf } from "../utils/error-code.js";

export const buddyChatsRouter = Router();
// Here and not for the router above: whoever passes a router that has no answer for them comes out of it one by one, in step no longer.
buddyChatsRouter.use(inStep);

const send = (res: Response, body: unknown, status = 200) => {
  res.status(status).type("application/json").send(JSON.stringify(body));
};
const number = (value: unknown): number | null => (typeof value === "string" && /^[1-9]\d{0,9}$/.test(value) && Number(value) <= 2_147_483_647 ? Number(value) : null);
function chatOf(req: Request): number {
  const id = number(req.params.chatId);
  if (id === null) throw chatNotFound();
  return id;
}
function seqOf(req: Request): number {
  const seq = number(req.params.seq);
  if (seq === null) throw messageNotFound();
  return seq;
}
const personOf = (req: Request): string => String(req.params.userId).slice(0, 191);
const body = (req: Request): unknown => req.body ?? {};
const reader = (req: Request) => buddyReader(req.user!);
const writer = (req: Request) => buddyWriter(req.user!);
const poster = (req: Request) => buddyPoster(req.user!);
/** An invitation can carry a note. Accepting, refusing and blocking say nothing to anybody. */
const invites = (req: Request): boolean => (body(req) as { action?: unknown }).action === "INVITE";

/** Every change, read marks and drafts included. How many messages may be sent is a setting, counted in services/buddy/limits.ts. */
export const buddyWriteLimit = buddyAllowance("buddy-write", 300);
/** Asking what changed. Each open window does it after an event, one request at a time for each chat. */
export const buddyChangesLimit = buddyAllowance("buddy-changes", 300);
/** Asking whether a notice may be shown. Of its own, so that a busy group does not use up what somebody needs to read. */
export const buddyNoticeLimit = buddyAllowance("buddy-notice", 120);
const searches = hrSharedRateLimit({ bucket: "buddy-search", windowMs: 60_000, limit: 60, failMode: "open", handler: tooManyRequests });
const change: RequestHandler[] = [requireAuth, buddyWriteLimit];

/** For the health counters: a refusal is not a failure. */
async function counted<T>({ orgId }: BuddyCaller, work: () => Promise<T>): Promise<T> {
  try {
    const answer = await work();
    countSend(orgId, false);
    return answer;
  } catch (error) {
    if (!(error instanceof ZodError) && !(error instanceof AppError && error.statusCode < 500)) countSend(orgId, true);
    throw error;
  }
}

/* ---------- Chats ---------- */

buddyChatsRouter.get("/unread", requireAuth, async (req, res) => send(res, await getUnread(await reader(req))));
buddyChatsRouter.get("/chats", requireAuth, async (req, res) => send(res, await listChats(await reader(req), req.query)));
buddyChatsRouter.post("/chats/direct", ...change, async (req, res) => send(res, await openDirect(await writer(req), body(req))));
buddyChatsRouter.post("/groups", ...change, async (req, res) => send(res, await createGroup(await poster(req), body(req)), 201));
buddyChatsRouter.get("/groups/sources", requireAuth, searches, async (req, res) => send(res, await groupSources(req.user!, await writer(req))));
buddyChatsRouter.post("/groups/people", requireAuth, searches, async (req, res) => send(res, await groupPeople(req.user!, await writer(req), body(req))));
buddyChatsRouter.get("/chats/:chatId", requireAuth, async (req, res) => send(res, await viewChat(await reader(req), chatOf(req))));
buddyChatsRouter.patch("/chats/:chatId", ...change, async (req, res) => send(res, await changeGroup(await poster(req), chatOf(req), body(req))));

/* ---------- People of a group ---------- */

buddyChatsRouter.get("/chats/:chatId/members", requireAuth, async (req, res) => send(res, await listMembers(await reader(req), chatOf(req), req.query)));
buddyChatsRouter.post("/chats/:chatId/members", ...change, async (req, res) => send(res, await addMembers(await poster(req), chatOf(req), body(req))));
buddyChatsRouter.patch("/chats/:chatId/members/:userId", ...change, async (req, res) => send(res, await changeRole(await writer(req), chatOf(req), personOf(req), body(req))));
buddyChatsRouter.delete("/chats/:chatId/members/:userId", ...change, async (req, res) => send(res, await removeMember(await writer(req), chatOf(req), personOf(req))));
buddyChatsRouter.post("/chats/:chatId/leave", ...change, async (req, res) => send(res, await leaveGroup(await writer(req), chatOf(req), body(req))));

/* ---------- Messages ---------- */

buddyChatsRouter.get("/chats/:chatId/messages", requireAuth, async (req, res) => send(res, await getMessages(await reader(req), chatOf(req), req.query)));
buddyChatsRouter.get("/chats/:chatId/changes", requireAuth, buddyChangesLimit, async (req, res) => send(res, await getChanges(await reader(req), chatOf(req), req.query)));
buddyChatsRouter.post("/chats/:chatId/messages", ...change, async (req, res) => {
  const caller = await poster(req);
  answerSend(res, await counted(caller, () => sendWithFiles(req.user!, caller, chatOf(req), body(req))));
});
buddyChatsRouter.patch("/chats/:chatId/messages/:seq", ...change, async (req, res) => send(res, await editMessage(await poster(req), chatOf(req), seqOf(req), body(req))));
buddyChatsRouter.delete("/chats/:chatId/messages/:seq", ...change, async (req, res) => send(res, await deleteMessage(await writer(req), chatOf(req), seqOf(req))));
buddyChatsRouter.get("/chats/:chatId/messages/:seq/thread", requireAuth, async (req, res) => send(res, await getThread(await reader(req), chatOf(req), seqOf(req), req.query)));
buddyChatsRouter.get("/chats/:chatId/messages/:seq/reactions", requireAuth, async (req, res) => send(res, await getReactions(await reader(req), chatOf(req), seqOf(req))));
buddyChatsRouter.put("/chats/:chatId/messages/:seq/reactions", ...change, async (req, res) => send(res, await react(await poster(req), chatOf(req), seqOf(req), body(req))));

buddyChatsRouter.post("/chats/:chatId/messages/:seq/report", ...change, async (req, res) => {
  const { created, report } = await reportMessage(await reader(req), chatOf(req), seqOf(req), body(req));
  send(res, report, created ? 201 : 200);
});
buddyChatsRouter.get("/chats/:chatId/messages/:seq/notice", requireAuth, buddyNoticeLimit, async (req, res) => send(res, await getNotice(await reader(req), chatOf(req), seqOf(req))));

/** 202: it waits for its files, and only the sender knows of it. */
function answerSend(res: Response, sent: SendAnswer): void {
  if ("pending" in sent) send(res, sent, 202);
  else send(res, sent.answer, sent.created ? 201 : 200);
}
buddyChatsRouter.post("/chats/:chatId/messages/:seq/forward", ...change, async (req, res) => {
  const caller = await poster(req);
  answerSend(res, await counted(caller, () => forwardMessage(req.user!, caller, chatOf(req), seqOf(req), body(req))));
});
buddyChatsRouter.put("/chats/:chatId/messages/:seq/pin", ...change, async (req, res) => send(res, await pinMessage(await poster(req), chatOf(req), seqOf(req), body(req))));

/* ---------- Files (services/buddy/files/) ---------- */

/** Three uploads of 8 MB parts at once, on a fast line. */
export const buddyPartLimit = buddyAllowance("buddy-part", 240);
/** Each range of a video is a request, and a page of the library is up to 60 small pictures. */
export const buddyContentLimit = buddyAllowance("buddy-content", 600);
export const buddyLibraryLimit = buddyAllowance("buddy-library", 60);
const fileOf = (req: Request): string => {
  const id = String(req.params.fileId);
  if (!/^[0-9a-f-]{36}$/.test(id)) throw fileNotFound();
  return id;
};
const pendingOf = (req: Request): string => String(req.params.pendingId).slice(0, 36);
const partOf = (req: Request): number => {
  const part = number(req.params.part);
  if (part === null) throw fileNotFound();
  return part;
};

buddyChatsRouter.post("/chats/:chatId/files", ...change, async (req, res) => send(res, await startUpload(req.user!, await poster(req), chatOf(req), body(req)), 201));
buddyChatsRouter.get("/chats/:chatId/files/:fileId", requireAuth, buddyChangesLimit, async (req, res) => send(res, await viewUpload(await reader(req), chatOf(req), fileOf(req))));
buddyChatsRouter.put("/chats/:chatId/files/:fileId/parts/:part", requireAuth, buddyPartLimit, async (req, res) => {
  // JSON was read by a parser before this and is not in the request any more.
  const bytes = req.is("application/octet-stream") ? req : null;
  await putPart(req.user!, await writer(req), chatOf(req), fileOf(req), partOf(req), bytes).catch((error: unknown) => {
    // Whoever is this slow is still sending: the connection ends with the answer.
    if (error instanceof AppError && error.code === PART_SLOW) res.set("Connection", "close");
    throw error;
  });
  res.status(204).end();
});
buddyChatsRouter.post("/chats/:chatId/files/:fileId/finish", ...change, async (req, res) => send(res, await finishUpload(req.user!, await writer(req), chatOf(req), fileOf(req))));
buddyChatsRouter.delete("/chats/:chatId/files/:fileId", ...change, async (req, res) => {
  await dropUpload(await writer(req), chatOf(req), fileOf(req));
  res.status(204).end();
});

const download = (piece: FilePiece): RequestHandler => async (req, res) => {
  const file = await openFile(await reader(req), chatOf(req), fileOf(req), piece);
  await answerFile(req.query.download === undefined ? file : { ...file, inline: false }, req.headers, res);
};
buddyChatsRouter.get("/chats/:chatId/files/:fileId/content", playerSession, requireAuth, buddyContentLimit, download("content"));
buddyChatsRouter.get("/chats/:chatId/files/:fileId/preview", requireAuth, buddyContentLimit, download("preview"));
buddyChatsRouter.post("/chats/:chatId/files/:fileId/play", ...change, async (req, res) => {
  const [chatId, fileId] = [chatOf(req), fileOf(req)];
  const { value, options, until } = await letPlay(await reader(req), req.sessionId, chatId, fileId);
  res.cookie(PLAY_COOKIE, value, options);
  send(res, { url: contentPath(chatId, fileId), until: until.toISOString() });
});

/* The picture of a group. Its parts and its end go the way of every upload, above. */
buddyChatsRouter.post("/chats/:chatId/picture", ...change, async (req, res) => send(res, await startPicture(req.user!, await poster(req), chatOf(req), body(req)), 201));
buddyChatsRouter.get("/chats/:chatId/picture", requireAuth, buddyChangesLimit, async (req, res) => send(res, await pictureWaiting(await reader(req), chatOf(req))));
buddyChatsRouter.delete("/chats/:chatId/picture", ...change, async (req, res) => send(res, await removePicture(await writer(req), chatOf(req))));
const picture = (piece: FilePiece): RequestHandler => async (req, res) => answerFile(await openPicture(await reader(req), chatOf(req), fileOf(req), piece), req.headers, res);
buddyChatsRouter.get("/chats/:chatId/picture/:fileId/content", requireAuth, buddyContentLimit, picture("content"));
buddyChatsRouter.get("/chats/:chatId/picture/:fileId/preview", requireAuth, buddyContentLimit, picture("preview"));

buddyChatsRouter.get("/chats/:chatId/pending", requireAuth, buddyChangesLimit, async (req, res) => send(res, await listPending(await reader(req), chatOf(req))));
buddyChatsRouter.post("/chats/:chatId/pending/:pendingId/rest", ...change, async (req, res) => answerSend(res, await sendRest(req.user!, await poster(req), chatOf(req), pendingOf(req))));
buddyChatsRouter.delete("/chats/:chatId/pending/:pendingId", ...change, async (req, res) => {
  await dropPending(await writer(req), chatOf(req), pendingOf(req));
  res.status(204).end();
});
buddyChatsRouter.get("/chats/:chatId/library", requireAuth, buddyLibraryLimit, async (req, res) => send(res, await getLibrary(await reader(req), chatOf(req), req.query)));

/* ---------- Search ---------- */

/** POST: what somebody looks for must not stand in an address. Its own limit is in services/buddy/limits.ts. */
buddyChatsRouter.post("/search", requireAuth, async (req, res) => send(res, await searchMessages(await reader(req), body(req))));

/* ---------- Reports ---------- */

const reportOf = (req: Request): string => String(req.params.reportId).slice(0, 36);
/** Not `reader`: a reviewer needs no chat, no plan and no switch. services/buddy/reports/who.ts asks who they are. */
const reviewer = (req: Request) => ({ ...req.user!, ip: req.ip });
buddyChatsRouter.get("/reports/mine", requireAuth, async (req, res) => send(res, await myReports(await reader(req))));
buddyChatsRouter.get("/reports/waiting", requireAuth, async (req, res) => send(res, await reportsWaiting(req.user!)));
buddyChatsRouter.get("/reports", requireAuth, async (req, res) => send(res, await listReports(req.user!, req.query)));
buddyChatsRouter.get("/reports/:reportId", requireAuth, buddyChangesLimit, async (req, res) => send(res, await openReport(req.user!, reportOf(req))));
const reportFile = (piece: FilePiece): RequestHandler => async (req, res) => {
  const place = /^\d{1,2}$/.test(String(req.params.place)) ? Number(req.params.place) : -1;
  const file = await openReportFile(req.user!, reportOf(req), place, piece);
  await answerFile(req.query.download === undefined ? file : { ...file, inline: false }, req.headers, res);
};
buddyChatsRouter.get("/reports/:reportId/files/:place/content", requireAuth, buddyContentLimit, reportFile("content"));
buddyChatsRouter.get("/reports/:reportId/files/:place/preview", requireAuth, buddyContentLimit, reportFile("preview"));
buddyChatsRouter.post("/reports/:reportId/reporter", ...change, async (req, res) => send(res, await askForReporter(req.user!, reportOf(req), body(req))));
buddyChatsRouter.post("/reports/:reportId/decision", ...change, async (req, res) => send(res, await decideReport(reviewer(req), reportOf(req), body(req))));

/* ---------- Only mine ---------- */

buddyChatsRouter.get("/choices", requireAuth, async (req, res) => send(res, await viewChoices(await reader(req))));
buddyChatsRouter.put("/rules", ...change, async (req, res) => {
  await acceptRules((await writer(req)).id, body(req));
  res.status(204).end();
});
buddyChatsRouter.put("/choices", ...change, async (req, res) => send(res, await changeChoices(await writer(req), body(req))));

buddyChatsRouter.get("/chats/:chatId/reads", requireAuth, async (req, res) => send(res, await getReads(await reader(req), chatOf(req))));
buddyChatsRouter.put("/chats/:chatId/read", ...change, async (req, res) => send(res, await markRead(await writer(req), chatOf(req), body(req))));
buddyChatsRouter.put("/chats/:chatId/draft", ...change, async (req, res) => {
  await saveDraft(await writer(req), chatOf(req), body(req));
  res.status(204).end();
});
buddyChatsRouter.put("/chats/:chatId/mine", ...change, async (req, res) => {
  await changeMine(await writer(req), chatOf(req), body(req));
  res.status(204).end();
});

/* ---------- Buddies ---------- */

buddyChatsRouter.get("/people", requireAuth, searches, async (req, res) => send(res, await findColleagues(await writer(req), req.query.q)));
/** POST: a hundred ids do not fit into an address. */
buddyChatsRouter.post("/people/status", requireAuth, buddyChangesLimit, async (req, res) => send(res, await statusOfPeople(await reader(req), body(req))));
buddyChatsRouter.get("/contacts", requireAuth, async (req, res) => send(res, await getContacts(await reader(req))));
buddyChatsRouter.post("/contacts/:userId", ...change, async (req, res) => send(res, await changeContact(await (invites(req) ? poster(req) : writer(req)), personOf(req), body(req))));

/** A refusal goes on as it is. Anything else is a fault: the log gets its code only, and the person a plain sentence. A database error
 *  quotes the query and its values. */
export const buddyFaults: ErrorRequestHandler = (error, req, _res, next) => {
  // An address that can't be decoded.
  if (error instanceof URIError) return next(chatNotFound());
  const parser = typeof (error as { type?: unknown }).type === "string";
  if (error instanceof AppError || error instanceof ZodError || parser) return next(error);
  // The sender went away in the middle of the body, for instance while uploading: nobody reads the answer, and nothing is broken here.
  if (req.readableAborted && errorCodeOf(error) === "ECONNRESET") return next(new AppError(400, "The connection was lost.", { code: "BUDDY_CUT_OFF" }));
  console.error(`[buddy] a request failed: ${errorCodeOf(error)}`);
  return next(new AppError(500, "Something went wrong in Buddy Chat. Try again.", { code: "BUDDY_FAILED" }));
};
buddyChatsRouter.use(buddyFaults);
