/** SESSION_IDLE_TIMEOUT_MINUTES (0 = off): one rule for the refresh and for a file that is asked for by its cookie. A row never stamped is judged by when it was created. */
import { env } from "../config/env.js";

export function isIdleSession({ lastSeenAt, createdAt }: { lastSeenAt: Date | null; createdAt: Date }): boolean {
  const limitMinutes = env.SESSION_IDLE_TIMEOUT_MINUTES;
  return limitMinutes > 0 && Date.now() - (lastSeenAt ?? createdAt).getTime() > limitMinutes * 60_000;
}
