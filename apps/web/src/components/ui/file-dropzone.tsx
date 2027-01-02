/**
 * The app's one file uploader: a drop zone, then a row for each chosen file with its type, size, progress bar, state,
 * View and Remove. The look follows Untitled UI's file uploader (MIT), in this app's own tokens.
 *
 * The control is a real file input inside a label, so a form's own <Label htmlFor>, the keyboard and screen readers
 * work as with any other field. Progress comes from lib/upload-progress.ts, which watches the HTTP client: a caller
 * passes files in and sends them as it always did.
 */
import { CircleAlert, CircleCheck, Eye, RotateCw, Trash2, UploadCloud } from "lucide-react";
import { useId, useState, type DragEvent, type Ref } from "react";
import { ACCENT_TEXT_CLASS } from "../../lib/careers-accent";
import { cn } from "../../lib/utils";
import { followUpload, useUploadState, type UploadState } from "../../lib/upload-progress";
import { Button } from "./button";
import { DocumentViewer, documentKind, extensionOf, type ViewableDocument } from "./document-viewer";
import { Progress } from "./progress";

/** MIME types with their extensions. A file is accepted when either matches: browsers often report no type. */
type Accept = Readonly<Record<string, readonly string[]>>;

interface FileDropzoneProps {
  files: File[];
  onChange: (files: File[]) => void;
  maxFiles?: number;
  maxSizeMb?: number;
  /** Which files are taken. Others are refused here, in words. */
  accept?: Accept;
  /** Instead of `accept` and `maxSizeMb`, when the caller checks files itself: only narrows the browser's file picker. */
  pickerAccept?: string;
  hint?: string;
  className?: string;
  disabled?: boolean;
  /** Shown on a failed file. Leave out when the form's own button sends again. */
  onRetry?: () => void;
  id?: string;
  inputRef?: Ref<HTMLInputElement>;
  "aria-label"?: string;
  "aria-invalid"?: true;
  "aria-describedby"?: string;
  "aria-required"?: "true";
}

