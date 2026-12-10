/**
 * 7.x absence insights (api absence-score.service.ts): the Bradford factor and the absence pattern.
 * The server decides who may see what; these calls only ask. `{ enabled: false }` while both are off.
 */
import { api } from "./api";
import type { TeamFilterParams } from "./attendance-api";

export type BandLevel = 0 | 1 | 2 | 3;
export type PatternReason = "WEEK_START" | "WEEK_END" | "NEXT_TO_HOLIDAY" | "NEXT_TO_LEAVE";

export interface AbsenceBand {
  level: BandLevel;
  label: string | null;
}

export interface PatternDate {
  date: string;
  reasons: PatternReason[];
}

export interface AbsenceSpell {
  start: string;
  end: string;
  days: number;
  items: Array<{ date: string; amount: number; source: "LEAVE" | "UNAPPROVED"; leaveType: string | null }>;
}

export interface AbsenceConfigView {
  bradford: boolean;
  pattern: boolean;
  bands: { thresholds: number[]; labels: string[] } | null;
  patternWindowDays: number | null;
  patternSharePercent: number | null;
  patternMinDays: number | null;
  caveat: string;
}

export interface PersonAbsence {
  userId: string;
  name: string;
  from: string;
  to: string;
  bradford: { score: number; spells: number; days: number; band: AbsenceBand; spellList: AbsenceSpell[] } | null;
  pattern: { flagged: boolean; total: number; matching: number; share: number; dates: PatternDate[]; from: string; windowDays: number } | null;
}

export type PersonAbsenceResponse = { enabled: false } | (AbsenceConfigView & { enabled: true; person: PersonAbsence });

export interface TeamAbsenceRow {
  userId: string;
  name: string;
  avatarUrl: string | null;
  designation: string | null;
  department: string | null;
  score: number | null;
  band: AbsenceBand | null;
  spells: number | null;
  days: number | null;
  pattern: { flagged: boolean; matching: number; total: number; dates: PatternDate[] } | null;
}

export type TeamAbsenceResponse =
  | { enabled: false }
  | (AbsenceConfigView & {
      enabled: true;
      minGroupSize: number;
      people: TeamAbsenceRow[];
      /** Null below the workspace's smallest group size. */
      summary: { people: number; byBand: number[]; patternFlagged: number } | null;
    });

export const absenceApi = {
  me: async () => (await api.get<PersonAbsenceResponse>("/attendance/absence/me")).data,
  team: async (filters?: TeamFilterParams) => (await api.get<TeamAbsenceResponse>("/attendance/absence/team", { params: { ...filters } })).data,
  person: async (userId: string) => (await api.get<PersonAbsenceResponse>(`/attendance/absence/people/${encodeURIComponent(userId)}`)).data
};
