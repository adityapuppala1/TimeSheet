/** WHAT: may this person review reports, and how many wait? Asked again with every role, because the answer depends on it. */
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { buddyChatApi } from "../../services/buddy-chat-api";
import { useAuthStore } from "../../store/auth";
import { REPORTS_WAITING_KEY } from "./keys";

/** `always`: ask whenever it is opened (the page itself). Otherwise once, and again only for somebody who may review. */
export function useReportsWaiting(always: boolean) {
  const roles = useAuthStore((s) => [s.user?.role, ...(s.user?.heldRoles ?? [])].join());
  return useQuery({
    queryKey: [...REPORTS_WAITING_KEY, roles],
    queryFn: buddyChatApi.reportsWaiting,
    retry: false,
    placeholderData: keepPreviousData,
    staleTime: always ? 0 : ({ state }) => (state.data && !state.data.mayReview ? Infinity : 60_000),
    refetchInterval: ({ state }) => (state.data?.mayReview ? 5 * 60_000 : false)
  });
}