const DEFAULT_ACCEPT: Accept = {
  "application/pdf": [".pdf"],
  "application/vnd.ms-excel": [".xls"],
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": [".xlsx"],
  "application/msword": [".doc"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": [".docx"],
  "text/csv": [".csv"],
  "text/plain": [".txt", ".md"],
  "image/*": [".png", ".jpg", ".jpeg", ".gif", ".svg"],
  "application/zip": [".zip"]
};
export const CSV_ACCEPT: Accept = { "text/csv": [".csv"] };
export const JSON_ACCEPT: Accept = { "application/json": [".json"] };

function formatBytes(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

function isAccepted(file: File, accept: Accept): boolean {
  const rules = Object.entries(accept);
  if (rules.length === 0) return true;
  const ext = `.${extensionOf(file.name)}`;
  return rules.some(([mime, exts]) => exts.includes(ext) || (mime.endsWith("/*") ? file.type.startsWith(mime.slice(0, -1)) : file.type === mime));
}

const wrongType = (name: string) => (/\.hei[cf]$/i.test(name) ? "an iPhone HEIC photo cannot be used here, send it as JPEG" : "this type of file cannot be used here");

interface Refusal {
  name: string;
  why: string;
}

const EXT_TONE: Record<string, string> = {
  pdf: "bg-destructive text-destructive-foreground",
  csv: "bg-success text-success-foreground",
  xls: "bg-success text-success-foreground",
  xlsx: "bg-success text-success-foreground"
};

/** A page with its type on it. Decoration: the name beside it says the same. */
export function FileTypeIcon({ name }: Readonly<{ name: string }>) {
  const ext = extensionOf(name).slice(0, 4);
  return (
    <span aria-hidden="true" className="relative flex h-10 w-8 shrink-0 items-end rounded-md border border-border bg-background pb-1.5">
      <span className="absolute right-0 top-0 h-2.5 w-2.5 rounded-bl-md border-b border-l border-border bg-muted" />
      <span className={cn("-ml-1 rounded-sm px-1 text-[10px] font-bold uppercase leading-4", EXT_TONE[ext] ?? "bg-primary text-primary-foreground")}>{ext || "file"}</span>
    </span>
  );
}

export function FileDropzone({
  files,
  onChange,
  maxFiles = 8,
  maxSizeMb = 25,
  accept = DEFAULT_ACCEPT,
  pickerAccept,
  hint,
  className,
  disabled = false,
  onRetry,
  id,
  inputRef,
  "aria-label": ariaLabel,
  "aria-describedby": describedBy,
  ...aria
}: Readonly<FileDropzoneProps>) {
  const ownId = useId();
  const inputId = id ?? ownId;
  const hintId = `${ownId}-hint`;
  const [over, setOver] = useState(false);
  const [refused, setRefused] = useState<Refusal[]>([]);
  const [viewing, setViewing] = useState<ViewableDocument | null>(null);
  const pickerTypes = pickerAccept ?? Object.entries(accept).flatMap(([mime, exts]) => [mime, ...exts]).join(",");
  const invalid = refused.length > 0 || aria["aria-invalid"] === true;

  function take(chosen: File[]) {
    if (disabled || chosen.length === 0) return;
    const no: Refusal[] = [];
    const ok: File[] = [];
    // One file only: a new choice replaces the old one.
    const kept = maxFiles === 1 ? [] : files;
    for (const file of chosen) {
      if (pickerAccept === undefined && !isAccepted(file, accept)) no.push({ name: file.name, why: wrongType(file.name) });
      else if (pickerAccept === undefined && file.size > maxSizeMb * 1024 * 1024) no.push({ name: file.name, why: `larger than ${maxSizeMb} MB` });
      else if (kept.length + ok.length >= maxFiles) no.push({ name: file.name, why: maxFiles === 1 ? "only one file can be added" : `only ${maxFiles} files can be added` });
      else ok.push(file);
    }
    setRefused(no);
    if (ok.length === 0) return;
    ok.forEach(followUpload);
    onChange([...kept, ...ok]);
  }

  const drag = (event: DragEvent, inside: boolean) => {
    event.preventDefault();
    setOver(inside && !disabled);
  };

  return (
    <div className={cn("grid min-w-0 gap-3", className)}>
      <label
        htmlFor={inputId}
        onDragOver={(e) => drag(e, true)}
        onDragLeave={(e) => {
          // Crossing from the zone onto its own text is not leaving it.
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) drag(e, false);
        }}
        onDrop={(e) => {
          drag(e, false);
          take([...e.dataTransfer.files]);
        }}
        className={cn(
          "relative grid min-w-0 cursor-pointer justify-items-center gap-3 rounded-xl border border-border bg-background px-4 py-4 text-center transition-colors duration-100 hover:border-primary/50 has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring sm:px-6",
          invalid && "border-destructive",
          over && "border-primary bg-primary/5 ring-1 ring-primary",
          disabled && "cursor-not-allowed bg-muted/50 opacity-60 hover:border-border"
        )}
      >
        <input
          {...aria}
          ref={inputRef}
          id={inputId}
          type="file"
          className="sr-only"
          accept={pickerTypes || undefined}
          multiple={maxFiles > 1}
          disabled={disabled}
          // Without a <Label htmlFor> of the caller's, the field needs a name of its own.
          aria-label={ariaLabel ?? (id ? undefined : "Choose a file")}
          aria-describedby={[hintId, describedBy].filter(Boolean).join(" ")}
          onChange={(e) => {
            const chosen = [...(e.target.files ?? [])];
            // Emptied, so that the same file can be chosen again after it was removed or corrected.
            e.target.value = "";
            take(chosen);
          }}
        />
        {/* aria-hidden keeps this out of the field's name: the caller's label is the name, the hint its description. */}
        <span aria-hidden="true" className="grid h-10 w-10 place-items-center rounded-lg border border-border bg-background text-muted-foreground shadow-sm">
          <UploadCloud className="h-5 w-5" />
        </span>
        <span aria-hidden="true" className="grid min-w-0 gap-1">
          <span className="text-sm font-normal text-muted-foreground">
            <span className={cn("font-semibold", ACCENT_TEXT_CLASS)}>Click to upload</span>
            <span className="hidden sm:inline"> or drag and drop</span>
          </span>
          <span id={hintId} className="min-w-0 break-words text-xs font-normal text-muted-foreground">
            {hint ?? `Up to ${maxFiles} files, ${maxSizeMb} MB each. PDF, Office, images, text or zip.`}
          </span>
        </span>
      </label>

      {refused.length > 0 && (
        <ul role="alert" className="grid gap-1 text-xs text-destructive">
          {refused.slice(0, 3).map(({ name, why }, i) => (
            <li key={`${i}-${name}`} className="min-w-0 break-words">
              <span className="font-semibold">{name}</span>: {why}
            </li>
          ))}
          {refused.length > 3 && <li>{`and ${refused.length - 3} more`}</li>}
        </ul>
      )}

      {files.length > 0 && (
        <ul className="grid min-w-0 gap-3" aria-label="Chosen files">
          {files.map((file, index) => (
            <FileRow
              key={`${file.name}-${file.size}-${file.lastModified}-${index}`}
              file={file}
              disabled={disabled}
              onView={() => setViewing({ name: file.name, load: () => Promise.resolve(file) })}
              onRemove={() => onChange(files.filter((_, i) => i !== index))}
              onRetry={onRetry}
            />
          ))}
        </ul>
      )}
      <DocumentViewer document={viewing} onClose={() => setViewing(null)} />
    </div>
  );
}

function stageText({ stage, percent }: UploadState): string {
  if (stage === "sending") return `Uploading ${percent}%`;
  if (stage === "processing") return "Processing...";
  if (stage === "done") return "Uploaded";
  if (stage === "failed") return "Upload failed";
  return "Ready";
}

function FileRow({ file, disabled, onView, onRemove, onRetry }: Readonly<{ file: File; disabled: boolean; onView: () => void; onRemove: () => void; onRetry?: () => void }>) {
  const state = useUploadState(file);
  const busy = state.stage === "sending" || state.stage === "processing";
  const done = state.stage === "done";
  const failed = state.stage === "failed";
  return (
    <li className={cn("grid min-w-0 gap-2 rounded-xl border border-border bg-background p-3 text-left", failed && "border-destructive")}>
      <div className="flex min-w-0 items-center gap-3">
        <FileTypeIcon name={file.name} />
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium" title={file.name}>{file.name}</p>
          <p className="flex min-w-0 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <span>{formatBytes(file.size)}</span>
            <span aria-hidden="true" className="h-3 w-px bg-border" />
            <span className={cn("inline-flex items-center gap-1 tabular-nums", done && "font-medium text-success-ink", failed && "font-medium text-destructive")}>
              {done && <CircleCheck className="h-3.5 w-3.5" aria-hidden="true" />}
              {failed && <CircleAlert className="h-3.5 w-3.5" aria-hidden="true" />}
              {stageText(state)}
            </span>
          </p>
        </div>
        {documentKind(file.name) !== "none" && (
          <Button type="button" variant="ghost" size="icon" className="h-11 w-11 shrink-0" onClick={onView} aria-label={`View ${file.name}`} title="View">
            <Eye className="h-4 w-4" />
          </Button>
        )}
        <Button type="button" variant="ghost" size="icon" className="h-11 w-11 shrink-0" disabled={busy || disabled} onClick={onRemove} aria-label={`Remove ${file.name}`} title="Remove">
          <Trash2 className="h-4 w-4" />
        </Button>
      </div>
      {(busy || done) && (
        <Progress value={state.percent} aria-label={`Upload of ${file.name}`} indicatorClassName={cn("motion-reduce:transition-none", state.stage === "processing" && "motion-safe:animate-pulse")} />
      )}
      {failed && onRetry && (
        <Button type="button" variant="ghost" size="sm" className="min-h-[44px] justify-self-start text-destructive" onClick={onRetry}>
          <RotateCw className="h-3.5 w-3.5" aria-hidden="true" />
          Try again
        </Button>
      )}
      {/* Only the end is spoken; every percent would be noise. */}
      <span role="status" className="sr-only">{done || failed ? `${file.name}: ${stageText(state)}` : ""}</span>
    </li>
  );
}
