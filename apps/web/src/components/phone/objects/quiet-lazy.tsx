/**
 * A part of the phone design that comes on its own. Unlike React.lazy, a part that cannot be fetched (the connection has gone) draws nothing
 * instead of failing the page, and is asked for again the next time.
 */
import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { runInBackground } from "../../../lib/run-in-background";

/** Gives a fetched part to the place that asked for it, if that place is still there. */
function hand<P>(part: ComponentType<P> | null, wanted: { here: boolean }, set: (make: () => ComponentType<P>) => void): void {
  if (wanted.here && part) set(() => part);
}

export function quietLazy<P extends object>(load: () => Promise<ComponentType<P>>) {
  let got: ComponentType<P> | null = null;
  const fetchIt = () =>
    load().then(
      (part) => (got = part),
      () => null
    );
  function Quiet({ waiting = null, ...props }: P & { waiting?: ReactNode }) {
    const [Part, setPart] = useState(() => got);
    useEffect(() => {
      if (Part) return;
      const wanted = { here: true };
      runInBackground(fetchIt().then((part) => hand(part, wanted, setPart)));
      return () => {
        wanted.here = false;
      };
    }, [Part]);
    return Part ? <Part {...(props as unknown as P)} /> : <>{waiting}</>;
  }
  return Object.assign(Quiet, { preload: fetchIt });
}
