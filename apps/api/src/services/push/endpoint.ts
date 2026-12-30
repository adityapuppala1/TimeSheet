/**
 * Which addresses this server sends a push to. The browser gives the address, so anybody signed in can write anything there: an address inside the
 * server's network, or a machine of their own. Only the push services of the browsers count, by their exact names. That is stricter than
 * utils/egress.ts (any public address), and leaves nothing to a name that resolves to somewhere else tomorrow.
 *
 * A NEW SERVICE is one more line here. Until then its browser can't switch pushes on, and says so.
 */
import { env } from "../../config/env.js";

const HOSTS: readonly { name: string; is: (host: string) => boolean }[] = [
  // Chrome, Edge on Android, Opera, Samsung Internet, Brave
  { name: "Google", is: (host) => host === "fcm.googleapis.com" },
  { name: "Mozilla", is: (host) => host.endsWith(".push.services.mozilla.com") },
  // Edge on Windows
  { name: "Microsoft", is: (host) => host.endsWith(".notify.windows.com") },
  // Safari, and every app on an iPhone
  { name: "Apple", is: (host) => host.endsWith(".push.apple.com") }
];
const HOST_NAME = /^[a-z0-9]+(?:[.-][a-z0-9]+)*$/;

export interface PushAddress {
  url: string;
  /** For the VAPID header. */
  origin: string;
  /** For the log: never the address itself. */
  service: string;
}

/** For a trial with a push service of one's own. Never in production. */
const trialOrigin = (): string | null => (env.NODE_ENV === "production" ? null : env.WEB_PUSH_TEST_ORIGIN || null);

/** null: not an address this server sends to. */
export function pushAddress(raw: string): PushAddress | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.username || url.password || url.hash) return null;
  if (url.origin === trialOrigin()) return { url: url.href, origin: url.origin, service: "trial" };
  // `port` is empty for the usual one.
  if (url.protocol !== "https:" || url.port !== "" || !HOST_NAME.test(url.hostname)) return null;
  const host = HOSTS.find((entry) => entry.is(url.hostname));
  return host ? { url: url.href, origin: url.origin, service: host.name } : null;
}
