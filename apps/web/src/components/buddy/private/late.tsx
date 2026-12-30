/**
 * WHAT: the two parts of Private chat that stand in every page's Buddy Chat, loaded late: they bring the door to the engine, which nobody without
 * Private chat needs. A part that can't be loaded (no connection) is left out: the list and the chats go on as without it.
 */
import { lazy, Suspense, type ReactNode } from "react";
import type { PrivateRow } from "./PrivateList";

type Children = (rows: PrivateRow[], canStart: boolean) => ReactNode;

const Rows = lazy(() =>
  import("./PrivateList").then(
    (m) => ({ default: m.WithPrivateRows }),
    () => ({ default: ({ children }: Readonly<{ children: Children }>) => <>{children([], false)}</> })
  )
);
const Arrivals = lazy(() =>
  import("./PrivateList").then(
    (m) => ({ default: m.PrivateArrivals }),
    () => ({ default: () => null })
  )
);

/** `without`: what stands there until it is loaded. */
export const LatePrivateRows = ({ children, without }: Readonly<{ children: Children; without: ReactNode }>) => (
  <Suspense fallback={without}>
    <Rows>{children}</Rows>
  </Suspense>
);

export const LatePrivateArrivals = () => (
  <Suspense fallback={null}>
    <Arrivals />
  </Suspense>
);
