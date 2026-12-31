/** WHAT: /app/people/organisation (hr:view). Departments, designations and grades; edits need the server's canEdit. */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArchiveRestore, BarChart3, Building2, IdCard, Layers, Network, Pencil, Plus, X } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { Link, useSearchParams } from "react-router";
import type { HrDepartmentView, HrDesignationView, HrGradeView, HrOrgAliasKind, HrOrganisationView, HrUnmatchedText } from "@timesheet/shared";
import { HrConfirmDialog, HrLoadError, HrReadOnlyNote, HR_CARD_CLASS } from "../components/people/hr-org-ui";
import { HrDepartmentSheet, HrDesignationSheet, HrGradeSheet } from "../components/people/HrOrgSheets";
import { HrOrgMatchPanel } from "../components/people/HrOrgMatchPanel";
import { HrPositionsTab } from "../components/people/HrPositionsTab";
import { HrEmptyState, HrPageHeader, HrTabsList, revealProps } from "../components/people/ui";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Skeleton } from "../components/ui/skeleton";
import { Switch } from "../components/ui/switch";
import { Tabs, TabsContent, TabsTrigger } from "../components/ui/tabs";
import { toast } from "../components/ui/toaster";
import { PhoneDeptTree } from "../components/phone/people/PhoneDeptTree";
import { usePhoneFrame } from "../lib/phone-look";
import { departmentTree, peopleCount } from "../lib/hr-organisation";
import { cn } from "../lib/utils";
import { serverMessage } from "../lib/payroll";
import { runInBackground } from "../lib/run-in-background";
import { useModuleAllowed } from "../lib/module-access";
import { usePositionsOn } from "../lib/use-hiring";
import { useHrmsStatus } from "../lib/use-hrms";
import { HR_ORG_KEY, hrOrgApi } from "../services/hr-org-api";

type Kind = "departments" | "designations" | "grades";
type Editing =
  | { kind: "departments"; record: HrDepartmentView | null; name?: string }
  | { kind: "designations"; record: HrDesignationView | null; name?: string }
  | { kind: "grades"; record: HrGradeView | null };
interface Retiring {
  kind: Kind;
  id: string;
  name: string;
  archived: boolean;
}

const TAB_VALUES: readonly string[] = ["departments", "designations", "grades"];

