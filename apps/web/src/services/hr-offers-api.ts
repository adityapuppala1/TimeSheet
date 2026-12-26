/**
 * Client for HRMS programme phase 4, signed in: interviews, scorecards and offers under /hr/hiring/*. Contract:
 * packages/shared/src/hrms-interviews-offers.ts; routes: docs/superpowers/plans/2026-12-25-hrms-interviews-offers.md.
 * The candidate's private offer page uses offer-link-api.ts.
 */
import type {
  HrApplicationInterviews,
  HrApplicationOffers,
  HrInterviewCancelInput,
  HrInterviewCreateInput,
  HrInterviewList,
  HrInterviewListState,
  HrInterviewNoShowInput,
  HrInterviewOfferSettingsInput,
  HrInterviewOfferSettingsView,
  HrInterviewPack,
  HrInterviewQuestions,
  HrInterviewUpdateInput,
  HrInterviewView,
  HrJobInterviewPlanInput,
  HrJobInterviewPlanView,
  HrLetterWording,
  HrLetterWordingInput,
  HrMyInterviews,
  HrOfferAction,
  HrOfferCreateInput,
  HrOfferExtendInput,
  HrOfferLetterView,
  HrOfferList,
  HrOfferListState,
  HrOfferOptions,
  HrOfferPayView,
  HrOfferRecordAnswerInput,
  HrOfferUpdateInput,
  HrOfferView,
  HrOfferWithdrawInput,
  HrOrgPerson,
  HrScorecardDraftInput,
  HrScorecardReopenInput,
  HrScorecardSubmitInput,
  HrTidyNotes
} from "@timesheet/shared";
import { api } from "./api";
import { HR_HIRING_KEY } from "./hr-hiring-api";

/** Under the hiring key, so that a hiring write refreshes them too. */
export const HR_INTERVIEWS_KEY = [...HR_HIRING_KEY, "interviews"] as const;
export const HR_OFFERS_KEY = [...HR_HIRING_KEY, "offers"] as const;
export const HR_INTERVIEW_SETTINGS_KEY = ["hr", "interview-offer-settings"] as const;

const hiring = "/hr/hiring";
const job = (id: string) => `${hiring}/jobs/${encodeURIComponent(id)}`;
const application = (id: string) => `${hiring}/applications/${encodeURIComponent(id)}`;
const interview = (id: string) => `${hiring}/interviews/${encodeURIComponent(id)}`;
const offer = (id: string) => `${hiring}/offers/${encodeURIComponent(id)}`;

