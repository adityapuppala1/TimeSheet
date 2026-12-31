/** A joiner's checklist on their own page: on a phone the steps themselves, first; otherwise the card that is passed in. */
import { useQuery } from "@tanstack/react-query";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { usePhoneFrame } from "../../../lib/phone-look";
import { runInBackground } from "../../../lib/run-in-background";
import { hrChecklistRunKey, hrChecklistsApi } from "../../../services/hr-api";
import { HrChecklistRunView } from "../../people/HrChecklistRunView";
import { Button } from "../../ui/button";
import { Skeleton } from "../../ui/skeleton";
import { SectionLink } from "../kit";

export function PhoneJoinerSteps({ runId, children }: Readonly<{ runId: string | undefined; children: ReactNode }>) {
  const phone = usePhoneFrame();
  // Once shown, the steps stay when the phone is turned: a note being typed in them must not go.
  const [shown, setShown] = useState(phone);
  if (phone && !shown) setShown(true);
  if (!shown || !runId) return children;
  return (
    <AtTop>
      <Steps runId={runId} />
    </AtTop>
  );
}

/** Puts its children first among their neighbours in the page itself, so that reading and tab order match what is seen. */
function AtTop({ children }: Readonly<{ children: ReactNode }>) {
  const here = useRef<HTMLSpanElement>(null);
  const [slot] = useState(() => document.createElement("div"));
  useLayoutEffect(() => {
    slot.className = "grid min-w-0";
    here.current?.parentElement?.prepend(slot);
    return () => slot.remove();
  }, [slot]);
  return (
    <>
      <span ref={here} hidden />
      {createPortal(children, slot)}
    </>
  );
}

function Steps({ runId }: Readonly<{ runId: string }>) {
  const q = useQuery({ queryKey: hrChecklistRunKey(runId), queryFn: () => hrChecklistsApi.run(runId), retry: false });
  return (
    <section aria-label="Joining checklist" className="grid min-w-0 gap-2">
      <div className="phone-section-head">
        <h2>Joining checklist</h2>
        <SectionLink to={`/app/people/checklists/${encodeURIComponent(runId)}`}>Open</SectionLink>
      </div>
      {q.isLoading && <Skeleton className="h-24 w-full" aria-busy="true" aria-label="Loading the checklist" />}
      {q.isError && (
        <div role="alert" className="grid gap-2">
          <p className="text-sm text-destructive">Could not load the checklist.</p>
          <Button variant="outline" onClick={() => runInBackground(q.refetch())}>Try again</Button>
        </div>
      )}
      {q.data && <HrChecklistRunView run={q.data} bare />}
    </section>
  );
}
