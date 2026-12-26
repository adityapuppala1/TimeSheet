/** One document on the Documents tab: file kind, name, plain-word status, dates, View first, then what the server allows. */
import { Eye, Lock, MoreHorizontal } from "lucide-react";
import { useRef } from "react";
import type { HrDocumentView } from "@timesheet/shared";
import { documentActions, mainAction, type HrDocumentAction, type HrDocumentHandlers } from "../../lib/hr-document-actions";
import { documentName } from "../../lib/hr-document-list";
import { HR_DOCUMENT_REJECTED_MASK_NOTE, HR_DOCUMENT_STATUS_TEXT, documentStatusTone, formatDocumentSize, hrExpiryDay } from "../../lib/hr-documents";
import { expiryBadge } from "../../lib/hr-policies";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Card } from "../ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { FileTypeIcon } from "../ui/file-dropzone";
import { HrDocumentChangeNotice } from "./HrDocumentChangeNotice";

const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
const EXPIRY_VARIANT = { neutral: "muted", warning: "warning", danger: "destructive" } as const;
const TONE_VARIANT = { neutral: "muted", success: "success", danger: "destructive", warning: "warning" } as const;

export interface HrDocumentCardProps {
  doc: HrDocumentView;
  superseded: boolean;
  mode: "self" | "hr";
  on: boolean;
  busy: ReadonlySet<string>;
  handlers: HrDocumentHandlers;
  onView: (doc: HrDocumentView) => void;
  /** Called before a menu action opens a dialog, with the menu's button, so focus can come back to it. */
  onRemember: (opener: HTMLElement | null) => void;
}

function metaLine(doc: HrDocumentView): string {
  const by = doc.uploadedBy ? ` by ${doc.uploadedBy.name}` : "";
  return [
    `Uploaded ${DAY.format(new Date(doc.uploadedAt))}${by}`,
    doc.expiresOn ? `Expires ${hrExpiryDay(doc.expiresOn)}` : null,
    doc.locked ? null : formatDocumentSize(doc.sizeBytes),
    doc.version > 1 ? `Version ${doc.version}` : null
  ]
    .filter(Boolean)
    .join(" · ");
}

function CardBadges({ doc, superseded }: Readonly<{ doc: HrDocumentView; superseded: boolean }>) {
  const expiry = doc.deleted || doc.status === "REJECTED" ? null : expiryBadge(doc, superseded);
  return (
    <>
      <Badge variant={TONE_VARIANT[documentStatusTone(doc.status)]}>{HR_DOCUMENT_STATUS_TEXT[doc.status]}</Badge>
      {expiry && <Badge variant={EXPIRY_VARIANT[expiry.tone]}>{expiry.label}</Badge>}
      {doc.purgePending && <Badge variant="warning">Deletion requested</Badge>}
      {doc.deleted && <Badge variant="muted">Deleted</Badge>}
    </>
  );
}

function CardNotes({ doc, mode }: Readonly<{ doc: HrDocumentView; mode: "self" | "hr" }>) {
  if (doc.locked) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
        Restricted: you can't open this type
      </p>
    );
  }
  const rejected = doc.status === "REJECTED";
  return (
    <>
      {rejected && doc.rejectReason && <p className="min-w-0 break-words text-xs">{`Why: ${doc.rejectReason}`}</p>}
      {rejected && mode === "hr" && doc.type.maskedCopyOnly && <p className="text-xs text-muted-foreground">{HR_DOCUMENT_REJECTED_MASK_NOTE}</p>}
      {doc.changeRequest && <HrDocumentChangeNotice request={doc.changeRequest} mode={mode} />}
    </>
  );
}

function ActionMenu({ actions, name, disabled, onRemember }: Readonly<{ actions: HrDocumentAction[]; name: string; disabled: boolean; onRemember: HrDocumentCardProps["onRemember"] }>) {
  const trigger = useRef<HTMLButtonElement>(null);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button ref={trigger} type="button" variant="outline" size="icon" className="h-11 w-11 shrink-0" aria-label={`More actions for ${name}`} disabled={disabled}>
          <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        {actions.map((a) => (
          <DropdownMenuItem
            key={a.key}
            className={cn("min-h-[44px]", a.destructive && "text-destructive")}
            aria-label={a.label}
            disabled={a.disabled}
            onSelect={() => {
              onRemember(trigger.current);
              a.run();
            }}
          >
            {a.text}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function HrDocumentCard({ doc, superseded, mode, on, busy, handlers, onView, onRemember }: Readonly<HrDocumentCardProps>) {
  const name = documentName(doc);
  const actions = documentActions(doc, { on, busy, handlers });
  const main = mainAction(doc, actions);
  const menu = actions.filter((a) => a !== main);
  const canView = !doc.locked && doc.can.download;
  return (
    <li className="min-w-0">
      <Card className={cn("grid min-w-0 gap-3 rounded-xl p-3 transition-colors hover:border-primary/35 focus-within:border-primary/35 motion-safe:animate-fade-in", doc.deleted && "opacity-70")}>
        <div className="flex min-w-0 items-start gap-3">
          <FileTypeIcon name={doc.fileName} />
          <div className="grid min-w-0 flex-1 gap-1.5">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <span className="min-w-0 break-words text-sm font-medium">{name}</span>
              <CardBadges doc={doc} superseded={superseded} />
            </div>
            <p className="min-w-0 break-words text-xs text-muted-foreground">{metaLine(doc)}</p>
            <CardNotes doc={doc} mode={mode} />
          </div>
        </div>
        {(canView || actions.length > 0) && (
          <div className="flex min-w-0 flex-wrap gap-2">
            {canView && (
              <Button type="button" className="min-h-[44px]" aria-label={`View ${name}`} onClick={() => onView(doc)}>
                <Eye className="mr-1.5 h-4 w-4" aria-hidden="true" />
                View
              </Button>
            )}
            {main && (
              <Button type="button" variant="outline" className="min-h-[44px]" aria-label={main.label} disabled={main.disabled} onClick={main.run}>
                <main.icon className="mr-1.5 h-4 w-4" aria-hidden="true" />
                {main.text}
              </Button>
            )}
            {menu.length > 0 && <ActionMenu actions={menu} name={name} disabled={busy.has(`ud:${doc.id}`)} onRemember={onRemember} />}
          </div>
        )}
      </Card>
    </li>
  );
}
