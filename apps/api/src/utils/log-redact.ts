/**
 * WHAT: a request URL made safe for a log line.
 *
 * Three things in a URL are credentials and must never reach a log:
 *   - the calendar feed token, which IS the path (`/calendar/feed/<64 hex>.ics`): anyone holding the
 *     log line can subscribe to that person's calendar;
 *   - query-string values: an OIDC callback's `code` and `state`, one-time links, filters with
 *     personal data. Keys are kept (they are what makes a log line useful), values are not.
 *   - the ticket of a lesson's video or document, which IS the path (`/learning-media/<ticket>`).
 * And one thing that is nobody's business: which private HR report was opened, and when (programme phase 7 D16),
 * and which anonymous feedback request was answered, and when (programme phase 6 D13).
 * And who talks to whom in Buddy Chat: a line has a time and an address, and the chat or the person in it.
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

/** The words of Buddy Chat's addresses. Anything else in one is a chat, a message or a person. */
const BUDDY_WORDS = new Set(["status", "settings", "unread", "chats", "direct", "groups", "members", "leave", "messages", "changes", "thread", "reactions", "read", "reads", "draft", "mine", "people", "contacts", "stream", "view", "typing", "catch-up", "search", "report", "reports", "waiting", "reporter", "decision", "notice", "choices", "files", "parts", "finish", "content", "preview", "library", "pending", "rest", "forward", "pin", "play", "cards", "ai", "improve", "translate", "ticket-draft", "receiver", "investigations", "access", "approval", "stop", "closing", "open", "private", "state", "devices", "approve", "here", "share", "start-again", "keys", "upload", "query", "claim", "identity", "signatures", "inbox", "received", "events", ""]);
const BUDDY = "/api/buddy/";
/** Without the query, with repeated slashes folded and compared without case, as Express routes it. */
export const isBuddyPath = (url: string): boolean => `${url.split("?")[0].replaceAll(/\/{2,}/g, "/")}/`.toLowerCase().includes(BUDDY);
/** Every id in a path of Buddy Chat replaced. The kind of request stays, which is what a log line is read for. */
export function redactBuddyIds(path: string): string {
  if (!isBuddyPath(path)) return path;
  const folded = path.replaceAll(/\/{2,}/g, "/");
  const from = folded.toLowerCase().indexOf(BUDDY) + BUDDY.length;
  if (from < BUDDY.length) return folded;
  const rest = folded.slice(from).split("/");
  return folded.slice(0, from) + rest.map((part) => (BUDDY_WORDS.has(part.toLowerCase()) ? part : ":id")).join("/");
}

/**
 * Requests that get no access log line at all: a line has a time, and the same person's next request is on record with a name.
 * Matching the two would tell who sent a private report, or answered an anonymous feedback request or an anonymous survey. Repeated slashes are folded, as
 * request telemetry does it.
 */
export const leftOutOfAccessLog = (url: string): boolean => /\/hr\/(private-cases|performance\/peer-requests|surveys\/mine)(?:[/?]|$)/i.test(url.replaceAll(/\/{2,}/g, "/"));

/** A signed address of a lesson's file: whoever has it can open the file for some hours. */
export const redactMediaTickets = (path: string): string => path.replace(/(\/learning-media)\/.*$/i, "$1/[redacted]");

/** The path with feed tokens, signed file addresses, peer feedback requests, private reports and Buddy Chat's ids redacted, and every query value replaced by `[redacted]`. */
export function redactUrlForLog(url: string): string {
  const q = url.indexOf("?");
  const path = redactBuddyIds(redactPeerRequests(redactPrivateReports(redactMediaTickets(redactFeedTokens(q === -1 ? url : url.slice(0, q))))));
  if (q === -1) return path;
  const keys = url
    .slice(q + 1)
    .split("&")
    .filter(Boolean)
    .map((pair) => `${pair.split("=")[0]}=[redacted]`);
  return keys.length ? `${path}?${keys.join("&")}` : path;
}
