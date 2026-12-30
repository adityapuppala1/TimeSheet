/**
 * The files that prove one line. A file is fetched only when it is asked for, because every opening is recorded. The bytes
 * go to a download or to an object URL of this panel alone: never into a query cache, and the URL is withdrawn on close.
 */
import { useEffect, useRef, useState } from "react";
import { hrDocumentMimes, type HrSalaryProofView } from "@timesheet/shared";
import { saveBlob } from "../../../lib/download";
import { dayName } from "../../../lib/hr-salary";
import { sizeText } from "../../../lib/hr-salary-tax";
import { serverMessage } from "../../../lib/payroll";
import { pdfFrameUrl } from "../../../lib/pdf-frame";
import { runInBackground } from "../../../lib/run-in-background";
import { Button } from "../../ui/button";

const extensionOf = (mime: string) => (mime === "application/pdf" ? "pdf" : mime.slice(mime.indexOf("/") + 1));

interface Shown {
  id: string;
  url: string;
  mime: string;
}

export function ProofFiles({ label, proofs, fetchFile, onRemove, removing = false }: Readonly<{ label: string; proofs: HrSalaryProofView[]; fetchFile: (id: string) => Promise<Blob>; onRemove?: (proof: HrSalaryProofView) => void; removing?: boolean }>) {
  const [shown, setShown] = useState<Shown | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const busy = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  useEffect(() => (shown ? () => URL.revokeObjectURL(shown.url) : undefined), [shown]);

  /** One request at a time: a double click asks once. */
  const fetch = (proof: HrSalaryProofView, then: (blob: Blob) => void) => {
    if (busy.current) return;
    busy.current = true;
    setProblem(null);
    const load = async () => {
      try {
        const blob = await fetchFile(proof.id);
        if (alive.current) then(blob);
      } catch (error) {
        if (alive.current) setProblem(serverMessage(error, "The file could not be opened."));
      } finally {
        busy.current = false;
      }
    };
    runInBackground(load());
  };
  const view = (proof: HrSalaryProofView) => {
    if (shown?.id === proof.id) return setShown(null);
    fetch(proof, (blob) => {
      // Re-typed to a stored type, so the frame only ever renders a PDF or a picture.
      if (!(hrDocumentMimes as readonly string[]).includes(proof.mime)) return setProblem("This file can't be shown here. Download it instead.");
      setShown({ id: proof.id, mime: proof.mime, url: URL.createObjectURL(new Blob([blob], { type: proof.mime })) });
    });
  };

  if (proofs.length === 0) return <p className="text-sm text-muted-foreground">No proof yet.</p>;
  return (
    <div className="grid min-w-0 gap-2">
      <ul aria-label={`Proofs of ${label}`} className="grid min-w-0 divide-y divide-border">
        {proofs.map((p, i) => {
          const name = `proof ${i + 1} of ${label}, ${p.name}`;
          return (
            <li key={p.id} className="grid min-w-0 gap-1 py-2">
              <p className="min-w-0 break-all text-sm">{p.name}</p>
              <p className="text-xs text-muted-foreground">{`${sizeText(p.sizeBytes)}, added ${dayName(p.addedAt)}`}</p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="outline" className="min-h-[44px]" aria-expanded={shown?.id === p.id} aria-label={`${shown?.id === p.id ? "Close" : "View"} ${name}`} onClick={() => view(p)}>{shown?.id === p.id ? "Close" : "View"}</Button>
                <Button type="button" variant="ghost" className="min-h-[44px]" aria-label={`Download ${name}`} onClick={() => fetch(p, (blob) => saveBlob(blob, `proof-${i + 1}.${extensionOf(p.mime)}`))}>Download</Button>
                {onRemove && <Button type="button" variant="ghost" className="min-h-[44px]" aria-label={`Remove ${name}`} aria-disabled={removing || undefined} onClick={() => onRemove(p)}>Remove</Button>}
              </div>
              {shown?.id === p.id && <Preview shown={shown} title={p.name} />}
            </li>
          );
        })}
      </ul>
      {problem && <p role="alert" className="text-sm text-destructive">{problem}</p>}
    </div>
  );
}

/** Not sandboxed: Chrome blocks PDFs in sandboxed frames. Safe because the blob is re-typed to a stored type only. */
function Preview({ shown, title }: Readonly<{ shown: Shown; title: string }>) {
  return (
    <div className="min-w-0 overflow-hidden rounded-lg border border-border bg-muted/30">
      {shown.mime.startsWith("image/") ? <img src={shown.url} alt={title} className="mx-auto block max-h-[60dvh] w-auto max-w-full object-contain" /> : <iframe src={pdfFrameUrl(shown.url)} title={title} className="h-[60dvh] w-full border-0" />}
    </div>
  );
}
