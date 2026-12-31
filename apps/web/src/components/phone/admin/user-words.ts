/** How the phone design's user pages say who a person is. */
import { ACCESS_ROLE_LABELS, type RoleName } from "@timesheet/shared";
import type { UserRow } from "../../../services/api";

/** A role by the name "Roles & access" gives it; any other code in plain letters. */
export const roleWord = (role: string) => ACCESS_ROLE_LABELS[role as RoleName] ?? role.charAt(0) + role.slice(1).toLowerCase().replaceAll("_", " ");

export const STATUS_WORD: Record<UserRow["status"], string> = { ACTIVE: "Active", INACTIVE: "Inactive", PENDING_VERIFICATION: "Pending" };

export function seenWord(user: Pick<UserRow, "online" | "lastSeenAt">, seen: (iso: string) => string): string {
  if (user.online) return "online now";
  return user.lastSeenAt ? `seen ${seen(user.lastSeenAt)}` : "offline";
}
