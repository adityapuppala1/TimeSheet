/**
 * The Documents tab of the HR profile (mode "self": My HR profile; mode "hr": the person page).
 * Lists hold metadata only (TanStack Query is fine). A download is plain async: fetch -> blob -> saveBlob,
 * never through a query or mutation cache, never navigated to (D17). Every button comes from the server's
 * per-row `can` flags, never from roles; a locked row (restricted type) shows no actions at all.
 * Round 3: View opens the in-page viewer (HrDocumentViewer); the rarer actions (New version, Request purge,
 * Delete, Restore a deleted one) sit in the row's "⋯" menu.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Download, Eye, FileText, Lock, MoreHorizontal, Plus } from "lucide-react";
import { useRef, useState } from "react";
import { HR_COMPANY_POLICY_TYPE_CODE, permissions, supersededHrDocumentIds, type HrDocumentTypeView, type HrDocumentView } from "@timesheet/shared";
import { useHrmsStatus } from "../../lib/use-hrms";
import {
  HR_DOCUMENTS_OFF_BANNER,
  HR_DOCUMENT_REJECTED_MASK_NOTE,
  HR_DOCUMENT_STATUS_TEXT,
  documentErrorMessage,
  documentStatusTone,
  downloadErrorMessage,
  formatDocumentSize,
  hrExpiryDay
} from "../../lib/hr-documents";
import { expiryBadge } from "../../lib/hr-policies";
import { runInBackground } from "../../lib/run-in-background";
import { hrDocumentTypesKey, hrDocumentsApi, hrDocumentsKey, hrPreJoinerDocumentsKey, hrPreJoinersApi } from "../../services/hr-api";
import { useAuthStore } from "../../store/auth";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { HrDocumentReasonDialog, type HrDocumentReasonMode } from "./HrDocumentReasonDialog";
import { HrDocumentUploadDialog } from "./HrDocumentUploadDialog";
import { HrDocumentViewer } from "./HrDocumentViewer";
import { HrEmptyState } from "./ui";

/** Whose documents: a user ("me" = My HR profile), or (phase 4b, D12) a pre-joiner. */
export type HrDocumentOwner = { kind: "user"; userId: "me" | string } | { kind: "preJoiner"; preJoinerId: string };

export interface HrDocumentsTabProps {
  owner: HrDocumentOwner;
  /** User owners only. A pre-joiner owner is always HR mode (no self mode, no purge action). */
  mode?: "self" | "hr";
  /** Pre-joiner owner: the page's `can.uploadDocuments`. */
  canUpload?: boolean;
}

const NO_PERMISSIONS: string[] = [];
const DAY = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric" });
const day = (iso: string) => DAY.format(new Date(iso));
const EXPIRY_VARIANT = { neutral: "muted", warning: "warning", danger: "destructive" } as const;
const TONE_VARIANT = { neutral: "muted", success: "success", danger: "destructive", warning: "warning" } as const;

/** Types this viewer may try to upload; the server is the backstop. */
function uploadableTypes(types: HrDocumentTypeView[], mode: "self" | "hr", held: readonly string[]): HrDocumentTypeView[] {
  // Policy files belong to the policy library: HR is never offered the seeded COMPANY_POLICY (nor any POLICY_ACK type), which the server would refuse.
  const live = types.filter((t) => !t.archived && t.category !== "POLICY_ACK" && t.code !== HR_COMPANY_POLICY_TYPE_CODE);
  if (mode === "self") return live.filter((t) => t.employeeCanUpload);
  const sensitive = held.includes(permissions.HR_DOCUMENTS_SENSITIVE);
  return live.filter((t) => sensitive || !t.restricted);
}

