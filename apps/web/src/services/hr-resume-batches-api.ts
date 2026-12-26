/** Client for many résumés at once: /hr/hiring/resume-batches. An upload is seen by whoever started it, and by nobody else. */
import type { HrCandidateUpdateInput, HrResumeBatchRow, HrResumeBatchSaved, HrResumeBatchView } from "@timesheet/shared";
import { api } from "./api";
import { HR_HIRING_KEY } from "./hr-hiring-api";

const BASE = "/hr/hiring/resume-batches";
export const HR_RESUME_BATCHES_KEY = [...HR_HIRING_KEY, "resume-batches"] as const;
/** 50 MB over a slow line takes longer than the usual request may. */
const UPLOAD_TIMEOUT_MS = 10 * 60_000;

const batch = (id: string) => `${BASE}/${encodeURIComponent(id)}`;
const item = (id: string, itemId: string) => `${batch(id)}/items/${encodeURIComponent(itemId)}`;

async function sendFile(url: string, field: "resume" | "zip", file: File): Promise<void> {
  const form = new FormData();
  form.append(field, file);
  await api.post(url, form, { headers: { "Content-Type": "multipart/form-data" }, timeout: UPLOAD_TIMEOUT_MS });
}

export const hrResumeBatchesApi = {
  list: async () => (await api.get<{ items: HrResumeBatchRow[] }>(BASE)).data.items,
  create: async (jobId: string) => (await api.post<HrResumeBatchView>(BASE, { jobId, personInformed: true })).data,
  get: async (id: string) => (await api.get<HrResumeBatchView>(batch(id))).data,
  sendResume: (id: string, file: File) => sendFile(`${batch(id)}/files`, "resume", file),
  sendZip: (id: string, file: File) => sendFile(`${batch(id)}/zip`, "zip", file),
  correct: async (id: string, itemId: string, input: HrCandidateUpdateInput) => (await api.put<HrResumeBatchView>(item(id, itemId), input)).data,
  removeItem: async (id: string, itemId: string) => (await api.post<HrResumeBatchView>(`${item(id, itemId)}/remove`, {})).data,
  save: async (id: string, itemIds: string[], sourceId: string | null) => (await api.post<HrResumeBatchSaved>(`${batch(id)}/save`, { itemIds, sourceId })).data,
  discard: async (id: string) => {
    await api.post(`${batch(id)}/discard`, {});
  }
};
