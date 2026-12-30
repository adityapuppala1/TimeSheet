/** A course package in a frame, on the separate address the server gives. It gets no way to move this page or to ask for camera or files. */
import { useEffect, useRef, useState } from "react";
import type { HrLearningLaunch } from "@timesheet/shared";
import { scormNote, scormSandbox } from "../../lib/hr-learning";
import { HrProblem } from "../hiring/HrConflict";
import { useHrWrite } from "../joining/use-hr-write";
import { Button } from "../ui/button";

export function ScormFrame({ title, launch, onDone, readOnly = false }: Readonly<{ title: string; launch: () => Promise<HrLearningLaunch>; onDone?: () => void; readOnly?: boolean }>) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const write = useHrWrite<HrLearningLaunch>("The package could not be opened. Try again.");
  const told = useRef(false);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    if (!url) return;
    const hear = (event: MessageEvent) => {
      const note = scormNote(event, url, frame.current?.contentWindow ?? null);
      if (!note) return;
      setFailed("failed" in note);
      // Once: a package repeats itself with every report.
      if ("done" in note && note.done && !told.current) {
        told.current = true;
        done.current?.();
      }
    };
    window.addEventListener("message", hear);
    return () => window.removeEventListener("message", hear);
  }, [url]);
  return (
    <div className="grid min-w-0 gap-2">
      {!url && (
        <>
          {readOnly && <p className="text-sm text-muted-foreground">Looking only: what the package reports is not kept.</p>}
          <Button className="min-h-[44px] justify-self-start" disabled={write.pending} onClick={() => write.run(launch, (next) => setUrl(next.url))}>{write.pending ? "Opening..." : "Open the package"}</Button>
        </>
      )}
      <HrProblem text={write.problem} />
      {url && (
        <>
          <iframe ref={frame} src={url} title={title} sandbox={scormSandbox(url, window.location.origin)} referrerPolicy="no-referrer" className="h-[70dvh] min-h-[20rem] w-full min-w-0 rounded-lg border border-border bg-white" />
          {failed && <p role="alert" className="text-sm text-destructive">Your progress could not be saved. Check your connection; the package tries again.</p>}
          <Button variant="outline" className="min-h-[44px] justify-self-start" onClick={() => { setUrl(null); setFailed(false); told.current = false; done.current?.(); }}>Close the package</Button>
        </>
      )}
    </div>
  );
}
