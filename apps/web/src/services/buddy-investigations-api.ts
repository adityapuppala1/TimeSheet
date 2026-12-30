/**
 * WHAT: investigations of Buddy Chat (docs/API.md "Investigations"). `page` and `file` each write a line to the log: call them only
 * for a press. `_retry`: never sent a second time by itself, not even after a 401, when it could go out as the next person.
 */
import type {
  BuddyInvestigationClosingInput,
  BuddyInvestigationCreated,
  BuddyInvestigationDecisionInput,
  BuddyInvestigationInput,
  BuddyInvestigationList,
  BuddyInvestigationLogPage,
  BuddyInvestigationPage,
  BuddyInvestigationPeople,
  BuddyInvestigationsAccess,
  BuddyInvestigationView
} from "@timesheet/shared";
import type { AxiosRequestConfig } from "axios";
import { api } from "./api";

const base = "/buddy/investigations";
const one = (id: string) => `${base}/${encodeURIComponent(id)}`;
const once = { _retry: true } as AxiosRequestConfig;

export const buddyInvestigationsApi = {
  access: async () => (await api.get<BuddyInvestigationsAccess>(`${base}/access`)).data,
  list: async (cursor?: string) => (await api.get<BuddyInvestigationList>(base, { params: cursor ? { cursor } : {} })).data,
  one: async (id: string) => (await api.get<BuddyInvestigationView>(one(id))).data,
  log: async (id: string, before: number) => (await api.get<BuddyInvestigationLogPage>(`${one(id)}/log`, { params: { before } })).data,
  people: async (q: string) => (await api.get<BuddyInvestigationPeople>(`${base}/people`, { params: { q } })).data,
  ask: async (body: BuddyInvestigationInput) => (await api.post<BuddyInvestigationCreated>(base, body, once)).data,
  decide: async (id: string, body: BuddyInvestigationDecisionInput) => (await api.post<BuddyInvestigationView>(`${one(id)}/approval`, body, once)).data,
  stop: async (id: string) => (await api.post<BuddyInvestigationView>(`${one(id)}/stop`, undefined, once)).data,
  close: async (id: string, body: BuddyInvestigationClosingInput) => (await api.post<BuddyInvestigationView>(`${one(id)}/closing`, body, once)).data,
  page: async (id: string, position: number, before: number | undefined, signal: AbortSignal) =>
    (await api.post<BuddyInvestigationPage>(`${one(id)}/chats/${position}/messages`, before === undefined ? {} : { before }, { ...once, signal })).data,
  file: async (id: string, fileId: string, signal: AbortSignal) =>
    (await api.post<Blob>(`${one(id)}/files/${encodeURIComponent(fileId)}/open`, undefined, { ...once, signal, responseType: "blob", timeout: 0 })).data
};
