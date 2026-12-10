/**
 * The opt-in street map's tile URL template (Attendance -> Team -> Map), validated before it is
 * saved and again before it is served. Pure; no imports, so the settings schema and the map
 * service can both use it without a cycle.
 */
export const DEFAULT_TILE_URL = "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
export const DEFAULT_ATTRIBUTION = "© OpenStreetMap contributors";
const ALLOWED_TOKENS = new Set(["{z}", "{x}", "{y}", "{s}", "{r}"]);
const SECRET_PARAM = /(key|token|secret|password|passwd|signature|auth|credential)/i;

/** Every "{...}" in the template (an unclosed "{" runs to the end). A scan, not a regex. */
function placeholders(url: string): string[] {
  const out: string[] = [];
  let at = url.indexOf("{");
  while (at !== -1) {
    const end = url.indexOf("}", at);
    out.push(end === -1 ? url.slice(at) : url.slice(at, end + 1));
    at = end === -1 ? -1 : url.indexOf("{", end);
  }
  return out;
}

/**
 * Why a tile URL template is unacceptable, or null when it is fine. Pure.
 * https only; {z},{x},{y} all present; no other placeholders; no user:password@; no query parameter
 * that looks like a credential (every browser that opens the map would receive it).
 */
export function tileUrlProblem(raw: string): string | null {
  const url = raw.trim();
  if (url.length === 0 || url.length > 300) return "Give a tile URL of at most 300 characters.";
  if (/\s/.test(url)) return "The tile URL cannot contain spaces.";
  for (const t of ["{z}", "{x}", "{y}"]) if (!url.includes(t)) return "The tile URL must contain {z}, {x} and {y}.";
  for (const token of placeholders(url)) if (!ALLOWED_TOKENS.has(token)) return `Unknown placeholder ${token}. Use {z}, {x}, {y} and optionally {s} or {r}.`;
  let parsed: URL;
  try {
    parsed = new URL(url.replaceAll("{s}", "a").replaceAll("{r}", "").replaceAll("{z}", "1").replaceAll("{x}", "1").replaceAll("{y}", "1"));
  } catch {
    return "That is not a valid URL.";
  }
  if (parsed.protocol !== "https:") return "The tile URL must start with https://.";
  if (parsed.username || parsed.password || url.slice(8).split("/")[0].includes("@")) return "The tile URL must not contain a user name or password.";
  for (const name of parsed.searchParams.keys()) if (SECRET_PARAM.test(name)) return "The tile URL must not carry a key or token: every browser that opens the map would receive it.";
  return null;
}

/** The origin a CSP img-src entry needs for a template, e.g. "https://tile.openstreetmap.org". Pure. */
export function tileOrigin(template: string): string {
  const host = new URL(template.replaceAll("{z}", "1").replaceAll("{x}", "1").replaceAll("{y}", "1").replaceAll("{r}", "").replaceAll("{s}", "a")).host;
  return template.includes("{s}") ? `https://*.${host.split(".").slice(1).join(".")}` : `https://${host}`;
}

