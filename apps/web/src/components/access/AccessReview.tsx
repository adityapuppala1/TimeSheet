/**
 * WHAT: the two windows that answer "what would this do?": the summary before saving, and "View as role". Both show the
 * server's preview of the staged changes (who notices, what stops, waiting approvals, what the role can use), so nothing is guessed.
 */
import { useQuery } from "@tanstack/react-query";
import { AlertTriangle, ChevronRight } from "lucide-react";
import { useState } from "react";
import {
  ACCESS_ROLE_LABELS,
  accessTitle,
  type AccessMenuGroup,
  type RoleAccessRolePreview,
  type RoleModuleDenies,
  type RoleName
} from "@timesheet/shared";
import { runInBackground } from "../../lib/run-in-background";
import { roleAccessApi } from "../../services/role-access-api";
import { Alert, AlertDescription, AlertTitle } from "../ui/alert";
import { Button } from "../ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../ui/dialog";
import { Label } from "../ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";
import { Skeleton } from "../ui/skeleton";
import { ACCESS_COLUMN_ROLES, titles } from "./access-model";
import { Lines, NotSaved, PreviewError, stopText } from "./ReviewParts";

function usePreview(denies: RoleModuleDenies, version: string, role?: RoleName) {
  return useQuery({ queryKey: ["settings", "role-access-preview", version, denies, role ?? null], queryFn: () => roleAccessApi.preview(denies, role), gcTime: 0, staleTime: 0, retry: false });
}

const peopleText = (n: number) => (n === 1 ? "1 person works in this role" : `${n} people work in this role`);

