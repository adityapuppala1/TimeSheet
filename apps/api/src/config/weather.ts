/**
 * WEATHER_CONTACT and WEATHER_API_URL, checked at boot (env.ts). No imports from services.
 *
 * MET Norway asks every program to say what it is and whom to write to about it, and refuses those that don't. So there is no default:
 * without a real contact nothing is ever asked, and Workspace settings says what is missing.
 */
export const MET_NORWAY_URL = "https://api.met.no/weatherapi/locationforecast/2.0/compact";

const EMAIL = /^[\w.+-]+@([a-z0-9-]+(?:\.[a-z0-9-]+)+)$/i;
/** Names that belong to nobody (RFC 2606, RFC 6762). */
const NOBODY = /(?:^|\.)(?:example|example\.(?:com|net|org)|invalid|local|localhost)$/i;

function websiteHost(value: string): string | null {
  // It travels in a header: plain characters only.
  if (!/^https:\/\/[\x21-\x7e]+$/.test(value) || !URL.canParse(value)) return null;
  const { hostname, username, password } = new URL(value);
  return hostname.includes(".") && !username && !password ? hostname : null;
}

export function weatherContactProblem(raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  const host = EMAIL.exec(value)?.[1] ?? websiteHost(value);
  if (!host || value.length > 200) return "WEATHER_CONTACT must be an email address or an https:// website.";
  return NOBODY.test(host) ? "WEATHER_CONTACT must be real: the weather service writes there when something is wrong." : null;
}

const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);

/** https, or a program on this very machine for a trial. */
export function weatherUrlProblem(raw: string | undefined): string | null {
  const value = raw?.trim();
  if (!value) return null;
  const wrong = "WEATHER_API_URL must be an https:// address without a name, password or question mark.";
  if (!URL.canParse(value)) return wrong;
  const url = new URL(value);
  const safe = url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK.has(url.hostname));
  return safe && !url.username && !url.password && !url.search && !url.hash ? null : wrong;
}
