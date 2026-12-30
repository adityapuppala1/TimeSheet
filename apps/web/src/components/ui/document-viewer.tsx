/**
 * Shows one document in the page: a file just chosen, or one already stored. PDFs open in the browser's own viewer,
 * pictures inline, CSV as a table, text as text. Anything else (Word, Excel, zip) says so and offers the download.
 *
 * SAFETY: the bytes become a same-origin object URL, so the type is never taken from the server or from the file.
 * It comes from the fixed list below; HTML and SVG are not in it and can never render in the frame.
 */
import { Download, FileQuestion } from "lucide-react";
import Papa from "papaparse";
import { useEffect, useState } from "react";
import { readBlobRefusal, saveBlob } from "../../lib/download";
import { serverMessage } from "../../lib/payroll";
import { pdfFrameUrl } from "../../lib/pdf-frame";
import { Button } from "./button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./dialog";
import { Skeleton } from "./skeleton";

export interface ViewableDocument {
  name: string;
  /** Fetches the bytes, once each time the viewer opens. */
  load: () => Promise<Blob>;
  /** Where to get the file when it cannot be fetched here (a signed link on another host, say). */
  href?: string;
}

const IMAGE: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp" };
const TEXT = new Set(["txt", "md", "json", "log"]);
const TEXT_LIMIT = 200_000;
const ROW_LIMIT = 200;

export const extensionOf = (name: string) => (name.includes(".") ? name.slice(name.lastIndexOf(".") + 1).toLowerCase() : "");

type Kind = "pdf" | "image" | "csv" | "text" | "none";
export function documentKind(name: string): Kind {
  const ext = extensionOf(name);
  if (ext === "pdf" || ext === "csv") return ext;
  if (Object.hasOwn(IMAGE, ext)) return "image";
  return TEXT.has(ext) ? "text" : "none";
}

/** A stored attachment behind its signed link. */
export function linkedDocument(name: string, href: string): ViewableDocument {
  return {
    name,
    href,
    load: async () => {
      const response = await fetch(href);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return response.blob();
    }
  };
}

/** FileReader, not Blob.text(): older Safari and the test DOM have no text(). */
const readText = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error("unreadable"));
    reader.readAsText(blob);
  });

interface Loaded {
  blob: Blob;
  url?: string;
  text?: string;
  cut: boolean;
}

async function prepare(blob: Blob, name: string): Promise<Loaded> {
  const kind = documentKind(name);
  if (kind === "pdf" || kind === "image") {
    const type = kind === "pdf" ? "application/pdf" : IMAGE[extensionOf(name)];
    return { blob, url: URL.createObjectURL(new Blob([blob], { type })), cut: false };
  }
  if (kind === "none") return { blob, cut: false };
  return { blob, text: await readText(blob.slice(0, TEXT_LIMIT)), cut: blob.size > TEXT_LIMIT };
}

export function DocumentViewer({ document: doc, onClose, download = true }: Readonly<{ document: ViewableDocument | null; onClose: () => void; download?: boolean }>) {
  return (
    <Dialog open={doc !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[92dvh] w-[min(96vw,960px)] max-w-none flex-col gap-4 overflow-y-auto">
        {doc && <Body doc={doc} download={download} />}
      </DialogContent>
    </Dialog>
  );
}

function Body({ doc, download }: Readonly<{ doc: ViewableDocument; download: boolean }>) {
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    let url: string | undefined;
    setLoaded(null);
    setProblem(null);
    const open = async () => {
      try {
        const next = await prepare(await doc.load(), doc.name);
        url = next.url;
        if (alive) setLoaded(next);
        else if (url) URL.revokeObjectURL(url);
      } catch (error) {
        const refusal = await readBlobRefusal(error);
        if (alive) setProblem(serverMessage(refusal, "Could not open the file. Try again."));
      }
    };
    void open();
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [doc]);

  return (
    <>
      <DialogHeader className="border-b border-border pb-3 pr-8">
        <DialogTitle className="min-w-0 break-all">{doc.name}</DialogTitle>
        <DialogDescription className="sr-only">Document preview</DialogDescription>
      </DialogHeader>
      {loaded && download && (
        <Button type="button" variant="outline" className="min-h-[44px] self-start" onClick={() => saveBlob(loaded.blob, doc.name)}>
          <Download className="h-4 w-4" aria-hidden="true" />
          Download
        </Button>
      )}
      {problem && (
        <div className="grid justify-items-start gap-2">
          <p role="alert" className="text-sm text-destructive">{problem}</p>
          {doc.href && <a href={doc.href} target="_blank" rel="noreferrer noopener" className="focus-ring inline-flex min-h-[44px] items-center rounded-sm text-sm font-medium text-primary underline">Download it instead</a>}
        </div>
      )}
      {!loaded && !problem && <Skeleton className="h-[60dvh] w-full" role="status" aria-label="Loading the document" />}
      {loaded && <Preview loaded={loaded} name={doc.name} />}
    </>
  );
}

function Preview({ loaded, name }: Readonly<{ loaded: Loaded; name: string }>) {
  const kind = documentKind(name);
  // Not sandboxed: Chrome blocks PDFs in sandboxed frames. The blob is typed application/pdf above, so nothing else renders.
  if (kind === "pdf") return <iframe src={pdfFrameUrl(loaded.url ?? "")} title={name} className="h-[72dvh] w-full shrink-0 rounded-lg border border-border" />;
  if (kind === "image") return <img src={loaded.url} alt={name} className="mx-auto max-h-[72dvh] w-auto max-w-full rounded-lg object-contain" />;
  if (kind === "none") {
    return (
      <div className="grid justify-items-center gap-2 rounded-lg border border-border bg-muted/30 px-4 py-12 text-center">
        <FileQuestion className="h-6 w-6 text-muted-foreground" aria-hidden="true" />
        <p className="text-sm">This type of file cannot be shown here. Download it to open it.</p>
      </div>
    );
  }
  return (
    <>
      {kind === "csv" ? <CsvTable text={loaded.text ?? ""} /> : <pre className="max-h-[72dvh] overflow-auto whitespace-pre-wrap break-words rounded-lg border border-border bg-muted/30 p-4 text-xs">{loaded.text}</pre>}
      {loaded.cut && <p className="text-xs text-muted-foreground">Only the start of this file is shown.</p>}
    </>
  );
}

function CsvTable({ text }: Readonly<{ text: string }>) {
  const [head = [], ...body] = Papa.parse<string[]>(text, { skipEmptyLines: true }).data;
  return (
    <>
      <section className="max-h-[68dvh] overflow-auto rounded-lg border border-border" tabIndex={0} aria-label="Rows of the file">
        <table className="w-full text-left text-sm">
          <thead className="sticky top-0 bg-muted">
            <tr>{head.map((cell, i) => <th key={`${i}-${cell}`} scope="col" className="whitespace-nowrap px-3 py-2 font-medium">{cell}</th>)}</tr>
          </thead>
          <tbody>
            {body.slice(0, ROW_LIMIT).map((row, r) => (
              <tr key={`${r}-${row[0]}`} className="border-t border-border">
                {row.map((cell, i) => <td key={`${i}-${cell}`} className="px-3 py-2 align-top">{cell}</td>)}
              </tr>
            ))}
          </tbody>
        </table>
      </section>
      {body.length > ROW_LIMIT && <p className="text-xs text-muted-foreground">{`The first ${ROW_LIMIT} rows are shown.`}</p>}
    </>
  );
}
