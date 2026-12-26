import type { ReactNode } from "react";

/** A block of a page that is drawn only when `when`; keeps long pages free of one more branch each. */
export function Show({ when, children }: Readonly<{ when: boolean; children: ReactNode }>) {
  return when ? <>{children}</> : null;
}
