/**
 * WHAT: the only producer of object keys for live files in a remote store (storage phase C,
 * docs/superpowers/specs/2026-12-18-storage-phase-c-design.md), and its inverse for listings.
 *
 *   <orgId>/<area>/<relative>        area: documents | avatars | branding | hr | buddy
 *
 * ONE BUCKET, A PREFIX PER WORKSPACE. Containment is the property this file exists for, with the
 * same rigour as storage-paths.ts#resolveWithin: a workspace can only ever name keys under its own
 * `<orgId>/` prefix. The org id must be a UUID; every segment of `relative` is refused when empty,
 * `.` or `..`, or when it holds `/`, `\`, NUL or a control character, so no segment can climb, nest
 * an extra level or smuggle a separator. `hr` takes only `<uuid>.bin`; only `avatars` may have two
 * segments (`<userId>/<file>`, the per-user layout auth.controller.ts writes).
 *
 * The org id is never taken from request input: callers pass the tenant context's, or on `/uploads`
 * the one the signed grant was minted for.
 *
 * `_probe/` is reserved for the console's connection test; it is not a UUID, so no workspace key can
 * start with it.
 */
import { isOrgSegment } from "../../config/storage-paths.js";

export type FileArea = "documents" | "avatars" | "branding" | "hr" | "buddy";

export const FILE_AREAS: readonly FileArea[] = ["documents", "avatars", "branding", "hr", "buddy"];

export const PROBE_PREFIX = "_probe/";

/** S3's and Azure's own key limit is 1024 bytes; staying under it here means a refusal is ours, not theirs. */
const MAX_KEY_BYTES = 1024;
const MAX_SEGMENT_BYTES = 255;
// eslint-disable-next-line no-control-regex -- matching control characters is the point
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;
const HR_NAME = /^([0-9a-f-]{36})\.bin$/i;
/** A sealed part of a Buddy Chat file (services/buddy/files/store.ts): `<blob uuid>.<part>.<nonce>`. */
const BUDDY_NAME = /^([0-9a-f-]{36})\.[1-9]\d{0,3}\.[0-9a-f]{16}$/;

export class InvalidObjectKeyError extends Error {
  constructor(reason: string) {
    super(`That file key is not allowed (${reason}).`);
    this.name = "InvalidObjectKeyError";
  }
}

const isArea = (value: string): value is FileArea => (FILE_AREAS as readonly string[]).includes(value);

/** One path segment a key may carry. */
export function isSafeKeySegment(segment: string): boolean {
  return (
    typeof segment === "string" &&
    segment.length > 0 &&
    segment !== "." &&
    segment !== ".." &&
    !segment.includes("/") &&
    !segment.includes("\\") &&
    !CONTROL_CHARS.test(segment) &&
    Buffer.byteLength(segment, "utf8") <= MAX_SEGMENT_BYTES
  );
}

/** The segments of `relative` when it is a valid name for `area`, else null. */
function relativeSegments(area: FileArea, relative: string): string[] | null {
  if (typeof relative !== "string" || relative.length === 0) return null;
  const segments = relative.split("/");
  if (!segments.every(isSafeKeySegment)) return null;
  if (area === "avatars") return segments.length <= 2 ? segments : null;
  if (segments.length !== 1) return null;
  if (area === "hr") {
    const match = HR_NAME.exec(segments[0]);
    return match && isOrgSegment(match[1]) ? segments : null;
  }
  if (area === "buddy") {
    const match = BUDDY_NAME.exec(segments[0]);
    return match && isOrgSegment(match[1]) ? segments : null;
  }
  return segments;
}

/** `<orgId>/<area>/<relative>`; throws InvalidObjectKeyError for anything that is not provably this org's own. */
export function objectKeyFor(orgId: string, area: FileArea, relative: string): string {
  if (typeof orgId !== "string" || !isOrgSegment(orgId)) throw new InvalidObjectKeyError("bad organization id");
  if (!isArea(area)) throw new InvalidObjectKeyError("unknown area");
  if (!relativeSegments(area, relative)) throw new InvalidObjectKeyError("bad name");
  const key = `${orgId.toLowerCase()}/${area}/${relative}`;
  if (Buffer.byteLength(key, "utf8") > MAX_KEY_BYTES) throw new InvalidObjectKeyError("too long");
  return key;
}

/** objectKeyFor without the throw: null when the name is not one this org may use. */
export function tryObjectKeyFor(orgId: string, area: FileArea, relative: string): string | null {
  try {
    return objectKeyFor(orgId, area, relative);
  } catch {
    return null;
  }
}

/** `<orgId>/`, the prefix a listing of one workspace uses. Throws for a non-UUID. */
export function orgPrefix(orgId: string): string {
  if (typeof orgId !== "string" || !isOrgSegment(orgId)) throw new InvalidObjectKeyError("bad organization id");
  return `${orgId.toLowerCase()}/`;
}

/** The inverse of objectKeyFor for a listed key: null when it is not a valid key of THIS org. */
export function parseObjectKey(orgId: string, key: string): { area: FileArea; relative: string } | null {
  const prefix = orgPrefix(orgId);
  if (typeof key !== "string" || !key.startsWith(prefix)) return null;
  const rest = key.slice(prefix.length);
  const slash = rest.indexOf("/");
  if (slash <= 0) return null;
  const area = rest.slice(0, slash);
  const relative = rest.slice(slash + 1);
  if (!isArea(area) || !relativeSegments(area, relative)) return null;
  return { area, relative };
}

/** The connection test's key: `_probe/<token>`, token hex only. */
export function probeObjectKey(token: string): string {
  if (!/^[0-9a-f]{8,64}$/.test(token)) throw new InvalidObjectKeyError("bad probe token");
  return `${PROBE_PREFIX}${token}`;
}
