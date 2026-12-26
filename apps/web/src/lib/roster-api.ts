/**
 * Client for the weekly roster (programme phase 9, /api/attendance/roster). The tab shows only once GET /status
 * has answered that there is something to see.
 */
import { useQuery } from "@tanstack/react-query";
import { api } from "../services/api";
import { useAuthStore } from "../store/auth";
import { useModuleAllowed } from "./module-access";
import type {
  RosterBoard,
  RosterDraftInput,
  RosterImpact,
  RosterMyWeek,
  RosterNeed,
  RosterNeedsInput,
  RosterStatus,
  RosterSwap,
  RosterSwapInput,
  RosterSwapList,
  RosterSwapOptions,
  RosterTeams,
  RosterWeekAction
} from "@timesheet/shared";

const BASE = "/attendance/roster";
export const ROSTER_KEY = ["attendance", "roster"] as const;
export const ROSTER_STATUS_KEY = [...ROSTER_KEY, "status"] as const;

const get = async <T>(url: string, params?: Record<string, string>) => (await api.get<T>(`${BASE}${url}`, params ? { params } : undefined)).data;
const post = async <T>(url: string, body: unknown) => (await api.post<T>(`${BASE}${url}`, body)).data;
const put = async <T>(url: string, body: unknown) => (await api.put<T>(`${BASE}${url}`, body)).data;
const swap = (id: string) => `/swaps/${encodeURIComponent(id)}`;

export const rosterApi = {
  status: () => get<RosterStatus>("/status"),
  /** For the setting: what switching off would end. */
  impact: async () => (await api.get<RosterImpact>("/attendance/admin/roster-impact")).data,
  my: (week?: string) => get<RosterMyWeek>("/my", week ? { week } : undefined),
  teams: () => get<RosterTeams>("/teams"),
  board: (managerId: string, week: string) => get<RosterBoard>("/board", { managerId, week }),
  saveDraft: (body: RosterDraftInput) => put<RosterBoard>("/board", body),
  publish: (body: RosterWeekAction) => post<RosterBoard>("/board/publish", body),
  discard: (body: RosterWeekAction) => post<RosterBoard>("/board/discard", body),
  /** The published days to come, and the draft, of the whole team's week. */
  clear: (body: RosterWeekAction) => post<RosterBoard>("/board/clear", body),
  saveNeeds: (body: RosterNeedsInput) => put<{ needs: RosterNeed[]; needsVersion: number }>("/needs", body),
  swapOptions: (date: string) => get<RosterSwapOptions>("/swap-options", { date }),
  swaps: (scope: "mine" | "decide") => get<RosterSwapList>("/swaps", { scope }),
  askSwap: (body: RosterSwapInput) => post<RosterSwap>("/swaps", body),
  answerSwap: (id: string, version: number, agree: boolean) => post<RosterSwap>(`${swap(id)}/answer`, { version, agree }),
  decideSwap: (id: string, version: number, approve: boolean, note: string | null) => post<RosterSwap>(`${swap(id)}/decide`, { version, approve, note }),
  withdrawSwap: (id: string, version: number) => post<RosterSwap>(`${swap(id)}/withdraw`, { version })
};

/** What the roster tab needs to decide whether to show. A missing route reads as "no roster". */
export function useRosterStatus(): RosterStatus | undefined {
  const signedIn = useAuthStore((s) => Boolean(s.user));
  const allowed = useModuleAllowed("attendance.roster");
  const status = useQuery({ queryKey: ROSTER_STATUS_KEY, queryFn: rosterApi.status, enabled: signedIn && allowed, staleTime: 5 * 60_000, retry: false, retryOnMount: false, refetchOnWindowFocus: false }).data;
  return allowed ? status : undefined;
}

export const rosterShown = (status: RosterStatus | undefined): boolean => Boolean(status && (status.on || status.hasRoster));
