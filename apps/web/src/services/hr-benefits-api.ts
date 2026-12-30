/**
 * Client for /hr/benefits/*. Contract: packages/shared/src/hrms-benefits.ts. EVERY benefits call of the web app is here.
 * Family and nominee data travel in request and answer bodies only, never in an address. Answers that open somebody's data are on
 * record at the server, so the screens do not keep or refetch them on their own.
 */
import type {
  HrBenefitAttention,
  HrBenefitChoiceInput,
  HrBenefitCostInput,
  HrBenefitDeskDetail,
  HrBenefitDeskList,
  HrBenefitEventInput,
  HrBenefitInsurerFileView,
  HrBenefitInsurerPreview,
  HrBenefitMemberInput,
  HrBenefitNomineeInput,
  HrBenefitPlanInput,
  HrBenefitPlans,
  HrBenefitPlanView,
  HrBenefitRejectReason,
  HrBenefitSettings,
  HrBenefitStatus,
  HrBenefitWindowInput,
  HrBenefitWindowView,
  HrMyBenefits
} from "@timesheet/shared";
import { api } from "./api";
import { saveFile } from "./hr-api";

export const HR_BENEFITS_KEY = ["hr", "benefits"] as const;
export const HR_MY_BENEFITS_KEY = ["hr", "benefits", "mine"] as const;
const root = "/hr/benefits";
const at = (...parts: string[]) => `${root}/${parts.map(encodeURIComponent).join("/")}`;
const multipart = { headers: { "Content-Type": "multipart/form-data" } };
/** `data` first, then `file`. */
function form(data: unknown, file: File): FormData {
  const body = new FormData();
  body.append("data", JSON.stringify(data));
  body.append("file", file);
  return body;
}
type Mine = Promise<HrMyBenefits>;
type Windows = Promise<{ windows: HrBenefitWindowView[] }>;

