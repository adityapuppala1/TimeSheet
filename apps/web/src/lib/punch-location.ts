/**
 * Presentation-only: names the reason a browser location read failed, so the punch-in dialog can say
 * what to do about it. It never changes whether a punch is allowed (the server decides that).
 */
export type LocationIssue = "denied" | "timeout" | "unavailable" | "unsupported";

export function locationIssueOf(err: unknown): LocationIssue {
  if (err instanceof Error && err.message === "unsupported") return "unsupported";
  const code = (err as { code?: number } | null)?.code;
  if (code === 1) return "denied";
  if (code === 3) return "timeout";
  return "unavailable";
}

export const LOCATION_ISSUE_COPY: Record<LocationIssue, { title: string; hint: string }> = {
  denied: {
    title: "Location is blocked for this site.",
    hint: "Click the location or lock icon in your browser's address bar, choose Allow, then try again. On a phone, also check that location services are on."
  },
  timeout: {
    title: "Finding you took too long.",
    hint: "Move closer to a window or step outside for a moment, check that GPS or Wi-Fi is on, then try again."
  },
  unavailable: {
    title: "Your device could not work out where you are.",
    hint: "Check that location services are on and you have a connection, then try again."
  },
  unsupported: {
    title: "This browser cannot share a location.",
    hint: "Try another browser or device, or ask your administrator."
  }
};

/** "±12 m" for a GPS accuracy; rounds up so it never over-promises. */
export function accuracyText(accuracyM: number | null | undefined): string | null {
  if (accuracyM == null || !Number.isFinite(accuracyM) || accuracyM < 0) return null;
  return accuracyM >= 1000 ? `±${(accuracyM / 1000).toFixed(1)} km` : `±${Math.max(1, Math.ceil(accuracyM))} m`;
}
