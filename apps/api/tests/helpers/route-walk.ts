/**
 * Every route the API registers, with its full path. Express 5 keeps no mount path on a layer, so `use` is wrapped to record it: import
 * this file and call `recordMounts()` BEFORE importing app.ts.
 */
import express from "express";

type Handler = ((...args: unknown[]) => unknown) & { stack?: Layer[] };
type Layer = { handle: Handler; route?: { path: string | string[]; methods: Record<string, boolean>; stack: Array<{ handle: Handler }> } };

export interface WalkedRoute {
  method: string;
  path: string;
  /** requireAuth is somewhere on the way to the handler. */
  authed: boolean;
}

const mounts = new WeakMap<object, Array<{ index: number; path: string; router: Handler }>>();

export function recordMounts(): void {
  const proto = (express.Router as unknown as { prototype: { use: (...args: unknown[]) => unknown } }).prototype;
  const original = proto.use;
  proto.use = function patched(this: Handler, ...args: unknown[]) {
    const path = typeof args[0] === "string" ? args[0] : "/";
    const before = this.stack!.length;
    const result = original.apply(this, args);
    const added = this.stack!.slice(before);
    const list = mounts.get(this) ?? [];
    added.forEach((layer, i) => {
      const inner = innerRouter(layer.handle, args);
      if (inner) list.push({ index: before + i, path, router: inner });
    });
    mounts.set(this, list);
    return result;
  };
}

const innerRouter = (handle: Handler, _args: unknown[]): Handler | null => (typeof handle === "function" && Array.isArray(handle.stack) ? handle : null);

const join = (base: string, path: string) => `${base}/${path}`.replace(/\/{2,}/g, "/").replace(/(.)\/$/, "$1");

function walkRouter(router: Handler, base: string, authed: boolean, authName: string, out: WalkedRoute[]): void {
  const inner = new Map((mounts.get(router) ?? []).map((m) => [m.index, m]));
  let seenAuth = authed;
  router.stack!.forEach((layer, index) => {
    const mount = inner.get(index);
    if (mount) return walkRouter(mount.router, join(base, mount.path), seenAuth, authName, out);
    if (!layer.route) {
      if (layer.handle.name === authName) seenAuth = true;
      return;
    }
    const guarded = seenAuth || layer.route.stack.some((s) => s.handle.name === authName);
    const paths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
    for (const path of paths) for (const method of Object.keys(layer.route.methods)) out.push({ method: method.toUpperCase(), path: join(base, path), authed: guarded });
  });
}

export function walkRoutes(app: { router: unknown }, authName = "requireAuth"): WalkedRoute[] {
  const out: WalkedRoute[] = [];
  walkRouter(app.router as Handler, "", false, authName, out);
  return out;
}
