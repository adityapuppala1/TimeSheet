/**
 * WHAT: a request URL made safe for a log line.
 *
 * Two things in a URL are credentials and must never reach a log:
 *   - the calendar feed token, which IS the path (`/calendar/feed/<64 hex>.ics`): anyone holding the
 *     log line can subscribe to that person's calendar;
 *   - query-string values: an OIDC callback's `code` and `state`, one-time links, filters with
 *     personal data. Keys are kept (they are what makes a log line useful), values are not.
 * And one thing that is nobody's business: which private HR report was opened, and when (programme phase 7 D16),
 * and which anonymous feedback request was answered, and when (programme phase 6 D13).
 * The kiosk device token travels in the `X-Kiosk-Token` header, never in a URL.
 *
 * Used by the access log (app.ts, morgan) and by the error handler's 500 line.
 */

/** Any calendar feed token in the path replaced. */
export function redactFeedTokens(url: string): string {
  return url.replaceAll(/(\/calendar\/feed\/)[a-f0-9]{8,}/gi, "$1[redacted]");
}

/** Everything after /private-cases/ replaced: the report, its files and what was done with it. */
function redactPrivateReports(path: string): string {
  return path.replace(/(\/private-cases)\/.*$/i, "$1/[redacted]");
}

/** Everything after /peer-requests/ replaced: the request, and whether it was answered or declined. */
function redactPeerRequests(path: string): string {
  return path.replace(/(\/performance\/peer-requests)\/.*$/i, "$1/[redacted]");
}

/**
 * Requests that get no access log line at all: a line has a time, and the same person's next request is on record with a name.
 * Matching the two would tell who sent a private report, or answered an anonymous feedback request or an anonymous survey. Repeated slashes are folded, as
 * request telemetry does it.
 */
export const leftOutOfAccessLog = (url: string): boolean => /\/hr\/(private-cases|performance\/peer-requests|surveys\/mine)(?:[/?]|$)/i.test(url.replaceAll(/\/{2,}/g, "/"));

/** The path with feed tokens, peer feedback requests and private reports redacted, and every query value replaced by `[redacted]`. */
export function redactUrlForLog(url: string): string {
  const q = url.indexOf("?");
  const path = redactPeerRequests(redactPrivateReports(redactFeedTokens(q === -1 ? url : url.slice(0, q))));
  if (q === -1) return path;
  const keys = url
    .slice(q + 1)
    .split("&")
    .filter(Boolean)
    .map((pair) => `${pair.split("=")[0]}=[redacted]`);
  return keys.length ? `${path}?${keys.join("&")}` : path;
}
