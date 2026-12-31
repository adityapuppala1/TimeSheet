/**
 * Pages that are fetched when first wanted, as React's lazy(), with two additions for the phone design: the code of a page is asked for
 * as soon as a finger goes down on a link to it, and a page that is still on its way shows its outline at once.
 */
import { isValidElement, lazy as reactLazy, type ComponentType, type ReactNode } from "react";
import { matchRoutes, type RouteObject } from "react-router";

interface Ahead {
  ahead?: () => void;
}

/** The same bound as React's own lazy(). */
export function lazy<T extends ComponentType<any>>(factory: () => Promise<{ default: T }>) {
  let asked: Promise<{ default: T }> | undefined;
  let here: { default: T } | undefined;
  const load = (): Promise<{ default: T }> => {
    // Already here: answered at once, so React draws the page without a moment of loading.
    if (here) {
      const ready = here;
      return { then: (done: (page: { default: T }) => void) => done(ready) } as Promise<{ default: T }>;
    }
    asked ??= factory().then((page) => (here = page));
    return asked;
  };
  const page = reactLazy(load);
  return Object.assign(page, {
    ahead: () => {
      if (here) return;
      // A failure is the page's to show when it is opened; a fetch ahead of time only forgets it.
      load().then(undefined, () => {
        asked = undefined;
      });
    }
  });
}

/** The page inside an element of a route, behind whatever guards and shells wrap it. */
export function pageOf(node: ReactNode): (ComponentType & Ahead) | null {
  if (!isValidElement<{ children?: ReactNode }>(node)) return null;
  const type = node.type as unknown as Ahead;
  if (type.ahead) return type as ComponentType & Ahead;
  return pageOf(node.props.children);
}

let routes: RouteObject[] = [];
/** The router's own list, told once, so that a link can be read before it is followed. */
export function routesAre(list: RouteObject[]): void {
  routes = list;
}

export function fetchAhead(path: string): void {
  for (const match of matchRoutes(routes, path) ?? []) pageOf(match.route.element)?.ahead?.();
}

const ids = new WeakMap<object, number>();
let next = 0;
/** A name for a page's component: a new page gets a new loading boundary, another address of the same page does not. */
export function pageKey(node: ReactNode): number {
  const page = pageOf(node);
  if (!page) return 0;
  if (!ids.has(page)) ids.set(page, ++next);
  return ids.get(page)!;
}
