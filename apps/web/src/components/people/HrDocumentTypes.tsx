/**
 * People > Document types. hr:view reads the list; hr:config adds "Show archived", New / Edit and Archive / Restore
 * (the API enforces the same). While HR documents is off, every write control is hidden and a banner says why.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, FileCog, MoreHorizontal, Plus, Search, SearchX } from "lucide-react";
import { useRef, useState } from "react";
import { HR_DOCUMENT_CATEGORY_LABELS, permissions, type HrDocumentCategory, type HrDocumentTypeView } from "@timesheet/shared";
import { groupByCategory } from "../../lib/hr-document-list";
import { HR_DOCUMENTS_OFF_BANNER, documentErrorMessage, typeFlagLabels } from "../../lib/hr-documents";
import { runInBackground } from "../../lib/run-in-background";
import { useHrmsStatus } from "../../lib/use-hrms";
import { hrDocumentTypesKey, hrDocumentsApi } from "../../services/hr-api";
import { useAuthStore } from "../../store/auth";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { HrArchiveConfirmDialog } from "./HrArchiveConfirmDialog";
import { HrDocumentTypeDialog } from "./HrDocumentTypeDialog";
import { HrEmptyState, revealProps } from "./ui";

const NO_PERMISSIONS: string[] = [];
/** The types by category in the fixed order; empty groups are left out and each group keeps the list's own order. Pure. */
export function groupTypesByCategory(types: readonly HrDocumentTypeView[]): Array<{ category: HrDocumentCategory; types: HrDocumentTypeView[] }> {
  return groupByCategory(types, (t) => t.category).map((g) => ({ category: g.category, types: g.items }));
}

/** Matches the name, the description and the group's name, whatever the case. */
function searchTypes(types: readonly HrDocumentTypeView[], query: string): HrDocumentTypeView[] {
  const q = query.trim().toLowerCase();
  if (q === "") return [...types];
  return types.filter((t) => [t.name, t.description ?? "", HR_DOCUMENT_CATEGORY_LABELS[t.category]].some((text) => text.toLowerCase().includes(q)));
}

