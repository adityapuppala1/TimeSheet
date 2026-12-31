import type { Tone } from "../kit";

/** An entry's status in the words and colours of the phone design. */
export const STATUS: Record<string, { label: string; tone: Tone }> = {
  DRAFT: { label: "Draft", tone: "plain" },
  SUBMITTED: { label: "Waiting", tone: "warn" },
  APPROVED: { label: "Approved", tone: "good" },
  REJECTED: { label: "Returned", tone: "bad" }
};
