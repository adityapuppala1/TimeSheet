/** The one-click calls on a document (download, verify, restore, delete, cancel a request), with a busy key per row. */
import { useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import type { HrDocumentView } from "@timesheet/shared";
import { busyKey } from "../../lib/hr-document-actions";
import { documentErrorMessage, downloadErrorMessage } from "../../lib/hr-documents";
import { refreshIfStale } from "../../lib/hr-documents-changed";
import { hrApprovalsApi, hrDocumentsApi } from "../../services/hr-api";
import { toast } from "../ui/toaster";

export function useHrDocumentCalls(refresh: () => Promise<unknown>) {
  const qc = useQueryClient();
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const mark = (key: string, on: boolean) =>
    setBusy((prev) => {
      const next = new Set(prev);
      if (on) next.add(key);
      else next.delete(key);
      return next;
    });

  /** Runs one call; true when it worked. A failure is toasted and the screen stays as it is. */
  const run = async (key: string, call: () => Promise<unknown>, failure: (err: unknown) => string, done?: string): Promise<boolean> => {
    mark(key, true);
    try {
      await call();
      if (done) toast.success(done);
      return true;
    } catch (err) {
      toast.error(failure(err));
      refreshIfStale(qc, err);
      return false;
    } finally {
      mark(key, false);
    }
  };
  const said = (fallback: string) => (err: unknown) => documentErrorMessage(err, fallback);
  const thenRefresh = (call: () => Promise<unknown>) => async () => {
    await call();
    await refresh();
  };

  return {
    busy,
    download: (doc: HrDocumentView) => run(busyKey("download", doc.id), () => hrDocumentsApi.download(doc), downloadErrorMessage),
    verify: (doc: HrDocumentView) => run(busyKey("verify", doc.id), thenRefresh(() => hrDocumentsApi.verify(doc.id)), said("Could not verify it. Try again."), "Document verified."),
    undelete: (doc: HrDocumentView) => run(busyKey("undelete", doc.id), thenRefresh(() => hrDocumentsApi.undelete(doc.id)), said("Could not restore it. Try again."), "Document restored."),
    remove: (doc: HrDocumentView) => run(busyKey("delete", doc.id), thenRefresh(() => hrDocumentsApi.remove(doc.id)), said("Could not delete. Try again."), "Document deleted."),
    cancelRequest: (doc: HrDocumentView) =>
      run(
        busyKey("cancelRequest", doc.id),
        thenRefresh(() => hrApprovalsApi.cancel(doc.changeRequest!.id)),
        said("Could not cancel your request. Try again."),
        "Request cancelled."
      )
  };
}
