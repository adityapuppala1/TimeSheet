/** Client for /hr/training/*. Contract: packages/shared/src/hrms-training.ts. */
import type {
  HrEntryTraining,
  HrMyTraining,
  HrTeamTraining,
  HrTrainingAssign,
  HrTrainingAssigned,
  HrTrainingCheck,
  HrTrainingCourseInput,
  HrTrainingCourseView,
  HrTrainingOptions,
  HrTrainingRecords,
  HrTrainingRecordsQuery,
  HrTrainingRegister,
  HrTrainingSessionInput,
  HrTrainingSettings
} from "@timesheet/shared";
import { api } from "./api";
import { saveFile } from "./hr-api";

export const HR_TRAINING_KEY = ["hr", "training"] as const;
export const HR_MY_TRAINING_KEY = ["hr", "training", "mine"] as const;
const root = "/hr/training";
const at = (part: "mine" | "courses" | "sessions" | "rules" | "records", id: string) => `${root}/${part}/${encodeURIComponent(id)}`;

export const hrTrainingApi = {
  mine: async () => (await api.get<HrMyTraining>(`${root}/mine`)).data,
  finishMine: async (id: string, version: number, completedOn: string) => (await api.post<HrMyTraining>(`${at("mine", id)}/finish`, { version, completedOn })).data,
  chooseMine: async (id: string, version: number, sessionId: string | null) => (await api.post<HrMyTraining>(`${at("mine", id)}/session`, { version, sessionId })).data,
  linkGoal: async (id: string, version: number, goal: { entryId: string; goalId: string } | null) => (await api.post<HrMyTraining>(`${at("mine", id)}/goal`, { version, goal })).data,
  /** `data` first, then `file`. */
  upload: async (id: string, input: { version: number; completedOn: string; expiresOn: string | null }, file: File) => {
    const form = new FormData();
    form.append("data", JSON.stringify(input));
    form.append("file", file);
    return (await api.post<HrMyTraining>(`${at("mine", id)}/certificate`, form, { headers: { "Content-Type": "multipart/form-data" } })).data;
  },
  certificate: async (id: string) => (await api.get<Blob>(`${root}/certificates/${encodeURIComponent(id)}`, { responseType: "blob" })).data,
  team: async () => (await api.get<HrTeamTraining>(`${root}/team`)).data,
  entry: async (id: string) => (await api.get<HrEntryTraining>(`${root}/entries/${encodeURIComponent(id)}`)).data,

  settings: async () => (await api.get<HrTrainingSettings>(`${root}/settings`)).data,
  saveSettings: async (input: HrTrainingSettings) => (await api.put<HrTrainingSettings>(`${root}/settings`, input)).data,

  register: async () => (await api.get<HrTrainingRegister>(root)).data,
  options: async () => (await api.get<HrTrainingOptions>(`${root}/options`)).data,
  course: async (id: string) => (await api.get<HrTrainingCourseView>(at("courses", id))).data,
  create: async (input: HrTrainingCourseInput) => (await api.post<HrTrainingCourseView>(`${root}/courses`, input)).data,
  save: async (id: string, version: number, course: HrTrainingCourseInput) => (await api.put<HrTrainingCourseView>(at("courses", id), { version, course })).data,
  archive: async (id: string, version: number, archived: boolean) => (await api.post<HrTrainingCourseView>(`${at("courses", id)}/archive`, { version, archived })).data,
  addSession: async (courseId: string, input: HrTrainingSessionInput) => (await api.post<HrTrainingCourseView>(`${at("courses", courseId)}/sessions`, input)).data,
  saveSession: async (id: string, input: HrTrainingSessionInput) => (await api.put<HrTrainingCourseView>(at("sessions", id), input)).data,
  cancelSession: async (id: string) => (await api.post<HrTrainingCourseView>(`${at("sessions", id)}/cancel`, {})).data,
  assign: async (courseId: string, input: HrTrainingAssign) => (await api.post<HrTrainingAssigned>(`${at("courses", courseId)}/assign`, input)).data,
  endRule: async (id: string) => (await api.post<HrTrainingCourseView>(`${at("rules", id)}/end`, {})).data,

  records: async (query: HrTrainingRecordsQuery) => (await api.get<HrTrainingRecords>(`${root}/records`, { params: query })).data,
  exportCsv: async (query: Omit<HrTrainingRecordsQuery, "page">) => saveFile(`${root}/records/export`, query, "training.csv"),
  finish: async (id: string, version: number, completedOn: string) => {
    await api.post(`${at("records", id)}/finish`, { version, completedOn });
  },
  choose: async (id: string, version: number, sessionId: string | null) => {
    await api.post(`${at("records", id)}/session`, { version, sessionId });
  },
  check: async (id: string, input: HrTrainingCheck) => {
    await api.post(`${at("records", id)}/check`, input);
  },
  takeBack: async (id: string, version: number) => {
    await api.post(`${at("records", id)}/take-back`, { version });
  }
};
