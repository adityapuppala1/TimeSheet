/**
 * People > HR templates. hr:view reads the list; hr:config adds "Show archived", New / Edit and Archive / Restore
 * (the API enforces the same). While onboarding is off every write control is hidden and a banner says why.
 * Only live kinds get a section (D1). Plain text only: no ids.
 */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ListChecks, MoreHorizontal, Plus } from "lucide-react";
import { useRef, useState } from "react";
import { HR_CHECKLIST_KIND_LABELS, HR_CHECKLIST_LIVE_KINDS, permissions, type HrChecklistTemplateView } from "@timesheet/shared";
import { checklistKindModule, checklistKindOffBanner, checklistKindOn, checklistServerMessage } from "../../lib/hr-checklists";
import { runInBackground } from "../../lib/run-in-background";
import { useHrmsStatus } from "../../lib/use-hrms";
import { hrChecklistTemplatesKey, hrChecklistsApi } from "../../services/hr-api";
import { useAuthStore } from "../../store/auth";
import { Alert, AlertDescription } from "../ui/alert";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { Label } from "../ui/label";
import { Skeleton } from "../ui/skeleton";
import { toast } from "../ui/toaster";
import { HrArchiveConfirmDialog } from "./HrArchiveConfirmDialog";
import { HrChecklistTemplateDialog } from "./HrChecklistTemplateDialog";
import { HrTemplatePreview } from "./HrTemplatePreview";
import { HrEmptyState, HrSpotlightCard, revealProps } from "./ui";

const NO_PERMISSIONS: string[] = [];

