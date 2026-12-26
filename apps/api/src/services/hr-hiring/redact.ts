/**
 * What a hiring manager is shown of text that people typed (programme phase 3 D3). They get no contact details, and a note, an
 * answer or a reason can hold one. The resume itself may too; the page says so.
 */
const HIDDEN = "[hidden]";
/** At least seven digits in a run of phone signs. Hides a pair of years as well: too much is the safe side. */
const DIGIT_RUN = /\+?\d[\d\s().-]{5,}\d/g;

export function hideHrContact(text: string): string;
export function hideHrContact(text: string | null): string | null;
export function hideHrContact(text: string | null): string | null {
  if (text === null) return null;
  return text
    .split(/(\s+)/)
    .map((word) => (/[^\s@]@[^\s@]/.test(word) ? HIDDEN : word))
    .join("")
    .replaceAll(DIGIT_RUN, (run) => (run.replaceAll(/\D/g, "").length >= 7 ? HIDDEN : run));
}
