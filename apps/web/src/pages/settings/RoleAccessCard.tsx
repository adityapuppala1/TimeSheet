/**
 * WHAT: Workspace settings > Roles & access (/app/settings?tab=access; notices link here): which modules and
 * sub-modules each role can use. Changes are staged, checked in a preview, then saved as one.
 * WHY staged and not saved per press like Email channels: one press can take a page away from hundreds of people.
 * The states are worked out here with the same rules the server uses (@timesheet/shared), so the matrix answers at
 * once; the preview and the save are the server's.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Eye, KeyRound, RotateCcw } from "lucide-react";
import { useMemo, useState } from "react";
import {
  ACCESS_CATALOGUE,
  ACCESS_ROLE_LABELS,
  accessChildren,
  accessEntry,
  accessTitle,
  applyChange,
  applyChangeWithNeeds,
  impact,
  resolveAccess,
  type AccessCell,
  type AccessImpact,
  type RoleAccessView,
  type RoleModuleDenies,
  type RoleName
} from "@timesheet/shared";
import { PhoneAccess } from "../../components/phone/admin/PhoneAccess";
import { AccessDetails } from "../../components/access/AccessDetails";
import { AccessFilters } from "../../components/access/AccessFilters";
import { LeaveGuard } from "../../components/access/LeaveGuard";
import { StateLegend } from "../../components/access/AccessCellView";
import { AccessList } from "../../components/access/AccessList";
import { AccessMatrix, useFolds, type MatrixColumn } from "../../components/access/AccessMatrix";
import { SaveReview, ViewAsRole } from "../../components/access/AccessReview";
import {
  ACCESS_COLUMN_ROLES,
  ACCESS_MODULES,
  STATUS_FILTERS,
  backToStandard,
  copyRole,
  diffDenies,
  hasChoices,
  matrixRows,
  replayChanges,
  titles,
  type RowFacts,
  type StatusFilter
} from "../../components/access/access-model";
import { nav } from "../../components/Sidebar";
import { Alert, AlertDescription, AlertTitle } from "../../components/ui/alert";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "../../components/ui/alert-dialog";
import { Button } from "../../components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../../components/ui/card";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "../../components/ui/dropdown-menu";
import { Label } from "../../components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../components/ui/select";
import { Skeleton } from "../../components/ui/skeleton";
import { StatCard } from "../../components/ui/stat-card";
import { toast } from "../../components/ui/toaster";
import { useMediaQuery } from "../../lib/use-media-query";
import { usePhoneFrame } from "../../lib/phone-look";
import { runInBackground } from "../../lib/run-in-background";
import { ROLE_ACCESS_KEY, roleAccessApi } from "../../services/role-access-api";

type States = Record<string, Record<string, AccessCell>>;

function statesFor(view: RoleAccessView, denies: RoleModuleDenies): States {
  return Object.fromEntries(ACCESS_COLUMN_ROLES.map((role) => [role, resolveAccess({ role, denies, plan: view.plan, switches: view.switches })]));
}

const pageName = (page: string) => nav.find((item) => item.to === page)?.label ?? page.replace("/app/", "").replace(/[/-]/g, " ").replace(/^./, (c) => c.toUpperCase());

export function RoleAccessCard() {
  const view = useQuery({ queryKey: ROLE_ACCESS_KEY, queryFn: roleAccessApi.get, staleTime: Infinity, retry: false });
  return (
    <div className="grid min-w-0 gap-4">
      {view.isLoading && (
        <div className="grid gap-3" aria-label="Loading roles and access" aria-busy="true">
          <Skeleton className="h-24 w-full" />
          <Skeleton className="h-96 w-full" />
        </div>
      )}
      {view.isError && !view.data && (
        <Alert variant="destructive">
          <AlertTriangle />
          <AlertTitle>Roles & access could not be loaded</AlertTitle>
          <AlertDescription>
            <Button variant="outline" className="mt-1 min-h-[44px]" onClick={() => runInBackground(view.refetch())}>
              Try again
            </Button>
          </AlertDescription>
        </Alert>
      )}
      {view.data && <Editor view={view.data} reload={async () => (await view.refetch()).data} />}
    </div>
  );
}

interface Ask {
  role: RoleName;
  key: string;
  on: boolean;
  effect: AccessImpact;
}

interface SaveError {
  response?: { status?: number; data?: { code?: string; message?: string; details?: { problems?: string[] } } };
}

/** The staged choices: `base` is what they were made from, so they can be carried over a newer save. */
interface Draft {
  base: RoleModuleDenies;
  version: string;
  denies: RoleModuleDenies;
}