export function HrChecklistTemplates() {
  const qc = useQueryClient();
  const status = useHrmsStatus();
  const held = useAuthStore((s) => s.user?.permissions) ?? NO_PERMISSIONS;
  const canConfig = held.includes(permissions.HR_CONFIG);
  // Each kind follows its own module switch: Joining needs onboarding, Exit needs offboarding (plan 6 SF1).
  const kindOn = (kind: string) => checklistKindOn(status, kind);
  const canWrite = canConfig && HR_CHECKLIST_LIVE_KINDS.some(kindOn);
  const [showArchived, setShowArchived] = useState(false);
  const includeArchived = canConfig && showArchived;
  const [dialog, setDialog] = useState<{ template: HrChecklistTemplateView | null } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const [confirmArchive, setConfirmArchive] = useState<HrChecklistTemplateView | null>(null);

  const list = useQuery({ queryKey: hrChecklistTemplatesKey("all", includeArchived), queryFn: () => hrChecklistsApi.templates(undefined, includeArchived), retry: false });
  const rows = (list.data ?? []).filter((t) => HR_CHECKLIST_LIVE_KINDS.includes(t.kind));

  const open = (template: HrChecklistTemplateView | null) => {
    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDialog({ template });
  };
  const restoreFocus = (e: Event) => {
    const el = opener.current;
    opener.current = null;
    if (el?.isConnected) {
      e.preventDefault();
      el.focus();
    }
  };
  const toggleArchive = async (t: HrChecklistTemplateView) => {
    setBusy(t.id);
    try {
      await hrChecklistsApi.setTemplateArchived(t.id, !t.archived);
      toast.success(t.archived ? "Template restored." : "Template archived.");
      await qc.invalidateQueries({ queryKey: ["hr", "checklist-templates"] });
    } catch (err) {
      toast.error(checklistServerMessage(err, "Could not update it. Try again."));
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="grid min-w-0 gap-4">
      {HR_CHECKLIST_LIVE_KINDS.filter((k) => status?.entitled[checklistKindModule(k) ?? "onboarding"] && !kindOn(k)).map((k) => (
        <Alert key={k}>
          <AlertDescription>{checklistKindOffBanner(k)}</AlertDescription>
        </Alert>
      ))}
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-3 shadow-xs">
        {canConfig ? (
          <div className="flex min-h-[44px] items-center gap-2">
            <Checkbox id="hr-templates-archived" checked={showArchived} onCheckedChange={(v) => setShowArchived(v === true)} />
            <Label htmlFor="hr-templates-archived">Show archived</Label>
          </div>
        ) : (
          <span />
        )}
        {canWrite && (
          <Button type="button" className="min-h-[44px] w-full sm:w-auto" onClick={() => open(null)}>
            <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
            New template
          </Button>
        )}
      </div>
      {list.isLoading && (
        <div className="grid gap-3" aria-busy="true" aria-label="Loading templates">
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      )}
      {list.isError && (
        <div role="alert" className="grid min-w-0 gap-3 rounded-lg border border-destructive/40 p-4">
          <p className="text-sm text-destructive">{checklistServerMessage(list.error, "Could not load templates.")}</p>
          <div>
            <Button variant="outline" className="min-h-[44px]" onClick={() => runInBackground(list.refetch())}>
              Try again
            </Button>
          </div>
        </div>
      )}
      {list.data && rows.length === 0 && <HrEmptyState compact icon={ListChecks} title="No templates yet." />}
      {HR_CHECKLIST_LIVE_KINDS.map((kind) => {
        const ofKind = rows.filter((t) => t.kind === kind);
        if (ofKind.length === 0) return null;
        return (
          <section key={kind} className="grid min-w-0 gap-3" aria-label={HR_CHECKLIST_KIND_LABELS[kind]}>
            <h2 className="text-base font-semibold">{HR_CHECKLIST_KIND_LABELS[kind]}</h2>
            <ul className="grid min-w-0 gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,22rem),1fr))]">
              {ofKind.map((t, i) => (
                <li key={t.id} {...revealProps(i, "grid min-w-0")}>
                  <HrSpotlightCard className={`grid min-w-0 content-start gap-3 rounded-xl p-4 shadow-xs ${t.archived ? "opacity-70" : ""}`}>
                    <div className="grid min-w-0 gap-1.5">
                      <div className="flex min-w-0 items-start justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-2">
                          <span className="min-w-0 break-words text-sm font-semibold">{t.name}</span>
                          {t.seeded && <Badge variant="outline">Starter</Badge>}
                          {t.archived && <Badge variant="muted">Archived</Badge>}
                        </div>
                        {kindOn(t.kind) && ((t.can.edit && !t.archived) || t.can.archive) && (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                              <Button type="button" variant="outline" size="icon" className="h-11 w-11 shrink-0" aria-label={`Actions for ${t.name}`} disabled={busy === t.id}>
                                <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
                              </Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              {t.can.edit && !t.archived && (
                                <DropdownMenuItem className="min-h-[44px]" onSelect={() => open(t)}>
                                  Edit
                                </DropdownMenuItem>
                              )}
                              {t.can.archive && (
                                <DropdownMenuItem className="min-h-[44px]" onSelect={() => {
                    if (t.archived) return runInBackground(toggleArchive(t));
                    opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
                    setConfirmArchive(t);
                  }}>
                                  {t.archived ? "Restore" : "Archive"}
                                </DropdownMenuItem>
                              )}
                            </DropdownMenuContent>
                          </DropdownMenu>
                        )}
                      </div>
                      <p className="min-w-0 break-words text-xs text-muted-foreground">{`Version ${t.version} · ${t.taskCount} ${t.taskCount === 1 ? "task" : "tasks"}`}</p>
                      {t.description && <p className="min-w-0 break-words text-xs text-muted-foreground">{t.description}</p>}
                    </div>
                    {t.taskCount > 0 && <HrTemplatePreview templateId={t.id} name={t.name} />}
                  </HrSpotlightCard>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      <HrArchiveConfirmDialog
        open={confirmArchive !== null}
        title="Archive this template?"
        description={`"${confirmArchive?.name ?? ""}" is hidden from new use. Anything already using it keeps it, and you can restore it from Show archived.`}
        onConfirm={() => (confirmArchive ? toggleArchive(confirmArchive) : Promise.resolve())}
        onClose={() => setConfirmArchive(null)}
        onCloseFocus={restoreFocus}
      />
      <HrChecklistTemplateDialog open={dialog !== null} template={dialog?.template ?? null} onClose={() => setDialog(null)} onCloseFocus={restoreFocus} />
    </div>
  );
}
