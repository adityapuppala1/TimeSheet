/**
 * Client for HRMS programme phase 5, Joining, signed in: /hr/joining/*. Contract: packages/shared/src/hrms-joining.ts;
 * routes: docs/superpowers/plans/2026-12-25-hrms-joining.md. The joiner's private page uses joining-link-api.ts.
 */
import type {
  HrBackgroundCheckInput,
  HrBackgroundCheckView,
  HrJoinerPortalView,
  HrJoinerQuestionList,
  HrJoinerSendBackInput,
  HrJoiningNumbers,
  HrJoiningPlanInput,
  HrJoiningPlanView,
  HrJoiningSettingsInput,
  HrJoiningSettingsView,
  HrJoiningSubject,
  HrMyJoiners,
  HrOrgPerson,
  HrStaffLetterCreateInput,
  HrStaffLetterList,
  HrStaffLetterUpdateInput,
  HrStaffLetterView
} from "@timesheet/shared";
import { api } from "./api";

export const HR_JOINING_KEY = ["hr", "joining"] as const;
export const HR_JOINING_SETTINGS_KEY = ["hr", "joining-settings"] as const;

const root = "/hr/joining";
const who = (subject: HrJoiningSubject, id: string) => `${root}/${subject}/${encodeURIComponent(id)}`;
const joiner = (id: string) => who("joiners", id);
const letter = (id: string) => `${root}/letters/${encodeURIComponent(id)}`;

export const hrJoiningApi = {
  settings: async () => (await api.get<HrJoiningSettingsView>(`${root}/settings`)).data,
  saveSettings: async (input: HrJoiningSettingsInput) => (await api.put<HrJoiningSettingsView>(`${root}/settings`, input)).data,
  numbers: async () => (await api.get<HrJoiningNumbers>(`${root}/numbers`)).data,
  questions: async (params: { state: "waiting" | "all"; page: number }) => (await api.get<HrJoinerQuestionList>(`${root}/questions`, { params })).data,

  portal: async (id: string) => (await api.get<HrJoinerPortalView>(`${joiner(id)}/portal`)).data,
  sendLink: async (id: string, endOthers: boolean) => (await api.post<HrJoinerPortalView>(`${joiner(id)}/link`, { endOthers })).data,
  endAccess: async (id: string) => (await api.post<HrJoinerPortalView>(`${joiner(id)}/end-access`, {})).data,
  sendBack: async (id: string, input: HrJoinerSendBackInput) => (await api.post<HrJoinerPortalView>(`${joiner(id)}/send-back`, input)).data,
  answer: async (questionId: string, answer: string) => (await api.post<HrJoinerPortalView>(`${root}/questions/${encodeURIComponent(questionId)}/answer`, { answer })).data,

  plan: async (subject: HrJoiningSubject, id: string) => (await api.get<HrJoiningPlanView>(`${who(subject, id)}/plan`)).data,
  savePlan: async (subject: HrJoiningSubject, id: string, input: HrJoiningPlanInput) => (await api.put<HrJoiningPlanView>(`${who(subject, id)}/plan`, input)).data,
  markGoal: async (subject: HrJoiningSubject, id: string, goalId: string, seen: number, done: boolean) => (await api.post<HrJoiningPlanView>(`${who(subject, id)}/plan/goals/${encodeURIComponent(goalId)}`, { seen, done })).data,
  colleagues: async (subject: HrJoiningSubject, id: string, q: string) => (await api.get<{ items: HrOrgPerson[] }>(`${who(subject, id)}/plan/colleagues`, { params: { q } })).data.items,
  myJoiners: async () => (await api.get<HrMyJoiners>(`${root}/my-joiners`)).data,
  myPlan: async () => (await api.get<HrJoiningPlanView | null>(`${root}/my-plan`)).data,

  background: async (subject: HrJoiningSubject, id: string) => (await api.get<HrBackgroundCheckView>(`${who(subject, id)}/background-check`)).data,
  saveBackground: async (subject: HrJoiningSubject, id: string, input: HrBackgroundCheckInput) => (await api.put<HrBackgroundCheckView>(`${who(subject, id)}/background-check`, input)).data,
  uploadReport: async (subject: HrJoiningSubject, id: string, file: File) => {
    const form = new FormData();
    form.append("file", file);
    return (await api.post<HrBackgroundCheckView>(`${who(subject, id)}/background-check/report`, form, { headers: { "Content-Type": "multipart/form-data" } })).data;
  },

  letters: async (subject: HrJoiningSubject, id: string) => (await api.get<HrStaffLetterList>(`${who(subject, id)}/letters`)).data,
  createLetter: async (subject: HrJoiningSubject, id: string, input: HrStaffLetterCreateInput) => (await api.post<HrStaffLetterView>(`${who(subject, id)}/letters`, input)).data,
  letter: async (id: string) => (await api.get<HrStaffLetterView>(letter(id))).data,
  updateLetter: async (id: string, input: HrStaffLetterUpdateInput) => (await api.put<HrStaffLetterView>(letter(id), input)).data,
  removeLetter: async (id: string, seen: number) => {
    await api.delete(letter(id), { data: { seen } });
  },
  issueLetter: async (id: string, seen: number) => (await api.post<HrStaffLetterView>(`${letter(id)}/issue`, { seen })).data,
  reviseLetter: async (id: string, seen: number) => (await api.post<HrStaffLetterView>(`${letter(id)}/revise`, { seen })).data,
  letterPdf: async (id: string) => (await api.get<Blob>(`${letter(id)}/letter.pdf`, { responseType: "blob" })).data
};
