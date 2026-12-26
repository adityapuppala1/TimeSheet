/**
 * The public careers page: /shared/careers/*, with no session. Its own axios instance for the same reason as
 * publicFormApi in api.ts: the shared client sends credentials and sends a 401 to the login screen.
 */
import axios from "axios";
import type { HrCareersJob, HrCareersPage, HrPublicApplicationInput, HrPublicApplicationResult, HrResumeFill } from "@timesheet/shared";
import { onlyReads, trackUploads } from "../lib/upload-progress";
import { api, type WorkspaceBranding } from "./api";

const careersClient = () => trackUploads(axios.create({ baseURL: api.defaults.baseURL, withCredentials: false, timeout: 90_000 }));
let client: ReturnType<typeof careersClient> | undefined;
const http = () => (client ??= careersClient());

const job = (slug: string) => `/shared/careers/jobs/${encodeURIComponent(slug)}`;
const MULTIPART = { headers: { "Content-Type": "multipart/form-data" } };

export const careersApi = {
  branding: async () => (await http().get<WorkspaceBranding>("/branding")).data,
  page: async () => (await http().get<HrCareersPage>("/shared/careers")).data,
  job: async (slug: string) => (await http().get<HrCareersJob>(job(slug))).data,
  readResume: async (slug: string, resume: File) => {
    const form = new FormData();
    form.append("resume", resume);
    return (await http().post<HrResumeFill>(`${job(slug)}/resume`, onlyReads(form), MULTIPART)).data;
  },
  apply: async (slug: string, data: HrPublicApplicationInput, resume: File) => {
    const form = new FormData();
    form.append("data", JSON.stringify(data));
    form.append("resume", resume);
    return (await http().post<HrPublicApplicationResult>(`${job(slug)}/applications`, form, MULTIPART)).data;
  }
};
