/** WHAT: the server's refusals as sentences, and which failures are worth sending again. */
import type { BuddyFileProblem } from "@timesheet/shared";

type Failure = { response?: { status?: number; data?: { code?: string; message?: string; details?: { retryAfterSeconds?: number; problem?: string } } } };

export const codeOf = (error: unknown): string | undefined => (error as Failure)?.response?.data?.code;
export const statusOf = (error: unknown): number | undefined => (error as Failure)?.response?.status;
export const retryAfterOf = (error: unknown): number | undefined => (error as Failure)?.response?.data?.details?.retryAfterSeconds;

/** Of a BUDDY_FILE_REFUSED answer: why. */
export const fileProblemOf = (error: unknown): BuddyFileProblem | undefined => {
  const data = (error as Failure)?.response?.data;
  return data?.code === "BUDDY_FILE_REFUSED" ? (data.details?.problem as BuddyFileProblem | undefined) : undefined;
};

export function sayError(error: unknown, fallback = "That did not work. Try again."): string {
  const data = (error as Failure)?.response?.data;
  if (data?.message) return data.message;
  return (error as Failure)?.response ? fallback : "No connection. Try again when you are back online.";
}

/** No answer, a server fault, a busy chat or the sending limit: the same message may be sent again. A refusal may not. */
export function canRetry(error: unknown): boolean {
  const status = statusOf(error);
  return status === undefined || status >= 500 || status === 429 || status === 408 || status === 401;
}
