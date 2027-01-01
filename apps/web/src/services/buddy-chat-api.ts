/** WHAT: Buddy Chat's chats, messages, groups and buddies (docs/API.md). Loaded only when Buddy Chat is on. */
import type {
  BuddyAiReceiver,
  BuddyCardItem,
  BuddyCardsAnswer,
  BuddyCatchUp,
  BuddyCatchUpInput,
  BuddyChangesPage,
  BuddyChoicesInput,
  BuddyRulesInput,
  BuddyChoicesView,
  BuddyDecisionInput,
  BuddyFileStartInput,
  BuddyForwardInput,
  BuddyLibraryKind,
  BuddyLibraryPage,
  BuddyPendingAnswer,
  BuddyPendingList,
  BuddyPlayAnswer,
  BuddyUpload,
  BuddyChatList,
  BuddyChatView,
  BuddyContactInput,
  BuddyContacts,
  BuddyGroupChangeInput,
  BuddyGroupCreateInput,
  BuddyGroupPeople,
  BuddyGroupPeopleInput,
  BuddyGroupPictureWaiting,
  BuddyGroupSources,
  BuddyImproved,
  BuddyImproveRequest,
  BuddyMemberPage,
  BuddyMembersAddInput,
  BuddyMessageAnswer,
  BuddyMessagesPage,
  BuddyMineInput,
  BuddyMyReport,
  BuddyNoticeAnswer,
  BuddyPeopleFound,
  BuddyPeopleStatus,
  BuddyReactionPeople,
  BuddyReads,
  BuddyReporterName,
  BuddyReportInput,
  BuddyReportList,
  BuddyReportsWaiting,
  BuddyReportView,
  BuddyRole,
  BuddySearchAnswer,
  BuddySearchInput,
  BuddySendInput,
  BuddySummary,
  BuddySummaryRequest,
  BuddyThreadPage,
  BuddyTicketDraft,
  BuddyTicketDraftRequest,
  BuddyTranslated,
  BuddyTranslateRequest,
  BuddyUnread,
  BuddyViewInput
} from "@timesheet/shared";
import type { AxiosRequestConfig } from "axios";
import { api, apiUrl, assertNotHeld, currentAccessToken, fileUrl, freshAccessToken } from "./api";

const chat = (id: number) => `/buddy/chats/${id}`;
const message = (id: number, seq: number) => `${chat(id)}/messages/${seq}`;
const file = (chatId: number, fileId: string) => `${chat(chatId)}/files/${encodeURIComponent(fileId)}`;
const pendingOne = (chatId: number, id: string) => `${chat(chatId)}/pending/${encodeURIComponent(id)}`;
/** What sending answers: the message, or what waits for its files to be checked (202, only its sender knows of it). */
export type BuddySent = BuddyMessageAnswer | BuddyPendingAnswer;
/** No time limit: a large file over a slow line takes as long as it takes. It is ended with `signal`. */
const binary = async (url: string, signal?: AbortSignal, params?: Record<string, number>) => (await api.get<Blob>(url, { responseType: "blob", timeout: 0, signal, params })).data;
/** AI help. A model may take minutes; the person can stop waiting. `_retry`: never asked a second time by itself, because every request counts. */
const ai = async <T>(path: string, body: object, signal: AbortSignal) => {
  const config: AxiosRequestConfig & { _retry: boolean } = { signal, timeout: 300_000, _retry: true };
  return (await api.post<T>(`/buddy/ai/${path}`, body, config)).data;
};

