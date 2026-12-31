/**
 * The people of the workspace in the phone design: search, a few quick filters, one plain row each, and "Select" for the
 * actions on many. The data, the filters and every action are the Users page's own.
 */
import { Download, SlidersHorizontal, UploadCloud, UserPlus, Search } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { accountTypes, accountTypeLabels } from "@timesheet/shared";
import { fileUrl, type UserRow } from "../../../services/api";
import type { rowActionLocks } from "../../../utils/user-admin";
import { initialsFor } from "../../AccountMenu";
import { QueryError } from "../../QueryState";
import { EMPTY_FILTERS, TablePager, hasAnyFilter, type UserFilters } from "../../UserBulkToolbar";
import { Avatar, AvatarFallback, AvatarImage } from "../../ui/avatar";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../../ui/select";
import { Skeleton } from "../../ui/skeleton";
import { AccountTypeBadge } from "../../users/AccountType";
import { Chips, PhoneItem, PhoneList, Pill } from "../kit";
import { AdminSheet } from "./AdminSheet";
import { UserSheet, type UserActions } from "./UserSheet";
import { roleWord, seenWord, STATUS_WORD } from "./user-words";

/** What is open on the phone page. Held by the Users page, so that turning the phone does not lose it. */
export function usePhoneUsersUi() {
  const [open, setOpen] = useState<string | null>(null);
  const [filtering, setFiltering] = useState(false);
  const [selecting, setSelecting] = useState(false);
  return { open, setOpen, filtering, setFiltering, selecting, setSelecting };
}

interface Props {
  ui: ReturnType<typeof usePhoneUsersUi>;
  filters: UserFilters;
  onFilters: (next: UserFilters) => void;
  roles: { id: string; name: string }[];
  designations: string[];
  rows: UserRow[];
  total: number;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
  page: number;
  pageSize: number;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
  selected: ReadonlySet<string>;
  allMatching: boolean;
  onToggle: (id: string) => void;
  onToggleAll: () => void;
  onClearSelection: () => void;
  /** The actions on many, the same bar as on the desktop. */
  bulkBar: ReactNode;
  exporting: boolean;
  onExport: () => void;
  onInvite: () => void;
  onBulkUpload: () => void;
  locksFor: (user: UserRow) => ReturnType<typeof rowActionLocks>;
  timesFor: (user: UserRow) => { seen: string; first: string; last: string };
  relative: (iso: string) => string;
  actions: UserActions;
}

const ANY = EMPTY_FILTERS.roleId;
type Quick = "all" | "admins" | "online" | "inactive" | "other";

function quickOf(f: UserFilters, adminId: string | undefined): Quick {
  const choices = { ...f, search: ANY };
  const set = Object.entries(choices).filter(([, v]) => v !== ANY);
  if (set.length === 0) return "all";
  if (set.length > 1) return "other";
  const [key, value] = set[0];
  if (key === "roleId" && value === adminId) return "admins";
  if (key === "online" && value === "online") return "online";
  if (key === "status" && value === "INACTIVE") return "inactive";
  return "other";
}

function quickFilters(quick: Quick, search: string, adminId: string | undefined): UserFilters {
  const base = { ...EMPTY_FILTERS, search };
  if (quick === "admins" && adminId) return { ...base, roleId: adminId };
  if (quick === "online") return { ...base, online: "online" };
  if (quick === "inactive") return { ...base, status: "INACTIVE" };
  return base;
}

