/**
 * The calls about leaving and the year: final settlements, statutory bonus and the figures for a year's salary certificate, all under
 * /hr/salary/*. Calculating, sending, approving, sending back, throwing away and notes of a settlement are those of a run (hr-salary-api.ts).
 */
import type {
  HrSalaryBonusDecisions,
  HrSalaryBonusLineState,
  HrSalaryBonusPerson,
  HrSalaryBonusRow,
  HrSalaryBonusView,
  HrSalaryPage,
  HrSalarySettlementDecisions,
  HrSalarySettlementPart,
  HrSalarySettlements,
  HrSalarySettlementView,
  HrSalaryYearList,
  HrSalaryYearState,
  HrSalaryYearView
} from "@timesheet/shared";
import { api } from "./api";
import { HR_SALARY_KEY } from "./hr-salary-api";

export const SETTLEMENTS_KEY = [...HR_SALARY_KEY, "settlements"] as const;
export const SETTLEMENT_KEY = [...HR_SALARY_KEY, "settlement"] as const;
export const BONUSES_KEY = [...HR_SALARY_KEY, "bonuses"] as const;
export const BONUS_KEY = [...HR_SALARY_KEY, "bonus"] as const;
export const BONUS_PEOPLE_KEY = [...HR_SALARY_KEY, "bonus-people"] as const;
export const YEAR_KEY = [...HR_SALARY_KEY, "year-data"] as const;

const base = "/hr/salary";
const settlement = (id: string) => `${base}/settlements/${encodeURIComponent(id)}`;
const bonus = (id: string) => `${base}/bonus/${encodeURIComponent(id)}`;
type BonusAct = "calculate" | "send" | "approve" | "discard";

export const hrSalaryLeavingApi = {
  settlements: async () => (await api.get<HrSalarySettlements>(`${base}/settlements`)).data,
  settlement: async (id: string) => (await api.get<HrSalarySettlementView>(settlement(id))).data,
  startSettlement: async (exitId: string) => (await api.post<HrSalarySettlementView>(`${base}/settlements`, { exitId })).data,
  decideSettlement: async (id: string, seen: number, decisions: HrSalarySettlementDecisions) => (await api.put<HrSalarySettlementView>(`${settlement(id)}/decisions`, { seen, decisions })).data,
  settlementPaid: async (id: string, body: { seen: number; part: HrSalarySettlementPart; paidOn: string; reference: string }) => (await api.post<HrSalarySettlementView>(`${settlement(id)}/paid`, body)).data,

  bonuses: async () => (await api.get<{ items: HrSalaryBonusRow[] }>(`${base}/bonus`)).data,
  bonus: async (id: string) => (await api.get<HrSalaryBonusView>(bonus(id))).data,
  bonusPeople: async (id: string, params: { q?: string; state?: HrSalaryBonusLineState; page: number }) =>
    (await api.get<HrSalaryPage<HrSalaryBonusPerson>>(`${bonus(id)}/people`, { params: { ...params, page: String(params.page) } })).data,
  startBonus: async (firstMonth: string) => (await api.post<HrSalaryBonusView>(`${base}/bonus`, { firstMonth })).data,
  decideBonus: async (id: string, seen: number, decisions: HrSalaryBonusDecisions) => (await api.put<HrSalaryBonusView>(`${bonus(id)}/decisions`, { seen, decisions })).data,
  actOnBonus: async (id: string, act: BonusAct, seen: number) => (await api.post<HrSalaryBonusView>(`${bonus(id)}/${act}`, { seen })).data,
  sendBonusBack: async (id: string, seen: number, reason: string) => (await api.post<HrSalaryBonusView>(`${bonus(id)}/send-back`, { seen, reason })).data,

  year: async (params: { year: string; q?: string; state?: HrSalaryYearState; page: number }) => (await api.get<HrSalaryYearList>(`${base}/year-data`, { params: { ...params, page: String(params.page) } })).data,
  yearOf: async (userId: string, year: string) => (await api.get<HrSalaryYearView>(`${base}/year-data/${encodeURIComponent(userId)}`, { params: { year } })).data
};