export const buddyChatApi = {
  unread: async () => (await api.get<BuddyUnread>("/buddy/unread")).data,
  chats: async (cursor?: string) => (await api.get<BuddyChatList>("/buddy/chats", { params: cursor ? { cursor } : {} })).data,
  chat: async (id: number) => (await api.get<BuddyChatView>(chat(id))).data,
  direct: async (userId: string) => (await api.post<BuddyChatView>("/buddy/chats/direct", { userId })).data,
  createGroup: async (body: BuddyGroupCreateInput) => (await api.post<BuddyChatView>("/buddy/groups", body)).data,
  /** What a new group could begin with, and the people of one of these. */
  groupSources: async () => (await api.get<BuddyGroupSources>("/buddy/groups/sources")).data,
  groupPeople: async (body: BuddyGroupPeopleInput) => (await api.post<BuddyGroupPeople>("/buddy/groups/people", body)).data,
  change: async (id: number, body: BuddyGroupChangeInput) => (await api.patch<BuddyChatView>(chat(id), body)).data,

  members: async (id: number, q = "", page = 1) => (await api.get<BuddyMemberPage>(`${chat(id)}/members`, { params: { q, page } })).data,
  addMembers: async (id: number, body: BuddyMembersAddInput) => (await api.post<BuddyChatView>(`${chat(id)}/members`, body)).data,
  role: async (id: number, userId: string, role: BuddyRole) => (await api.patch<BuddyChatView>(`${chat(id)}/members/${encodeURIComponent(userId)}`, { role })).data,
  removeMember: async (id: number, userId: string) => (await api.delete<BuddyChatView>(`${chat(id)}/members/${encodeURIComponent(userId)}`)).data,
  leave: async (id: number, newOwnerId?: string) => (await api.post<BuddyChatView>(`${chat(id)}/leave`, newOwnerId ? { newOwnerId } : {})).data,

  messages: async (id: number, params: { before?: number; around?: number; after?: number } = {}) => (await api.get<BuddyMessagesPage>(`${chat(id)}/messages`, { params })).data,
  changes: async (id: number, after: number) => (await api.get<BuddyChangesPage>(`${chat(id)}/changes`, { params: { after, limit: 100 } })).data,
  /** `_retry`: a 401 comes back to the caller. Asked again here with a new token, it could go out as the next person who signed in. */
  send: async (id: number, body: BuddySendInput) => (await api.post<BuddySent>(`${chat(id)}/messages`, body, { _retry: true } as AxiosRequestConfig)).data,
  /** What linked items look like for this person. `_retry` as for sending: never asked again as the next person. */
  cards: async (items: BuddyCardItem[]) => (await api.post<BuddyCardsAnswer>("/buddy/cards", { items }, { _retry: true } as AxiosRequestConfig)).data,
  edit: async (id: number, seq: number, html: string) => (await api.patch<BuddyMessageAnswer>(message(id, seq), { html })).data,
  remove: async (id: number, seq: number) => (await api.delete<BuddyMessageAnswer>(message(id, seq))).data,
  thread: async (id: number, seq: number, after = 0) => (await api.get<BuddyThreadPage>(`${message(id, seq)}/thread`, { params: { after, limit: 100 } })).data,
  reactions: async (id: number, seq: number) => (await api.get<BuddyReactionPeople>(`${message(id, seq)}/reactions`)).data,
  react: async (id: number, seq: number, emoji: string, on: boolean) => (await api.put<BuddyMessageAnswer>(`${message(id, seq)}/reactions`, { emoji, on })).data,

  reads: async (id: number) => (await api.get<BuddyReads>(`${chat(id)}/reads`)).data,
  read: async (id: number, seq: number) => (await api.put<{ lastReadSeq: number }>(`${chat(id)}/read`, { seq })).data,
  draft: async (id: number, html: string) => {
    await api.put(`${chat(id)}/draft`, { html });
  },
  mine: async (id: number, body: BuddyMineInput) => {
    await api.put(`${chat(id)}/mine`, body);
  },

  people: async (q: string) => (await api.get<BuddyPeopleFound>("/buddy/people", { params: { q } })).data,
  /** Who of these is on leave today or has their shift behind them. */
  peopleStatus: async (userIds: string[]) => (await api.post<BuddyPeopleStatus>("/buddy/people/status", { userIds })).data,
  contacts: async () => (await api.get<BuddyContacts>("/buddy/contacts")).data,
  contact: async (userId: string, body: BuddyContactInput) => (await api.post<BuddyContacts>(`/buddy/contacts/${encodeURIComponent(userId)}`, body)).data,

  /* ---------- Files (docs/API.md "Files"). Every address is used with the sign-in header; none opens a file by itself. ---------- */
  startFile: async (chatId: number, body: BuddyFileStartInput) => (await api.post<BuddyUpload>(`${chat(chatId)}/files`, body)).data,
  putPart: async (chatId: number, fileId: string, part: number, bytes: Blob, signal: AbortSignal, progress?: (sent: number) => void) => {
    await api.put(`${file(chatId, fileId)}/parts/${part}`, bytes, { headers: { "Content-Type": "application/octet-stream" }, timeout: 5 * 60_000, signal, onUploadProgress: (event) => progress?.(event.loaded) });
  },
  upload: async (chatId: number, fileId: string) => (await api.get<BuddyUpload>(file(chatId, fileId))).data,
  finishFile: async (chatId: number, fileId: string) => (await api.post<BuddyUpload>(`${file(chatId, fileId)}/finish`)).data,
  dropFile: async (chatId: number, fileId: string) => {
    await api.delete(file(chatId, fileId));
  },
  /** The picture of a group: its parts and its end go as for every file. */
  startPicture: async (chatId: number, body: BuddyFileStartInput) => (await api.post<BuddyUpload>(`${chat(chatId)}/picture`, body)).data,
  pictureWaiting: async (chatId: number) => (await api.get<BuddyGroupPictureWaiting>(`${chat(chatId)}/picture`)).data,
  removePicture: async (chatId: number) => (await api.delete<BuddyChatView>(`${chat(chatId)}/picture`)).data,
  picturePreview: (chatId: number, pictureId: string) => binary(`${chat(chatId)}/picture/${encodeURIComponent(pictureId)}/preview`),
  pictureContent: (chatId: number, pictureId: string) => binary(`${chat(chatId)}/picture/${encodeURIComponent(pictureId)}/content`),
  pending: async (chatId: number) => (await api.get<BuddyPendingList>(`${chat(chatId)}/pending`)).data,
  sendRest: async (chatId: number, id: string) => (await api.post<BuddySent>(`${pendingOne(chatId, id)}/rest`)).data,
  dropPending: async (chatId: number, id: string) => {
    await api.delete(pendingOne(chatId, id));
  },
  fileContent: (chatId: number, fileId: string, signal?: AbortSignal) => binary(`${file(chatId, fileId)}/content`, signal),
  fileDownload: (chatId: number, fileId: string, signal?: AbortSignal) => binary(`${file(chatId, fileId)}/content`, signal, { download: 1 }),
  filePreview: (chatId: number, fileId: string, signal?: AbortSignal) => binary(`${file(chatId, fileId)}/preview`, signal),
  /** The answer sets a cookie for the one address it names, so that a player can load it in ranges. */
  play: async (chatId: number, fileId: string) => {
    const answer = (await api.post<BuddyPlayAnswer>(`${file(chatId, fileId)}/play`)).data;
    return { ...answer, url: fileUrl(answer.url)! };
  },
  forward: async (chatId: number, seq: number, body: BuddyForwardInput) => (await api.post<BuddySent>(`${message(chatId, seq)}/forward`, body)).data,
  pin: async (chatId: number, seq: number, on: boolean) => (await api.put<BuddyMessageAnswer>(`${message(chatId, seq)}/pin`, { on })).data,
  library: async (chatId: number, kind: BuddyLibraryKind, cursor?: string) => (await api.get<BuddyLibraryPage>(`${chat(chatId)}/library`, { params: { kind, ...(cursor ? { cursor } : {}) } })).data,
  /** A file of a reported message, for its reviewers. Opening one is recorded. */
  reportFile: (reportId: string, place: string, piece: "content" | "preview", signal?: AbortSignal) => binary(`/buddy/reports/${encodeURIComponent(reportId)}/files/${encodeURIComponent(place)}/${piece}`, signal),

  /** POST, so that the words are in no address and no log. */
  search: async (body: BuddySearchInput) => (await api.post<BuddySearchAnswer>("/buddy/search", body)).data,

  /** `again`: this person's report of the message was still open. */
  report: async (id: number, seq: number, body: BuddyReportInput) => {
    const answer = await api.post<BuddyMyReport>(`${message(id, seq)}/report`, body);
    return { again: answer.status === 200 };
  },
  reportsWaiting: async () => (await api.get<BuddyReportsWaiting>("/buddy/reports/waiting")).data,
  reports: async (state: "OPEN" | "DECIDED", cursor?: string) => (await api.get<BuddyReportList>("/buddy/reports", { params: { state, ...(cursor ? { cursor } : {}) } })).data,
  /** Every call is recorded with person and time: ask only when somebody opens a report. */
  openReport: async (reportId: string) => (await api.get<BuddyReportView>(`/buddy/reports/${encodeURIComponent(reportId)}`)).data,
  reporter: async (reportId: string, why: string) => (await api.post<BuddyReporterName>(`/buddy/reports/${encodeURIComponent(reportId)}/reporter`, { why })).data,
  decide: async (reportId: string, body: BuddyDecisionInput) => (await api.post<BuddyReportView>(`/buddy/reports/${encodeURIComponent(reportId)}/decision`, body)).data,

  summarise: (body: BuddySummaryRequest, signal: AbortSignal) => ai<BuddySummary>("catch-up", body, signal),
  improve: (body: BuddyImproveRequest, signal: AbortSignal) => ai<BuddyImproved>("improve", body, signal),
  translate: (body: BuddyTranslateRequest, signal: AbortSignal) => ai<BuddyTranslated>("translate", body, signal),
  draftTicket: (body: BuddyTicketDraftRequest, signal: AbortSignal) => ai<BuddyTicketDraft>("ticket-draft", body, signal),
  /** Where the text of these goes. */
  aiReceiver: async () => (await api.get<BuddyAiReceiver>("/buddy/ai/receiver")).data,

  notice: async (id: number, seq: number) => (await api.get<BuddyNoticeAnswer>(`${message(id, seq)}/notice`)).data,
  acceptRules: async (body: BuddyRulesInput) => {
    await api.put("/buddy/rules", body);
  },
  choices: async () => (await api.get<BuddyChoicesView>("/buddy/choices")).data,
  saveChoices: async (body: BuddyChoicesInput) => (await api.put<BuddyChoicesView>("/buddy/choices", body)).data,

  catchUp: async (body: BuddyCatchUpInput) => (await api.post<BuddyCatchUp>("/buddy/catch-up", body)).data,
  view: async (body: BuddyViewInput) => {
    await api.post("/buddy/stream/view", body);
  },
  typing: async (chatId: number) => {
    await api.post("/buddy/stream/typing", { chatId });
  },

  /** The live connection, with the usual sign-in header. */
  openStream: async (again: boolean, signal: AbortSignal) => {
    assertNotHeld();
    return fetch(apiUrl(`/buddy/stream${again ? "?again=1" : ""}`), { headers: { Authorization: `Bearer ${currentAccessToken() ?? ""}`, Accept: "text/event-stream" }, signal, cache: "no-store" });
  },
  renew: freshAccessToken,
  token: currentAccessToken
};