export function PeopleOrganisationPage() {
  const qc = useQueryClient();
  const [params, setParams] = useSearchParams();
  const requested = params.get("tab") ?? "";
  // Positions comes first while switched on; switched off but in the plan it stays last, to read.
  const positionsOn = usePositionsOn();
  const positionsMine = useModuleAllowed("organisation.positions");
  const positionsShown = (Boolean(useHrmsStatus()?.entitled.positions) && positionsMine) || positionsOn;
  // On a phone the organisation opens as its tree. Decided once: turning the phone must not change the tab.
  const phone = usePhoneFrame();
  const [openedOnPhone] = useState(phone);
  const fallback = positionsOn && !openedOnPhone ? "positions" : "departments";
  const tab = TAB_VALUES.includes(requested) || (requested === "positions" && positionsShown) ? requested : fallback;
  const positionsTrigger = <TabsTrigger value="positions" className="min-h-[44px]">Positions</TabsTrigger>;
  const org = useQuery({ queryKey: HR_ORG_KEY, queryFn: hrOrgApi.get });
  const [editing, setEditing] = useState<Editing | null>(null);
  const [retiring, setRetiring] = useState<Retiring | null>(null);
  const [showArchived, setShowArchived] = useState(false);

  const retire = useMutation({
    mutationFn: async (r: Retiring) => {
      const api = hrOrgApi[r.kind];
      if (r.archived) await api.restore(r.id);
      else await api.archive(r.id);
    },
    onSuccess: (_x, r) => toast.success(r.archived ? "Restored" : "Archived"),
    onError: (err: unknown) => toast.error("Could not save", { description: serverMessage(err, "Try again.") }),
    onSettled: () => runInBackground(qc.invalidateQueries({ queryKey: HR_ORG_KEY }))
  });

  const retireAction = retiring?.archived ? "Restore" : "Archive";
  const createFromText = (u: HrUnmatchedText) => setEditing({ kind: u.kind === "DEPARTMENT" ? "departments" : "designations", record: null, name: u.text });

  return (
    <div className="grid min-w-0 gap-5">
      <HrPageHeader title="Organisation" icon={Network} description={positionsShown ? "Departments, designations, grades and positions." : "Departments, designations and grades."}
        actions={
          positionsShown ? (
            <div className="flex flex-wrap gap-2">
              <Button asChild variant="outline" className="min-h-[44px]">
                <Link to="/app/people/organisation/chart">
                  <Network className="mr-1.5 h-4 w-4" aria-hidden="true" />
                  Position chart
                </Link>
              </Button>
              <Button asChild variant="outline" className="min-h-[44px]">
                <Link to="/app/people/organisation/headcount-plan">
                  <BarChart3 className="mr-1.5 h-4 w-4" aria-hidden="true" />
                  Headcount plan
                </Link>
              </Button>
            </div>
          ) : undefined
        }
      />
      {org.isLoading && (
        <div className="grid gap-3" aria-busy="true" aria-label="Loading the organisation">
          <Skeleton className="h-11 w-full" />
          <Skeleton className="h-64 w-full" />
        </div>
      )}
      {org.isError && <HrLoadError error={org.error} fallback="The organisation could not be loaded." onRetry={() => org.refetch()} />}
      {org.data && (
        <>
          {!org.data.canEdit && <HrReadOnlyNote>You can see the organisation but not change it.</HrReadOnlyNote>}
          <HrOrgMatchPanel org={org.data} onCreate={createFromText} />
          <Tabs
            value={tab}
            onValueChange={(v) => {
              const next = new URLSearchParams(params);
              next.set("tab", v);
              setParams(next, { replace: true });
            }}
            className="grid min-w-0 gap-4"
          >
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
              <HrTabsList className="h-auto w-full flex-wrap justify-start sm:w-fit">
                {positionsOn && positionsTrigger}
                <TabsTrigger value="departments" className="min-h-[44px]">Departments</TabsTrigger>
                <TabsTrigger value="designations" className="min-h-[44px]">Designations</TabsTrigger>
                <TabsTrigger value="grades" className="min-h-[44px]">Grades</TabsTrigger>
                {!positionsOn && positionsShown && positionsTrigger}
              </HrTabsList>
              {tab !== "positions" && (
                <label className="flex min-h-[44px] items-center gap-2 text-sm text-muted-foreground">
                  <Switch checked={showArchived} onCheckedChange={setShowArchived} />
                  Show archived
                </label>
              )}
            </div>
            {positionsShown && (
              <TabsContent value="positions" className="mt-0">
                <HrPositionsTab />
              </TabsContent>
            )}
            <TabsContent value="departments" className="mt-0">
              <Departments org={org.data} showArchived={showArchived} onEdit={(record) => setEditing({ kind: "departments", record })} onRetire={setRetiring} />
            </TabsContent>
            <TabsContent value="designations" className="mt-0">
              <Records
                empty={{ icon: IdCard, title: "No designations yet", description: "Add the job titles your company uses." }}
                addLabel="Add designation"
                canEdit={org.data.canEdit}
                onAdd={() => setEditing({ kind: "designations", record: null })}
                rows={org.data.designations.filter((d) => showArchived || !d.archived).map((d) => ({
                  id: d.id,
                  name: d.name,
                  archived: d.archived,
                  facts: [d.grade?.name ?? "No grade", d.jobFamily, peopleCount(d.people)],
                  extra: <AliasList kind="DESIGNATION" aliases={d.aliases} canEdit={org.data.canEdit} />,
                  onEdit: () => setEditing({ kind: "designations", record: d }),
                  onRetire: () => setRetiring({ kind: "designations", id: d.id, name: d.name, archived: d.archived })
                }))}
              />
            </TabsContent>
            <TabsContent value="grades" className="mt-0">
              <Records
                empty={{ icon: Layers, title: "No grades yet", description: "Grades set the level of a designation." }}
                addLabel="Add grade"
                canEdit={org.data.canEdit}
                onAdd={() => setEditing({ kind: "grades", record: null })}
                rows={[...org.data.grades].filter((g) => showArchived || !g.archived).sort((a, b) => a.rank - b.rank).map((g) => ({
                  id: g.id,
                  name: g.name,
                  archived: g.archived,
                  facts: [`Rank ${g.rank}`, `${g.designations} ${g.designations === 1 ? "designation" : "designations"}`],
                  onEdit: () => setEditing({ kind: "grades", record: g }),
                  onRetire: () => setRetiring({ kind: "grades", id: g.id, name: g.name, archived: g.archived })
                }))}
              />
            </TabsContent>
          </Tabs>
          {editing?.kind === "departments" && <HrDepartmentSheet department={editing.record} initialName={editing.name} departments={org.data.departments} onClose={() => setEditing(null)} />}
          {editing?.kind === "designations" && <HrDesignationSheet designation={editing.record} initialName={editing.name} grades={org.data.grades} onClose={() => setEditing(null)} />}
          {editing?.kind === "grades" && <HrGradeSheet grade={editing.record} onClose={() => setEditing(null)} />}
          <HrConfirmDialog
            open={retiring !== null}
            title={retiring ? `${retireAction} ${retiring.name}?` : ""}
            body={retiring?.archived ? "It can be chosen again." : "It can no longer be chosen. People's records are not changed, and you can restore it later."}
            action={retireAction}
            onClose={() => setRetiring(null)}
            onConfirm={() => {
              if (retiring) retire.mutate(retiring);
              setRetiring(null);
            }}
          />
        </>
      )}
    </div>
  );
}