function Editor({ view, reload }: Readonly<{ view: RoleAccessView; reload: () => Promise<RoleAccessView | undefined> }>) {
  const queryClient = useQueryClient();
  const frame = usePhoneFrame();
  const phone = useMediaQuery("(max-width: 767px)") || frame;
  const [allShown, setAllShown] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [ask, setAsk] = useState<Ask | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [viewAs, setViewAs] = useState<RoleName | null>(null);
  const [details, setDetails] = useState<string | null>(null);
  const [focusRole, setFocusRole] = useState<RoleName>("MANAGER");
  const [conflict, setConflict] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  const [search, setSearch] = useState("");
  const [area, setArea] = useState("all");
  const [status, setStatus] = useState<StatusFilter>("all");
  const folds = useFolds();

  const saved = draft?.base ?? view.denies;
  const denies = draft?.denies ?? view.denies;
  const version = draft?.version ?? view.version;
  const states = useMemo(() => statesFor(view, denies), [view, denies]);
  const savedStates = useMemo(() => statesFor(view, saved), [view, saved]);
  const pending = useMemo(() => diffDenies(saved, denies), [saved, denies]);
  const pendingRoles = [...new Set(pending.map((c) => c.role))];
  const dirty = pending.length > 0;

  const edit = (next: RoleModuleDenies) => {
    const base = draft?.base ?? view.denies;
    setDraft(diffDenies(base, next).length === 0 ? null : { base, version, denies: next });
  };

  const changed = (role: string, key: string) => states[role]?.[key]?.state !== savedStates[role]?.[key]?.state;
  const roleColumns = phone ? [focusRole] : ACCESS_COLUMN_ROLES;
  const facts: RowFacts = {
    changed: (key) => Boolean(denies[key]?.some((role) => roleColumns.includes(role))),
    off: (key) => roleColumns.some((role) => ["off", "partly"].includes(states[role][key].state)),
    unavailable: (key) => roleColumns.some((role) => ["not_in_plan", "module_off"].includes(states[role][key].state)),
    unsaved: (key) => roleColumns.some((role) => changed(role, key))
  };
  const rows = matrixRows({ search, area, status }, facts);
  const narrowed = search.trim() !== "" || status !== "all" || area !== "all";

  const apply = (role: RoleName, key: string, on: boolean, withNeeds = false) => {
    const change = { key, on };
    edit(withNeeds ? applyChangeWithNeeds(denies, role, change) : applyChange(denies, role, change));
  };
  const toggle = (column: string, key: string, on: boolean) => {
    const role = column as RoleName;
    const effect = impact(role, { key, on }, denies);
    if (effect.alsoStops.length > 0 || effect.mustAlsoSwitchOn.length > 0) setAsk({ role, key, on, effect });
    else apply(role, key, on);
  };

  const columns: MatrixColumn[] = ACCESS_COLUMN_ROLES.map((role) => ({
    key: role,
    label: ACCESS_ROLE_LABELS[role],
    header: <RoleHeading role={role} view={view} denies={denies} onView={() => setViewAs(role)} onChange={edit} />
  }));

  const save = useMutation({
    mutationFn: () => roleAccessApi.save(denies, version),
    onSuccess: (next) => {
      queryClient.setQueryData(ROLE_ACCESS_KEY, next);
      setDraft(null);
      setReviewing(false);
      setConflict(false);
      toast.success("Role access saved", { description: "It applies within a few seconds." });
    },
    onError: (error: SaveError) => {
      const data = error.response?.data;
      if (data?.code === "ROLE_ACCESS_CHANGED") {
        setReviewing(false);
        setConflict(true);
        return;
      }
      setProblems(data?.details?.problems ?? [data?.message ?? "Could not save. Try again."]);
    }
  });

  const loadLatest = async () => {
    const latest = await reload();
    if (!latest) return;
    if (draft) {
      const next = replayChanges(latest.denies, diffDenies(draft.base, draft.denies));
      setDraft(diffDenies(latest.denies, next).length === 0 ? null : { base: latest.denies, version: latest.version, denies: next });
    }
    setConflict(false);
  };

  const offModules = ACCESS_MODULES.filter((m) => ACCESS_COLUMN_ROLES.some((role) => ["off", "partly"].includes(states[role][m.key].state))).length;
  const notInPlan = ACCESS_MODULES.filter((m) => states.SUPER_ADMIN[m.key].state === "not_in_plan").length;
  const changedRoles = ACCESS_COLUMN_ROLES.filter((role) => hasChoices(denies, role)).length;
  const parts = ACCESS_CATALOGUE.length - ACCESS_MODULES.length;

  const table = {
    columns: phone ? columns.filter((c) => c.key === focusRole) : columns,
    rows,
    folds,
    narrowed,
    cellFor: (column: string, key: string) => states[column][key],
    changed,
    onToggle: toggle,
    onDetails: (key: string, column?: string) => {
      if (column) setFocusRole(column as RoleName);
      setDetails(key);
    },
    disabled: save.isPending,
    caption: "Which modules each role can use"
  };

  const listShown = !frame || allShown;
  const unreadable = view.unreadable && (
    <Alert variant="warning">
      <AlertTriangle />
      <AlertTitle>The saved choices could not be read</AlertTitle>
      <AlertDescription>Nothing is switched off by them at the moment. Saving puts it right.</AlertDescription>
    </Alert>
  );

  return (
    <>
      {frame && unreadable}
      {frame && (
        <PhoneAccess
          role={focusRole}
          onRole={setFocusRole}
          cellFor={table.cellFor}
          changed={changed}
          onDetails={table.onDetails}
          actions={<PhoneRoleActions role={focusRole} view={view} denies={denies} onView={() => setViewAs(focusRole)} onChange={edit} />}
          all={allShown}
          onAll={setAllShown}
        />
      )}
      {!frame && (
      <div className="grid grid-cols-2 gap-2.5 md:grid-cols-4">
        <StatCard label="Modules" value={ACCESS_MODULES.length} hint={`${parts} parts inside them`} />
        <StatCard label="Switched off" value={offModules} hint="Modules a role has lost, in full or in part" />
        <StatCard label="Roles changed" value={changedRoles} hint="Roles that differ from standard" />
        <StatCard label="Not in your plan" value={notInPlan} hint="Modules your plan leaves out" />
      </div>
      )}

      {listShown && (
      <Card className="min-w-0">
        <CardHeader>
          <CardTitle className="flex items-center gap-2 text-base">
            <KeyRound className="h-4 w-4 text-primary" aria-hidden="true" />
            Roles & access
          </CardTitle>
          <CardDescription>
            Choose what each role can use. This only takes away: a role never gets something it does not already have. Press a cell to
            switch it; nothing applies until you save.
          </CardDescription>
        </CardHeader>
        <CardContent className="grid min-w-0 gap-3">
          {!frame && unreadable}

          <AccessFilters search={search} onSearch={setSearch} status={status} statuses={STATUS_FILTERS} onStatus={setStatus} area={area} onArea={setArea}>
            <Button variant="outline" className="min-h-[44px]" onClick={() => setViewAs(phone ? focusRole : "MANAGER")}>
              <Eye className="h-4 w-4" aria-hidden="true" />
              View as role
            </Button>
            <Button variant="outline" className="min-h-[44px]" disabled={Object.keys(denies).length === 0} onClick={() => edit(backToStandard(denies))}>
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              Standard for all
            </Button>
          </AccessFilters>

          {phone && !frame && (
            <div className="grid gap-1.5">
              <Label htmlFor="access-role">Role</Label>
              <Select value={focusRole} onValueChange={(v) => setFocusRole(v as RoleName)}>
                <SelectTrigger id="access-role" className="min-h-[44px]">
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
              <PhoneRoleActions role={focusRole} view={view} denies={denies} onView={() => setViewAs(focusRole)} onChange={edit} />
            </div>
          )}

          {rows.length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">No module matches. Clear the search or the filters.</p>}
          {rows.length > 0 && !phone && <AccessMatrix {...table} />}
          {rows.length > 0 && phone && <AccessList {...table} />}
          <StateLegend />
        </CardContent>
      </Card>
      )}

      {conflict && (
        <Alert variant="warning">
          <AlertTriangle />
          <AlertTitle>Somebody else saved while you were working</AlertTitle>
          <AlertDescription>
            <p>Your changes are still here. Load the latest to put them on top of it, then check and save again.</p>
            <Button variant="outline" className="mt-2 min-h-[44px]" onClick={() => runInBackground(loadLatest())}>
              Load the latest
            </Button>
          </AlertDescription>
        </Alert>
      )}

      {dirty && (
        <div role="region" aria-label="Unsaved changes" className="sticky bottom-[var(--phone-nav,calc(var(--spacing)*16))] z-20 flex flex-wrap items-center gap-2 rounded-xl border border-primary/40 bg-card p-3 pr-16 shadow-lg motion-safe:animate-fade-in lg:bottom-2 lg:pr-20">
          <p className="min-w-0 flex-1 basis-40 text-sm font-medium" role="status">
            {`Unsaved changes for ${pendingRoles.map((r) => ACCESS_ROLE_LABELS[r]).join(", ")}`}
          </p>
          <Button variant="ghost" className="min-h-[44px]" onClick={() => setDraft(null)}>
            Discard
          </Button>
          <Button
            className="min-h-[44px]"
            disabled={conflict}
            onClick={() => {
              setProblems([]);
              setReviewing(true);
            }}
          >
            Review and save
          </Button>
        </div>
      )}
      {dirty && <LeaveGuard what="role access" />}

      {ask && (
        <AskDialog
          ask={ask}
          onCancel={() => setAsk(null)}
          onConfirm={() => {
            apply(ask.role, ask.key, ask.on, ask.on);
            setAsk(null);
          }}
        />
      )}
      {reviewing && <SaveReview denies={denies} version={version} saving={save.isPending} problems={problems} onSave={() => save.mutate()} onClose={() => setReviewing(false)} />}
      {viewAs && <ViewAsRole denies={denies} version={version} initial={viewAs} unsaved={dirty} onClose={() => setViewAs(null)} />}
      <AccessDetails
        entryKey={details}
        column={focusRole}
        columns={columns}
        onColumn={(c) => setFocusRole(c as RoleName)}
        cellFor={table.cellFor}
        onOpen={(key) => setDetails(key)}
        onClose={() => setDetails(null)}
        pageName={pageName}
      />
    </>
  );
}

interface RoleActions {
  role: RoleName;
  view: RoleAccessView;
  denies: RoleModuleDenies;
  onView: () => void;
  onChange: (denies: RoleModuleDenies) => void;
}

const peopleLine = (view: RoleAccessView, role: RoleName) => {
  const { active, held } = view.people[role];
  return `${active} working in it now, ${held} can switch to it`;
};

/** The column heading: what can be done to a whole role. */
function RoleHeading({ role, view, denies, onView, onChange }: Readonly<RoleActions>) {
  const label = ACCESS_ROLE_LABELS[role];
  if (role === "SUPER_ADMIN") {
    return (
      <span className="grid min-h-[44px] place-items-center leading-tight" title="Super admins always have everything">
        {label}
      </span>
    );
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label={`Actions for ${label}`} className="focus-ring min-h-[44px] w-full rounded-md px-1 leading-tight underline decoration-dotted underline-offset-4 hover:text-primary">
          {label}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <p className="px-2 py-1.5 text-xs text-muted-foreground">{peopleLine(view, role)}</p>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={onView}>{`View as ${label}`}</DropdownMenuItem>
        <DropdownMenuSub>
          <DropdownMenuSubTrigger>Copy setup from</DropdownMenuSubTrigger>
          <DropdownMenuSubContent>
            {ACCESS_COLUMN_ROLES.filter((r) => r !== role && r !== "SUPER_ADMIN").map((from) => (
              <DropdownMenuItem key={from} onSelect={() => onChange(copyRole(denies, from, role))}>
                {ACCESS_ROLE_LABELS[from]}
              </DropdownMenuItem>
            ))}
          </DropdownMenuSubContent>
        </DropdownMenuSub>
        <DropdownMenuItem disabled={!hasChoices(denies, role)} onSelect={() => onChange(backToStandard(denies, role))}>
          Back to standard
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The heading menu's moves, for phones where there is no heading. */
function PhoneRoleActions({ role, view, denies, onView, onChange }: Readonly<RoleActions>) {
  if (role === "SUPER_ADMIN") return <p className="text-xs text-muted-foreground">Super admins always have everything, so nobody can lock the workspace.</p>;
  return (
    <div className="grid gap-2">
      <p className="text-xs text-muted-foreground">{peopleLine(view, role)}</p>
      <div className="flex flex-wrap gap-2">
        <Button variant="outline" className="min-h-[44px]" onClick={onView}>
          View as
        </Button>
        <Button variant="outline" className="min-h-[44px]" disabled={!hasChoices(denies, role)} onClick={() => onChange(backToStandard(denies, role))}>
          Back to standard
        </Button>
        <Select value="" onValueChange={(from) => onChange(copyRole(denies, from as RoleName, role))}>
          <SelectTrigger aria-label="Copy setup from another role" className="min-h-[44px] w-auto gap-2">
            <SelectValue placeholder="Copy from" />
          </SelectTrigger>
          <SelectContent>
            {ACCESS_COLUMN_ROLES.filter((r) => r !== role && r !== "SUPER_ADMIN").map((r) => (
              <SelectItem key={r} value={r}>
                {ACCESS_ROLE_LABELS[r]}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  );
}

/** Asked before a press that reaches further than the one cell. */
function AskDialog({ ask, onCancel, onConfirm }: Readonly<{ ask: Ask; onCancel: () => void; onConfirm: () => void }>) {
  const role = ACCESS_ROLE_LABELS[ask.role];
  const name = accessTitle(ask.key);
  const needed = ask.effect.mustAlsoSwitchOn;
  const whole = accessEntry(ask.key)?.parent === null && accessChildren(ask.key).length > 0;
  return (
    <AlertDialog open onOpenChange={(open) => !open && onCancel()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{ask.on ? `Switch on what ${name} needs too?` : `Switch off ${name} for ${role}?`}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="grid gap-2 text-sm text-muted-foreground">
              {ask.on && <p>{`${name} can't work for ${role} without ${titles(needed)}.`}</p>}
              {!ask.on && (
                <>
                  <p>{`Also stops for ${role}:`}</p>
                  <ul className="list-disc pl-5">
                    {ask.effect.alsoStops.map((s) => (
                      <li key={s.key}>{`${accessTitle(s.key)} (it needs ${accessTitle(s.because)})`}</li>
                    ))}
                  </ul>
                  {ask.effect.loses.length > 0 && (
                    <>
                      <p>Stays, with something missing:</p>
                      <ul className="list-disc pl-5">
                        {ask.effect.loses.map((l) => (
                          <li key={l.key}>{`${accessTitle(l.key)}: ${l.loses}`}</li>
                        ))}
                      </ul>
                    </>
                  )}
                  {whole && <p>All its parts go off with it.</p>}
                </>
              )}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel className="min-h-[44px]">Cancel</AlertDialogCancel>
          <AlertDialogAction className="min-h-[44px]" onClick={onConfirm}>
            {ask.on ? "Switch them all on" : "Switch off"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
