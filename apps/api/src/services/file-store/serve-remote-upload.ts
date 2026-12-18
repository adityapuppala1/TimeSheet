/**
 * WHAT: the `/uploads` handler for a remote driver (storage phase C). app.ts mounts it AFTER the
 * private-subtree guard and the signed-grant gate, and BEFORE every disk mount, so the rules that
 * decide who may read a file are exactly the ones they were: this only changes where the bytes come
 * from. On the local driver (the default) it is a pass-through.
 *
 * WHICH OBJECT. The grant gate leaves the org the grant was minted for in `res.locals.fileGrantOrgId`.
 *  - `/uploads/<orgId>/<name>`  → `<orgId>/documents/<name>` (the gate already proved orgId = grant).
 *  - `/uploads/<name>` (legacy) → `<grant org>/documents/<name>`: a flat name has no org of its own,
 *    and the grant's org is the only one this request may read.
 *  - `/uploads/avatars/<...>`   → `<grant org>/avatars/<...>`, for the same reason.
 * A gzipped upload is stored as `<name>.gz` and decompressed on the way out, like the disk handler.
 *
 * NOT FOUND FALLS THROUGH. A definite not-found calls `next()`, so the disk mounts below serve a file
 * written before the switch. A store error is the fixed 503 FILE_STORAGE_UNAVAILABLE. Never a public
 * or presigned URL: the bytes always pass through here.
 *
 * The body goes out through streamToResponse (stream.pipeline), never `.pipe(res)`: a client that
 * aborts must destroy the store's stream, or its SDK socket never goes back to the pool.
 */
import path from "node:path";
import type { Request, RequestHandler, Response } from "express";
import type { Readable } from "node:stream";
import { normalizeDocumentKey } from "../attachment-storage.service.js";
import { remoteFileStore, type FileArea, type WorkspaceFiles } from "./file-store.js";
import { tryObjectKeyFor } from "./object-key.js";
import { streamToResponse } from "./stream-to-response.js";

const AVATARS_PREFIX = /^avatars\//i;

const AVATAR_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".gif": "image/gif" };

type Target = { orgId: string; area: FileArea; candidates: Array<{ relative: string; gunzip: boolean }>; publicName: string };

function decoded(value: string): string | null {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
}

/** Which objects this request may name, in the order to try them; null when it names none. */
export function remoteTargetOf(requestPath: string, grantOrgId: string): Target | null {
  const raw = requestPath.replace(/^\/+/, "");
  if (AVATARS_PREFIX.test(raw)) {
    const relative = decoded(raw.replace(AVATARS_PREFIX, ""));
    if (!relative || !tryObjectKeyFor(grantOrgId, "avatars", relative)) return null;
    return { orgId: grantOrgId, area: "avatars", candidates: [{ relative, gunzip: false }], publicName: path.posix.basename(relative) };
  }
  const key = normalizeDocumentKey(raw);
  if (!key) return null;
  const name = key.orgId ? key.relative.slice(key.orgId.length + 1) : key.relative;
  const orgId = key.orgId ?? grantOrgId;
  // The gate refuses an org segment other than the grant's; checked again here so this handler is safe on its own.
  if (orgId.toLowerCase() !== grantOrgId.toLowerCase()) return null;
  const candidates = [
    { relative: `${name}.gz`, gunzip: true },
    { relative: name, gunzip: false }
  ].filter((c) => tryObjectKeyFor(orgId, "documents", c.relative) !== null);
  return candidates.length > 0 ? { orgId, area: "documents", candidates, publicName: name } : null;
}

function send(req: Request, res: Response, target: Target, hit: { stream: Readable; bytes: number | null }, gunzip: boolean): void {
  const ext = path.extname(target.publicName).toLowerCase();
  if (target.area === "avatars") {
    // Avatars were re-encoded by sharp and are real images: inline, like the disk mount served them.
    res.setHeader("Content-Type", AVATAR_TYPES[ext] ?? "application/octet-stream");
    res.setHeader("Cache-Control", "public, max-age=86400");
  } else {
    // Documents always download (see app.ts): never rendered in the API's origin.
    res.setHeader("Content-Disposition", "attachment");
    res.type(ext || "application/octet-stream");
  }
  res.setHeader("X-Content-Type-Options", "nosniff");
  // Only the stored size is known; a gunzipped body's length is not, and a wrong one truncates it.
  if (!gunzip && hit.bytes !== null) res.setHeader("Content-Length", String(hit.bytes));
  if (req.method === "HEAD") {
    hit.stream.destroy();
    res.end();
    return;
  }
  streamToResponse(hit.stream, res, { gunzip });
}

/** The handler app.ts mounts on `/uploads`. `files` is injectable for tests; it defaults to the process's store. */
export function remoteUploadsHandler(files: () => WorkspaceFiles | null = remoteFileStore): RequestHandler {
  return async (req, res, next) => {
    const store = files();
    if (!store || (req.method !== "GET" && req.method !== "HEAD")) return next();
    const grantOrgId = res.locals.fileGrantOrgId as unknown;
    if (typeof grantOrgId !== "string") return next();
    const target = remoteTargetOf(req.path, grantOrgId);
    if (!target) return next();
    try {
      for (const candidate of target.candidates) {
        const hit = await store.open(target.orgId, target.area, candidate.relative);
        if (hit) return send(req, res, target, hit, candidate.gunzip);
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}
