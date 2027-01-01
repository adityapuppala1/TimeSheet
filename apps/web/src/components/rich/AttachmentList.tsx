/** What is attached to a text: progress, description, order (buttons, or drag by the handle) and removal. */
import { ArrowDown, ArrowUp, Film, GripVertical, RotateCw, Trash2, SquarePlay } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { HR_MEDIA_ALT_MAX } from "@timesheet/shared";
import { fileUrl } from "../../services/api";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import type { Attachment, Attachments } from "./use-attachments";

const MOVE = "min-h-12 min-w-12 px-0";

export function AttachmentList({ media, errors }: Readonly<{ media: Attachments; errors: Readonly<Record<string, string>> }>) {
  const [dragged, setDragged] = useState<number | null>(null);
  const { items } = media;
  if (items.length === 0) return null;
  // The errors of a save count only what was sent: what has arrived.
  const sentAs = items.filter((a) => a.status === "ready").map((a) => a.key);
  return (
    <ol className="grid min-w-0 gap-2" aria-label="Attached pictures and videos">
      {items.map((a, i) => (
        <li
          key={a.key}
          className="grid min-w-0 gap-2 rounded-lg border border-border bg-card p-2"
          onDragOver={(e) => dragged !== null && e.preventDefault()}
          onDrop={(e) => {
            if (dragged === null) return;
            e.preventDefault();
            e.stopPropagation();
            media.move(dragged, i);
            setDragged(null);
          }}
        >
          <div className="flex min-w-0 items-center gap-2">
            <span className="hidden h-12 w-6 shrink-0 cursor-grab place-items-center text-muted-foreground sm:grid" draggable onDragStart={(e) => { e.dataTransfer.setData("text/plain", a.key); setDragged(i); }} onDragEnd={() => setDragged(null)} title="Drag to reorder">
              <GripVertical className="h-4 w-4" aria-hidden="true" />
            </span>
            <Thumb a={a} />
            <div className="grid min-w-0 flex-1 gap-1">
              <p className="truncate text-sm font-medium">{a.name}</p>
              <State a={a} />
            </div>
          </div>
          {a.status === "ready" ? (
            <Described a={a} media={media} error={errors[`media.${sentAs.indexOf(a.key)}.alt`]} actions={<Actions a={a} at={i} last={items.length - 1} media={media} />} />
          ) : (
            <div className="flex justify-end"><Actions a={a} at={i} last={items.length - 1} media={media} /></div>
          )}
        </li>
      ))}
    </ol>
  );
}

function Actions({ a, at, last, media }: Readonly<{ a: Attachment; at: number; last: number; media: Attachments }>) {
  const sending = a.status === "sending";
  return (
    <div className="ml-auto flex min-w-0 flex-wrap justify-end gap-1">
      {a.status === "failed" && <Button type="button" variant="outline" className="min-h-12" onClick={() => media.retry(a.key)}><RotateCw className="mr-1.5 h-4 w-4" aria-hidden="true" />Try again</Button>}
      <Button type="button" variant="ghost" className={MOVE} disabled={at === 0} aria-label={`Move ${a.name} up`} onClick={() => media.move(at, at - 1)}><ArrowUp className="h-4 w-4" aria-hidden="true" /></Button>
      <Button type="button" variant="ghost" className={MOVE} disabled={at === last} aria-label={`Move ${a.name} down`} onClick={() => media.move(at, at + 1)}><ArrowDown className="h-4 w-4" aria-hidden="true" /></Button>
      <Button type="button" variant="ghost" className="min-h-12" aria-label={sending ? `Cancel the upload of ${a.name}` : `Remove ${a.name}`} onClick={() => media.remove(a.key)}>
        <Trash2 className="mr-1.5 h-4 w-4" aria-hidden="true" />{sending ? "Cancel" : "Remove"}
      </Button>
    </div>
  );
}

function Thumb({ a }: Readonly<{ a: Attachment }>) {
  const view = a.view;
  const box = "grid h-16 w-16 shrink-0 place-items-center overflow-hidden rounded-md bg-muted text-muted-foreground";
  if (view?.kind === "IMAGE") return <img src={fileUrl(view.url)} alt="" className={`${box} object-cover`} />;
  const Icon = view?.kind === "YOUTUBE" ? SquarePlay : Film;
  return <span className={box}><Icon className="h-6 w-6" aria-hidden="true" /></span>;
}

function State({ a }: Readonly<{ a: Attachment }>) {
  if (a.status === "failed") return <p role="alert" className="break-words text-sm text-destructive">{a.problem}</p>;
  if (a.status === "ready") return <p className="text-xs text-muted-foreground">{a.view?.kind === "YOUTUBE" ? "YouTube video. It loads only when somebody taps it." : "Uploaded."}</p>;
  // All sent is not yet stored: the server still checks the file.
  const words = a.percent >= 100 ? "Checking the file..." : `Uploading, ${a.percent}%`;
  return (
    <div className="grid gap-1">
      <div role="progressbar" aria-label={`Upload of ${a.name}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={a.percent} className="h-2 overflow-hidden rounded-full bg-muted">
        <div className="h-full rounded-full bg-primary transition-[width] motion-reduce:transition-none" style={{ width: `${a.percent}%` }} />
      </div>
      <p className="text-xs text-muted-foreground">{words}</p>
    </div>
  );
}

function Described({ a, media, error, actions }: Readonly<{ a: Attachment; media: Attachments; error?: string; actions: ReactNode }>) {
  const id = useId();
  return (
    <div className="grid min-w-0 gap-1">
      <label htmlFor={id} className="text-xs font-medium">Describe it for people who can't see it</label>
      <Input id={id} className="min-h-12" maxLength={HR_MEDIA_ALT_MAX} value={a.alt} disabled={a.decorative} aria-invalid={error ? true : undefined} aria-describedby={error ? `${id}-error` : undefined} onChange={(e) => media.update(a.key, { alt: e.target.value })} />
      {error && <p id={`${id}-error`} role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-x-2">
        <label className="flex min-h-12 items-center gap-3 text-sm">
          <input type="checkbox" className="h-5 w-5 accent-[var(--color-primary)]" checked={a.decorative} onChange={(e) => media.update(a.key, { decorative: e.target.checked })} />
          Only decoration
        </label>
        {actions}
      </div>
    </div>
  );
}
