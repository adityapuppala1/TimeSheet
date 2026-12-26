/**
 * The in-page document viewer (a wide side panel): the file on the left, its details, actions and history on the
 * right, one column on a phone. Every action comes from the server's `can` flags (lib/hr-document-actions.ts).
 */
import { useEffect, useRef, useState } from "react";
import type { HrDocumentVersionView, HrDocumentView } from "@timesheet/shared";
import { documentActions, type HrDocumentHandlers } from "../../lib/hr-document-actions";
import { compressionNote, documentName } from "../../lib/hr-document-list";
import { HR_DOCUMENT_STATUS_TEXT, documentStatusTone, formatDocumentSize, hrExpiryDay } from "../../lib/hr-documents";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../ui/sheet";
import { HrDocumentChangeNotice } from "./HrDocumentChangeNotice";
import { HrDocumentHistory } from "./HrDocumentHistory";
import { HrDocumentPreview } from "./HrDocumentPreview";

const TONE_VARIANT = { neutral: "muted", success: "success", danger: "destructive", warning: "warning" } as const;
const WHEN = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const when = (iso: string) => WHEN.format(new Date(iso));
const NO_HANDLERS: HrDocumentHandlers = {};

export interface HrDocumentViewerProps {
  doc: HrDocumentView | null;
  onClose: () => void;
  /** The documents module: write actions need it on (Download and Delete do not). */
  on: boolean;
  /** The actions this screen can carry out; Download is always there when the server allows it. */
  handlers?: HrDocumentHandlers;
  busy?: ReadonlySet<string>;
  mode?: "self" | "hr";
}

export function HrDocumentViewer({ doc, onClose, ...rest }: Readonly<HrDocumentViewerProps>) {
  // There is no DialogTrigger, so the panel remembers what had focus as it opened and puts it back.
  const opener = useRef<Element | null>(null);
  const restoreFocus = (e: Event) => {
    const el = opener.current;
    if (el instanceof HTMLElement && el !== document.body && el.isConnected) {
      e.preventDefault();
      el.focus();
    }
  };
  return (
    <Sheet open={doc !== null} onOpenChange={(o) => !o && onClose()}>
      <SheetContent side="right" className="flex w-full flex-col gap-4 overflow-y-auto p-4 sm:max-w-3xl sm:p-6 lg:max-w-6xl" onOpenAutoFocus={() => (opener.current = document.activeElement)} onCloseAutoFocus={restoreFocus}>
        {doc && <ViewerBody key={doc.id} doc={doc} onClose={onClose} {...rest} />}
      </SheetContent>
    </Sheet>
  );
}

const actedOn = (at: string, person: { name: string } | null) => (person ? `${when(at)} by ${person.name}` : when(at));

function Details({ doc }: Readonly<{ doc: HrDocumentView }>) {
  const rows: Array<[string, string | null]> = [
    ["Type", doc.type.name],
    ["Label", doc.label],
    ["Uploaded", actedOn(doc.uploadedAt, doc.uploadedBy)],
    ["Checked", doc.decidedAt ? actedOn(doc.decidedAt, doc.decidedBy) : null],
    ["Expires", doc.expiresOn ? hrExpiryDay(doc.expiresOn) : null],
    ["Size", [formatDocumentSize(doc.sizeBytes), compressionNote(doc)].filter(Boolean).join(" · ")]
  ];
  return (
    <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 text-sm">
      {rows
        .filter(([, value]) => value)
        .map(([term, value]) => (
          <div key={term} className="contents">
            <dt className="text-muted-foreground">{term}</dt>
            <dd className="min-w-0 break-words">{value}</dd>
          </div>
        ))}
    </dl>
  );
}

function ViewerBody({ doc, on, onClose, handlers = NO_HANDLERS, busy, mode = "hr" }: Readonly<Omit<HrDocumentViewerProps, "doc"> & { doc: HrDocumentView }>) {
  // Which version the panel shows: the document itself, or an older version HR picked from the history.
  const [older, setOlder] = useState<HrDocumentVersionView | null>(null);
  useEffect(() => setOlder(null), [doc.id]);
  const shownId = older?.id ?? doc.id;
  // While an older version is open, only what acts on that version stays: its download.
  const actions = older ? documentActions({ ...doc, id: older.id }, { on, busy, handlers: { download: handlers.download } }) : documentActions(doc, { on, busy, handlers });
  return (
    <>
      <SheetHeader className="border-b border-border pb-3 pr-8">
        <SheetTitle className="flex min-w-0 flex-wrap items-center gap-2">
          <span className="min-w-0 break-words">{documentName(doc)}</span>
          <Badge variant={TONE_VARIANT[documentStatusTone(doc.status)]}>{HR_DOCUMENT_STATUS_TEXT[doc.status]}</Badge>
          {doc.version > 1 && <Badge variant="muted">{`Version ${doc.version}`}</Badge>}
        </SheetTitle>
        <SheetDescription className="sr-only">The file, its details and what you can do with it</SheetDescription>
      </SheetHeader>
      <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)] lg:items-start">
        <div className="grid min-w-0 gap-2">
          {older && (
            <div className="flex min-w-0 flex-wrap items-center gap-2 text-sm">
              <Badge variant="warning">{`Version ${older.version} is open`}</Badge>
              <Button type="button" variant="link" className="min-h-[44px] px-0" onClick={() => setOlder(null)}>
                Back to current
              </Button>
            </div>
          )}
          <HrDocumentPreview id={shownId} mime={older?.mime ?? doc.mime} title={documentName(doc)} canOpen={!doc.locked && doc.can.download} />
        </div>
        <div className="grid min-w-0 content-start gap-4">
          {doc.status === "REJECTED" && doc.rejectReason && <p className="min-w-0 break-words rounded-md border border-destructive/40 p-3 text-sm">{`Why: ${doc.rejectReason}`}</p>}
          {doc.changeRequest && <HrDocumentChangeNotice request={doc.changeRequest} mode={mode} />}
          <Details doc={doc} />
          {actions.length > 0 && (
            <div className="flex min-w-0 flex-wrap gap-2">
              {actions.map((a) => (
                <Button
                  key={a.key}
                  type="button"
                  variant={a.key === "verify" ? "default" : "outline"}
                  className={cn("min-h-[44px]", a.destructive && "text-destructive")}
                  disabled={a.disabled}
                  onClick={a.run}
                >
                  <a.icon className="mr-1.5 h-4 w-4" aria-hidden="true" />
                  {a.text}
                </Button>
              ))}
            </div>
          )}
          {doc.can.history && !doc.locked && <HrDocumentHistory doc={doc} on={on} onView={setOlder} onRestored={onClose} />}
        </div>
      </div>
    </>
  );
}
