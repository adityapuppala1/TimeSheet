/** Client for /hr/announcements/*. Contract: packages/shared/src/hrms-announcements.ts. */
import type {
  HrAnnouncementInput,
  HrAnnouncementList,
  HrAnnouncementPeople,
  HrAnnouncementPeopleFilter,
  HrAnnouncementSettings,
  HrAnnouncementTone,
  HrAnnouncementView,
  HrAnnouncementWording,
  HrAudience,
  HrAudienceOptions,
  HrMyAnnouncements
} from "@timesheet/shared";
import { api } from "./api";

export const HR_ANNOUNCEMENTS_KEY = ["hr", "announcements"] as const;
export const HR_MY_ANNOUNCEMENTS_KEY = ["hr", "announcements", "mine"] as const;
const root = "/hr/announcements";
const one = (id: string) => `${root}/${encodeURIComponent(id)}`;

export const hrAnnouncementsApi = {
  mine: async () => (await api.get<HrMyAnnouncements>(`${root}/mine`)).data,
  /** Those with this hashtag. The two numbers stay those of all. */
  mineTagged: async (tag: string) => (await api.get<HrMyAnnouncements>(`${root}/mine`, { params: { tag } })).data,
  read: async (id: string) => (await api.post<HrMyAnnouncements>(`${root}/mine/${encodeURIComponent(id)}/read`, {})).data,
  confirm: async (id: string, round: number) => (await api.post<HrMyAnnouncements>(`${root}/mine/${encodeURIComponent(id)}/confirm`, { round })).data,

  settings: async () => (await api.get<HrAnnouncementSettings>(`${root}/settings`)).data,
  saveSettings: async (input: HrAnnouncementSettings) => (await api.put<HrAnnouncementSettings>(`${root}/settings`, input)).data,

  list: async (page: number, tag?: string) => (await api.get<HrAnnouncementList>(root, { params: tag ? { page, tag } : { page } })).data,
  options: async () => (await api.get<HrAudienceOptions & { emailByDefault: boolean }>(`${root}/options`)).data,
  count: async (audience: HrAudience) => (await api.post<{ people: number }>(`${root}/count`, { audience })).data.people,
  reword: async (body: string, tone: HrAnnouncementTone) => (await api.post<HrAnnouncementWording>(`${root}/wording`, { body, tone })).data.text,
  get: async (id: string) => (await api.get<HrAnnouncementView>(one(id))).data,
  people: async (id: string, show: HrAnnouncementPeopleFilter, page: number) => (await api.get<HrAnnouncementPeople>(`${one(id)}/people`, { params: { show, page } })).data,
  create: async (input: HrAnnouncementInput) => (await api.post<HrAnnouncementView>(root, input)).data,
  save: async (id: string, input: { version: number; announcement: HrAnnouncementInput; askAgain: boolean }) => (await api.put<HrAnnouncementView>(one(id), input)).data,
  publish: async (id: string, version: number) => (await api.post<HrAnnouncementView>(`${one(id)}/publish`, { version })).data,
  withdraw: async (id: string, version: number) => (await api.post<HrAnnouncementView>(`${one(id)}/withdraw`, { version })).data,
  remind: async (id: string) => (await api.post<{ reminded: number }>(`${one(id)}/remind`, {})).data.reminded,
  remove: async (id: string, version: number) => {
    await api.delete(one(id), { data: { version } });
  }
};
