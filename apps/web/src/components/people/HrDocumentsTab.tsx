/**
 * The Documents tab of the HR profile (mode "self": My HR profile; mode "hr": the person page) and of a pre-joiner.
 * Lists hold metadata only (TanStack Query is fine). A download is plain async: fetch -> blob -> saveBlob,
 * never through a query or mutation cache, never navigated to (D17). Every button comes from the server's
 * per-row `can` flags, never from roles; a locked row (restricted type) shows no actions at all.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FileText, Plus } from "lucide-react";
import { useRef, useState } from "react";
import { permissions, supersededHrDocumentIds, type HrDocumentTypeView, type HrDocumentView } from "@timesheet/shared";
import { busyKey, type HrDocumentHandlers } from "../../lib/hr-document-actions";
import { documentsSummary, doubledTypes, groupByCategory, typesStillOpen, uploadableTypes } from "../../lib/hr-document-list";
import { HR_DOCUMENTS_OFF_BANNER, documentErrorMessage } from "../../lib/hr-documents";
import { documentsChanged } from "../../lib/hr-documents-changed";
import { runInBackground } from "../../lib/run-in-background";
import { useHrmsStatus } from "../../lib/use-hrms";
import { hrDocumentTypesKey, hrDocumentsApi, hrDocumentsKey, hrPreJoinerDocumentsKey, hrPreJoinersApi } from "../../services/hr-api";
import { useAuthStore } from "../../store/auth";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { HrDocumentCard } from "./HrDocumentCard";
import { HrDocumentConfirmDialog } from "./HrDocumentConfirmDialog";
import { HrDocumentMissing } from "./HrDocumentMissing";
import { HrDocumentReasonDialog, type HrDocumentReasonMode } from "./HrDocumentReasonDialog";
import { HrDocumentRequestDialog, type HrDocumentRequest } from "./HrDocumentRequestDialog";
import { HrDocumentUploadDialog } from "./HrDocumentUploadDialog";
import { HrDocumentViewer } from "./HrDocumentViewer";
import { HrEmptyState } from "./ui";
import { useHrDocumentCalls } from "./useHrDocumentCalls";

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
const NO_DOCUMENTS: HrDocumentView[] = [];

type Confirm = { kind: "delete" | "cancel"; doc: HrDocumentView };

const CONFIRM_TEXT = {
  delete: { title: "Delete this document?", description: 'It leaves the list and can be restored from "Show deleted". HR can still request it be removed for good.', keepText: "Cancel", actionText: "Delete", busyText: "Deleting..." },
  cancel: { title: "Cancel your request?", description: "HR will no longer see it and the current document stays.", keepText: "Keep it", actionText: "Cancel request", busyText: "Cancelling..." }
} as const;

export function HrDocumentsTab({ owner, mode: modeProp = "self", canUpload: canUploadProp = true }: Readonly<HrDocumentsTabProps>) {
  const qc = useQueryClient();
  const preJoiner = owner.kind === "preJoiner";
  const mode: "self" | "hr" = preJoiner ? "hr" : modeProp;
  const userId = owner.kind === "user" ? owner.userId : "";
  const status = useHrmsStatus();
  const held = useAuthStore((s) => s.user?.permissions) ?? NO_PERMISSIONS;
  const viewerId = useAuthStore((s) => s.user?.id);
  const canManage = mode === "hr" && held.includes(permissions.HR_MANAGE);
  const [showDeleted, setShowDeleted] = useState(false);
  const includeDeleted = canManage && showDeleted;
  const on = status?.enabled.documents === true;
  const opener = useRef<HTMLElement | null>(null);
  /** null = closed; "" = open with no type chosen. */
  const [uploadType, setUploadType] = useState<string | null>(null);
  const [reason, setReason] = useState<{ mode: HrDocumentReasonMode; doc: HrDocumentView } | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const [viewingId, setViewingId] = useState<string | null>(null);
  const [replacing, setReplacing] = useState<HrDocumentView | null>(null);
  const [request, setRequest] = useState<HrDocumentRequest | null>(null);

  const list = useQuery({
    queryKey: owner.kind === "user" ? hrDocumentsKey(owner.userId, includeDeleted) : hrPreJoinerDocumentsKey(owner.preJoinerId, includeDeleted),
    queryFn: () => (owner.kind === "user" ? hrDocumentsApi.list(owner.userId, includeDeleted) : hrPreJoinersApi.documents(owner.preJoinerId, includeDeleted)),
    retry: false
  });
  const types = useQuery({ queryKey: hrDocumentTypesKey(false), queryFn: () => hrDocumentsApi.types(false), retry: false, enabled: on });
  const docs = list.data ?? NO_DOCUMENTS;
  const allTypes: HrDocumentTypeView[] = types.data ?? [];
  // A type that takes one document per person is not offered again while one is on file; the server refuses it too.
  const { addable, missing } = typesStillOpen(uploadableTypes(allTypes, mode, held), docs);
  // D7: HR uploads for OTHERS. On their own People page HR uses My HR profile instead (the API refuses it too).
  const ownRecordViaHr = mode === "hr" && !preJoiner && userId === viewerId;
  const mayAdd = on && list.isSuccess && (mode === "self" || canManage) && !ownRecordViaHr && (!preJoiner || canUploadProp);

  // A menu item is gone once its menu closes, so the card names the menu's button instead.
  const remember = (from: Element | null = document.activeElement) => {
    if (from instanceof HTMLElement && !from.closest('[role="menu"]')) opener.current = from;
  };
  const restoreFocus = (e: Event) => {
    const el = opener.current;
    opener.current = null;
    if (el?.isConnected) {
      e.preventDefault();
      el.focus();
    }
  };
  const calls = useHrDocumentCalls(() => documentsChanged(qc));
  // A new copy is checked against its type's rules, so it waits until the types have loaded.
  const busy = types.isSuccess ? calls.busy : new Set([...calls.busy, ...docs.flatMap((d) => [busyKey("newVersion", d.id), busyKey("requestReplace", d.id)])]);

  const opening = <T,>(open: (value: T) => void) => (value: T) => {
    remember();
    open(value);
  };
  const handlers: HrDocumentHandlers = {
    download: (doc) => runInBackground(calls.download(doc)),
    verify: (doc) => runInBackground(calls.verify(doc)),
    undelete: (doc) => runInBackground(calls.undelete(doc)),
    reject: opening((doc: HrDocumentView) => setReason({ mode: "reject", doc })),
    // A pre-joiner's documents have no purge by request (D12).
    purge: preJoiner ? undefined : opening((doc: HrDocumentView) => setReason({ mode: "purge", doc })),
    newVersion: opening(setReplacing),
    requestReplace: opening((doc: HrDocumentView) => setRequest({ action: "REPLACE", doc })),
    requestRemoval: opening((doc: HrDocumentView) => setRequest({ action: "REMOVE", doc })),
    cancelRequest: opening((doc: HrDocumentView) => setConfirm({ kind: "cancel", doc })),
    delete: (doc) => setConfirm({ kind: "delete", doc })
  };

  // A copy is replaced when a newer one of the same type expires later (deleted and rejected copies do not count).
  // Grouped by the owner: a user, or (plan 4b D12) a pre-joiner.
  const superseded = supersededHrDocumentIds(
    docs.filter((d) => !d.deleted && d.status !== "REJECTED").map((d) => ({ id: d.id, userId: d.userId ?? d.preJoinerId ?? "", typeId: d.type.id, label: d.label, expiresOn: d.expiresOn }))
  );
  const confirmText = CONFIRM_TEXT[confirm?.kind ?? "delete"];
  const confirmed = async () => {
    if (!confirm) return true;
    const ok = await (confirm.kind === "delete" ? calls.remove(confirm.doc) : calls.cancelRequest(confirm.doc));
    if (ok) setViewingId(null);
    return ok;
  };

  return (
    <div className="grid min-w-0 gap-4">
      {status?.entitled.documents && !on && (
        <Alert>
          <AlertDescription>{HR_DOCUMENTS_OFF_BANNER}</AlertDescription>
        </Alert>
      )}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
        <div className="grid min-w-0 gap-1">
          {docs.length > 0 && <p className="min-w-0 break-words text-sm font-medium">{documentsSummary(docs, mayAdd ? missing.length : 0)}</p>}
          {canManage && (
            <div className="flex min-h-[44px] items-center gap-2">
              <Checkbox id="hr-docs-deleted" checked={showDeleted} onCheckedChange={(v) => setShowDeleted(v === true)} />
              <Label htmlFor="hr-docs-deleted">Show deleted</Label>
            </div>
          )}
        </div>
        {mayAdd && (!types.isSuccess || addable.length > 0) && (
          <Button type="button" className="min-h-[44px] w-full sm:ml-auto sm:w-auto" disabled={!types.isSuccess} onClick={() => opening(setUploadType)("")}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
            Upload a document
          </Button>
        )}
        {on && canManage && ownRecordViaHr && <p className="text-sm text-muted-foreground">To add your own documents, use My HR profile.</p>}
      </div>

      {types.isError && (
        <div role="alert" className="grid min-w-0 justify-items-start gap-2 rounded-lg border border-destructive/40 p-4">
          <p className="text-sm text-destructive">{documentErrorMessage(types.error, "Could not load the document types, so you can't add or replace a file yet.")}</p>
          <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(types.refetch())}>
            Try again
          </Button>
        </div>
      )}

      {doubledTypes(allTypes, docs).map((t) => (
        <Alert key={t.name}>
          <AlertDescription>{`There are ${t.count} documents of the type "${t.name}", which allows one per person. Nothing has been deleted.`}</AlertDescription>
        </Alert>
      ))}

      {list.isLoading && (
        <div className="grid gap-3" aria-busy="true" aria-label="Loading documents">
          <Skeleton className="h-28 w-full" />
          <Skeleton className="h-28 w-full" />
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

      {groupByCategory(docs, (d) => d.type.category).map((group) => (
        <section key={group.category} className="grid min-w-0 gap-2" aria-label={group.label}>
          <h3 className="text-sm font-semibold">{group.label}</h3>
          <ul className="grid min-w-0 gap-3 xl:grid-cols-2">
            {group.items.map((doc) => (
              <HrDocumentCard
                key={doc.id}
                doc={doc}
                superseded={superseded.has(doc.id)}
                mode={mode}
                on={on}
                busy={busy}
                handlers={handlers}
                onView={opening((d: HrDocumentView) => setViewingId(d.id))}
                onRemember={remember}
              />
            ))}
          </ul>
        </section>
      ))}

      {mayAdd && <HrDocumentMissing types={missing} onUpload={opening(setUploadType)} />}

      <HrDocumentUploadDialog open={uploadType !== null} initialTypeId={uploadType ?? ""} owner={owner} mode={mode} types={addable} onClose={() => setUploadType(null)} onCloseFocus={restoreFocus} />
      <HrDocumentUploadDialog
        open={replacing !== null}
        owner={owner}
        mode={mode}
        types={allTypes}
        replaces={replacing}
        onUploaded={() => setViewingId(null)}
        onClose={() => setReplacing(null)}
        onCloseFocus={restoreFocus}
      />
      <HrDocumentRequestDialog request={request} types={allTypes} onClose={() => setRequest(null)} onCloseFocus={restoreFocus} />
      <HrDocumentViewer doc={docs.find((d) => d.id === viewingId) ?? null} on={on} mode={mode} busy={busy} handlers={handlers} onClose={() => setViewingId(null)} />
      <HrDocumentReasonDialog mode={reason?.mode ?? "reject"} doc={reason?.doc ?? null} onClose={() => setReason(null)} onCloseFocus={restoreFocus} />
      <HrDocumentConfirmDialog open={confirm !== null} {...confirmText} onConfirm={confirmed} onClose={() => setConfirm(null)} onCloseFocus={restoreFocus} />
    </div>
  );
}
