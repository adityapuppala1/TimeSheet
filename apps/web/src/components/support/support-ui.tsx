/** Small pieces shared by the HR help, private report and expense screens. */
import { Sparkles } from "lucide-react";
import { useState, type ReactNode } from "react";
import type { HrCaseFileView, HrOrgPerson, HrReceiptFill } from "@timesheet/shared";
import { money, shortDate } from "../../lib/hr-support";
import { runInBackground } from "../../lib/run-in-background";
import { HR_CARD_CLASS } from "../people/hr-org-ui";
import { revealProps } from "../people/ui";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { DocumentViewer, type ViewableDocument } from "../ui/document-viewer";
import { FileDropzone } from "../ui/file-dropzone";

export function SupportCard({ title, order = 0, action, children }: Readonly<{ title?: string; order?: number; action?: ReactNode; children: ReactNode }>) {
  return (
    <section aria-label={title} {...revealProps(order, `${HR_CARD_CLASS} content-start`)}>
      {(title || action) && (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          {title && <h2 className="min-w-0 break-words text-sm font-semibold">{title}</h2>}
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

/** What AI wrote or read, always marked as something a person checks. */
export function SupportAiCard({ title, tag = "AI draft", order = 0, source, actions, children }: Readonly<{ title: string; tag?: string; order?: number; source?: string; actions?: ReactNode; children: ReactNode }>) {
  return (
    <section aria-label={`AI: ${title}`} {...revealProps(order, "grid min-w-0 content-start gap-3 rounded-xl border border-primary/30 bg-primary/5 p-3 sm:p-4")}>
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <Sparkles className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        <h2 className="min-w-0 break-words text-sm font-semibold">{title}</h2>
        <Badge variant="outline">{tag}</Badge>
      </div>
      {children}
      {source && <p className="text-xs text-muted-foreground">{source}</p>}
      {actions && <div className="flex min-w-0 flex-wrap gap-2">{actions}</div>}
    </section>
  );
}

/** What AI read from a receipt, for the person to check. */
export function ReceiptFill({ value }: Readonly<{ value: HrReceiptFill }>) {
  const rows = [
    ["merchant", "Merchant", value.merchant],
    ["date", "Date", value.date ? shortDate(value.date) : ""],
    ["amount", "Amount", value.amount && value.currency ? money(value.amount, value.currency) : (value.amount ?? "")],
    ["currency", "Currency", value.currency ?? ""]
  ] as const;
  return (
    <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-sm">
      {rows.map(([key, label, shown]) => (
        <div key={key} className="contents">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="min-w-0 break-words">{value.unclear.includes(key) || !shown ? <><span className="mr-1">{shown}</span><Badge variant="warning">Unclear, please check</Badge></> : shown}</dd>
        </div>
      ))}
    </dl>
  );
}

export function PersonLine({ person, name, sub }: Readonly<{ person?: HrOrgPerson | null; name?: string; sub?: string }>) {
  const shown = person?.name ?? name ?? "Someone";
  return (
    <div className="flex min-w-0 items-center gap-2">
      <span aria-hidden="true" className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-primary/10 text-xs font-semibold text-primary">
        {shown.split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase()}
      </span>
      <span className="grid min-w-0">
        <span className="min-w-0 break-words text-sm font-medium">{shown}</span>
        {sub && <span className="min-w-0 break-words text-xs text-muted-foreground">{sub}</span>}
      </span>
    </div>
  );
}

/** Files of a message. Each is fetched when asked for and shown in the viewer, which also downloads it. */
export function SupportFiles({ files, load }: Readonly<{ files: readonly HrCaseFileView[]; load: (fileId: string) => Promise<Blob> }>) {
  const [viewing, setViewing] = useState<ViewableDocument | null>(null);
  if (files.length === 0) return null;
  return (
    <div className="grid min-w-0 gap-1">
      <ul className="flex min-w-0 flex-wrap gap-2">
        {files.map((f) => (
          <li key={f.id} className="min-w-0 max-w-full">
            <Button type="button" variant="outline" className="h-auto min-h-[44px] max-w-full whitespace-normal break-all text-left" onClick={() => setViewing({ name: f.name, load: () => load(f.id) })}>
              {f.name}
            </Button>
          </li>
        ))}
      </ul>
      <DocumentViewer document={viewing} onClose={() => setViewing(null)} />
    </div>
  );
}

/** The error of a write, with "Load the latest" when the server says somebody else changed it. */
export function SupportProblem({ message, conflict, onReload }: Readonly<{ message: string | null; conflict?: boolean; onReload?: () => Promise<unknown> }>) {
  if (!message) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-md border border-destructive/30 p-3">
      <p role="alert" className="min-w-0 break-words text-sm text-destructive">{message}</p>
      {conflict && onReload && <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => runInBackground(onReload())}>Load the latest</Button>}
    </div>
  );
}

const filesHint = (max: number) => (max === 1 ? "One file, 10 MB at most. PDF, PNG, JPEG or WebP." : `Up to ${max} files, 10 MB each. PDF, PNG, JPEG or WebP.`);
export function FileField({ files, onChange, max = 5 }: Readonly<{ files: File[]; onChange: (f: File[]) => void; max?: number }>) {
  return (
    <FileDropzone
      files={files}
      onChange={onChange}
      maxFiles={max}
      maxSizeMb={10}
      accept={SUPPORT_ACCEPT}
      hint={filesHint(max)}
    />
  );
}
const SUPPORT_ACCEPT = { "application/pdf": [".pdf"], "image/png": [".png"], "image/jpeg": [".jpg", ".jpeg"], "image/webp": [".webp"] };