export const hrOffersApi = {
  settings: async () => (await api.get<HrInterviewOfferSettingsView>(`${hiring}/interview-offer-settings`)).data,
  saveSettings: async (input: HrInterviewOfferSettingsInput) => (await api.put<HrInterviewOfferSettingsView>(`${hiring}/interview-offer-settings`, input)).data,
  wording: async (input: HrLetterWordingInput) => (await api.post<HrLetterWording>(`${hiring}/letter-wording`, input)).data,
  people: async (q: string) => (await api.get<{ items: HrOrgPerson[] }>(`${hiring}/people`, { params: { q } })).data.items,

  plan: async (jobId: string) => (await api.get<HrJobInterviewPlanView>(`${job(jobId)}/interview-plan`)).data,
  savePlan: async (jobId: string, input: HrJobInterviewPlanInput) => (await api.put<HrJobInterviewPlanView>(`${job(jobId)}/interview-plan`, input)).data,

  forApplication: async (id: string) => (await api.get<HrApplicationInterviews>(`${application(id)}/interviews`)).data,
  arrange: async (id: string, input: HrInterviewCreateInput) => (await api.post<HrInterviewView>(`${application(id)}/interviews`, input)).data,
  list: async (params: { state: HrInterviewListState; jobId?: string; page: number }) => (await api.get<HrInterviewList>(`${hiring}/interviews`, { params })).data,
  mine: async () => (await api.get<HrMyInterviews>(`${hiring}/interviews/mine`)).data,
  change: async (id: string, input: HrInterviewUpdateInput) => (await api.put<HrInterviewView>(interview(id), input)).data,
  cancel: async (id: string, input: HrInterviewCancelInput) => (await api.post<HrInterviewView>(`${interview(id)}/cancel`, input)).data,
  noShow: async (id: string, input: HrInterviewNoShowInput) => (await api.post<HrInterviewView>(`${interview(id)}/no-show`, input)).data,
  remind: async (id: string, interviewerId: string) => (await api.post<HrInterviewView>(`${interview(id)}/remind`, { interviewerId })).data,
  pack: async (id: string) => (await api.get<HrInterviewPack>(`${interview(id)}/pack`)).data,
  resume: async (id: string) => (await api.get<Blob>(`${interview(id)}/resume`, { responseType: "blob" })).data,
  saveScorecard: async (id: string, input: HrScorecardDraftInput) => {
    await api.put(`${interview(id)}/scorecard`, input);
  },
  submitScorecard: async (id: string, input: HrScorecardSubmitInput) => {
    await api.post(`${interview(id)}/scorecard/submit`, input);
  },
  reopenScorecard: async (id: string, input: HrScorecardReopenInput) => (await api.post<HrApplicationInterviews>(`${interview(id)}/scorecard/reopen`, input)).data,
  questions: async (id: string) => (await api.post<HrInterviewQuestions>(`${interview(id)}/questions`, {})).data,
  tidyNotes: async (id: string, notes: string) => (await api.post<HrTidyNotes>(`${interview(id)}/tidy-notes`, { notes })).data,

  applicationOffers: async (id: string) => (await api.get<HrApplicationOffers>(`${application(id)}/offers`)).data,
  offerOptions: async (id: string) => (await api.get<HrOfferOptions>(`${application(id)}/offer-options`)).data,
  createOffer: async (id: string, input: HrOfferCreateInput) => (await api.post<HrOfferView>(`${application(id)}/offers`, input)).data,
  advise: async (id: string, text: string) => (await api.post<HrApplicationOffers>(`${application(id)}/offer-advice`, { text })).data,
  offers: async (params: { state: HrOfferListState; jobId?: string; q?: string; page: number }) => (await api.get<HrOfferList>(`${hiring}/offers`, { params })).data,
  offer: async (id: string) => (await api.get<HrOfferView>(offer(id))).data,
  updateOffer: async (id: string, input: HrOfferUpdateInput) => (await api.put<HrOfferView>(offer(id), input)).data,
  offerAction: async (id: string, action: HrOfferAction, seen: number) => (await api.post<HrOfferView>(`${offer(id)}/${action}`, { seen })).data,
  extend: async (id: string, input: HrOfferExtendInput) => (await api.post<HrOfferView>(`${offer(id)}/extend`, input)).data,
  withdraw: async (id: string, input: HrOfferWithdrawInput) => (await api.post<HrOfferView>(`${offer(id)}/withdraw`, input)).data,
  recordAnswer: async (id: string, input: HrOfferRecordAnswerInput) => (await api.post<HrOfferView>(`${offer(id)}/record-answer`, input)).data,
  pay: async (id: string) => (await api.get<HrOfferPayView>(`${offer(id)}/pay`)).data,
  letter: async (id: string, version?: number) => (await api.get<HrOfferLetterView>(`${offer(id)}/letter`, { params: { version } })).data,
  letterPdf: async (id: string, version?: number) => (await api.get<Blob>(`${offer(id)}/letter.pdf`, { params: { version }, responseType: "blob" })).data
};

/** Every page of a list that is served a page at a time. */
export async function allPages<T>(read: (page: number) => Promise<{ items: T[]; total: number }>): Promise<T[]> {
  const all: T[] = [];
  for (let page = 1; ; page++) {
    const next = await read(page);
    all.push(...next.items);
    if (next.items.length === 0 || all.length >= next.total) return all;
  }
}