function Choice({ id, label, value, onChange, any, options }: Readonly<{ id: string; label: string; value: string; onChange: (v: string) => void; any: string; options: [string, string][] }>) {
  return (
    <div className="pa-field">
      <Label htmlFor={id}>{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger id={id}><SelectValue /></SelectTrigger>
        <SelectContent>
          <SelectItem value={ANY}>{any}</SelectItem>
          {options.map(([v, text]) => <SelectItem key={v} value={v}>{text}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  );
}

function FilterSheet({ p, open, onClose }: Readonly<{ p: Props; open: boolean; onClose: () => void }>) {
  const set = (key: keyof UserFilters) => (value: string) => p.onFilters({ ...p.filters, [key]: value });
  return (
    <AdminSheet open={open} onClose={onClose} title="Filters" text={`${p.total} ${p.total === 1 ? "person" : "people"}`}>
      <Choice id="pa-role" label="Role" any="Any role" value={p.filters.roleId} onChange={set("roleId")} options={p.roles.map((r) => [r.id, roleWord(r.name)])} />
      <Choice id="pa-title" label="Job title" any="Any job title" value={p.filters.designation} onChange={set("designation")} options={p.designations.map((d) => [d, d])} />
      <Choice id="pa-status" label="Status" any="Any status" value={p.filters.status} onChange={set("status")} options={Object.entries(STATUS_WORD)} />
      <Choice id="pa-type" label="Account type" any="Any account type" value={p.filters.accountType} onChange={set("accountType")} options={accountTypes.map((t) => [t, accountTypeLabels[t]])} />
      <Choice id="pa-online" label="Online" any="Online or not" value={p.filters.online} onChange={set("online")} options={[["online", "Online now"], ["offline", "Offline"]]} />
      <div className="pa-acts">
        <Button variant="outline" disabled={!hasAnyFilter(p.filters)} onClick={() => p.onFilters(EMPTY_FILTERS)}>Clear</Button>
        <Button variant="outline" disabled={p.exporting || p.total === 0} onClick={p.onExport}>
          <Download className="h-4 w-4" aria-hidden="true" />
          {p.exporting ? "Preparing…" : "Export CSV"}
        </Button>
        <Button onClick={onClose}>Show people</Button>
      </div>
    </AdminSheet>
  );
}

function rowText(p: Props, user: UserRow) {
  return [roleWord(user.role.name), user.designation, seenWord(user, p.relative)].filter(Boolean).join(", ");
}

/** No number until there is one to trust. */
function countLine(p: Props) {
  if (p.loading) return "Loading";
  if (p.failed && p.rows.length === 0) return "Could not load";
  return `${p.total} ${p.total === 1 ? "person" : "people"}`;
}

function Face({ user }: Readonly<{ user: UserRow }>) {
  const photo = fileUrl(user.avatarUrl);
  return (
    <Avatar className="pa-face">
      {photo ? <AvatarImage src={photo} alt="" /> : null}
      <AvatarFallback>{initialsFor(user.name)}</AvatarFallback>
    </Avatar>
  );
}

function Marks({ user }: Readonly<{ user: UserRow }>) {
  return (
    <span className="flex flex-wrap items-center gap-1.5">
      {user.status !== "ACTIVE" && <Pill tone="warn">{STATUS_WORD[user.status]}</Pill>}
      <AccountTypeBadge type={user.accountType} />
    </span>
  );
}

function People({ p, selecting, onOpen }: Readonly<{ p: Props; selecting: boolean; onOpen: (id: string) => void }>) {
  if (p.failed && p.rows.length === 0) return <QueryError what="the people" onRetry={p.onRetry} />;
  if (p.loading) return <div className="grid gap-2" aria-busy="true" aria-label="Loading people">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-16" />)}</div>;
  if (p.rows.length === 0) return <p className="phone-card text-sm text-muted-foreground">{hasAnyFilter(p.filters) ? "Nobody matches these filters." : "No users yet. Invite someone to start."}</p>;
  return (
    <PhoneList label="People">
      {p.rows.map((user) =>
        selecting ? (
          <li key={user.id}>
            <label className="pa-pick">
              <input type="checkbox" checked={p.allMatching || p.selected.has(user.id)} onChange={() => p.onToggle(user.id)} />
              <Face user={user} />
              <span className="min-w-0 flex-1">
                <span className="phone-item-title">{user.name}</span>
                <span className="phone-item-text">{rowText(p, user)}</span>
                <Marks user={user} />
              </span>
            </label>
          </li>
        ) : (
          <PhoneItem
            key={user.id}
            mark={<Face user={user} />}
            title={user.name}
            text={<>{rowText(p, user)}<Marks user={user} /></>}
            onClick={() => onOpen(user.id)}
          />
        )
      )}
    </PhoneList>
  );
}

export function PhoneUsers(p: Readonly<Props>) {
  const { open, setOpen, filtering, setFiltering, setSelecting } = p.ui;
  // Rows ticked on the wide screen are still ticked here.
  const selecting = p.ui.selecting || p.selected.size > 0 || p.allMatching;
  const adminId = p.roles.find((r) => r.name === "ADMIN")?.id;
  const quick = quickOf(p.filters, adminId);
  const user = p.rows.find((r) => r.id === open) ?? null;
  // Somebody who left the list must not open again by themselves when they come back to it.
  const gone = open !== null && user === null && !p.loading && !p.failed;
  useEffect(() => {
    if (gone) setOpen(null);
  }, [gone, setOpen]);
  const stop = () => {
    setSelecting(false);
    p.onClearSelection();
  };
  return (
    <div className="pa-page">
      <div className="pa-acts">
        <Button onClick={p.onInvite} aria-haspopup="dialog" data-invite-toggle>
          <UserPlus className="h-4 w-4" aria-hidden="true" />
          Invite someone
        </Button>
        <Button variant="outline" onClick={p.onBulkUpload}>
          <UploadCloud className="h-4 w-4" aria-hidden="true" />
          Bulk upload
        </Button>
      </div>
      <div className="pa-search">
        <Search aria-hidden="true" />
        <Input type="search" aria-label="Search users" placeholder="Name or email" value={p.filters.search} onChange={(e) => p.onFilters({ ...p.filters, search: e.target.value })} />
      </div>
      <Chips<Quick>
        label="Show"
        value={quick}
        onChange={(v) => p.onFilters(quickFilters(v, p.filters.search, adminId))}
        options={[
          { value: "all", label: "All" },
          ...(adminId ? [{ value: "admins" as const, label: "Admins" }] : []),
          { value: "online", label: "Online" },
          { value: "inactive", label: "Inactive" }
        ]}
      />
      <div className="pa-line">
        <p role="status">{countLine(p)}</p>
        <div className="pa-acts">
          <Button variant="outline" onClick={() => setFiltering(true)}>
            <SlidersHorizontal className="h-4 w-4" aria-hidden="true" />
            Filters
          </Button>
          <Button variant="outline" aria-pressed={selecting} onClick={() => (selecting ? stop() : setSelecting(true))}>
            {selecting ? "Done" : "Select"}
          </Button>
        </div>
      </div>
      {selecting && (
        <>
          <Button variant="outline" className="pa-wide" onClick={p.onToggleAll}>Select everyone on this page</Button>
          <div className="pa-bulk">{p.bulkBar}</div>
        </>
      )}
      {p.filters.online !== ANY && <p className="text-sm text-muted-foreground">Online status is checked after the other filters, so a page can show fewer rows.</p>}
      <People p={p} selecting={selecting} onOpen={setOpen} />
      {p.total > 0 && <TablePager page={p.page} pageSize={p.pageSize} total={p.total} onPage={p.onPage} onPageSize={p.onPageSize} />}
      <UserSheet user={user} locks={user ? p.locksFor(user) : null} times={user ? p.timesFor(user) : null} actions={p.actions} onClose={() => setOpen(null)} />
      <FilterSheet p={p} open={filtering} onClose={() => setFiltering(false)} />
    </div>
  );
}
