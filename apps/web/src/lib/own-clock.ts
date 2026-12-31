/**
 * The person's own punches on the clock of their own zone (Profile), as the server counts the work date, the shift and lateness. A phone on
 * a journey, or with another zone set, would otherwise show a punch at an hour that no report has. Lists of other people use clockText.
 */
import { onClockOf } from "../components/phone/home/logic";
import { useAuthStore } from "../store/auth";

export const ownDate = (iso: string | Date): Date => onClockOf(new Date(iso), useAuthStore.getState().user?.timezone);

/** The other way round: the instant at which a clock in the person's zone shows `time` (HH:mm) on `date`. */
export function ownInstant(date: string, time: string): Date {
  const meant = new Date(`${date}T${time}:00`);
  let at = meant;
  // Twice, for the hours around a change of the clocks.
  for (let i = 0; i < 2; i++) at = new Date(at.getTime() + meant.getTime() - ownDate(at).getTime());
  return at;
}

export function ownClock(iso: string | null | undefined): string {
  return iso ? ownDate(iso).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : "";
}
