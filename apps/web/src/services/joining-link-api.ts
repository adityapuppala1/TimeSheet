/**
 * The joiner's private page: /shared/joining/*, with no session. Its own axios instance, like the offer page. The
 * link's token goes in a header only: never in an address, a query or a log.
 */
import axios from "axios";
import {
  HR_JOINING_TOKEN_HEADER,
  type HrJoinerDetailsInput,
  type HrJoiningAnswer,
  type HrPublicJoining,
  type HrPublicJoiningDocumentInput
} from "@timesheet/shared";
import { trackUploads } from "../lib/upload-progress";
import { api } from "./api";

const joiningClient = () => trackUploads(axios.create({ baseURL: api.defaults.baseURL, withCredentials: false, timeout: 90_000 }));
let client: ReturnType<typeof joiningClient> | undefined;
const http = () => (client ??= joiningClient());
const withToken = (token: string) => ({ headers: { [HR_JOINING_TOKEN_HEADER]: token } });
const at = "/shared/joining";

export const joiningLinkApi = {
  get: async (token: string) => (await http().get<HrPublicJoining>(at, withToken(token))).data,
  saveDetails: async (token: string, input: Partial<HrJoinerDetailsInput>) => (await http().put<HrPublicJoining>(`${at}/details`, input, withToken(token))).data,
  upload: async (token: string, input: HrPublicJoiningDocumentInput, file: File) => {
    const form = new FormData();
    form.append("data", JSON.stringify(input));
    form.append("file", file);
    const config = { headers: { ...withToken(token).headers, "Content-Type": "multipart/form-data" } };
    return (await http().post<HrPublicJoining>(`${at}/documents`, form, config)).data;
  },
  check: async (token: string, documentId: string) => (await http().post<HrPublicJoining>(`${at}/documents/${encodeURIComponent(documentId)}/check`, {}, withToken(token))).data,
  policyFile: async (token: string, versionId: string) => (await http().get<Blob>(`${at}/policies/${encodeURIComponent(versionId)}/file`, { ...withToken(token), responseType: "blob" })).data,
  accept: async (token: string, versionId: string) => (await http().post<HrPublicJoining>(`${at}/policies/${encodeURIComponent(versionId)}/accept`, { agree: true }, withToken(token))).data,
  ask: async (token: string, text: string) => (await http().post<HrJoiningAnswer>(`${at}/ask`, { text }, withToken(token))).data,
  question: async (token: string, text: string) => (await http().post<HrPublicJoining>(`${at}/questions`, { text }, withToken(token))).data,
  cannotJoin: async (token: string, note: string) => (await http().post<HrPublicJoining>(`${at}/cannot-join`, { note, confirm: true }, withToken(token))).data
};
