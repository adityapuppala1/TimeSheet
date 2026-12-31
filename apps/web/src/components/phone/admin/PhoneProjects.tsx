/** The projects of the workspace in the phone design: one card each, and a sheet with what can be done to one. */
import { Archive, ArchiveRestore, DollarSign, FileSpreadsheet, Layers, Pencil, Plus, Search, UploadCloud, UsersRound } from "lucide-react";
import { useState, type ReactNode } from "react";
import { ProjectMark } from "../../ProjectMark";
import { QueryError } from "../../QueryState";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Skeleton } from "../../ui/skeleton";
import { PhoneItem, PhoneList, Pill } from "../kit";
import { AdminSheet } from "./AdminSheet";

interface Project {
  id: string;
  code: string;
  name: string;
  color?: string | null;
  status: string;
  createdAt?: string | null;
  plannedEndDate?: string | null;
  modules?: unknown[];
  assignments?: unknown[];
}

/** What is typed and open on the phone page. Held by the Projects page, so that turning the phone does not lose it. */
export function usePhoneProjectsUi() {
  const [search, setSearch] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  return { search, setSearch, open, setOpen, adding, setAdding };
}

interface Props<P extends Project> {
  ui: ReturnType<typeof usePhoneProjectsUi>;
  projects: P[];
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  day: (value?: string | null) => string;
  /** The fields to make a project, a module and a submodule; the page holds what is typed. */
  forms: ReactNode;
  onBulkUpload: () => void;
  onExport: () => void;
  exporting: boolean;
  onEdit: (project: P) => void;
  onTeam: (project: P) => void;
  onBilling: (project: P) => void;
  onModules: (project: P) => void;
  onArchive: (project: P) => void;
  onReactivate: (project: P) => void;
}

const count = (n: number, one: string) => (n === 1 ? `1 ${one}` : `${n} ${one}s`);
const people = (n: number) => (n === 1 ? "1 person" : `${n} people`);

function Card<P extends Project>({ project, day, onOpen }: Readonly<{ project: P; day: Props<P>["day"]; onOpen: () => void }>) {
  const active = project.status === "ACTIVE";
  const when = project.plannedEndDate ? `Ends ${day(project.plannedEndDate)}` : "No end date";
  return (
    <PhoneItem
      mark={<ProjectMark id={project.id} name={project.name} color={project.color} size="sm" />}
      title={project.name}
      text={
        <>
          {`${project.code}. ${when}`}
          <br />
          {`${count(project.modules?.length ?? 0, "module")}, ${people(project.assignments?.length ?? 0)}`}
          {!active && <><br /><Pill tone="warn">Archived</Pill></>}
        </>
      }
      onClick={onOpen}
    />
  );
}

function List<P extends Project>({ p, search, onOpen }: Readonly<{ p: Props<P>; search: string; onOpen: (id: string) => void }>) {
  if (p.failed && p.projects.length === 0) return <QueryError what="the projects" onRetry={p.onRetry} />;
  if (p.loading) return <div className="grid gap-2" aria-busy="true" aria-label="Loading projects">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-20" />)}</div>;
  const term = search.trim().toLowerCase();
  const shown = p.projects.filter((x) => `${x.code} ${x.name}`.toLowerCase().includes(term));
  if (shown.length === 0) return <p className="phone-card text-sm text-muted-foreground">{term ? "No project matches." : "No projects yet. Make the first one."}</p>;
  return (
    <PhoneList label="Projects">
      {shown.map((x) => <Card key={x.id} project={x} day={p.day} onOpen={() => onOpen(x.id)} />)}
    </PhoneList>
  );
}

function One<P extends Project>({ p, project, onClose }: Readonly<{ p: Props<P>; project: P; onClose: () => void }>) {
  const then = (act: (project: P) => void) => () => {
    onClose();
    act(project);
  };
  return (
    <PhoneList>
      <PhoneItem icon={Pencil} title="Edit" text="Name, colour and description" onClick={then(p.onEdit)} />
      <PhoneItem icon={UsersRound} title="Manage team" text={`${project.assignments?.length ?? 0} assigned`} onClick={then(p.onTeam)} />
      <PhoneItem icon={DollarSign} title="Billing" text="Client, rate, budget and planned dates" onClick={then(p.onBilling)} />
      <PhoneItem icon={Layers} title="Modules" text={count(project.modules?.length ?? 0, "module")} onClick={then(p.onModules)} />
      {project.status === "ACTIVE" ? (
        <PhoneItem icon={Archive} tone="bad" title={<span className="pa-danger">Archive</span>} text="Hidden from time entry and tickets" onClick={then(p.onArchive)} />
      ) : (
        <PhoneItem icon={ArchiveRestore} tone="good" title="Reactivate" onClick={then(p.onReactivate)} />
      )}
    </PhoneList>
  );
}

export function PhoneProjects<P extends Project>(p: Readonly<Props<P>>) {
  const { search, setSearch, open, setOpen, adding, setAdding } = p.ui;
  const project = p.projects.find((x) => x.id === open) ?? null;
  return (
    <div className="pa-page">
      <div className="pa-acts">
        <Button onClick={() => setAdding(true)} aria-haspopup="dialog">
          <Plus className="h-4 w-4" aria-hidden="true" />
          New project or module
        </Button>
        <Button variant="outline" onClick={p.onBulkUpload}>
          <UploadCloud className="h-4 w-4" aria-hidden="true" />
          Bulk upload
        </Button>
      </div>
      <div className="pa-search">
        <Search aria-hidden="true" />
        <Input type="search" aria-label="Search projects" placeholder="Name or code" value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>
      <List p={p} search={search} onOpen={setOpen} />
      {p.projects.length > 0 && (
        <Button variant="outline" className="pa-wide" disabled={p.exporting} onClick={p.onExport} data-export-xlsx>
          <FileSpreadsheet className="h-4 w-4" aria-hidden="true" />
          {p.exporting ? "Preparing…" : "Export Excel"}
        </Button>
      )}
      <AdminSheet open={Boolean(project)} onClose={() => setOpen(null)} title={project?.name} text={project && `${project.code}, created ${p.day(project.createdAt)}`}>
        {project && <One p={p} project={project} onClose={() => setOpen(null)} />}
      </AdminSheet>
      <AdminSheet open={adding} onClose={() => setAdding(false)} title="New project, module or submodule">
        {p.forms}
      </AdminSheet>
    </div>
  );
}