export const hrBenefitsApi = {
  mine: async (): Mine => (await api.get<HrMyBenefits>(at("mine"))).data,
  reportEvent: async (input: HrBenefitEventInput): Mine => (await api.post<HrMyBenefits>(at("mine", "events"), input)).data,
  withdrawEvent: async (id: string): Mine => (await api.post<HrMyBenefits>(at("mine", "events", id, "withdraw"), {})).data,
  addMember: async (member: HrBenefitMemberInput): Mine => (await api.post<HrMyBenefits>(at("mine", "family"), member)).data,
  saveMember: async (id: string, version: number, member: HrBenefitMemberInput): Mine => (await api.put<HrMyBenefits>(at("mine", "family", id), { version, member })).data,
  removeMember: async (id: string, version: number): Mine => (await api.delete<HrMyBenefits>(at("mine", "family", id), { data: { version } })).data,
  choose: async (input: HrBenefitChoiceInput): Mine => (await api.post<HrMyBenefits>(at("mine", "choices"), input)).data,
  takeBack: async (id: string, version: number): Mine => (await api.post<HrMyBenefits>(at("mine", "choices", id, "withdraw"), { version })).data,
  saveNominees: async (id: string, version: number, nominees: HrBenefitNomineeInput[]): Mine => (await api.put<HrMyBenefits>(at("mine", "choices", id, "nominees"), { version, nominees })).data,
  /** A plan's document or a card. */
  file: async (id: string): Promise<Blob> => (await api.get<Blob>(at("files", id), { responseType: "blob" })).data,

  settings: async () => (await api.get<HrBenefitSettings>(at("settings"))).data,
  saveSettings: async (input: HrBenefitSettings) => (await api.put<HrBenefitSettings>(at("settings"), input)).data,

  plans: async () => (await api.get<HrBenefitPlans>(at("plans"))).data,
  plan: async (id: string) => (await api.get<HrBenefitPlanView>(at("plans", id))).data,
  createPlan: async (input: HrBenefitPlanInput) => (await api.post<HrBenefitPlanView>(at("plans"), input)).data,
  savePlan: async (id: string, version: number, plan: HrBenefitPlanInput) => (await api.put<HrBenefitPlanView>(at("plans", id), { version, plan })).data,
  archivePlan: async (id: string, version: number, archived: boolean) => (await api.post<HrBenefitPlanView>(at("plans", id, "archive"), { version, archived })).data,
  addCost: async (id: string, input: HrBenefitCostInput) => (await api.post<HrBenefitPlanView>(at("plans", id, "costs"), input)).data,
  removeCost: async (id: string, version: number, costId: string) => (await api.post<HrBenefitPlanView>(at("plans", id, "costs", "remove"), { version, costId })).data,
  addPlanFile: async (id: string, version: number, file: File) => (await api.post<HrBenefitPlanView>(at("plans", id, "files"), form({ version }, file), multipart)).data,
  removeFile: async (id: string) => {
    await api.delete(at("files", id), { data: {} });
  },

  windows: async (): Windows => (await api.get<{ windows: HrBenefitWindowView[] }>(at("windows"))).data,
  createWindow: async (input: HrBenefitWindowInput): Windows => (await api.post<{ windows: HrBenefitWindowView[] }>(at("windows"), input)).data,
  saveWindow: async (id: string, version: number, window: HrBenefitWindowInput): Windows => (await api.put<{ windows: HrBenefitWindowView[] }>(at("windows", id), { version, window })).data,
  cancelWindow: async (id: string, version: number): Windows => (await api.post<{ windows: HrBenefitWindowView[] }>(at("windows", id, "cancel"), { version })).data,

  choices: async (query: { status?: HrBenefitStatus; planId?: string; q?: string; page?: string }) => (await api.get<HrBenefitDeskList>(at("choices"), { params: query })).data,
  /** Opening is on record. */
  choice: async (id: string) => (await api.get<HrBenefitDeskDetail>(at("choices", id))).data,
  decide: async (id: string, input: { decision: "APPROVE"; version: number } | { decision: "REJECT"; version: number; reason: HrBenefitRejectReason }) => (await api.post<HrBenefitDeskDetail>(at("choices", id, "decide"), input)).data,
  endCover: async (id: string, version: number, endsOn: string) => (await api.post<HrBenefitDeskDetail>(at("choices", id, "end"), { version, endsOn })).data,
  saveCardNumber: async (id: string, version: number, memberNumber: string) => (await api.post<HrBenefitDeskDetail>(at("choices", id, "card"), { version, memberNumber })).data,
  addCardFile: async (id: string, version: number, file: File) => (await api.post<HrBenefitDeskDetail>(at("choices", id, "card-file"), form({ version }, file), multipart)).data,

  /** Undo the end a leaving date made. */
  undoEnd: async (id: string, version: number) => (await api.post<HrBenefitDeskDetail>(at("choices", id, "undo-end"), { version })).data,
  /** A new name with a new birth date of somebody covered. */
  decideMember: async (id: string, memberId: string, memberVersion: number, decision: "APPROVE" | "REJECT") => (await api.post<HrBenefitDeskDetail>(at("choices", id, "member"), { memberId, memberVersion, decision })).data,

  attention: async () => (await api.get<HrBenefitAttention>(at("attention"))).data,
  confirmLeaver: async (personId: string, lastWorkingDay: string) => (await api.post<HrBenefitAttention>(at("attention", personId, "confirm"), { lastWorkingDay })).data,

  insurerFiles: async (planId: string) => (await api.get<{ files: HrBenefitInsurerFileView[] }>(at("plans", planId, "insurer"))).data,
  /** Opening is on record. */
  insurerPreview: async (planId: string, month: string) => (await api.get<HrBenefitInsurerPreview>(at("plans", planId, "insurer", "preview"), { params: { month } })).data,
  closeMonth: async (planId: string, month: string) => (await api.post<{ files: HrBenefitInsurerFileView[] }>(at("plans", planId, "insurer"), { month })).data,
  /** Opening is on record. */
  downloadInsurer: async (fileId: string, month: string) => saveFile(at("insurer", fileId, "download"), undefined, `insurer-${month}.csv`)
};
