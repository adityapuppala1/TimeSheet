/**
 * The reason an administrator gives when undoing someone else's approval (cancel leave, revoke a
 * punch or a correction). One rule for every path, ADMIN and SUPER_ADMIN alike: trimmed, 5 to 500
 * characters. Kept apart from admin-revoke.service.ts so leave.service.ts can use it without an
 * import cycle (admin-revoke imports leave.service).
 */
import { z } from "zod";

export const REVOKE_REASON_MIN = 5;
export const REVOKE_REASON_MAX = 500;

export const revokeReasonBody = z.object({
  reason: z.string().trim().min(REVOKE_REASON_MIN, `Give a reason of at least ${REVOKE_REASON_MIN} characters.`).max(REVOKE_REASON_MAX)
});

/** The reason trimmed and within limits, or null. */
export function parseReason(raw: unknown): string | null {
  const parsed = revokeReasonBody.safeParse({ reason: typeof raw === "string" ? raw : "" });
  return parsed.success ? parsed.data.reason : null;
}