export function HrDocumentsTab({ owner, mode: modeProp = "self", canUpload: canUploadProp = true }: Readonly<HrDocumentsTabProps>) {
  const qc = useQueryClient();
  const preJoiner = owner.kind === "preJoiner";
  const mode: "self" | "hr" = preJoiner ? "hr" : modeProp;
  const userId = owner.kind === "user" ? owner.userId : "";
  const status = useHrmsStatus();
  const held = useAuthStore((s) => s.user?.permissions) ?? NO_PERMISSIONS;
  const canManage = mode === "hr" && held.includes(permissions.HR_MANAGE);
  const [showDeleted, setShowDeleted] = useState(false);
  const includeDeleted = canManage && showDeleted;
  const on = status?.enabled.documents === true;
  const opener = useRef<HTMLElement | null>(null);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [reason, setReason] = useState<{ mode: HrDocumentReasonMode; doc: HrDocumentView } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<HrDocumentView | null>(null);
  const [viewing, setViewing] = useState<HrDocumentView | null>(null);
  const [replacing, setReplacing] = useState<HrDocumentView | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const mark = (key: string, on: boolean) =>
    setBusy((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });
  const [deleting, setDeleting] = useState(false);

  const list = useQuery({
    queryKey: owner.kind === "user" ? hrDocumentsKey(owner.userId, includeDeleted) : hrPreJoinerDocumentsKey(owner.preJoinerId, includeDeleted),
    queryFn: () => (owner.kind === "user" ? hrDocumentsApi.list(owner.userId, includeDeleted) : hrPreJoinersApi.documents(owner.preJoinerId, includeDeleted)),
    retry: false
  });
  const types = useQuery({ queryKey: hrDocumentTypesKey(false), queryFn: () => hrDocumentsApi.types(false), retry: false, enabled: on });
  const choices = uploadableTypes(types.data ?? [], mode, held);
  // D7: HR uploads for OTHERS. On their own People page HR uses My HR profile instead (the API refuses it too).
  const viewerId = useAuthStore((s) => s.user?.id);
  const ownRecordViaHr = mode === "hr" && !preJoiner && userId === viewerId;
  const canUpload = on && (mode === "self" || canManage) && !ownRecordViaHr && choices.length > 0 && (!preJoiner || canUploadProp);

  const remember = () => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
  };
  const restoreFocus = (e: Event) => {
    const el = opener.current;
    opener.current = null;
    if (el?.isConnected) {
      e.preventDefault();
      el.focus();
    }
  };
  // A pre-joiner's documents also feed its page (documents to check) and its checklist's document tasks.
  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ["hr", "documents"] });
    if (preJoiner) await Promise.all([qc.invalidateQueries({ queryKey: ["hr", "pre-joiners"] }), qc.invalidateQueries({ queryKey: ["hr", "checklists"] })]);
  };

  const download = async (doc: HrDocumentView) => {
    mark(`dl:${doc.id}`, true);
    try {
      await hrDocumentsApi.download(doc);
    } catch (err) {
      toast.error(downloadErrorMessage(err));
    } finally {
      mark(`dl:${doc.id}`, false);
    }
  };

  const verify = async (doc: HrDocumentView) => {
    mark(`vf:${doc.id}`, true);
    try {
      await hrDocumentsApi.verify(doc.id);
      toast.success("Document verified.");
      await refresh();
    } catch (err) {
      toast.error(documentErrorMessage(err, "Could not verify it. Try again."));
    } finally {
      mark(`vf:${doc.id}`, false);
    }
  };

  const undelete = async (doc: HrDocumentView) => {
    mark(`ud:${doc.id}`, true);
    try {
      await hrDocumentsApi.undelete(doc.id);
      toast.success("Document restored.");
      await refresh();
    } catch (err) {
      toast.error(documentErrorMessage(err, "Could not restore it. Try again."));
    } finally {
      mark(`ud:${doc.id}`, false);
    }
  };

  const remove = async () => {
    if (!confirmDelete) return;
    setDeleting(true);
    try {
      await hrDocumentsApi.remove(confirmDelete.id);
      toast.success("Document deleted.");
      setConfirmDelete(null);
      setViewing(null);
      await refresh();
    } catch (err) {
      toast.error(documentErrorMessage(err, "Could not delete. Try again."));
    } finally {
      setDeleting(false);
    }
  };

  const docs = list.data ?? [];
  // A copy is replaced when a newer one of the same type expires later (deleted and rejected copies do not count).
  // Grouped by the owner: a user, or (plan 4b D12) a pre-joiner.
  const superseded = supersededHrDocumentIds(
    docs.filter((d) => !d.deleted && d.status !== "REJECTED").map((d) => ({ id: d.id, userId: d.userId ?? d.preJoinerId ?? "", typeId: d.type.id, expiresOn: d.expiresOn }))
  );
  return (
    <div className="grid min-w-0 gap-4">
      {status?.entitled.documents && !on && (
        <Alert>
          <AlertDescription>{HR_DOCUMENTS_OFF_BANNER}</AlertDescription>
        </Alert>
      )}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        {canManage ? (
          <div className="flex min-h-[44px] items-center gap-2">
            <Checkbox id="hr-docs-deleted" checked={showDeleted} onCheckedChange={(v) => setShowDeleted(v === true)} />
            <Label htmlFor="hr-docs-deleted">Show deleted</Label>
          </div>
        ) : (
          <span />
        )}
        {canUpload && (
          <Button
            type="button"
            className="min-h-[44px] w-full sm:w-auto"
            onClick={() => {
              remember();
              setUploadOpen(true);
            }}
          >
            <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Upload a document
          </Button>
        )}
        {on && canManage && ownRecordViaHr && (
          <p className="text-sm text-muted-foreground">To add your own documents, use My HR profile.</p>
        )}
      </div>

      {list.isLoading && (
        <div className="grid gap-3" aria-busy="true" aria-label="Loading documents">
          <Skeleton className="h-20 w-full" />
          <Skeleton className="h-20 w-full" />
        </div>
      )}
      {list.isError && (
        <div role="alert" className="grid min-w-0 gap-3 rounded-lg border border-destructive/40 p-4">
          <p className="text-sm text-destructive">{documentErrorMessage(list.error, "Could not load documents.")}</p>
          <div>
            <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(list.refetch())}>
              Try again
            </Button>
          </div>
        </div>
      )}
      {list.data && docs.length === 0 && <HrEmptyState compact icon={FileText} title="No documents yet." />}

      {docs.length > 0 && (
        <ul className="grid min-w-0 gap-3">
          {docs.map((doc) => (
            <DocumentRow
              key={doc.id}
              doc={doc}
              superseded={superseded.has(doc.id)}
              mode={mode}
              on={on}
              allowPurge={!preJoiner}
              busy={busy}
              onDownload={download}
              onVerify={verify}
              onDelete={setConfirmDelete}
              onView={(d) => {
                remember();
                setViewing(d);
              }}
              onNewVersion={(d) => {
                remember();
                setReplacing(d);
              }}
              onUndelete={undelete}
              onReason={(m, d) => {
                remember();
                setReason({ mode: m, doc: d });
              }}
              onRemember={remember}
            />
          ))}
        </ul>
      )}

      <HrDocumentUploadDialog open={uploadOpen} owner={owner} mode={mode} types={choices} onClose={() => setUploadOpen(false)} onCloseFocus={restoreFocus} />
      <HrDocumentUploadDialog
        open={replacing !== null}
        owner={owner}
        mode={mode}
        types={types.data ?? []}
        replaces={replacing}
        onClose={() => {
          setReplacing(null);
          setViewing(null);
        }}
        onCloseFocus={restoreFocus}
      />
      <HrDocumentViewer
        doc={viewing}
        on={on}
        onClose={() => setViewing(null)}
        onNewVersion={(d) => setReplacing(d)}
        onDelete={(d) => setConfirmDelete(d)}
      />
      <HrDocumentReasonDialog mode={reason?.mode ?? "reject"} doc={reason?.doc ?? null} onClose={() => setReason(null)} onCloseFocus={restoreFocus} />
      <Dialog open={confirmDelete !== null} onOpenChange={(o) => !o && !deleting && setConfirmDelete(null)}>
        <DialogContent className="min-w-0 sm:max-w-md" onCloseAutoFocus={restoreFocus}>
          <DialogHeader className="border-b border-border pb-3">
            <DialogTitle>Delete this document?</DialogTitle>
            <DialogDescription>It leaves the list and can be restored from "Show deleted". HR can still request it be removed for good.</DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button type="button" variant="outline" className="min-h-[44px]" disabled={deleting} onClick={() => setConfirmDelete(null)}>
              Cancel
            </Button>
            <Button type="button" variant="destructive" className="min-h-[44px]" disabled={deleting} onClick={() => runInBackground(remove())}>
              {deleting ? "Deleting..." : "Delete"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

interface RowProps {
  doc: HrDocumentView;
  superseded: boolean;
  mode: "self" | "hr";
  on: boolean;
  /** False for a pre-joiner's documents: no purge by request (D12). */
  allowPurge: boolean;
  busy: ReadonlySet<string>;
  onDownload: (d: HrDocumentView) => Promise<void>;
  onVerify: (d: HrDocumentView) => Promise<void>;
  onDelete: (d: HrDocumentView) => void;
  onView: (d: HrDocumentView) => void;
  onNewVersion: (d: HrDocumentView) => void;
  onUndelete: (d: HrDocumentView) => Promise<void>;
  onReason: (m: HrDocumentReasonMode, d: HrDocumentView) => void;
  onRemember: () => void;
}

function DocumentRow({ doc, superseded, mode, on, allowPurge, busy, onDownload, onVerify, onDelete, onView, onNewVersion, onUndelete, onReason, onRemember }: Readonly<RowProps>) {
  const name = doc.type.name;
  const by = doc.uploadedBy ? ` by ${doc.uploadedBy.name}` : "";
  const meta = [
    `Uploaded ${day(doc.uploadedAt)}${by}`,
    doc.expiresOn ? `Expires ${hrExpiryDay(doc.expiresOn)}` : null,
    doc.locked ? null : formatDocumentSize(doc.sizeBytes),
    doc.version > 1 ? `Version ${doc.version}` : null
  ].filter(Boolean);
  // Write actions need the module on; download and delete stay available when it is off (read-only mode).
  const can = doc.locked ? null : doc.can;
  const expiry = doc.deleted || doc.status === "REJECTED" ? null : expiryBadge(doc, superseded);
  const newVersion = !!can && on && can.newVersion;
  const purge = !!can && on && allowPurge && can.requestPurge && !doc.purgePending;
  const menu = !!can && (newVersion || purge || can.delete || can.undelete);
  return (
    <li className={`grid min-w-0 gap-2 rounded-xl border border-border bg-card p-3 shadow-xs transition-colors hover:bg-primary/5 focus-within:bg-primary/5 motion-safe:animate-fade-in md:grid-cols-[minmax(0,1fr)_auto] md:items-center ${doc.deleted ? "opacity-70" : ""}`}>
      <div className="grid min-w-0 gap-1.5">
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <FileText className="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
          <span className="min-w-0 break-words text-sm font-medium">{name}</span>
          <Badge variant={TONE_VARIANT[documentStatusTone(doc.status)]}>{HR_DOCUMENT_STATUS_TEXT[doc.status]}</Badge>
          {expiry && <Badge variant={EXPIRY_VARIANT[expiry.tone]}>{expiry.label}</Badge>}
          {doc.purgePending && <Badge variant="warning">Deletion requested</Badge>}
          {doc.deleted && <Badge variant="muted">Deleted</Badge>}
        </div>
        <p className="min-w-0 break-words text-xs text-muted-foreground">{meta.join(" · ")}</p>
        {doc.locked && (
          <p className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <Lock className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            Restricted: you can't open this type
          </p>
        )}
        {!doc.locked && doc.status === "REJECTED" && doc.rejectReason && <p className="min-w-0 break-words text-xs">{`Why: ${doc.rejectReason}`}</p>}
        {!doc.locked && mode === "hr" && doc.status === "REJECTED" && doc.type.maskedCopyOnly && <p className="text-xs text-muted-foreground">{HR_DOCUMENT_REJECTED_MASK_NOTE}</p>}
      </div>
      {can && (
        <div className="flex min-w-0 flex-wrap gap-2">
          {can.download && (
            <Button type="button" className="min-h-[44px]" aria-label={`View ${name}`} onClick={() => onView(doc)}>
              <Eye className="mr-1.5 h-4 w-4" aria-hidden="true" />
              View
            </Button>
          )}
          {can.download && (
            <Button type="button" variant="outline" className="min-h-[44px]" aria-label={`Download ${name}`} disabled={busy.has(`dl:${doc.id}`)} onClick={() => runInBackground(onDownload(doc))}>
              <Download className="mr-1.5 h-4 w-4" aria-hidden="true" />
              {busy.has(`dl:${doc.id}`) ? "Downloading..." : "Download"}
            </Button>
          )}
          {on && can.verify && (
            <Button type="button" variant="outline" className="min-h-[44px]" aria-label={`Verify ${name}`} disabled={busy.has(`vf:${doc.id}`)} onClick={() => runInBackground(onVerify(doc))}>
              Verify
            </Button>
          )}
          {on && can.reject && (
            <Button type="button" variant="outline" className="min-h-[44px]" aria-label={`Don't accept ${name}`} onClick={() => onReason("reject", doc)}>
              Don't accept
            </Button>
          )}
          {menu && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button type="button" variant="outline" size="icon" className="h-11 w-11 shrink-0" aria-label={`More actions for ${name}`} disabled={busy.has(`ud:${doc.id}`)}>
                  <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {newVersion && (
                  <DropdownMenuItem className="min-h-[44px]" onSelect={() => onNewVersion(doc)}>
                    New version
                  </DropdownMenuItem>
                )}
                {purge && (
                  <DropdownMenuItem className="min-h-[44px]" aria-label={`Request deletion for good of ${name}`} onSelect={() => onReason("purge", doc)}>
                    Request purge
                  </DropdownMenuItem>
                )}
                {can.undelete && (
                  <DropdownMenuItem className="min-h-[44px]" onSelect={() => runInBackground(onUndelete(doc))}>
                    Restore
                  </DropdownMenuItem>
                )}
                {can.delete && (
                  <DropdownMenuItem
                    className="min-h-[44px] text-destructive"
                    aria-label={`Delete ${name}`}
                    onSelect={() => {
                      onRemember();
                      onDelete(doc);
                    }}
                  >
                    Delete
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      )}
    </li>
  );
}