export function HrDocumentTypes() {
  const qc = useQueryClient();
  const status = useHrmsStatus();
  const held = useAuthStore((s) => s.user?.permissions) ?? NO_PERMISSIONS;
  const canConfig = held.includes(permissions.HR_CONFIG);
  const on = status?.enabled.documents === true;
  const canWrite = canConfig && on;
  const [showArchived, setShowArchived] = useState(false);
  const includeArchived = canConfig && showArchived;
  const [dialog, setDialog] = useState<{ type: HrDocumentTypeView | null } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const [confirmArchive, setConfirmArchive] = useState<HrDocumentTypeView | null>(null);

  const list = useQuery({ queryKey: hrDocumentTypesKey(includeArchived), queryFn: () => hrDocumentsApi.types(includeArchived), retry: false });
  const rows = list.data ?? [];
  const [query, setQuery] = useState("");
  const found = searchTypes(rows, query);

  const open = (type: HrDocumentTypeView | null) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDialog({ type });
  };
  const restoreFocus = (e: Event) => {
    const el = opener.current;
    opener.current = null;
    if (el?.isConnected) {
      e.preventDefault();
      el.focus();
    }
  };
  const toggleArchive = async (t: HrDocumentTypeView) => {
    setBusy(t.id);
    try {
      await hrDocumentsApi.archiveType(t.id, !t.archived);
      toast.success(t.archived ? "Document type restored." : "Document type archived.");
      await qc.invalidateQueries({ queryKey: ["hr", "document-types"] });
    } catch (err) {
      toast.error(documentErrorMessage(err, "Could not update it. Try again."));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="grid min-w-0 gap-4">
      {status?.entitled.documents && !on && (
        <Alert>
          <AlertDescription>{HR_DOCUMENTS_OFF_BANNER}</AlertDescription>
        </Alert>
      )}
      <div className="flex min-w-0 flex-col gap-3 rounded-xl border border-border bg-card p-3 shadow-xs sm:flex-row sm:flex-wrap sm:items-center">
        <div className="relative min-w-0 sm:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" aria-hidden="true" />
          <Input type="search" aria-label="Search document types" placeholder="Search document types" className="min-h-[44px] pl-9" value={query} onChange={(e) => setQuery(e.target.value)} />
        </div>
        {canConfig && (
          <div className="flex min-h-[44px] items-center gap-2">
            <Checkbox id="hr-types-archived" checked={showArchived} onCheckedChange={(v) => setShowArchived(v === true)} />
            <Label htmlFor="hr-types-archived">Show archived</Label>
          </div>
        )}
        {canWrite && (
          <Button type="button" className="min-h-[44px] w-full sm:ml-auto sm:w-auto" onClick={() => open(null)}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
            New document type
          </Button>
        )}
      </div>
      {list.isLoading && (
        <div className="grid gap-3" aria-busy="true" aria-label="Loading document types">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      )}
      {list.isError && (
        <div role="alert" className="grid min-w-0 gap-3 rounded-lg border border-destructive/40 p-4">
          <p className="text-sm text-destructive">{documentErrorMessage(list.error, "Could not load document types.")}</p>
          <div>
            <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(list.refetch())}>
              Try again
            </Button>
          </div>
        </div>
      )}
      {list.data && rows.length === 0 && <HrEmptyState compact icon={FileCog} title="No document types yet." />}
      {rows.length > 0 && found.length === 0 && (
        <HrEmptyState
          compact
          icon={SearchX}
          title="No document type matches your search."
          action={
            <Button type="button" variant="outline" className="min-h-[44px]" onClick={() => setQuery("")}>
              Clear search
            </Button>
          }
        />
      )}
      {found.length > 0 && (
        <div className="grid min-w-0 gap-4">
          {groupTypesByCategory(found).map((g, gi) => (
            <details key={g.category} open {...revealProps(gi, "group grid min-w-0 gap-2")}>
              <summary className="focus-ring flex min-h-[44px] cursor-pointer list-none items-center gap-2 rounded-lg px-1 text-sm font-semibold [&::-webkit-details-marker]:hidden">
                <ChevronDown className="h-4 w-4 text-muted-foreground -rotate-90 transition-transform group-open:rotate-0" aria-hidden="true" />
                {HR_DOCUMENT_CATEGORY_LABELS[g.category]}
                <Badge variant="muted">{g.types.length}</Badge>
              </summary>
              <ul className="grid min-w-0 gap-2 lg:grid-cols-2">
                {g.types.map((t) => (
                  <li key={t.id} className={`grid min-w-0 gap-2 rounded-xl border border-border bg-card p-3 shadow-xs transition-colors hover:bg-primary/5 focus-within:bg-primary/5 md:grid-cols-[minmax(0,1fr)_auto] md:items-center ${t.archived ? "opacity-70" : ""}`}>
                    <div className="grid min-w-0 gap-1.5">
                      <div className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="min-w-0 break-words text-sm font-medium">{t.name}</span>
                        {t.category !== "POLICY_ACK" && <Badge variant="info">{t.allowSeveral ? "Several" : "One per person"}</Badge>}
                        {t.archived && <Badge variant="muted">Archived</Badge>}
                      </div>
                      <div className="flex min-w-0 flex-wrap gap-1.5">
                        {typeFlagLabels(t).map((f) => (
                          <Badge key={f} variant="muted">
                            {f}
                          </Badge>
                        ))}
                      </div>
                      <p className="min-w-0 break-words text-xs text-muted-foreground">{`Kept ${t.retentionYearsAfterExit} ${t.retentionYearsAfterExit === 1 ? "year" : "years"} after exit`}</p>
                    </div>
                    {canWrite && t.category === "POLICY_ACK" && <p className="min-w-0 text-xs text-muted-foreground">Managed with the policy library</p>}
                    {canWrite && t.category !== "POLICY_ACK" && (
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <Button type="button" variant="outline" size="icon" className="h-11 w-11 justify-self-end" aria-label={`Actions for ${t.name}`} disabled={busy === t.id}>
                            <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                          </Button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end">
                          {!t.archived && (
                            <DropdownMenuItem className="min-h-[44px]" onSelect={() => open(t)}>
                              Edit
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem className="min-h-[44px]" onSelect={() => {
                    if (t.archived) return runInBackground(toggleArchive(t));
                    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
                    setConfirmArchive(t);
                  }}>
                            {t.archived ? "Restore" : "Archive"}
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    )}
                  </li>
                ))}
              </ul>
            </details>
          ))}
        </div>
      )}
      <p className="min-w-0 break-words text-sm text-muted-foreground">Retention periods are defaults. Confirm them with your counsel.</p>
      <HrArchiveConfirmDialog
        open={confirmArchive !== null}
        title="Archive this document type?"
        description={`"${confirmArchive?.name ?? ""}" is hidden from new use. Anything already using it keeps it, and you can restore it from Show archived.`}
        onConfirm={() => (confirmArchive ? toggleArchive(confirmArchive) : Promise.resolve())}
        onClose={() => setConfirmArchive(null)}
        onCloseFocus={restoreFocus}
      />
      <HrDocumentTypeDialog open={dialog !== null} type={dialog?.type ?? null} onClose={() => setDialog(null)} onCloseFocus={restoreFocus} />
    </div>
  );
}
