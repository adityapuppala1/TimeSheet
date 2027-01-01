/** Client for /hr/surveys/*. Contract: packages/shared/src/hrms-surveys.ts. */
import type { HrAudience, HrAudienceOptions, HrMySurveys, HrSurveyAnswers, HrSurveyInput, HrSurveyList, HrSurveyResults, HrSurveySettings, HrSurveyThemes, HrSurveyView } from "@timesheet/shared";
import { api } from "./api";

export const HR_SURVEYS_KEY = ["hr", "surveys"] as const;
export const HR_MY_SURVEYS_KEY = ["hr", "surveys", "mine"] as const;
const root = "/hr/surveys";
const one = (id: string) => `${root}/${encodeURIComponent(id)}`;

export const hrSurveysApi = {
  mine: async () => (await api.get<HrMySurveys>(`${root}/mine`)).data,
  /** Those with this hashtag. `waiting` stays that of all. */
  mineTagged: async (tag: string) => (await api.get<HrMySurveys>(`${root}/mine`, { params: { tag } })).data,
  answer: async (id: string, input: HrSurveyAnswers) => (await api.post<HrMySurveys>(`${root}/mine/${encodeURIComponent(id)}/answers`, input)).data,

  settings: async () => (await api.get<HrSurveySettings>(`${root}/settings`)).data,
  saveSettings: async (input: HrSurveySettings) => (await api.put<HrSurveySettings>(`${root}/settings`, input)).data,

  list: async (tag?: string) => (await api.get<HrSurveyList>(root, { params: tag ? { tag } : {} })).data,
  options: async () => (await api.get<HrAudienceOptions & { anonymousByDefault: boolean }>(`${root}/options`)).data,
  count: async (audience: HrAudience) => (await api.post<{ people: number }>(`${root}/count`, { audience })).data.people,
  get: async (id: string) => (await api.get<HrSurveyView>(one(id))).data,
  results: async (id: string) => (await api.get<HrSurveyResults>(`${one(id)}/results`)).data,
  create: async (input: HrSurveyInput) => (await api.post<HrSurveyView>(root, input)).data,
  save: async (id: string, version: number, survey: HrSurveyInput) => (await api.put<HrSurveyView>(one(id), { version, survey })).data,
  publish: async (id: string, version: number) => (await api.post<HrSurveyView>(`${one(id)}/publish`, { version })).data,
  extend: async (id: string, version: number, closesAt: string) => (await api.post<HrSurveyView>(`${one(id)}/extend`, { version, closesAt })).data,
  close: async (id: string, version: number) => (await api.post<HrSurveyView>(`${one(id)}/close`, { version })).data,
  remind: async (id: string) => (await api.post<{ reminded: number | null }>(`${one(id)}/remind`, {})).data.reminded,
  themes: async (id: string, questionId: string) => (await api.post<HrSurveyThemes>(`${one(id)}/themes`, { questionId })).data,
  remove: async (id: string, version: number) => {
    await api.delete(one(id), { data: { version } });
  }
};
