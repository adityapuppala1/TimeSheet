/**
 * The separate address packages run on. A package is somebody else's program code: on the app's own address, or on one that shares its
 * cookies, it could act as whoever opens it. So LEARNING_SCORM_ORIGIN must be another registered domain ("course-files.net" beside
 * "example.com"), never a subdomain of the app. Without one that is really separate, nothing is imported and nothing is served.
 */
import { getDomain } from "tldts";
import { env } from "../../config/env.js";

const hostsOf = (origins: string) =>
  origins.split(",").flatMap((o) => {
    try {
      return [new URL(o.trim()).hostname.toLowerCase()];
    } catch {
      return [];
    }
  });

export interface ScormOriginFacts {
  origin: string;
  appHosts: readonly string[];
  production: boolean;
}
/** Pure: the address, or why it can't be used. */
export function scormOriginOf({ origin, appHosts, production }: ScormOriginFacts): { url: URL } | { problem: string } {
  if (origin.trim() === "") return { problem: "Packages need a separate web address, and this server has none. Whoever runs the server sets LEARNING_SCORM_ORIGIN." };
  let url: URL;
  try {
    url = new URL(origin.trim());
  } catch {
    return { problem: "LEARNING_SCORM_ORIGIN on the server is not a web address." };
  }
  const plain = url.pathname === "/" && url.search === "" && url.hash === "" && url.username === "" && url.password === "";
  if (!plain || !/^https?:$/.test(url.protocol) || (production && url.protocol !== "https:")) return { problem: "LEARNING_SCORM_ORIGIN on the server must be an https address without a path." };
  const own = url.hostname.toLowerCase();
  const site = getDomain(own, { allowPrivateDomains: true });
  const shares = (app: string) => app === own || (site !== null && getDomain(app, { allowPrivateDomains: true }) === site) || app.endsWith(`.${own}`) || own.endsWith(`.${app}`);
  if (appHosts.some(shares)) return { problem: "LEARNING_SCORM_ORIGIN on the server must be another registered domain than the app, not the same one or a part of it." };
  // An address by number or "localhost" is no domain of its own. For a developer's machine only.
  if (production && site === null) return { problem: "LEARNING_SCORM_ORIGIN on the server must be a registered domain." };
  return { url };
}

/** `requestHost`: the address the workspace is being used on now, which can be its own domain. */
export const scormOrigin = (requestHost?: string) =>
  scormOriginOf({ origin: env.LEARNING_SCORM_ORIGIN, appHosts: [...hostsOf(env.WEB_ORIGIN), ...hostsOf(env.APP_BASE_URL), ...(env.ROOT_DOMAIN ? [env.ROOT_DOMAIN.toLowerCase()] : []), ...(requestHost ? [requestHost.toLowerCase()] : [])], production: env.NODE_ENV === "production" });

export function packagesOff(requestHost?: string): string | null {
  const found = scormOrigin(requestHost);
  return "problem" in found ? found.problem : null;
}