function RowActions({ name, archived, onEdit, onRetire }: Readonly<{ name: string; archived: boolean; onEdit: () => void; onRetire: () => void }>) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button variant="outline" className="min-h-[44px]" aria-label={`Edit ${name}`} onClick={onEdit}>
        <Pencil className="mr-1.5 h-4 w-4" aria-hidden="true" />
        Edit
      </Button>
      <Button variant="ghost" className="min-h-[44px]" aria-label={`${archived ? "Restore" : "Archive"} ${name}`} onClick={onRetire}>
        {archived ? <ArchiveRestore className="mr-1.5 h-4 w-4" aria-hidden="true" /> : <Archive className="mr-1.5 h-4 w-4" aria-hidden="true" />}
        {archived ? "Restore" : "Archive"}
      </Button>
    </div>
  );
}

/** The other spellings of one department or designation, each removable. */
function AliasList({ kind, aliases, canEdit, empty }: Readonly<{ kind: HrOrgAliasKind; aliases: string[]; canEdit: boolean; empty?: string }>) {
  const qc = useQueryClient();
  const [removing, setRemoving] = useState<string | null>(null);
  const removeAlias = useMutation({
    mutationFn: (text: string) => hrOrgApi.removeAlias({ kind, text }),
    onSuccess: () => toast.success("Removed"),
    onError: (err: unknown) => toast.error("Could not remove", { description: serverMessage(err, "Try again.") }),
    onSettled: () => runInBackground(qc.invalidateQueries({ queryKey: HR_ORG_KEY }))
  });
  if (aliases.length === 0) return empty ? <p className="text-sm text-muted-foreground">{empty}</p> : null;
  return (
    <>
      <ul className="flex min-w-0 flex-wrap gap-2">
        {aliases.map((a) => (
          <li key={a} className="flex min-w-0 items-center gap-1 rounded-md border border-border pl-3 text-sm">
            <span className="min-w-0 break-words">{a}</span>
            {canEdit ? (
              <Button variant="ghost" className="min-h-[44px] min-w-[44px] px-0" aria-label={`Remove spelling ${a}`} onClick={() => setRemoving(a)}>
                <X className="h-4 w-4" aria-hidden="true" />
              </Button>
            ) : (
              <span className="py-2 pr-3" />
            )}
          </li>
        ))}
      </ul>
      <HrConfirmDialog
        open={removing !== null}
        title={`Remove the spelling ${removing ?? ""}?`}
        body="People with this text will show as unmatched again. Their records are not changed."
        action="Remove"
        onClose={() => setRemoving(null)}
        onConfirm={() => {
          if (removing) removeAlias.mutate(removing);
          setRemoving(null);
        }}
      />
    </>
  );
}

function Records({ rows, canEdit, addLabel, onAdd, empty }: Readonly<{
  rows: Array<{ id: string; name: string; archived: boolean; facts: Array<string | null>; extra?: ReactNode; onEdit: () => void; onRetire: () => void }>;
  canEdit: boolean;
  addLabel: string;
  onAdd: () => void;
  empty: { icon: typeof IdCard; title: string; description: string };
}>) {
  const add: ReactNode = canEdit ? (
    <Button className="min-h-[44px]" onClick={onAdd}>
      <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
      {addLabel}
    </Button>
  ) : undefined;
  if (rows.length === 0) return <HrEmptyState icon={empty.icon} title={empty.title} description={empty.description} action={add} />;
  return (
    <div className="grid min-w-0 gap-3">
      {add && <div className="flex justify-end">{add}</div>}
      <ul className="grid min-w-0 gap-2">
        {rows.map((r, i) => (
          <li key={r.id} {...revealProps(i, "flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-3 shadow-xs")}>
            <div className="min-w-0">
              <p className="flex flex-wrap items-center gap-2 break-words text-sm font-medium">
                {r.name}
                {r.archived && <Badge variant="secondary">Archived</Badge>}
              </p>
              <p className="break-words text-xs text-muted-foreground">{r.facts.filter(Boolean).join(" · ")}</p>
              {r.extra && <div className="mt-2">{r.extra}</div>}
            </div>
            {canEdit && <RowActions name={r.name} archived={r.archived} onEdit={r.onEdit} onRetire={r.onRetire} />}
          </li>
        ))}
      </ul>
    </div>
  );
}