function Menu({ menu }: Readonly<{ menu: readonly AccessMenuGroup[] }>) {
  if (menu.length === 0) return <p className="text-sm text-muted-foreground">Nothing.</p>;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {menu.map((group) => (
        <div key={group.area} className="min-w-0">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{group.title}</p>
          <ul className="text-sm">
            {group.items.map((item) => (
              <li key={item.key} className="break-words">
                {item.title}
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function waitingText(a: RoleAccessRolePreview["openApprovals"][number]): string {
  const who = a.people === 1 ? "1 person" : `${a.people} people`;
  return `${a.title}: ${a.count} waiting on ${who} of this role. Decide them first, or give them to somebody else.`;
}

/** Where requests made after the save go. "Nobody" is a warning: they sit until somebody is chosen by hand. */
function NewRequests({ items }: Readonly<{ items: RoleAccessRolePreview["newRequests"] }>) {
  if (items.length === 0) return null;
  const stuck = items.some((n) => n.goesTo === "NOBODY");
  return (
    <Alert variant={stuck ? "warning" : "default"}>
      <AlertTriangle />
      <AlertTitle>{stuck ? "Some new requests will have nobody to decide them" : "New requests will go elsewhere"}</AlertTitle>
      <AlertDescription>
        <ul>
          {items.map((n) => (
            <li key={n.key} className="break-words">{`${n.title}: ${n.who}`}</li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

const NAMES_SHOWN = 5;

function undecidedText(own: RoleAccessRolePreview["ownUndecided"][number]): string {
  const names = own.people.slice(0, NAMES_SHOWN).map((p) => p.name).join(", ");
  const more = own.people.length - NAMES_SHOWN;
  return more > 0 ? `${own.title}: ${names} and ${more} more` : `${own.title}: ${names}`;
}

/** Nobody may decide their own request, so with every other approver gone theirs would wait. */
function OwnUndecided({ items }: Readonly<{ items: RoleAccessRolePreview["ownUndecided"] }>) {
  if (items.length === 0) return null;
  return (
    <Alert variant="warning">
      <AlertTriangle />
      <AlertTitle>Some people's own requests would wait</AlertTitle>
      <AlertDescription>
        <p>Nobody else could decide them, and people can't decide their own.</p>
        <ul>
          {items.map((own) => (
            <li key={own.key} className="break-words">{undecidedText(own)}</li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

function RoleSummary({ preview }: Readonly<{ preview: RoleAccessRolePreview }>) {
  const label = ACCESS_ROLE_LABELS[preview.role];
  return (
    <section aria-label={label} className="grid min-w-0 gap-3 rounded-lg border border-border p-3">
      <div>
        <h3 className="text-sm font-semibold">{label}</h3>
        <p className="text-xs text-muted-foreground">{peopleText(preview.people)}. They see the change at once.</p>
      </div>
      {preview.openApprovals.length > 0 && (
        <Alert variant="warning">
          <AlertTriangle />
          <AlertTitle>Waiting approvals</AlertTitle>
          <AlertDescription>
            <ul>
              {preview.openApprovals.map((a) => (
                <li key={a.key}>{waitingText(a)}</li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      <NewRequests items={preview.newRequests ?? []} />
      <OwnUndecided items={preview.ownUndecided ?? []} />
      <Lines title="May also be waiting (not counted here)" items={(preview.notCounted ?? []).map((n) => `${n.title}: ${n.what}`)} />
      <Lines title="Stops" items={preview.stops.map(stopText)} />
      <Lines title="Comes back" items={preview.starts.map(accessTitle)} />
      <Lines title="Still off until something else is on" items={preview.mustAlsoSwitchOn.map((m) => `${accessTitle(m.key)} (needs ${titles(m.needs)})`)} />
      <Lines title="Stays, with something missing" items={preview.loses.map((l) => `${accessTitle(l.key)}: ${l.loses}`)} />
      <details className="group">
        <summary className="focus-ring flex min-h-[44px] cursor-pointer items-center gap-1.5 rounded-md text-sm font-medium">
          <ChevronRight className="h-4 w-4 shrink-0 motion-safe:transition-transform group-open:rotate-90" aria-hidden="true" />
          {`What ${label} can use after saving`}
        </summary>
        <Menu menu={preview.menu} />
      </details>
    </section>
  );
}

export function SaveReview({
  denies,
  version,
  saving,
  problems,
  onSave,
  onClose
}: Readonly<{ denies: RoleModuleDenies; version: string; saving: boolean; problems: string[]; onSave: () => void; onClose: () => void }>) {
  const preview = usePreview(denies, version);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>Check before saving</DialogTitle>
          <DialogDescription>Nothing is deleted. Switching something back on brings it all back. The other super admins are told.</DialogDescription>
        </DialogHeader>
        <NotSaved problems={problems} />
        {preview.isLoading && <Skeleton className="h-40 w-full" aria-label="Working out the effect" />}
        {preview.isError && <PreviewError onRetry={() => runInBackground(preview.refetch())} />}
        {preview.data?.roles.map((role) => <RoleSummary key={role.role} preview={role} />)}
        {preview.data?.roles.length === 0 && <p className="text-sm text-muted-foreground">Nobody's access changes with this.</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" className="min-h-[44px]" onClick={onClose}>
            Keep editing
          </Button>
          <Button className="min-h-[44px]" disabled={saving || preview.isLoading} onClick={onSave}>
            {saving ? "Saving…" : "Save changes"}
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function ViewAsRole({ denies, version, initial, unsaved, onClose }: Readonly<{ denies: RoleModuleDenies; version: string; initial: RoleName; unsaved: boolean; onClose: () => void }>) {
  const [role, setRole] = useState<RoleName>(initial);
  const preview = usePreview(denies, version, role);
  const mine = preview.data?.roles.find((r) => r.role === role);
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>View as role</DialogTitle>
          <DialogDescription>{unsaved ? "What this role can use after you save." : "What this role can use now."}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor="view-as-role">Role</Label>
          <Select value={role} onValueChange={(v) => setRole(v as RoleName)}>
            <SelectTrigger id="view-as-role" className="min-h-[44px]">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ACCESS_COLUMN_ROLES.map((r) => (
                <SelectItem key={r} value={r}>
                  {ACCESS_ROLE_LABELS[r]}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        {preview.isLoading && <Skeleton className="h-40 w-full" aria-label="Loading the modules" />}
        {preview.isError && <PreviewError onRetry={() => runInBackground(preview.refetch())} />}
        {mine && (
          <div className="grid min-w-0 gap-4">
            <p className="text-xs text-muted-foreground">{peopleText(mine.people)}.</p>
            <section className="grid gap-2 rounded-lg border border-border p-3">
              <h3 className="text-sm font-semibold">{`What ${ACCESS_ROLE_LABELS[role]} can use`}</h3>
              <Menu menu={mine.menu} />
            </section>
          </div>
        )}
        <p className="text-xs text-muted-foreground">To check it for real, give yourself the role in Users and switch to it from the account menu.</p>
      </DialogContent>
    </Dialog>
  );
}
