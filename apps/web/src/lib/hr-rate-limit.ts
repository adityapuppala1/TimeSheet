/** Gap fix A3: the shared HR allowance store can be unreachable. The API then refuses (503 HR_RATE_LIMIT_UNAVAILABLE)
 *  rather than let a download or reveal through unchecked. Every HR download and reveal shows this one plain sentence. */
export const HR_RATE_LIMIT_UNAVAILABLE_MESSAGE = "We couldn't check your allowance just now. Try again in a moment.";

export function isRateLimitUnavailable(error: unknown): boolean {
  return (error as { response?: { data?: { code?: unknown } } } | null)?.response?.data?.code === "HR_RATE_LIMIT_UNAVAILABLE";
}