function Departments({ org, showArchived, onEdit, onRetire }: Readonly<{ org: HrOrganisationView; showArchived: boolean; onEdit: (d: HrDepartmentView | null) => void; onRetire: (r: Retiring) => void }>) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const phone = usePhoneFrame();
  const nodes = departmentTree(org.departments, showArchived);
  const current = nodes.find((n) => n.department.id === selectedId)?.department ?? nodes[0]?.department;
  const add = org.canEdit ? (
    <Button className="min-h-[44px]" onClick={() => onEdit(null)}>
      <Plus className="mr-1.5 h-4 w-4" aria-hidden="true" />
      Add department
    </Button>
  ) : undefined;
  if (!current) return <HrEmptyState icon={Building2} title="No departments yet" description="Add your departments and choose who heads each one." action={add} />;
  const detail = (label: string, value: ReactNode) => (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="break-words text-sm font-medium">{value}</dd>
    </div>
  );
  const facts = (d: HrDepartmentView, titleId?: string) => {
    const parent = org.departments.find((p) => p.id === d.parentId);
    const headName = d.head?.active === false ? `${d.head.name} (not active)` : d.head?.name;
    return (
      <>
          <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
            <div className="min-w-0">
              <h2 id={titleId} className={cn("break-words text-base font-semibold", !titleId && "sr-only")}>{d.name}</h2>
              {d.archived && <Badge variant="secondary">Archived</Badge>}
            </div>
            {org.canEdit && <RowActions name={d.name} archived={d.archived} onEdit={() => onEdit(d)} onRetire={() => onRetire({ kind: "departments", id: d.id, name: d.name, archived: d.archived })} />}
          </div>
          <dl className="grid min-w-0 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {detail("Department head", headName ?? "Not set")}
            {detail("Cost centre", d.costCentre ?? "Not set")}
            {detail("Code", d.code)}
            {detail("People", peopleCount(d.people))}
            {parent && detail("Part of", parent.name)}
          </dl>
          <div className="grid min-w-0 gap-1.5">
            <h3 className="text-xs text-muted-foreground">Other spellings</h3>
            <AliasList kind="DEPARTMENT" aliases={d.aliases} canEdit={org.canEdit} empty="None." />
          </div>
      </>
    );
  };
  if (phone) {
    return (
      <div className="grid min-w-0 gap-3">
        {add}
        <PhoneDeptTree departments={nodes.map((n) => n.department)} detail={(d) => facts(d)} />
      </div>
    );
  }
  return (
    <div className="grid min-w-0 gap-3">
      {add && <div className="flex justify-end">{add}</div>}
      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,18rem)_minmax(0,1fr)]">
        <nav aria-label="Departments" className={HR_CARD_CLASS}>
          <ul className="grid min-w-0 gap-1">
            {nodes.map(({ department: d, depth }, i) => (
              <li key={d.id} {...revealProps(i, "min-w-0")}>
                <button
                  type="button"
                  aria-current={d.id === current.id ? "true" : undefined}
                  onClick={() => {
                    setSelectedId(d.id);
                    detailRef.current?.scrollIntoView?.({ block: "nearest" });
                  }}
                  style={{ paddingLeft: `${0.75 + depth * 1}rem` }}
                  className={`focus-ring flex min-h-[44px] w-full min-w-0 items-center justify-between gap-2 rounded-md pr-3 text-left text-sm transition-colors ${d.id === current.id ? "bg-primary/10 font-semibold text-primary" : "hover:bg-muted"}`}
                >
                  <span className="min-w-0 break-words">{d.archived ? `${d.name} (archived)` : d.name}</span>
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                    {d.people}
                    <span className="sr-only">{d.people === 1 ? " person" : " people"}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </nav>
        <section ref={detailRef} aria-labelledby="hr-dept-title" className={HR_CARD_CLASS}>
          {facts(current, "hr-dept-title")}
        </section>
      </div>
    </div>
  );
}
