/** WHAT: does this person see "Make a ticket"? The switch for cards, the right to create tickets, and the module Tickets. The server asks again. */
import { permissions } from "@timesheet/shared";
import { useBuddy } from "../../../lib/buddy/store";
import { moduleOpen } from "../../../lib/module-access";
import { useAuthStore } from "../../../store/auth";

export function useMayMakeTickets(): boolean {
  const on = useBuddy((s) => Boolean(s.status?.can.linkCards));
  const user = useAuthStore((s) => s.user);
  return on && Boolean(user?.permissions?.includes(permissions.TICKETS_WRITE)) && moduleOpen(user, "tickets.items");
}
