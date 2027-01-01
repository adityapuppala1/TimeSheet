/** Client for the media and mention routes of /hr/{announcements,surveys,learning}. Contract: packages/shared/src/hrms-media.ts. */
import type { HrMediaUpload, HrMentionChoices } from "@timesheet/shared";
import { api } from "./api";

export type HrMediaArea = "announcements" | "surveys" | "learning";
/** 100 MB over a slow line, and then the virus scanner. */
const UPLOAD_MS = 30 * 60_000;

export const hrMediaApi = {
  upload: async (area: HrMediaArea, file: File, signal: AbortSignal, onPercent: (percent: number) => void) =>
    (
      await api.post<HrMediaUpload>(`/hr/${area}/media`, file, {
        headers: { "Content-Type": "application/octet-stream" },
        timeout: UPLOAD_MS,
        signal,
        onUploadProgress: ({ loaded, total }) => onPercent(Math.min(100, Math.floor((loaded / (total || file.size)) * 100)))
      })
    ).data,
  people: async (area: HrMediaArea, q: string) => (await api.get<HrMentionChoices>(`/hr/${area}/mention-people`, { params: q ? { q } : {} })).data.items
};
