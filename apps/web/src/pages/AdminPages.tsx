/**
 * WHAT: four admin pages in one file — `UsersPage` (user CRUD/roles/manager assignment/invite/
 * reset), `ProjectsPage` (project CRUD + member assignment), `ApprovalsPage` (manager's
 * timesheet approve/reject queue), `ReportsPage` (exportable CSV/PDF reports).
 * WHY grouped in one file rather than four: these four screens share the same "admin console"
 * visual shell and are only ever reached via the same Admin nav section — splitting them
 * wouldn't reduce coupling, just add import overhead for no real benefit.
 * WHO renders this: `App.tsx`'s admin routes (`/app/admin/users`, `/app/admin/projects`,
 * `/app/admin/approvals`, `/app/admin/reports`).
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import {
  AlertTriangle,
  Archive,
  Briefcase,
  Cake,
  CalendarDays,
  Plug,
  UserRound,
  ArchiveRestore,
  Check,
  Clock,
  DollarSign,
  Download,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FileText,
  Filter,
  FolderTree,
  Layers,
  LogOut,
  Mail,
  MoreHorizontal,
  Paperclip,
  Pencil,
  Loader2,
  Plus,
  RotateCcw,
  Save,
  Search,
  Share2,
  ShieldCheck,
  ShieldX,
  Sparkles,
  StickyNote,
  Trash2,
  UploadCloud,
  Users2,
  UsersRound,
  X
} from "lucide-react";
import type { ReactNode } from "react";
import { useEffect, useMemo, useState } from "react";
import { useLocation, useSearchParams } from "react-router";
import { RankedBars } from "../components/RankedBars";
import { inFixedOrder, topNWithOther } from "../lib/ranked-bars";
import { NOT_CHECKED } from "../lib/review-marks";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle
} from "../components/ui/alert-dialog";
import { ProjectBudgetPanel } from "../components/ProjectBudgetPanel";
import { Avatar, AvatarFallback, AvatarImage } from "../components/ui/avatar";
import { Badge } from "../components/ui/badge";
import { Checkbox } from "../components/ui/checkbox";
import { AiRichContent } from "../components/ui/ai-rich-content";
import { AiStrands } from "../components/ui/ai-strands";
import { BorderGlow } from "../components/ui/border-glow";
import { Button } from "../components/ui/button";
import { CsvBulkUploadDialog } from "../components/CsvBulkUploadDialog";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { DataTable } from "../components/ui/data-table";
import { TimesheetReportPanel } from "../components/TimesheetReportPanel";
import { DateRangePicker, type DateRangeValue } from "../components/ui/date-range-picker";
import { AttendanceLeaveSummary, useHasAttendanceSummary } from "../components/AttendanceLeaveSummary";
import type { CalendarDayAnnotations } from "../components/ui/calendar-primitives";
import { TimesheetAnalyticsPanel } from "../components/TimesheetAnalyticsPanel";
import { TimesheetEntryDialog } from "../components/TimesheetEntryDialog";
import { LeaveProfileSummary } from "../components/attendance/LeaveProfileSummary";
import { sitesApi } from "../components/attendance/WorkSites";
import { EMPLOYMENT_TYPE_OPTIONS } from "../lib/employment-type";
import {
  EMPTY_FILTERS,
  TablePager,
  UserBulkBar,
  useBulkQuestion,
  UserFilterBar,
  hasAnyFilter,
  toQuery,
  type UserFilters
} from "../components/UserBulkToolbar";
import { WorkspacePrivateResetWarning } from "../components/PrivateResetWarning";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from "../components/ui/dropdown-menu";
import { copyText } from "../lib/clipboard";
import { useHrmsStatus } from "../lib/use-hrms";
import { roles, type AccountType } from "@timesheet/shared";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from "../components/ui/dialog";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Switch } from "../components/ui/switch";
import { ScrollArea } from "../components/ui/scroll-area";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/select";
import { Skeleton } from "../components/ui/skeleton";
import { StatCard } from "../components/ui/stat-card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../components/ui/tabs";
import { Textarea } from "../components/ui/textarea";
import { toast } from "../components/ui/toaster";
import { safeHtml } from "../lib/safe-html";
import { reportsAdminTiles, reportsTicketTiles } from "../lib/admin-tiles";
import { formatHours, formatNumber } from "../lib/format";
import { QueryError } from "../components/QueryState";
import {
  activityTypeApi,
  api,
  attestationApi,
  faceApi,
  fileUrl,
  joinRequestApi,
  projectApi,
  reportApi,
  timesheetApi,
  userApi,
  type ApprovalQueueParams,
  type AttestationPayload,
  type AttestationRow,
  type ProjectAssignmentMember,
  type UserRow
} from "../services/api";
import { FaceVerificationDialog } from "../components/FaceVerificationDialog";
import { useBulkTimesheetDecision } from "../components/useBulkTimesheetDecision";
import { PhoneTimesheetApprovals } from "../components/phone/team/PhoneTimesheetApprovals";
import { usePhoneFrame } from "../lib/phone-look";
import { PhoneReports, ReportPart, useOpenReport } from "../components/phone/admin/PhoneReports";
import { PhoneProjects, usePhoneProjectsUi } from "../components/phone/admin/PhoneProjects";
import { PhoneJoinRequests } from "../components/phone/admin/PhoneJoinRequests";
import { PhoneUsers, usePhoneUsersUi } from "../components/phone/admin/PhoneUsers";
import { useFaceStatus } from "../lib/use-face-status";
import { useAuthStore } from "../store/auth";
import { usePublishAskContext } from "../store/ask-page-context";
import { JoinRequestsPanel, PENDING_JOIN_REQUESTS_KEY, useJoinDecisions } from "./JoinRequestsPanel";
import { PageHeader } from "../components/PageHeader";
import { ProjectMark } from "../components/ProjectMark";
import { IDENTITY_COLORS } from "../lib/identity-colors";
import { cn } from "../lib/utils";
import { exportStamp, saveBlob } from "../lib/download";
import { userCsvAccountTypeProblem, userCsvColumns, userCsvDateProblem, userCsvHeaderKey, userCsvSample } from "../lib/user-csv";
import { ProfileCard, ProfileCardBadge } from "../components/ProfileCard";
import { localDateKey } from "../lib/local-day";
import { AccountTypeBadge, AccountTypeField, becomesEmployee } from "../components/users/AccountType";
import { FormField, FormSection, PersonFormDialogContent } from "../components/PersonFormDialog";
import { useLeaveEnabled } from "../components/attendance/use-leave";
import { refreshUserViews } from "../lib/user-views";
import { runInBackground } from "../lib/run-in-background";
import { assignableRoles, eligibleManagers as activeManagers, needsHrAuthority, roleRefusalReason, rowActionLocks, usersTabFrom, withheldRoles } from "../utils/user-admin";


/* The user CSV's columns, sample sheet and header aliases live in lib/user-csv.ts (and the server's
   own copy in services/user-csv.service.ts): the export's headers upload again unchanged. */

const BULK_PROJECT_COLUMNS: Array<{ key: "projectCode" | "projectName" | "moduleName" | "submoduleName"; label: string; required?: boolean }> = [
  { key: "projectCode", label: "Project code", required: true },
  { key: "projectName", label: "Project name", required: true },
  { key: "moduleName", label: "Module name" },
  { key: "submoduleName", label: "Submodule name" }
];

const BULK_PROJECT_SAMPLE_CSV = `# TimeSphere bulk project/module/submodule upload — instructions
# 1. Keep the header row exactly as-is: projectCode,projectName,moduleName,submoduleName
# 2. One row per (project, module, submodule) combination — repeat projectCode/projectName
#    on every row for that project, same way a spreadsheet handles a one-to-many hierarchy.
# 3. moduleName and submoduleName are optional — leave both blank to create just the
#    project itself; leave submoduleName blank to create a module with no submodules yet.
# 4. Safe to re-run: uploading the same project/module/submodule again does nothing (it
#    already exists), so you can add new rows to a previously-uploaded file and re-upload.
# 5. Delete these instruction lines (or leave them — lines starting with # are ignored)
#    and replace the example rows below with your own data, then upload.
projectCode,projectName,moduleName,submoduleName
WEB,Web Platform,Frontend,Checkout
WEB,Web Platform,Frontend,Login
WEB,Web Platform,Backend,
MOB,Mobile App,,
`;

function serverMessage(err: any, fallback: string) {
  return err?.response?.data?.message ?? fallback;
}

function initialsFor(name?: string) {
  if (!name) return "?";
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

/* ============================== USERS ============================== */
/**
 * A row-menu item the viewer may be refused — disabled, with the reason as its tooltip. The title
 * sits on a wrapper because a disabled Radix item ignores the pointer, so a title on the item
 * itself would never show. The menu also states the reason in words (see the actions column).
 */
function GuardedMenuItem({
  locked,
  reason,
  onSelect,
  className,
  children
}: {
  locked: boolean;
  reason: string | null;
  onSelect: () => void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <span className="block" title={locked && reason ? reason : undefined}>
      <DropdownMenuItem disabled={locked} onClick={onSelect} className={className}>
        {children}
      </DropdownMenuItem>
    </span>
  );
}

/** "just now" / "4 min ago" for presence; falls back to a compact date for anything older. */
function formatRelativeSeen(iso: string | null): string {
  if (!iso) return "—";
  const minutes = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (minutes <= 0) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  return new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** Compact login timestamp — "Aug 3, 02:31 AM", with the year only when it isn't this year. */
function formatLoginTime(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
    hour: "2-digit",
    minute: "2-digit"
  });
}

function presenceWord(user: UserRow): string {
  if (user.online) return "Online";
  return user.lastSeenAt ? `Last seen ${formatRelativeSeen(user.lastSeenAt)}` : "Offline";
}

function UsersPeopleTab() {
  const queryClient = useQueryClient();
  const phone = usePhoneFrame();
  const phoneUi = usePhoneUsersUi();
  const currentUserId = useAuthStore((s) => s.user?.id);
  const viewerRole = useAuthStore((s) => s.user?.role);
  // Granting more than one held role is super-admin-only — an ADMIN sees exactly today's
  // single-role controls, unchanged.
  const viewerIsSuperAdmin = viewerRole === "SUPER_ADMIN";
  // SUPER_ADMIN is a super admin's to grant; the server refuses it from anyone else, so it is not
  // offered to them either (utils/user-admin.ts).
  const hrmsCore = useHrmsStatus()?.entitled.core ?? false;
  const pickableRoles = assignableRoles(viewerRole, { hrmsCore });
  // 30s refetch keeps the presence dots honest — the server's picture itself moves in 5-minute
  // lastSeenAt increments, so polling faster would only pretend to more precision.
  // Server-side filtering, sorting and pagination. The old call fetched the first 50 users and
  // filtered them in the browser, which quietly meant that in an org with more than 50 people the
  // search box could not find most of them — it was searching a page, not the company.
  // `?search=` seeds the box on load (V12 6.2): the command palette's People results land here,
  // and a result you could not open would have been noise. Read once; the box owns it after.
  const [filters, setFilters] = useState<UserFilters>(() => {
    const seed = new URLSearchParams(globalThis.location?.search ?? "").get("search")?.trim();
    return seed ? { ...EMPTY_FILTERS, search: seed } : EMPTY_FILTERS;
  });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [allMatchingSelected, setAllMatchingSelected] = useState(false);
  const [inviteOpen, setInviteOpen] = useState(false);

  // Typing shouldn't fire a request per keystroke.
  const [debouncedSearch, setDebouncedSearch] = useState(filters.search);
  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(filters.search), 250);
    return () => clearTimeout(t);
  }, [filters.search]);

  const query = { ...toQuery({ ...filters, search: debouncedSearch }), page, pageSize };
  const users = useQuery({
    queryKey: ["users", "paged", query],
    queryFn: () => userApi.paged(query),
    refetchInterval: 30_000,
    placeholderData: (previous) => previous
  });
  const rolesQuery = useQuery({ queryKey: ["roles"], queryFn: userApi.roles });

  const rows = users.data?.items ?? [];
  const total = users.data?.total ?? 0;

  // Any change to what is being looked at invalidates a selection that was made against the old
  // view. Carrying it over is how somebody acts on rows they can no longer see.
  useEffect(() => {
    setSelected(new Set());
    setAllMatchingSelected(false);
  }, [debouncedSearch, filters.roleId, filters.designation, filters.status, filters.accountType, filters.online, page, pageSize]);

  /** Downloads the CURRENT view: the same query the table asked for, minus its paging — a file
   *  that held a different set of rows than the screen would be a wrong answer to the question the
   *  person thought they were asking. */
  const exportUsers = useMutation({
    mutationFn: async () => {
      // Paging is the table's business, not the file's: the export carries every matching row.
      const rest: Record<string, unknown> = { ...query };
      delete rest.page;
      delete rest.pageSize;
      return userApi.exportCsv(rest as never);
    },
    onSuccess: ({ blob, rows, truncated }) => {
      saveBlob(blob, `users-${exportStamp()}.csv`);
      if (truncated) {
        toast.warning(`Downloaded the first ${rows} people`, { description: "Narrow the filters to export the rest." });
      } else {
        toast.success(`Exported ${rows} ${rows === 1 ? "person" : "people"}`);
      }
    },
    onError: () => toast.error("Could not export", { description: "Try again in a moment." })
  });

  const bulk = useMutation({
    mutationFn: (payload: { action: any; password?: string }) =>
      userApi.bulkAction({
        action: payload.action,
        password: payload.password,
        // Filter-based when "all matching" is on, explicit ids otherwise — see UserBulkToolbar's
        // header for why the two are kept distinct.
        ...(allMatchingSelected
          ? { filter: toQuery({ ...filters, search: debouncedSearch, online: "any" }) }
          : { userIds: [...selected] })
      }),
    onSuccess: (result) => {
      setSelected(new Set());
      setAllMatchingSelected(false);
      runInBackground(refreshUserViews(queryClient));
      // Bulk reset without an explicit password: each person got their OWN random one-time
      // password, and this response is the only place it will ever exist in plaintext.
      if (result.generatedPasswords?.length) {
        setBulkGenerated(result.generatedPasswords);
      }
      if (result.skipped.length === 0) {
        toast.success(`Applied to ${result.applied} ${result.applied === 1 ? "person" : "people"}`);
      } else {
        // Naming the first few is the difference between "some failed" and knowing what to do.
        toast.warning(`Applied to ${result.applied} of ${result.requested}`, {
          description: result.skipped
            .slice(0, 3)
            .map((sk) => `${sk.name}: ${sk.reason}`)
            .join(" · ") + (result.skipped.length > 3 ? ` · and ${result.skipped.length - 3} more` : "")
        });
      }
    },
    onError: (err: any) => toast.error("Bulk action failed", { description: serverMessage(err, "Try again.") })
  });

  function toggleRow(id: string) {
    setAllMatchingSelected(false);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  const [draft, setDraft] = useState({
    name: "",
    email: "",
    role: "EMPLOYEE",
    /**
     * BLANK ON PURPOSE. This used to default to the fixed "Admin@12345", which is written in this
     * repo's README — so every teammate invited through this form without the admin editing the
     * field shared one password the whole internet can read. The server now generates a random
     * one-time password when this is empty and returns it once, the same way the reset flows below
     * already worked; leaving it blank is the recommended path.
     */
    password: "",
    managerId: "none",
    designation: "",
    department: "",
    githubUsername: "",
    accountType: "EMPLOYEE" as AccountType,
    faceVerificationRequired: false
  });
  // Extra roles to ALSO grant, beyond draft.role (the active one) — super-admin-only, see
  // viewerIsSuperAdmin above. Never includes draft.role itself; the final `roles` payload is
  // always draft.role plus this set, deduped.
  const [createExtraRoles, setCreateExtraRoles] = useState<string[]>([]);
  const [editing, setEditing] = useState<UserRow | null>(null);
  usePublishAskContext(editing ? { kind: "person", id: editing.id } : null);
  const [pendingDelete, setPendingDelete] = useState<{ id: string; name: string } | null>(null);
  const [pendingReset, setPendingReset] = useState<{ id: string; name: string } | null>(null);
  /** The one-time password the server just generated — shown until dismissed, because it is
   *  never retrievable again (only its hash is stored). */
  const [generatedReset, setGeneratedReset] = useState<{ name: string; email: string; password: string } | null>(null);
  /** Same, for a bulk reset: one random password per person, shown once. */
  const [bulkGenerated, setBulkGenerated] = useState<Array<{ id: string; name: string; email: string; password: string }> | null>(null);
  const [pendingLogout, setPendingLogout] = useState<{ id: string; name: string } | null>(null);
  const [bulkUploadOpen, setBulkUploadOpen] = useState(false);
  const [bulkUpdateExisting, setBulkUpdateExisting] = useState(false);

  // Deliberately NOT derived from the table's current page. "Who can I assign as a manager" is a
  // picker question, and answering it from page 3 of a filtered table would silently omit most of
  // the eligible people — the exact bug the separate list endpoint exists to avoid.
  const allUsers = useQuery({ queryKey: ["users"], queryFn: userApi.list });
  // ACTIVE managing roles only: the server refuses an inactive manager (they approve nothing).
  const eligibleManagers = useMemo(() => activeManagers((allUsers.data ?? []) as any[]), [allUsers.data]);

  const create = useMutation({
    mutationFn: userApi.create,
    onSuccess: (created: any) => {
      // Present only when the admin left the field blank. This is the single moment it exists in
      // plaintext anywhere — the server stored a hash — so it goes straight to the same
      // show-once dialog the reset flows use rather than a toast that can be missed.
      if (created?.generatedPassword) {
        setGeneratedReset({ name: created.name, email: created.email, password: created.generatedPassword });
      }
      const welcome = created?.welcomeEmail;
      if (welcome?.sent) {
        toast.success("User created", { description: `Welcome email delivered to ${created.email}.` });
      } else {
        toast.warning("User created — welcome email NOT delivered", {
          description: welcome?.errorMessage ?? "SMTP refused the message. Check Email Templates → welcome → Recent sends for details.",
          duration: 10_000
        });
      }
      setDraft({ name: "", email: "", role: "EMPLOYEE", password: "", managerId: "none", designation: "", department: "", githubUsername: "", accountType: "EMPLOYEE", faceVerificationRequired: false });
      setCreateExtraRoles([]);
      runInBackground(refreshUserViews(queryClient, []));
    },
    onError: (err: any) => toast.error("Unable to create user", { description: serverMessage(err, "Try again.") })
  });

  const resendWelcome = useMutation({
    mutationFn: (id: string) => userApi.resendWelcome(id),
    onSuccess: (data: any) => toast.success("Welcome email resent", { description: `Delivered to ${data.to}.` }),
    onError: (err: any) => {
      const status = err?.response?.status;
      const message = err?.response?.data?.message ?? "Try again.";
      if (status === 502) {
        toast.error("Email NOT delivered", { description: message, duration: 10_000 });
      } else {
        toast.error("Resend failed", { description: message });
      }
    }
  });

  const update = useMutation({
    mutationFn: ({ id, payload }: { id: string; payload: any }) => userApi.update(id, payload),
    onSuccess: (data: { rekey?: { linkSent: boolean }; newLink?: { sent: boolean } } | undefined, { id }) => {
      // A new HR grant re-keys the account and mails a set-password link (user.controller.ts#rekeyNewHrHolder).
      if (data?.rekey?.linkSent === false) {
        toast.warning("HR role granted, but the set-password email could not be sent.", {
          description: "Ask them to use Forgot password.",
          duration: 10_000
        });
      } else if (data?.newLink?.sent === false) {
        toast.warning("Address changed, but the email with the new link could not be sent.", {
          description: "Their earlier link to choose a password no longer works. Ask them to use Forgot password.",
          duration: 10_000
        });
      } else {
        toast.success("User updated", data?.newLink ? { description: "Their earlier link to choose a password no longer works. A new one was sent to the new address." } : undefined);
      }
      // Returned, so the dialog closes only once the rows are fresh (lib/user-views.ts).
      return refreshUserViews(queryClient, [id]);
    },
    onError: (err: any) => toast.error("Update failed", { description: serverMessage(err, "Try again.") })
  });

  const remove = useMutation({
    mutationFn: userApi.remove,
    onSuccess: () => {
      toast.success("User deactivated");
      return refreshUserViews(queryClient, []);
    },
    onError: (err: any) => toast.error("Delete failed", { description: serverMessage(err, "Try again.") }),
    onSettled: () => setPendingDelete(null)
  });

  // No password passed: the server generates a random one-time password per person and returns
  // it exactly once (only the hash is stored). The old client sent the fixed "Admin@12345" —
  // documented in this repo's README, so effectively public.
  const resetPwd = useMutation({
    mutationFn: (id: string) => userApi.resetPassword(id),
    onSuccess: (result, id) => {
      const who = users.data?.items?.find((u: { id: string }) => u.id === id) as { name?: string; email?: string } | undefined;
      setGeneratedReset({
        name: who?.name ?? pendingReset?.name ?? "the user",
        email: who?.email ?? "",
        password: result.generatedPassword ?? ""
      });
      toast.success("Password reset", { description: "A one-time password was generated — copy it now, it is shown only once." });
    },
    onError: (err: any) => toast.error("Reset failed", { description: serverMessage(err, "Try again.") }),
    onSettled: () => setPendingReset(null)
  });

  const forceLogout = useMutation({
    mutationFn: (id: string) => userApi.forceLogout(id),
    onSuccess: ({ revokedSessions }) => {
      toast.success(
        revokedSessions === 0 ? "No active sessions — already signed out" : `Signed out ${revokedSessions} session${revokedSessions === 1 ? "" : "s"}`
      );
      runInBackground(queryClient.invalidateQueries({ queryKey: ["users"] }));
    },
    onError: (err: any) => toast.error("Sign-out failed", { description: serverMessage(err, "Try again.") }),
    onSettled: () => setPendingLogout(null)
  });

  function handleCreate() {
    create.mutate({
      name: draft.name,
      email: draft.email,
      role: draft.role,
      // Omitted unless a super admin actually checked an extra role — sending a single-entry
      // array behaves identically to omitting it server-side, but omitting it here keeps an
      // ADMIN's payload shape exactly what it always was.
      roles: viewerIsSuperAdmin && createExtraRoles.length > 0 ? [draft.role, ...createExtraRoles] : undefined,
      // Omitted when blank — the server then generates a one-time password. Sending "" would fail
      // the min(8) check instead.
      password: draft.password.trim() || undefined,
      managerId: draft.managerId === "none" ? null : draft.managerId,
      designation: draft.designation.trim() || null,
      department: draft.department.trim() || null,
      faceVerificationRequired: draft.faceVerificationRequired,
      githubUsername: draft.githubUsername.trim() || null,
      // Left out for an employee, so an ADMIN's request never names the tag.
      accountType: draft.accountType === "EMPLOYEE" ? undefined : draft.accountType
    }, { onSuccess: () => setInviteOpen(false) });
  }

  const allOnPageSelected = rows.length > 0 && rows.every((r: any) => selected.has(r.id));

  const userColumns = useMemo<ColumnDef<any, any>[]>(
    () => [
      {
        id: "select",
        enableSorting: false,
        // The card layout repeats every header as a per-row label, which would turn one
        // select-all control into one per card. See data-table.tsx.
        meta: { cardLabel: false },
        header: () => (
          <input
            type="checkbox"
            aria-label="Select everyone on this page"
            className="h-4 w-4 cursor-pointer accent-[hsl(var(--primary))]"
            checked={allOnPageSelected}
            onChange={() => {
              setAllMatchingSelected(false);
              setSelected((prev) => {
                if (rows.every((r: any) => prev.has(r.id))) return new Set();
                return new Set(rows.map((r: any) => r.id));
              });
            }}
          />
        ),
        cell: ({ row }) => (
          <input
            type="checkbox"
            aria-label={`Select ${row.original.name}`}
            className="h-4 w-4 cursor-pointer accent-[hsl(var(--primary))]"
            checked={allMatchingSelected || selected.has(row.original.id)}
            onChange={() => toggleRow(row.original.id)}
          />
        )
      },
      {
        id: "person",
        accessorFn: (row: any) => row.name,
        header: "Person",
        // The name and photo open the person's profile dialog (the same one as Actions → Edit
        // details; read-only where the viewer may not change the account).
        cell: ({ row }) => {
          const avatarSrc = fileUrl(row.original.avatarUrl);
          return (
            <button
              type="button"
              onClick={() => setEditing(row.original)}
              className="focus-ring group flex min-w-0 max-w-full items-center gap-2 rounded-md text-left"
            >
              <Avatar className="h-7 w-7">
                {avatarSrc ? <AvatarImage src={avatarSrc} alt="" /> : null}
                <AvatarFallback>{initialsFor(row.original.name)}</AvatarFallback>
              </Avatar>
              <span className="grid min-w-0">
                <span className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate font-medium underline-offset-2 group-hover:text-primary group-hover:underline">{row.original.name}</span>
                  <AccountTypeBadge type={row.original.accountType} />
                </span>
                {row.original.designation && <span className="truncate text-xs text-muted-foreground">{row.original.designation}</span>}
                <span className="sr-only">, open profile</span>
              </span>
            </button>
          );
        }
      },
      { accessorKey: "email", header: "Email", cell: (info) => <span className="text-muted-foreground">{info.getValue()}</span> },
      {
        id: "role",
        accessorFn: (row: any) => row.role?.name,
        header: "Role",
        cell: ({ row }) => <Badge variant="info">{row.original.role?.name?.replace("_", " ")}</Badge>
      },
      {
        id: "manager",
        accessorFn: (row: any) => row.manager?.name ?? "",
        header: "Manager",
        cell: ({ row }) => <span className="text-muted-foreground">{row.original.manager?.name ?? "—"}</span>
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: (info) => <Badge variant={info.getValue() === "ACTIVE" ? "success" : "warning"}>{info.getValue() as string}</Badge>
      },
      {
        id: "presence",
        accessorFn: (row: any) => (row.online ? 1 : 0),
        header: "Online",
        cell: ({ row }) => (
          <span className="flex items-center gap-1.5 whitespace-nowrap text-xs">
            <span
              className={`h-2 w-2 shrink-0 rounded-full ${row.original.online ? "bg-success" : "bg-muted-foreground/30"}`}
              aria-hidden
            />
            {row.original.online ? (
              <span className="font-medium text-success">Online</span>
            ) : (
              <span className="text-muted-foreground">{row.original.lastSeenAt ? formatRelativeSeen(row.original.lastSeenAt) : "Offline"}</span>
            )}
          </span>
        )
      },
      {
        id: "firstLogin",
        accessorFn: (row: any) => row.firstLoginAt ?? "",
        header: "First login",
        cell: ({ row }) => (
          <span className="whitespace-nowrap text-xs text-muted-foreground" title={row.original.firstLoginAt ?? undefined}>
            {formatLoginTime(row.original.firstLoginAt)}
          </span>
        )
      },
      {
        id: "lastLogin",
        accessorFn: (row: any) => row.lastLoginAt ?? "",
        header: "Last login",
        cell: ({ row }) => (
          <span className="whitespace-nowrap text-xs text-muted-foreground" title={row.original.lastLoginAt ?? undefined}>
            {formatLoginTime(row.original.lastLoginAt)}
          </span>
        )
      },
      {
        id: "actions",
        header: () => <span className="block text-right">Actions</span>,
        enableSorting: false,
        // One labeled menu instead of six cryptic icon buttons: the icon row was the widest
        // cell in the table (it alone forced horizontal scroll at 100% zoom) and six unlabeled
        // glyphs made the destructive ones too easy to fat-finger. A menu is narrow, labeled,
        // and puts Delete behind an extra deliberate step.
        cell: ({ row }) => {
          const user = row.original;
          // What this viewer may not do to this account, and why — the server's rules
          // (utils/user-admin.ts), so a click is never offered only to fail.
          const locks = rowActionLocks({ id: currentUserId, role: viewerRole }, user);
          return (
            <div className="flex justify-end">
              <DropdownMenu modal={false}>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" className="h-9 w-9" aria-label={`Actions for ${user.name}`}>
                    <MoreHorizontal className="h-4 w-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  {/* Said once, in words, rather than only as greyed-out items: a tooltip on a
                      disabled item never reaches a keyboard or touch user. */}
                  {locks.reason && (
                    <p role="note" className="px-2 py-1.5 text-xs text-muted-foreground">
                      {locks.reason}
                    </p>
                  )}
                  <GuardedMenuItem locked={locks.edit} reason={locks.reason} onSelect={() => setEditing(user)}>
                    <Pencil /> Edit details
                  </GuardedMenuItem>
                  <DropdownMenuItem
                    disabled={locks.resendWelcome || (resendWelcome.isPending && resendWelcome.variables === user.id)}
                    onClick={() => resendWelcome.mutate(user.id)}
                  >
                    <Mail /> Resend welcome email
                  </DropdownMenuItem>
                  <GuardedMenuItem
                    locked={locks.toggleStatus}
                    reason={locks.reason}
                    onSelect={() => update.mutate({ id: user.id, payload: { status: user.status === "ACTIVE" ? "INACTIVE" : "ACTIVE" } })}
                  >
                    {user.status === "ACTIVE" ? (
                      <>
                        <X /> Deactivate
                      </>
                    ) : (
                      <>
                        <Check /> Activate
                      </>
                    )}
                  </GuardedMenuItem>
                  <GuardedMenuItem locked={locks.resetPassword} reason={locks.reason} onSelect={() => setPendingReset({ id: user.id, name: user.name })}>
                    <RotateCcw /> Reset password
                  </GuardedMenuItem>
                  <GuardedMenuItem locked={locks.signOut} reason={locks.reason} onSelect={() => setPendingLogout({ id: user.id, name: user.name })}>
                    <LogOut /> Sign out everywhere
                  </GuardedMenuItem>
                  <DropdownMenuSeparator />
                  <GuardedMenuItem
                    locked={locks.remove}
                    reason={locks.reason}
                    className="text-destructive focus:bg-destructive/10 focus:text-destructive"
                    onSelect={() => setPendingDelete({ id: user.id, name: user.name })}
                  >
                    <Trash2 /> Delete user
                  </GuardedMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          );
        }
      }
    ],
    [resendWelcome, update, currentUserId, viewerRole]
  );

  const clearSelection = () => {
    setSelected(new Set());
    setAllMatchingSelected(false);
  };
  const changeFilters = (next: UserFilters) => {
    setFilters(next);
    setPage(1);
  };
  const changePageSize = (n: number) => {
    setPageSize(n);
    setPage(1);
  };
  const toggleStatus = (user: UserRow) => update.mutate({ id: user.id, payload: { status: user.status === "ACTIVE" ? "INACTIVE" : "ACTIVE" } });
  const anySelected = selected.size > 0 || allMatchingSelected;
  const bulkQuestion = useBulkQuestion(anySelected);
  const bulkBar = anySelected && (
    <UserBulkBar
      question={bulkQuestion}
      selectedCount={selected.size}
      total={total}
      pageCount={rows.length}
      allMatchingSelected={allMatchingSelected}
      onSelectAllMatching={() => setAllMatchingSelected(true)}
      onClear={clearSelection}
      onRun={(action, password) => bulk.mutate({ action, password })}
      running={bulk.isPending}
    />
  );
  const toggleAllOnPage = () => {
    setAllMatchingSelected(false);
    setSelected((prev) => (rows.every((r: any) => prev.has(r.id)) ? new Set() : new Set(rows.map((r: any) => r.id))));
  };

  return (
    <div className="grid gap-5">
      {phone && (
        <PhoneUsers
          ui={phoneUi}
          filters={filters}
          onFilters={changeFilters}
          roles={rolesQuery.data ?? []}
          designations={users.data?.designations ?? []}
          rows={rows}
          total={total}
          loading={users.isLoading}
          failed={users.isError}
          onRetry={() => runInBackground(users.refetch())}
          page={page}
          pageSize={pageSize}
          onPage={setPage}
          onPageSize={changePageSize}
          selected={selected}
          allMatching={allMatchingSelected}
          onToggle={toggleRow}
          onToggleAll={toggleAllOnPage}
          onClearSelection={clearSelection}
          bulkBar={bulkBar}
          exporting={exportUsers.isPending}
          onExport={() => exportUsers.mutate()}
          onInvite={() => setInviteOpen(true)}
          onBulkUpload={() => setBulkUploadOpen(true)}
          locksFor={(user) => rowActionLocks({ id: currentUserId, role: viewerRole }, user)}
          timesFor={(user) => ({
            seen: presenceWord(user),
            first: formatLoginTime(user.firstLoginAt),
            last: formatLoginTime(user.lastLoginAt)
          })}
          relative={formatRelativeSeen}
          actions={{
            edit: setEditing,
            resendWelcome: (user) => resendWelcome.mutate(user.id),
            resending: (id) => resendWelcome.isPending && resendWelcome.variables === id,
            toggleStatus,
            resetPassword: (user) => setPendingReset({ id: user.id, name: user.name }),
            signOut: (user) => setPendingLogout({ id: user.id, name: user.name }),
            remove: (user) => setPendingDelete({ id: user.id, name: user.name })
          }}
        />
      )}
      {/* Collapsed by default. This page's JOB is managing the people who are already here; adding
          one is an action taken occasionally, and a hundred lines of form above the table pushed
          the actual subject below the fold on every visit. */}
      {/* Adding someone is occasional, so the card stays one line and the form opens in the same
          large, sectioned dialog as editing someone (components/PersonFormDialog.tsx). */}
      {!phone && (
      <Card data-tour="invite-user">
        <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
          <div className="min-w-0">
            <CardTitle>Invite a teammate</CardTitle>
            <CardDescription>Add one person, or upload a list.</CardDescription>
          </div>
          <div className="phone-wrap flex shrink-0 items-center gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => setBulkUploadOpen(true)}>
              <UploadCloud className="h-3.5 w-3.5" />Bulk upload
            </Button>
            <Button type="button" size="sm" onClick={() => setInviteOpen(true)} aria-haspopup="dialog" data-invite-toggle>
              <Plus className="h-3.5 w-3.5" />
              Invite someone
            </Button>
          </div>
        </CardHeader>
      </Card>
      )}

      <Dialog open={inviteOpen} onOpenChange={setInviteOpen}>
        {inviteOpen && (
          <PersonFormDialogContent
            title="Invite a teammate"
            description="Leave the password blank and a random one-time password is generated and shown to you once. Either way the person is prompted to choose their own at first sign-in."
            aside={
              <ProfileCard
                as="div"
                lift={false}
                name={draft.name.trim() || "New teammate"}
                designation={draft.designation.trim() || null}
                department={draft.department.trim() || null}
                githubUsername={draft.githubUsername}
                accent="anniversary"
                badges={
                  <>
                    <ProfileCardBadge icon={<ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />}>{draft.role.replace("_", " ")}</ProfileCardBadge>
                    <AccountTypeBadge type={draft.accountType} card />
                  </>
                }
              />
            }
            asideLabel="Preview"
            footer={
              <>
                <Button variant="outline" onClick={() => setInviteOpen(false)}>Cancel</Button>
                <Button onClick={handleCreate} disabled={!draft.name || !draft.email || create.isPending}>
                  {create.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Plus className="h-4 w-4" aria-hidden="true" />}
                  Create user
                </Button>
              </>
            }
          >
            <FormSection icon={UserRound} title="Identity">
              <FormField label="Full name" htmlFor="invite-name" wide>
                <Input id="invite-name" value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Aanya Sharma" />
              </FormField>
            </FormSection>

            <FormSection icon={Briefcase} title="Work">
              <FormField label="Designation" htmlFor="invite-designation">
                <Input
                  id="invite-designation"
                  value={draft.designation}
                  onChange={(e) => setDraft({ ...draft, designation: e.target.value })}
                  placeholder="e.g. Senior Backend Engineer"
                />
              </FormField>
              <FormField label="Department" htmlFor="invite-department">
                <Input
                  id="invite-department"
                  value={draft.department}
                  maxLength={80}
                  onChange={(e) => setDraft({ ...draft, department: e.target.value })}
                  placeholder="e.g. Engineering"
                />
              </FormField>
              <FormField label="Manager" htmlFor="invite-manager">
                <Select value={draft.managerId} onValueChange={(value) => setDraft({ ...draft, managerId: value })}>
                  <SelectTrigger id="invite-manager"><SelectValue placeholder="Optional" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No manager</SelectItem>
                    {eligibleManagers.map((manager: any) => (
                      <SelectItem key={manager.id} value={manager.id}>{manager.name}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
              {viewerIsSuperAdmin && <AccountTypeField id="invite-account-type" value={draft.accountType} onChange={(accountType) => setDraft({ ...draft, accountType })} canChange />}
            </FormSection>

            <FormSection icon={ShieldCheck} title="Access" description="Their role, how they first sign in, and identity checks.">
              <FormField label="Role" htmlFor="invite-role">
                <Select value={draft.role} onValueChange={(value) => setDraft({ ...draft, role: value })}>
                  <SelectTrigger id="invite-role"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {pickableRoles.map((role) => <SelectItem key={role} value={role}>{role.replaceAll("_", " ")}</SelectItem>)}
                  </SelectContent>
                </Select>
              </FormField>
              <FormField label="Temporary password" htmlFor="invite-password" hint="Leave blank to generate a one-time password.">
                <Input
                  id="invite-password"
                  type="password"
                  autoComplete="new-password"
                  value={draft.password}
                  onChange={(e) => setDraft({ ...draft, password: e.target.value })}
                  placeholder="Leave blank to generate"
                />
              </FormField>
              <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-muted/30 p-3 sm:col-span-2">
                <div className="space-y-0.5">
                  <Label htmlFor="invite-face">Require face verification</Label>
                  <p className="text-xs text-muted-foreground">Only while enabled workspace-wide.</p>
                </div>
                <Switch id="invite-face" checked={draft.faceVerificationRequired} onCheckedChange={(v) => setDraft({ ...draft, faceVerificationRequired: v })} />
              </div>
              {viewerIsSuperAdmin && (
                <div className="grid gap-1.5 sm:col-span-2">
                  <Label className="text-xs text-muted-foreground">Also grant (optional) — this account can switch between every role checked here</Label>
                  <div className="flex flex-wrap gap-4">
                    {pickableRoles
                      .filter((role) => role !== draft.role)
                      .map((role) => (
                        <label key={role} className="flex items-center gap-1.5 text-sm">
                          <Checkbox
                            checked={createExtraRoles.includes(role)}
                            onCheckedChange={(v) => setCreateExtraRoles((prev) => (v ? [...prev, role] : prev.filter((r) => r !== role)))}
                          />
                          {role.replace("_", " ")}
                        </label>
                      ))}
                  </div>
                </div>
              )}
            </FormSection>

            <FormSection icon={Mail} title="Contact">
              <FormField label="Email" htmlFor="invite-email">
                <Input id="invite-email" type="email" value={draft.email} onChange={(e) => setDraft({ ...draft, email: e.target.value })} placeholder="aanya@company.com" />
              </FormField>
            </FormSection>

            <FormSection icon={Plug} title="Integrations">
              <FormField label="GitHub username" htmlFor="invite-github">
                <Input id="invite-github" value={draft.githubUsername} onChange={(e) => setDraft({ ...draft, githubUsername: e.target.value })} placeholder="e.g. octocat (no @)" />
              </FormField>
            </FormSection>
          </PersonFormDialogContent>
        )}
      </Dialog>

      {!phone && (
      <Card>
        <CardContent className="grid gap-3 p-4">
          <UserFilterBar
            filters={filters}
            onChange={changeFilters}
            roles={rolesQuery.data ?? []}
            designations={users.data?.designations ?? []}
            total={total}
            exporting={exportUsers.isPending}
            onExport={() => exportUsers.mutate()}
          />

          {bulkBar}

          {users.data?.onlineFilterApplied && users.data.filteredOnPage < rows.length + 1 && (
            <p className="text-xs text-muted-foreground">
              Online status is checked against live sessions after the other filters, so this page can show fewer than{" "}
              {pageSize} rows.
            </p>
          )}

          {/* The table's own search and pagination are off: both now happen on the server, and
              two search boxes (or two pagers) describing different sets is worse than one
              describing the right one. TablePager below is the real, server-total pager. */}
          <DataTable
            columns={userColumns}
            data={rows}
            isLoading={users.isLoading}
            enableSearch={false}
            enablePagination={false}
            emptyMessage={hasAnyFilter(filters) ? "Nobody matches these filters." : "No users yet."}
          />

          <TablePager page={page} pageSize={pageSize} total={total} onPage={setPage} onPageSize={changePageSize} />
        </CardContent>
      </Card>
      )}

      <UserEditDialog
        user={editing}
        onClose={() => setEditing(null)}
        eligibleManagers={eligibleManagers}
        onSubmit={(payload) => {
          if (!editing) return;
          update.mutate({ id: editing.id, payload }, { onSuccess: () => setEditing(null) });
        }}
      />

      <CsvBulkUploadDialog<Record<string, string>>
        open={bulkUploadOpen}
        onOpenChange={setBulkUploadOpen}
        title="Bulk upload users"
        description="Upload a CSV to create many users at once, with manager mapping resolved by email — no need to create managers first. A file exported from this table uploads as it is."
        columns={userCsvColumns(viewerRole === "SUPER_ADMIN")}
        sampleCsv={userCsvSample(viewerRole === "SUPER_ADMIN")}
        sampleFileName="timesphere-users-sample.csv"
        transformHeader={userCsvHeaderKey}
        options={
          <label className="flex items-start gap-2 rounded-lg border border-border bg-muted/30 p-3 text-sm">
            <Checkbox checked={bulkUpdateExisting} onCheckedChange={(v) => setBulkUpdateExisting(v === true)} className="mt-0.5" />
            <span className="grid gap-0.5">
              <span className="font-medium">Update people who already exist</span>
              <span className="text-xs text-muted-foreground">
                Fills in job title, employee ID, phone, employment type, work site, join date, manager, GitHub and face verification
                {viewerRole === "SUPER_ADMIN" ? ", and the date of birth" : ""} from the file. Empty cells leave a field as it is; name, role,
                status, account type and password are only changed through Edit.
              </span>
            </span>
          </label>
        }
        validateRow={(row) => {
          // Same rule the server applies per row: a role this viewer may not grant is refused by
          // name, so an ADMIN's file says "only a super admin…" rather than "invalid role".
          const role = String(row.role ?? "").trim().toUpperCase().replace(/[\s-]+/g, "_");
          if (!(pickableRoles as string[]).includes(role)) {
            return (roles as readonly string[]).includes(role) ? (roleRefusalReason(viewerRole, role, { hrmsCore }) ?? `Role ${role} can't be granted here`) : `Invalid role "${row.role}" — must be one of ${pickableRoles.join(", ")}`;
          }
          return userCsvAccountTypeProblem(row, { isSuperAdmin: viewerIsSuperAdmin, updating: bulkUpdateExisting }) ?? userCsvDateProblem(row);
        }}
        onUpload={(rows) => userApi.bulkCreate(rows, { updateExisting: bulkUpdateExisting })}
        onUploaded={() => refreshUserViews(queryClient)}
      />

      <AlertDialog open={!!pendingDelete} onOpenChange={(open) => !open && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete {pendingDelete?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              This soft-deletes the user. They lose access immediately, but historic timesheets and audit entries remain intact for compliance.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => pendingDelete && remove.mutate(pendingDelete.id)}
              className="bg-destructive text-destructive-foreground hover:brightness-110"
            >
              Delete user
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!pendingLogout} onOpenChange={(open) => !open && setPendingLogout(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Sign out {pendingLogout?.name} everywhere?</AlertDialogTitle>
            <AlertDialogDescription>
              Revokes every active session they have, on every device — their next action lands on the
              sign-in page and unsaved work is lost. They can sign back in immediately with the same
              password. To keep somebody out, reset the password or make the account inactive.
              {pendingLogout?.id === currentUserId &&
                " This is YOUR account — you'll be signed out of this session too."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => pendingLogout && forceLogout.mutate(pendingLogout.id)}
              className="bg-destructive text-destructive-foreground hover:brightness-110"
            >
              Sign out everywhere
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!pendingReset} onOpenChange={(open) => !open && setPendingReset(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Reset password for {pendingReset?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              A random one-time password is generated and shown to you exactly once — share it securely.
              They'll be prompted to choose their own at next sign-in, and they're signed out on every device
              they're currently using.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <WorkspacePrivateResetWarning />
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => pendingReset && resetPwd.mutate(pendingReset.id)}>Reset password</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog open={!!generatedReset} onOpenChange={(open) => !open && setGeneratedReset(null)}>
        <DialogContent className="w-[calc(100vw-2rem)] max-w-md">
          <DialogHeader>
            <DialogTitle>One-time password for {generatedReset?.name}</DialogTitle>
            <DialogDescription>
              Shown only once — the server keeps just a hash. Copy it now and share it securely
              {generatedReset?.email ? ` with ${generatedReset.email}` : ""}. They'll be prompted to
              choose their own password at next sign-in.
            </DialogDescription>
          </DialogHeader>
          <div className="flex items-center gap-2">
            <code className="flex-1 select-all rounded-md border border-border bg-muted/40 px-3 py-2 font-mono text-sm">
              {generatedReset?.password}
            </code>
            <Button
              variant="outline"
              onClick={async () => {
                const ok = generatedReset ? await copyText(generatedReset.password) : false;
                if (ok) toast.success("Copied");
                else toast.error("Copy failed — select the text and copy manually");
              }}
            >
              Copy
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!bulkGenerated} onOpenChange={(open) => !open && setBulkGenerated(null)}>
        <DialogContent className="max-h-[85vh] w-[calc(100vw-2rem)] max-w-lg overflow-y-auto">
          <DialogHeader>
            <DialogTitle>One-time passwords ({bulkGenerated?.length})</DialogTitle>
            <DialogDescription>
              Each person got their own random password. This list is shown exactly once — the server keeps
              only hashes. Everyone will be prompted to choose their own password at next sign-in.
            </DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            {bulkGenerated?.map((row) => (
              <div key={row.id} className="flex items-center justify-between gap-3 rounded-md border border-border bg-muted/30 px-3 py-2 text-sm">
                <div className="min-w-0">
                  <p className="truncate font-medium">{row.name}</p>
                  <p className="truncate text-xs text-muted-foreground">{row.email}</p>
                </div>
                <code className="select-all font-mono text-sm">{row.password}</code>
              </div>
            ))}
          </div>
          <Button
            variant="outline"
            onClick={async () => {
              const text = (bulkGenerated ?? []).map((r) => `${r.name} <${r.email}>: ${r.password}`).join("\n");
              const ok = await copyText(text);
              if (ok) toast.success("All copied — paste somewhere safe, then delete after sharing");
              else toast.error("Copy failed — select the rows and copy manually");
            }}
          >
            Copy all
          </Button>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * User Management: the people already here, and — since signup Phase 1 — the people from the
 * company's email domain asking to be let in. `?tab=requests` is where the "asked to join" bell entry
 * and email link land.
 *
 * THE TAB IS THE URL, read on every render. It used to be read once, at mount — and the bell's
 * `<Link>` to `?tab=requests` keeps this page mounted when you are already on it, so clicking "asked
 * to join" from the People tab changed the address bar and nothing else. Clicking a tab writes the
 * URL back (replace, not push: a tab switch is not a page the Back button should step through).
 */
export function UsersPage() {
  const phone = usePhoneFrame();
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = usersTabFrom(searchParams);
  const setTab = (next: string) =>
    setSearchParams(
      (current) => {
        const params = new URLSearchParams(current);
        if (next === "requests") params.set("tab", "requests");
        else params.delete("tab");
        return params;
      },
      { replace: true }
    );
  const pendingRequests = useQuery({ queryKey: PENDING_JOIN_REQUESTS_KEY, queryFn: () => joinRequestApi.list("pending"), refetchInterval: 60_000 });
  const waiting = pendingRequests.data?.length ?? 0;
  const decisions = useJoinDecisions();
  // The phone shows the people whatever the address says. Turned to the wide screen they may stand behind the other tab: kept
  // there, with the form, the ticks and the one-time password in them. Their dialogs stand on the page itself and stay in sight.
  const [keepPeople, setKeepPeople] = useState(phone);
  if (phone && !keepPeople) setKeepPeople(true);
  return (
    <Workspace title="User Management" subtitle="Create, edit, deactivate, reset, and map users into the manager hierarchy." icon={<Users2 className="h-5 w-5" />}>
      <Tabs value={phone ? "people" : tab} onValueChange={setTab} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4">
        {phone && <PhoneJoinRequests asked={tab === "requests"} onApprove={decisions.onApprove} onDecline={decisions.onDecline} />}
        {!phone && (
        <TabsList className="w-full justify-start sm:w-auto">
          <TabsTrigger value="people">People</TabsTrigger>
          <TabsTrigger value="requests" className="gap-1.5">
            Requests
            {waiting > 0 && (
              <Badge variant="warning" className="h-5 min-w-5 justify-center px-1.5 text-[11px]" aria-label={`${waiting} waiting`}>
                {waiting}
              </Badge>
            )}
          </TabsTrigger>
        </TabsList>
        )}
        {/* On a phone there are no tabs, so it is not announced as a tab's panel. */}
        <TabsContent value="people" forceMount={keepPeople || undefined} {...(phone ? { role: "presentation", "aria-labelledby": undefined, tabIndex: -1 } : {})}>
          <UsersPeopleTab />
        </TabsContent>
        <TabsContent value="requests">
          <JoinRequestsPanel onApprove={decisions.onApprove} onDecline={decisions.onDecline} />
        </TabsContent>
      </Tabs>
      {decisions.dialogs}
    </Workspace>
  );
}

/** "Employed from" starts at the join date, or today. Going back to External drops a day that was only filled in for it. */
function joinDateForType(current: string, saved: string | null | undefined, employee: { was: boolean; is: boolean }): string {
  if (employee.is) return current || localDateKey(new Date());
  return employee.was ? (saved ?? "") : current;
}

/** Sent in the same save as the new type. Any other change of the join date is saved with the birthday fields. */
const employedFromPatch = (joinsNow: boolean, joinDate: string) => (joinsNow ? { joinDate } : {});

export function UserEditDialog({
  user,
  onClose,
  eligibleManagers,
  onSubmit
}: {
  user: UserRow | null;
  onClose: () => void;
  eligibleManagers: any[];
  onSubmit: (payload: any) => void;
}) {
  const viewerRole = useAuthStore((s) => s.user?.role);
  // entitled, not enabled: the server's grant rule is "the plan includes HRMS core".
  const hrmsStatus = useHrmsStatus();
  const hrmsCore = hrmsStatus?.entitled.core ?? false;
  const viewerIsSuperAdmin = viewerRole === "SUPER_ADMIN";
  const [form, setForm] = useState({
    name: "",
    email: "",
    role: "EMPLOYEE",
    status: "ACTIVE" as "ACTIVE" | "INACTIVE" | "PENDING_VERIFICATION",
    managerId: "none",
    designation: "",
    department: "",
    employeeCode: "",
    phoneNumber: "",
    githubUsername: "",
    faceVerificationRequired: false,
    employmentType: "none",
    siteId: "none",
    joinDate: "",
    dateOfBirth: "",
    workMode: "none",
    probationEndDate: "",
    lastWorkingDate: "",
    gender: "none",
    accountType: "EMPLOYEE" as AccountType
  });
  // 7.0.0 celebrations: the join date, read on its own (the user list never carries it). The birthday
  // arrives in the same response ONLY for a super admin (the API omits it for everyone else), so its
  // presence is what decides whether the field is shown at all.
  const celebrationFields = useQuery({ queryKey: ["users", user?.id, "celebrations"], queryFn: async () => (await api.get<{ joinDate: string | null; dateOfBirth?: string | null; dateOfBirthLocked?: boolean }>(`/users/${user!.id}/celebrations`)).data, enabled: Boolean(user), retry: false });
  useEffect(() => {
    if (celebrationFields.data) setForm((f) => ({ ...f, joinDate: celebrationFields.data.joinDate ?? "", dateOfBirth: celebrationFields.data.dateOfBirth ?? "" }));
  }, [celebrationFields.data]);
  // 7.0.0 leave policies: the home work site picker (sites are a super-admin list; without it the
  // field is neither shown nor sent, so an ADMIN's save never clears a site).
  const sites = useQuery({ queryKey: ["attendance", "admin", "sites"], queryFn: sitesApi.list, enabled: Boolean(user) && viewerIsSuperAdmin, retry: false });
  // Extra roles ALSO granted, beyond form.role (the active one) — never includes form.role
  // itself. Super-admin-only; an ADMIN never sees or sends this.
  const [extraRoles, setExtraRoles] = useState<string[]>([]);
  // Key the form re-initialization on the user's stable id, not the whole
  // user object. This way a background refetch of the users list (which
  // produces a new object reference for the same record) does NOT clobber
  // unsaved edits in the dialog.
  useEffect(() => {
    if (user) {
      setForm({
        name: user.name,
        email: user.email,
        role: user.role.name,
        status: user.status,
        managerId: user.managerId ?? "none",
        designation: user.designation ?? "",
        department: user.department ?? "",
        employeeCode: user.employeeCode ?? "",
        phoneNumber: user.phoneNumber ?? "",
        githubUsername: user.githubUsername ?? "",
        faceVerificationRequired: user.faceVerificationRequired ?? false,
        employmentType: user.employmentType ?? "none",
        siteId: user.siteId ?? "none",
        // From the cache when this person was opened before: the effect above has already run by
        // now and won't run again for unchanged data, so "" here would blank saved dates.
        joinDate: celebrationFields.data?.joinDate ?? "",
        dateOfBirth: celebrationFields.data?.dateOfBirth ?? "",
        workMode: user.workMode ?? "none",
        probationEndDate: user.probationEndDate?.slice(0, 10) ?? "",
        lastWorkingDate: user.lastWorkingDate?.slice(0, 10) ?? "",
        gender: user.gender ?? "none",
        accountType: user.accountType ?? "EMPLOYEE"
      });
      setExtraRoles(user.heldRoles.filter((r) => r !== user.role.name));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id]);

  const eligible = eligibleManagers.filter((m: any) => m.id !== user?.id);

  const viewerId = useAuthStore((s) => s.user?.id);
  // An ADMIN may open a super admin's profile (from the name in the list) but not change it.
  const readOnly = user ? rowActionLocks({ id: viewerId, role: viewerRole }, user).edit : false;
  // Not before the plan is known: the reason would be wrong.
  const withheld = user && hrmsStatus ? withheldRoles(viewerRole, { hrmsCore, alreadyHeld: user.heldRoles }) : null;
  const leaveOn = useLeaveEnabled();
  const savedJoinDate = celebrationFields.data?.joinDate;
  const joinsNow = becomesEmployee(user?.accountType, form.accountType);
  // Both reset how the person signs in, and so does the server see it. One's own address or role resets nothing.
  const ofSomebodyElse = !readOnly && user !== null && user.id !== viewerId;
  const newAddress = ofSomebodyElse && form.email.trim().toLowerCase() !== user.email.toLowerCase();
  const newHrRole = ofSomebodyElse && [form.role, ...extraRoles].some((role) => needsHrAuthority(role) && !(user.heldRoles as string[]).includes(role));
  const save = () =>
    onSubmit({
      name: form.name.trim(),
      email: form.email.trim(),
      role: form.role,
      // Sent whenever there's an extra role checked NOW, or the account already
      // held more than one when the dialog opened — the second half matters so
      // unchecking every extra role (reducing a multi-role account back to one)
      // actually reaches the server instead of silently being a no-op, since an
      // empty extraRoles alone can't be told apart from "nothing to change" otherwise.
      roles:
        viewerIsSuperAdmin && (extraRoles.length > 0 || (user?.heldRoles.length ?? 0) > 1)
          ? [form.role, ...extraRoles]
          : undefined,
      status: form.status,
      managerId: form.managerId === "none" ? null : form.managerId,
      designation: form.designation.trim() || null,
      // Only when changed: the server checks them by the CSV's rules (a legacy value that predates
      // those rules must not block saving an unrelated field).
      ...changedText("department", form.department, user?.department),
      ...changedText("employeeCode", form.employeeCode, user?.employeeCode),
      ...changedText("phoneNumber", form.phoneNumber, user?.phoneNumber),
      githubUsername: form.githubUsername.trim() || null,
      faceVerificationRequired: form.faceVerificationRequired,
      employmentType: form.employmentType === "none" ? null : form.employmentType,
      ...(sites.data ? { siteId: form.siteId === "none" ? null : form.siteId } : {}),
      ...(celebrationFields.data ? { joinDate: form.joinDate || null } : {}),
      // 7.6 HR policies: only what changed, so an unrelated save never rewrites them.
      ...(form.workMode !== (user?.workMode ?? "none") ? { workMode: form.workMode === "none" ? null : form.workMode } : {}),
      ...(form.probationEndDate !== (user?.probationEndDate?.slice(0, 10) ?? "") ? { probationEndDate: form.probationEndDate || null } : {}),
      ...(form.lastWorkingDate !== (user?.lastWorkingDate?.slice(0, 10) ?? "") ? { lastWorkingDate: form.lastWorkingDate || null } : {}),
      ...(form.gender !== (user?.gender ?? "none") ? { gender: form.gender === "none" ? null : (form.gender as "FEMALE" | "MALE" | "OTHER") } : {}),
      ...changedAccountType(form.accountType, user?.accountType),
      ...employedFromPatch(joinsNow, form.joinDate),
      // Only when it was shown AND changed: an unchanged save must not rewrite a private field.
      ...(celebrationFields.data && "dateOfBirth" in celebrationFields.data && form.dateOfBirth !== (celebrationFields.data.dateOfBirth ?? "")
        ? { dateOfBirth: form.dateOfBirth || null }
        : {})
    })

  return (
    <Dialog open={Boolean(user)} onOpenChange={(open) => !open && onClose()}>
      {user && (
        <PersonFormDialogContent
          title={readOnly ? user.name : `Edit ${user.name}`}
          description={
            readOnly
              ? "Only a super admin can change a super admin's account, so this is read-only for you."
              : "Change details, swap roles, or re-assign their manager. All changes are recorded in the audit log."
          }
          /* The person first, as a profile card (components/ProfileCard.tsx: the same card the
             Celebrations page uses). The card shows the SAVED account; the form is what changes it. */
          aside={<UserProfileCard user={user} />}
          asideLabel={`${user.name}'s profile`}
          footer={
            readOnly ? (
              <Button variant="outline" onClick={onClose}>Close</Button>
            ) : (
              <>
                <Button variant="outline" onClick={onClose}>Cancel</Button>
                <Button onClick={save} disabled={!form.name.trim() || !form.email.trim() || (joinsNow && !form.joinDate)}>
                  <Save className="h-4 w-4" aria-hidden="true" />
                  Save changes
                </Button>
              </>
            )
          }
        >
          {/* A disabled fieldset disables every control inside (inputs, selects, switches,
              checkboxes) for a viewer who may only look. */}
          <fieldset disabled={readOnly} className="contents">
            <FormSection icon={UserRound} title="Identity">
              <FormField label="Full name" htmlFor="ue-name" wide>
                <Input id="ue-name" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} />
              </FormField>
            </FormSection>

            <FormSection icon={Briefcase} title="Work" description="Job title, reporting line and employment details.">
              <FormField label="Designation" htmlFor="ue-designation">
                <Input
                  id="ue-designation"
                  value={form.designation}
                  onChange={(e) => setForm({ ...form, designation: e.target.value })}
                  placeholder="e.g. Senior Backend Engineer"
                />
              </FormField>
              <FormField label="Department" htmlFor="ue-department">
                <Input
                  id="ue-department"
                  value={form.department}
                  maxLength={80}
                  onChange={(e) => setForm({ ...form, department: e.target.value })}
                  placeholder="e.g. Engineering"
                />
              </FormField>
              <FormField label="Reports to" htmlFor="ue-manager">
                <Select value={form.managerId} onValueChange={(value) => setForm({ ...form, managerId: value })}>
                  <SelectTrigger id="ue-manager"><SelectValue placeholder="No manager" /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">No manager</SelectItem>
                    {eligible.map((manager: any) => (
                      <SelectItem key={manager.id} value={manager.id}>
                        {manager.name} <span className="text-muted-foreground">({manager.role?.name?.replace("_", " ")})</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </FormField>
              <FormField label="Employment type" htmlFor="ue-employment" hint="Leave types and holiday calendars can be limited to some employment types.">
                <Select value={form.employmentType} onValueChange={(value) => setForm({ ...form, employmentType: value })}>
                  <SelectTrigger id="ue-employment"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Not set</SelectItem>
                    {EMPLOYMENT_TYPE_OPTIONS.map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </FormField>
              {sites.data && (
                <FormField label="Work site" htmlFor="ue-site" hint="Picks the site’s holiday calendar when they have none of their own.">
                  <Select value={form.siteId} onValueChange={(value) => setForm({ ...form, siteId: value })}>
                    <SelectTrigger id="ue-site"><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="none">No site</SelectItem>
                      {sites.data.map((site) => <SelectItem key={site.id} value={site.id}>{site.name}</SelectItem>)}
                    </SelectContent>
                  </Select>
                </FormField>
              )}
              {celebrationFields.data && !joinsNow && (
                <FormField label="Join date" htmlFor="ue-join-date" hint="Used for work anniversaries when celebrations are on.">
                  <Input id="ue-join-date" type="date" value={form.joinDate} onChange={(e) => setForm({ ...form, joinDate: e.target.value })} />
                </FormField>
              )}
              <FormField label="Work mode" htmlFor="ue-work-mode" hint="Decides who may ask for work from home, when that policy is on.">
                <Select value={form.workMode} onValueChange={(value) => setForm({ ...form, workMode: value })}>
                  <SelectTrigger id="ue-work-mode"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Not set</SelectItem>
                    <SelectItem value="OFFICE">Office</SelectItem>
                    <SelectItem value="REMOTE">Remote</SelectItem>
                    <SelectItem value="HYBRID">Hybrid</SelectItem>
                  </SelectContent>
                </Select>
              </FormField>
              <FormField label="Gender" htmlFor="ue-gender" hint="Decides who can take women-only or men-only leave, such as maternity and paternity. Visible only to people who manage users.">
                <Select value={form.gender} onValueChange={(value) => setForm({ ...form, gender: value })}>
                  <SelectTrigger id="ue-gender"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="none">Not recorded</SelectItem>
                    <SelectItem value="FEMALE">Female</SelectItem>
                    <SelectItem value="MALE">Male</SelectItem>
                    <SelectItem value="OTHER">Other</SelectItem>
                  </SelectContent>
                </Select>
              </FormField>
              <FormField label="Probation end date" htmlFor="ue-probation-end" hint="Leave empty to use the join date plus the workspace probation length.">
                <Input id="ue-probation-end" type="date" value={form.probationEndDate} onChange={(e) => setForm({ ...form, probationEndDate: e.target.value })} />
              </FormField>
              <FormField label="Last working day" htmlFor="ue-last-working" hint="Set when someone is leaving. Used for the leavers list and exit encashment.">
                <Input id="ue-last-working" type="date" value={form.lastWorkingDate} onChange={(e) => setForm({ ...form, lastWorkingDate: e.target.value })} />
              </FormField>
              <FormField label="Employee ID" htmlFor="ue-employee-code" hint="Unique in the workspace. Also set by the CSV upload.">
                <Input id="ue-employee-code" value={form.employeeCode} maxLength={64} onChange={(e) => setForm({ ...form, employeeCode: e.target.value })} placeholder="e.g. E-1042" />
              </FormField>
              <AccountTypeField
                id="ue-account-type"
                value={form.accountType}
                onChange={(accountType) => setForm({ ...form, accountType, joinDate: joinDateForType(form.joinDate, savedJoinDate, { was: joinsNow, is: becomesEmployee(user.accountType, accountType) }) })}
                employedFrom={form.joinDate}
                onEmployedFrom={(joinDate) => setForm({ ...form, joinDate })}
                canChange={viewerIsSuperAdmin}
                saved={user.accountType ?? "EMPLOYEE"}
                userId={user.id}
              />
            </FormSection>

            <FormSection icon={ShieldCheck} title="Access" description="What they can do, and whether they can sign in.">
              <FormField label="Role" htmlFor="ue-role">
                <Select value={form.role} onValueChange={(value) => setForm({ ...form, role: value })}>
                  <SelectTrigger id="ue-role"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {assignableRoles(viewerRole, { hrmsCore, alreadyHeld: user?.heldRoles }).map((role) => <SelectItem key={role} value={role}>{role.replaceAll("_", " ")}</SelectItem>)}
                  </SelectContent>
                </Select>
              </FormField>
              <FormField label="Status" htmlFor="ue-status">
                <Select value={form.status} onValueChange={(value) => setForm({ ...form, status: value as any })}>
                  <SelectTrigger id="ue-status"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="ACTIVE">Active</SelectItem>
                    <SelectItem value="INACTIVE">Inactive</SelectItem>
                    <SelectItem value="PENDING_VERIFICATION">Pending verification</SelectItem>
                  </SelectContent>
                </Select>
              </FormField>
              <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-muted/30 p-3 sm:col-span-2">
                <div className="space-y-0.5">
                  <Label htmlFor="ue-face">Require face verification</Label>
                  <p className="text-xs text-muted-foreground">
                    Ask this person to confirm their identity with a camera check when submitting. Only applies while face
                    verification is enabled in Workspace Settings and set to &ldquo;selected users&rdquo;.
                  </p>
                </div>
                <Switch id="ue-face" checked={form.faceVerificationRequired} onCheckedChange={(v) => setForm({ ...form, faceVerificationRequired: v })} />
              </div>
              {viewerIsSuperAdmin && (
                <div className="grid gap-1.5 sm:col-span-2">
                  <Label className="text-xs text-muted-foreground">Also grant (optional) — this account can switch between every role checked here</Label>
                  <div className="flex flex-wrap gap-4">
                    {assignableRoles(viewerRole, { hrmsCore, alreadyHeld: user?.heldRoles })
                      .filter((role) => role !== form.role)
                      .map((role) => (
                        <label key={role} className="flex items-center gap-1.5 text-sm">
                          <Checkbox
                            checked={extraRoles.includes(role)}
                            onCheckedChange={(v) => setExtraRoles((prev) => (v ? [...prev, role] : prev.filter((r) => r !== role)))}
                          />
                          {role.replace("_", " ")}
                        </label>
                      ))}
                    {withheld?.roles.map((role) => (
                      <label key={role} className="flex cursor-not-allowed items-center gap-1.5 text-sm text-muted-foreground">
                        <Checkbox checked={false} disabled aria-describedby="ue-withheld-roles" />
                        {role.replace("_", " ")}
                      </label>
                    ))}
                  </div>
                  {withheld && <p id="ue-withheld-roles" className="text-xs text-muted-foreground">{withheld.reason}</p>}
                </div>
              )}
              {newHrRole && <div className="empty:hidden sm:col-span-2"><WorkspacePrivateResetWarning /></div>}
            </FormSection>

            <FormSection icon={Mail} title="Contact">
              <FormField label="Email" htmlFor="ue-email">
                <Input id="ue-email" type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} />
              </FormField>
              <FormField label="Phone" htmlFor="ue-phone" hint="With the country code, e.g. +44 20 7946 0958.">
                <Input id="ue-phone" type="tel" autoComplete="off" value={form.phoneNumber} onChange={(e) => setForm({ ...form, phoneNumber: e.target.value })} placeholder="+1 415 555 2671" />
              </FormField>
              {newAddress && <div className="empty:hidden sm:col-span-2"><WorkspacePrivateResetWarning /></div>}
            </FormSection>

            {celebrationFields.data && "dateOfBirth" in celebrationFields.data && (
              <FormSection icon={Cake} title="Personal" description="Only super admins can see or change this.">
                <FormField label="Birthday" htmlFor="ue-dob" hint={celebrationFields.data.dateOfBirthLocked ? "Part of their HR profile, so it changes through an HR request." : "Colleagues see the day and month on the birthday, never the year."}>
                  <Input id="ue-dob" type="date" disabled={celebrationFields.data.dateOfBirthLocked} value={form.dateOfBirth} max={new Date().toISOString().slice(0, 10)} onChange={(e) => setForm({ ...form, dateOfBirth: e.target.value })} />
                </FormField>
                {celebrationFields.data.dateOfBirthLocked && user && (
                  <a className="text-sm font-medium text-primary underline-offset-4 hover:underline" href={`/app/people/${user.id}`}>
                    Open their HR profile
                  </a>
                )}
              </FormSection>
            )}

            <FormSection icon={Plug} title="Integrations">
              <FormField label="GitHub username" htmlFor="ue-github" hint="Lets security findings be assigned to them from CODEOWNERS.">
                <Input id="ue-github" value={form.githubUsername} onChange={(e) => setForm({ ...form, githubUsername: e.target.value })} placeholder="e.g. octocat (no @)" />
              </FormField>
            </FormSection>
          </fieldset>

          {leaveOn && (
            <FormSection icon={CalendarDays} title="Leave summary">
              <div className="sm:col-span-2">
                <LeaveProfileSummary userId={user.id} manager={user.manager} />
              </div>
            </FormSection>
          )}
        </PersonFormDialogContent>
      )}
    </Dialog>
  );
}

function changedAccountType(next: AccountType, saved: AccountType = "EMPLOYEE"): { accountType?: AccountType } {
  return next === saved ? {} : { accountType: next };
}

/** `{ [key]: value }` when the trimmed text differs from what was saved ("" clears → null), else {}. */
function changedText<K extends string>(key: K, value: string, saved: string | null | undefined): Partial<Record<K, string | null>> {
  const next = value.trim();
  return next === (saved ?? "").trim() ? {} : ({ [key]: next || null } as Partial<Record<K, string | null>>);
}

/** The person at the side of the edit dialog: photo, name, job title, GitHub, role, status, who
 *  they report to. Read-only — it shows the saved account, not the form. */
const STATUS_WORD: Record<string, string> = { ACTIVE: "Active", INACTIVE: "Inactive", PENDING_VERIFICATION: "Pending" };

function UserProfileCard({ user }: Readonly<{ user: UserRow }>) {
  const active = user.status === "ACTIVE";
  return (
    <ProfileCard
      as="div"
      lift={false}
      name={user.name}
      avatarUrl={user.avatarUrl}
      designation={user.designation}
      department={user.department}
      githubUsername={user.githubUsername}
      accent={active ? "anniversary" : "neutral"}
      badges={
        <>
          <ProfileCardBadge icon={<ShieldCheck className="h-3.5 w-3.5" aria-hidden="true" />}>{user.role.name.replace("_", " ")}</ProfileCardBadge>
          <ProfileCardBadge icon={<span className={cn("block h-2 w-2 rounded-full", active ? "bg-success" : "bg-muted-foreground")} aria-hidden="true" />}>
            {STATUS_WORD[user.status] ?? user.status}
          </ProfileCardBadge>
          <AccountTypeBadge type={user.accountType} card />
        </>
      }
      footer={
        <dl className="grid w-full min-w-0 gap-1 px-1 py-1 text-xs">
          <div className="flex min-w-0 gap-1.5">
            <dt className="shrink-0 text-muted-foreground">Email</dt>
            <dd className="min-w-0 truncate" title={user.email}>{user.email}</dd>
          </div>
          <div className="flex min-w-0 gap-1.5">
            <dt className="shrink-0 text-muted-foreground">Reports to</dt>
            <dd className="min-w-0 truncate">{user.manager?.name ?? "No manager"}</dd>
          </div>
        </dl>
      }
    />
  );
}

/* ============================== PROJECTS ============================== */
/** Same shape Tickets.tsx uses for table dates — day-level precision, no time of day. */
function formatCreatedDate(value?: string | null): string {
  if (!value) return "—";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function ProjectsPage() {
  const queryClient = useQueryClient();
  const phone = usePhoneFrame();
  const phoneUi = usePhoneProjectsUi();
  // Its own cache key: this page sees archived projects too, and sharing ["projects"] with the
  // active-only pickers would let one response masquerade as the other. Invalidations use the
  // ["projects"] prefix, which matches both.
  const projects = useQuery({ queryKey: ["projects", "admin"], queryFn: () => projectApi.list({ includeArchived: true }) });
  /** The same list this page asked for — archived included, because that is what is on screen. */
  const exportProjects = useMutation({
    // Excel only: the workbook's second sheet is what the CSV could not carry, so the CSV button
    // was one more thing to choose between for no gain. The CSV route itself stays for scripts.
    mutationFn: async (_format: "xlsx") => ({ format: "xlsx" as const, ...(await projectApi.exportXlsx({ includeArchived: true })) }),
    onSuccess: ({ blob, rows, format }) => {
      saveBlob(blob, `projects-${exportStamp()}.${format}`);
      toast.success(`Exported ${rows} ${rows === 1 ? "project" : "projects"}`, {
        description: "Two sheets: the list, and every module and submodule."
      });
    },
    onError: () => toast.error("Could not export", { description: "Try again in a moment." })
  });
  const [draft, setDraft] = useState({ code: "", name: "", description: "" });
  // Requirements Studio's "Create project from this document" hands off here rather than adding
  // a second project-creation endpoint — it just seeds this same form's own draft, once, from
  // whatever the caller navigated with. Read on mount only: this page's own state owns `draft`
  // from then on, so a later re-render (e.g. after creating one project) never re-applies it.
  const location = useLocation();
  useEffect(() => {
    const prefill = (location.state as { prefillProject?: { code?: string; name?: string; description?: string } } | null)?.prefillProject;
    if (prefill) setDraft((d) => ({ ...d, ...prefill }));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- intentionally mount-only, see comment above
  }, []);
  const [moduleDraft, setModuleDraft] = useState({ projectId: "", name: "" });
  const [submoduleDraft, setSubmoduleDraft] = useState({ moduleId: "", name: "" });
  const [pendingArchive, setPendingArchive] = useState<{ id: string; name: string } | null>(null);
  const [managingTeam, setManagingTeam] = useState<{ id: string; name: string } | null>(null);
  const [billingProject, setBillingProject] = useState<any | null>(null);
  const [editingProject, setEditingProject] = useState<{ id: string; name: string; description: string; color: string | null } | null>(null);
  /** The project whose module/submodule tree is open for renaming. Kept as an id-lookup into
   *  the live query data, so renames show in the dialog without re-opening it. */
  const [hierarchyProjectId, setHierarchyProjectId] = useState<string | null>(null);
  const [hierarchyFilter, setHierarchyFilter] = useState("");
  const setHierarchyProject = (p: any) => {
    setHierarchyFilter("");
    setHierarchyProjectId(p.id);
  };
  const hierarchyProject = (projects.data ?? []).find((p: any) => p.id === hierarchyProjectId) ?? null;
  // Ask AI page context: the project whose dialog is open (edit, team, billing or modules).
  const projectOnScreen: string | undefined = editingProject?.id ?? managingTeam?.id ?? billingProject?.id ?? hierarchyProjectId ?? undefined;
  usePublishAskContext(projectOnScreen ? { kind: "project", id: projectOnScreen } : null);
  /** Filter matches a module by its own name OR any submodule's; a matching module keeps only
   *  its matching submodules unless the module itself matched (then all stay — context intact). */
  const filteredHierarchy = useMemo(() => {
    const all = hierarchyProject?.modules ?? [];
    const term = hierarchyFilter.trim().toLowerCase();
    if (!term) return all;
    return all
      .map((m: any) => {
        const moduleHit = m.name.toLowerCase().includes(term);
        const subs = (m.submodules ?? []).filter((s: any) => s.name.toLowerCase().includes(term));
        if (moduleHit) return m;
        if (subs.length > 0) return { ...m, submodules: subs };
        return null;
      })
      .filter(Boolean);
  }, [hierarchyProject, hierarchyFilter]);

  const editProject = useMutation({
    mutationFn: (payload: { id: string; name: string; description: string; color: string | null }) =>
      projectApi.update(payload.id, { name: payload.name.trim(), description: payload.description.trim() || null, color: payload.color }),
    onSuccess: () => {
      toast.success("Project updated");
      runInBackground(queryClient.invalidateQueries({ queryKey: ["projects"] }));
      setEditingProject(null);
    },
    onError: (err: any) => toast.error("Could not update project", { description: serverMessage(err, "Try again.") })
  });

  const renameNode = useMutation({
    mutationFn: (payload: { kind: "module" | "submodule"; id: string; name: string }) =>
      payload.kind === "module" ? projectApi.renameModule(payload.id, payload.name) : projectApi.renameSubmodule(payload.id, payload.name),
    onSuccess: () => {
      toast.success("Renamed");
      runInBackground(queryClient.invalidateQueries({ queryKey: ["projects"] }));
    },
    onError: (err: any) => toast.error("Could not rename", { description: serverMessage(err, "Try again.") })
  });
  const [bulkUploadOpen, setBulkUploadOpen] = useState(false);

  const create = useMutation({
    mutationFn: projectApi.create,
    onSuccess: () => {
      toast.success("Project created");
      setDraft({ code: "", name: "", description: "" });
      runInBackground(queryClient.invalidateQueries({ queryKey: ["projects"] }));
    },
    onError: (err: any) => toast.error("Create failed", { description: serverMessage(err, "Try again.") })
  });
  // Archive/reactivate are the SAME operation with a status flipped — a project switch, not a
  // deletion. The old mutation called DELETE, which soft-deletes: the project vanished from
  // this list with no way back, while the duplicate-code error advised "reactivate it instead".
  const setProjectStatus = useMutation({
    mutationFn: (payload: { id: string; status: "ACTIVE" | "ARCHIVED" }) =>
      projectApi.update(payload.id, { status: payload.status }),
    onSuccess: (_data, payload) => {
      toast.success(payload.status === "ARCHIVED" ? "Project archived — reactivate it here anytime" : "Project reactivated");
      runInBackground(queryClient.invalidateQueries({ queryKey: ["projects"] }));
    },
    onError: (err: any) => toast.error("Could not change project status", { description: serverMessage(err, "Try again.") }),
    onSettled: () => setPendingArchive(null)
  });
  const addModule = useMutation({
    mutationFn: () => projectApi.createModule(moduleDraft.projectId, moduleDraft.name),
    onSuccess: () => {
      toast.success("Module added");
      setModuleDraft((d) => ({ ...d, name: "" }));
      runInBackground(queryClient.invalidateQueries({ queryKey: ["projects"] }));
    },
    onError: (err: any) => toast.error("Could not add module", { description: serverMessage(err, "Try again.") })
  });
  const addSubmodule = useMutation({
    mutationFn: () => projectApi.createSubmodule(submoduleDraft.moduleId, submoduleDraft.name),
    onSuccess: () => {
      toast.success("Submodule added");
      setSubmoduleDraft((d) => ({ ...d, name: "" }));
      runInBackground(queryClient.invalidateQueries({ queryKey: ["projects"] }));
    },
    onError: (err: any) => toast.error("Could not add submodule", { description: serverMessage(err, "Try again.") })
  });

  const modules = (projects.data ?? []).flatMap((p: any) =>
    p.modules.map((m: any) => ({ ...m, projectName: p.name }))
  );

  const projectColumns = useMemo<ColumnDef<any, any>[]>(
    () => [
      {
        id: "sno",
        header: "S.No",
        enableSorting: false,
        // A position, not data: it has to count from the page offset (row 1 of page 2 at 20/page
        // is 21), so it's derived from where the row sits in the CURRENT page plus that offset.
        // `row.index` can't do this — TanStack pins it to the original data array, so it ignores
        // sorting, the search filter, and paging alike.
        cell: ({ row, table }) => {
          const { pageIndex, pageSize } = table.getState().pagination;
          const positionOnPage = table.getRowModel().rows.findIndex((r) => r.id === row.id);
          return <span className="text-xs tabular-nums text-muted-foreground">{pageIndex * pageSize + positionOnPage + 1}</span>;
        }
      },
      { accessorKey: "code", header: "Code", cell: (info) => <span className="font-mono text-xs">{info.getValue()}</span> },
      {
        accessorKey: "name",
        header: "Name",
        cell: (info) => (
          <span className="inline-flex items-center gap-2 font-medium">
            <ProjectMark id={info.row.original.id} name={info.row.original.name} color={info.row.original.color} size="xs" />
            {info.getValue()}
          </span>
        )
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: (info) => <Badge variant={info.getValue() === "ACTIVE" ? "success" : "warning"}>{info.getValue() as string}</Badge>
      },
      {
        id: "hierarchy",
        accessorFn: (row: any) => row.modules?.length ?? 0,
        header: "Hierarchy",
        cell: ({ row }) => (
          // A button, not a label: the count is the door to the module/submodule editor —
          // before this, hierarchy names were create-only and a typo lived forever.
          <button
            type="button"
            className="text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
            onClick={() => setHierarchyProject(row.original)}
          >
            <Layers className="mr-1 inline h-3 w-3" />
            {row.original.modules?.length ?? 0} modules
          </button>
        )
      },
      {
        accessorKey: "createdAt",
        header: "Created",
        // Sorts on the raw ISO string the API returns, which orders identically to the instant —
        // the formatting only happens in the cell, so the display shape can change freely.
        cell: (info) => <span className="text-xs tabular-nums text-muted-foreground">{formatCreatedDate(info.getValue())}</span>
      },
      {
        id: "team",
        accessorFn: (row: any) => row.assignments?.length ?? 0,
        header: "Team",
        enableSorting: false,
        cell: ({ row }) => (
          <div className="flex -space-x-2">
            {(row.original.assignments ?? []).slice(0, 4).map((a: any) => {
              const src = fileUrl(a.user?.avatarUrl);
              return (
                <Avatar key={a.user?.id} className="h-7 w-7 ring-2 ring-background">
                  {src ? <AvatarImage src={src} alt={a.user?.name} /> : null}
                  <AvatarFallback className="text-[10px]">{initialsFor(a.user?.name)}</AvatarFallback>
                </Avatar>
              );
            })}
            {(row.original.assignments?.length ?? 0) > 4 && (
              <div className="grid h-7 w-7 place-items-center rounded-full bg-muted text-[10px] font-semibold ring-2 ring-background">
                +{row.original.assignments.length - 4}
              </div>
            )}
            {(row.original.assignments?.length ?? 0) === 0 && <span className="text-xs text-muted-foreground">No one assigned</span>}
          </div>
        )
      },
      {
        id: "actions",
        header: () => <span className="block text-right">Actions</span>,
        enableSorting: false,
        cell: ({ row }) => (
          <div className="flex flex-wrap justify-end gap-1">
            <Button
              variant="ghost"
              size="sm"
              onClick={() =>
                setEditingProject({ id: row.original.id, name: row.original.name, description: row.original.description ?? "", color: row.original.color ?? null })
              }
            >
              <Pencil className="h-3.5 w-3.5" />Edit
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setManagingTeam({ id: row.original.id, name: row.original.name })}>
              <UsersRound className="h-3.5 w-3.5" />Manage team
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setBillingProject(row.original)}>
              <DollarSign className="h-3.5 w-3.5" />Billing
            </Button>
            {row.original.status === "ACTIVE" ? (
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={() => setPendingArchive({ id: row.original.id, name: row.original.name })}
              >
                <Archive className="h-3.5 w-3.5" />Archive
              </Button>
            ) : (
              // The other half of the switch — archiving used to be a one-way door (a soft
              // delete that removed the row from this very list).
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setProjectStatus.mutate({ id: row.original.id, status: "ACTIVE" })}
              >
                <ArchiveRestore className="h-3.5 w-3.5" />Reactivate
              </Button>
            )}
          </div>
        )
      }
    ],
    []
  );

  /** New project, module and submodule: in a card on the desktop, in a sheet on a phone. */
  const forms = (
    <>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-[1fr_1.4fr_2fr_auto]">
            {/* maxLengths mirror the API schema (64/160/500) so the limit is felt while typing,
                not discovered as a rejection after clicking Create. */}
            <FieldShell label="Code"><Input value={draft.code} onChange={(e) => setDraft({ ...draft, code: e.target.value })} maxLength={64} placeholder="HICS-OPS" /></FieldShell>
            <FieldShell label="Project name"><Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} maxLength={160} placeholder="HICS Operations Platform" /></FieldShell>
            <FieldShell label="Description"><Input value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} maxLength={500} placeholder="What's this initiative for?" /></FieldShell>
            <div className="flex items-end">
              <Button className="w-full" onClick={() => create.mutate(draft)} disabled={!draft.code || !draft.name || create.isPending}>
                <Plus />Create
              </Button>
            </div>
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="grid gap-3 rounded-lg border border-dashed border-border bg-muted/30 p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Add module</p>
              <Select value={moduleDraft.projectId} onValueChange={(value) => setModuleDraft({ ...moduleDraft, projectId: value })}>
                <SelectTrigger><SelectValue placeholder="Select project" /></SelectTrigger>
                <SelectContent>
                  {projects.data?.map((p: any) => <SelectItem key={p.id} value={p.id}>{p.name}</SelectItem>)}
                </SelectContent>
              </Select>
              <Input placeholder="Module name" value={moduleDraft.name} onChange={(e) => setModuleDraft({ ...moduleDraft, name: e.target.value })} />
              <Button onClick={() => addModule.mutate()} disabled={!moduleDraft.projectId || !moduleDraft.name || addModule.isPending}>
                <Plus />Add module
              </Button>
            </div>
            <div className="grid gap-3 rounded-lg border border-dashed border-border bg-muted/30 p-4">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Add submodule</p>
              <Select value={submoduleDraft.moduleId} onValueChange={(value) => setSubmoduleDraft({ ...submoduleDraft, moduleId: value })}>
                <SelectTrigger><SelectValue placeholder="Select module" /></SelectTrigger>
                <SelectContent>
                  {modules.map((m: any) => <SelectItem key={m.id} value={m.id}>{m.projectName} / {m.name}</SelectItem>)}
                </SelectContent>
              </Select>
              <Input placeholder="Submodule name" value={submoduleDraft.name} onChange={(e) => setSubmoduleDraft({ ...submoduleDraft, name: e.target.value })} />
              <Button onClick={() => addSubmodule.mutate()} disabled={!submoduleDraft.moduleId || !submoduleDraft.name || addSubmodule.isPending}>
                <Plus />Add submodule
              </Button>
            </div>
          </div>
    </>
  );

  return (
    <Workspace title="Project Management" subtitle="Create projects, modules, submodules, and assign who can log time on each." icon={<FolderTree className="h-5 w-5" />}>
      {phone && (
        <PhoneProjects
          ui={phoneUi}
          projects={projects.data ?? []}
          loading={projects.isLoading}
          failed={projects.isError}
          onRetry={() => runInBackground(projects.refetch())}
          day={formatCreatedDate}
          forms={<div className="grid gap-4">{forms}</div>}
          onBulkUpload={() => setBulkUploadOpen(true)}
          onExport={() => exportProjects.mutate("xlsx")}
          exporting={exportProjects.isPending}
          onEdit={(p: any) => setEditingProject({ id: p.id, name: p.name, description: p.description ?? "", color: p.color ?? null })}
          onTeam={(p) => setManagingTeam({ id: p.id, name: p.name })}
          onBilling={setBillingProject}
          onModules={setHierarchyProject}
          onArchive={(p) => setPendingArchive({ id: p.id, name: p.name })}
          onReactivate={(p) => setProjectStatus.mutate({ id: p.id, status: "ACTIVE" })}
        />
      )}
      {!phone && (
        <>
      <Card>
        <CardHeader className="flex-row items-start justify-between gap-3 space-y-0">
          <div className="min-w-0">
            <CardTitle>Create a project</CardTitle>
            <CardDescription>
              Pick a short code (e.g. <span className="font-mono">HICS-OPS</span>) — it appears across reports, exports, and audit trails.
            </CardDescription>
          </div>
          <Button type="button" variant="outline" size="sm" onClick={() => setBulkUploadOpen(true)}>
            <UploadCloud className="h-3.5 w-3.5" />Bulk upload
          </Button>
        </CardHeader>
        <CardContent className="grid gap-4">{forms}</CardContent>
      </Card>

      <Card>
        <CardContent className="p-4">
          <DataTable
            columns={projectColumns}
            data={projects.data ?? []}
            isLoading={projects.isLoading}
            searchPlaceholder="Search projects..."
            emptyMessage="No projects yet."
            pageSize={20}
            toolbar={
              <div className="flex items-center gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-9"
                  disabled={exportProjects.isPending || (projects.data ?? []).length === 0}
                  onClick={() => exportProjects.mutate("xlsx")}
                  title="Download an Excel workbook: the project list, plus every module and submodule on a second sheet"
                  data-export-xlsx
                >
                  <FileSpreadsheet className={cn("h-3.5 w-3.5", exportProjects.isPending && exportProjects.variables === "xlsx" && "motion-safe:animate-pulse")} />
                  Export Excel
                </Button>
              </div>
            }
          />
        </CardContent>
      </Card>
        </>
      )}

      <ActivityTypesCard />

      <ProjectTeamDialog project={managingTeam} onClose={() => setManagingTeam(null)} />

      <ProjectBillingDialog project={billingProject} onClose={() => setBillingProject(null)} />

      <Dialog open={!!editingProject} onOpenChange={(open) => !open && setEditingProject(null)}>
        <DialogContent className="w-[calc(100vw-2rem)] max-w-md">
          <DialogHeader>
            <DialogTitle>Edit project</DialogTitle>
            <DialogDescription>
              Renaming is safe: tickets keep their existing keys and timesheets reference the project by id, so
              history follows the new name. The code stays fixed — it prefixes every ticket key ever issued.
            </DialogDescription>
          </DialogHeader>
          {editingProject && (
            <div className="grid gap-3">
              <div className="grid gap-1.5">
                <Label htmlFor="edit-project-name">Project name</Label>
                <Input
                  id="edit-project-name"
                  value={editingProject.name}
                  maxLength={160}
                  onChange={(e) => setEditingProject({ ...editingProject, name: e.target.value })}
                />
              </div>
              {/* Identity colour (V12): the mark every surface draws for this project. "Automatic" is
                  the colour derived from the id — what the project showed before a choice existed. */}
              <div className="grid gap-1.5">
                <p id="edit-project-color-label" className="text-sm font-medium">Colour</p>
                <div role="radiogroup" aria-labelledby="edit-project-color-label" className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    role="radio"
                    aria-checked={editingProject.color === null}
                    aria-label="Automatic colour"
                    title="Automatic"
                    onClick={() => setEditingProject({ ...editingProject, color: null })}
                    className={cn("grid h-[44px] min-w-[44px] place-items-center rounded-md border px-2 text-xs", editingProject.color === null ? "border-primary bg-primary/10" : "border-border")}
                  >
                    Auto
                  </button>
                  {IDENTITY_COLORS.map((c) => (
                    <button
                      key={c.id}
                      type="button"
                      role="radio"
                      aria-checked={editingProject.color === c.id}
                      aria-label={c.id}
                      title={c.id}
                      onClick={() => setEditingProject({ ...editingProject, color: c.id })}
                      className={cn("grid h-[44px] w-[44px] place-items-center rounded-md border-2 transition-transform", editingProject.color === c.id ? "border-foreground" : "border-transparent hover:scale-105")}
                    >
                      <ProjectMark id={editingProject.id} name={editingProject.name} color={c.id} size="sm" />
                    </button>
                  ))}
                </div>
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="edit-project-desc">Description</Label>
                <Input
                  id="edit-project-desc"
                  value={editingProject.description}
                  maxLength={500}
                  onChange={(e) => setEditingProject({ ...editingProject, description: e.target.value })}
                  placeholder="What's this initiative for?"
                />
              </div>
              <DialogFooter>
                <Button variant="ghost" onClick={() => setEditingProject(null)}>Cancel</Button>
                <Button
                  disabled={editingProject.name.trim().length < 2 || editProject.isPending}
                  onClick={() => editProject.mutate(editingProject)}
                >
                  Save changes
                </Button>
              </DialogFooter>
            </div>
          )}
        </DialogContent>
      </Dialog>

      <Dialog open={!!hierarchyProject} onOpenChange={(open) => !open && setHierarchyProjectId(null)}>
        {/* overflow-hidden on the PANEL + a dedicated scroll area for the LIST: the first
            version put overflow-y on the whole panel and let CSS-grid children keep their
            min-width:auto — one long submodule name then forced the pane wider than the dialog,
            clipping the left edge behind a horizontal scrollbar. Header and filter stay fixed;
            only the tree scrolls; every level carries min-w-0 so names truncate instead of
            widening anything. */}
        <DialogContent data-modules className="flex max-h-[85vh] w-[calc(100vw-2rem)] max-w-lg flex-col overflow-hidden">
          <DialogHeader>
            <DialogTitle className="truncate">Modules in {hierarchyProject?.name}</DialogTitle>
            <DialogDescription>
              {(hierarchyProject?.modules ?? []).length} modules ·{" "}
              {(hierarchyProject?.modules ?? []).reduce((n: number, m: any) => n + (m.submodules?.length ?? 0), 0)} submodules.
              Click a name's pencil to rename — timesheets reference these by id, so existing entries follow the
              new name automatically.
            </DialogDescription>
          </DialogHeader>

          {hierarchyProject && (
            <>
              {(hierarchyProject.modules ?? []).length > 6 && (
                <Input
                  value={hierarchyFilter}
                  onChange={(e) => setHierarchyFilter(e.target.value)}
                  placeholder="Filter modules and submodules…"
                  className="shrink-0"
                />
              )}

              <div className="-mr-2 min-h-0 flex-1 overflow-y-auto pr-2">
                {filteredHierarchy.length === 0 && (
                  <p className="py-4 text-sm text-muted-foreground">
                    {hierarchyFilter ? "Nothing matches that filter." : 'No modules yet — add one from the "Add module" panel.'}
                  </p>
                )}
                <div className="grid gap-2">
                  {filteredHierarchy.map((m: any) => (
                    <div key={m.id} className="min-w-0 rounded-lg border border-border p-2">
                      <RenameRow
                        name={m.name}
                        emphasis
                        pending={renameNode.isPending}
                        onRename={(name) => renameNode.mutate({ kind: "module", id: m.id, name })}
                      />
                      {(m.submodules ?? []).length > 0 && (
                        <div className="ml-2.5 mt-1 grid gap-0.5 border-l border-border pl-3">
                          {(m.submodules ?? []).map((s: any) => (
                            <RenameRow
                              key={s.id}
                              name={s.name}
                              pending={renameNode.isPending}
                              onRename={(name) => renameNode.mutate({ kind: "submodule", id: s.id, name })}
                            />
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>

      <CsvBulkUploadDialog
        open={bulkUploadOpen}
        onOpenChange={setBulkUploadOpen}
        title="Bulk upload projects"
        description="Upload a CSV to create many projects, modules, and submodules at once — one row per (project, module, submodule) combination. Safe to re-run."
        columns={BULK_PROJECT_COLUMNS}
        sampleCsv={BULK_PROJECT_SAMPLE_CSV}
        sampleFileName="timesphere-projects-sample.csv"
        validateRow={() => null}
        onUpload={(rows) =>
          projectApi.bulkCreate(
            rows.map((r) => ({
              projectCode: r.projectCode,
              projectName: r.projectName,
              moduleName: r.moduleName || undefined,
              submoduleName: r.submoduleName || undefined
            }))
          )
        }
        onUploaded={() => queryClient.invalidateQueries({ queryKey: ["projects"] })}
      />

      <AlertDialog open={!!pendingArchive} onOpenChange={(open) => !open && setPendingArchive(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Archive {pendingArchive?.name}?</AlertDialogTitle>
            <AlertDialogDescription>
              Archiving disables the project: it disappears from timesheet entry, ticket creation and every
              picker, while existing entries and history stay untouched. It remains on this page with an
              ARCHIVED badge — reactivate it here whenever you like.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => pendingArchive && setProjectStatus.mutate({ id: pendingArchive.id, status: "ARCHIVED" })}>
              Archive project
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Workspace>
  );
}

/**
 * The activity catalog behind the timesheet form's "Activity" field — add, rename, enable,
 * disable, delete.
 *
 * WHY IT LIVES ON THE PROJECTS SCREEN: this is the same kind of thing as a module or a submodule
 * — a dimension you slice logged work by — and it is administered by the same person under the
 * same `projects:manage` right. A separate page for one twelve-row list would be a nav entry
 * nobody finds.
 *
 * WHY IT EXISTS AT ALL: the `ActivityType` table has been seeded since the first migration and
 * nothing ever read it. Both apps imported a frozen twelve-item array from `@timesheet/shared`
 * instead, so a workspace whose work didn't fit those twelve words — "Incident response",
 * "Client call", "On-call" — had no way to say so short of a code change and a redeploy.
 *
 * DISABLE vs DELETE is the distinction the whole card is built around. Disabling takes an
 * activity out of the picker and leaves every entry ever logged under it readable. Deleting is
 * only offered for one that was never used, and the API refuses the rest with a count — because
 * the approvals filter and every grouped report build their options from this list, so removing
 * a name that history still contains breaks them silently.
 */
function ActivityTypesCard() {
  const queryClient = useQueryClient();
  // `all` — this screen manages them, so it has to see the disabled ones. The timesheet picker
  // calls the same endpoint without it and gets only what may still be logged against.
  const activities = useQuery({ queryKey: ["activity-types", "all"], queryFn: () => activityTypeApi.list(true) });
  const [newName, setNewName] = useState("");
  const [editing, setEditing] = useState<{ id: string; name: string } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ id: string; name: string } | null>(null);

  // Both lists move on every write: this card reads the `all` view, the timesheet form and the
  // entry-edit dialog read the active-only one.
  const refresh = () => queryClient.invalidateQueries({ queryKey: ["activity-types"] });

  const create = useMutation({
    mutationFn: () => activityTypeApi.create(newName.trim()),
    onSuccess: (row) => {
      setNewName("");
      void refresh();
      toast.success(`"${row.name}" added`, { description: "It's in the Activity picker for everyone logging time." });
    },
    onError: (err: any) => toast.error("Could not add that activity", { description: serverMessage(err, "Try again.") })
  });

  const rename = useMutation({
    mutationFn: (payload: { id: string; name: string }) => activityTypeApi.update(payload.id, { name: payload.name.trim() }),
    onSuccess: () => {
      setEditing(null);
      void refresh();
      toast.success("Renamed", { description: "Entries already logged keep the old name — they are a record of what was said at the time." });
    },
    onError: (err: any) => toast.error("Could not rename", { description: serverMessage(err, "Try again.") })
  });

  const toggle = useMutation({
    mutationFn: (payload: { id: string; isActive: boolean }) => activityTypeApi.update(payload.id, { isActive: payload.isActive }),
    onSuccess: (row) => {
      void refresh();
      toast.success(row.isActive ? `"${row.name}" is selectable again` : `"${row.name}" hidden from the picker`, {
        description: row.isActive ? undefined : "Existing entries are untouched and still readable."
      });
    },
    onError: (err: any) => toast.error("Could not change that activity", { description: serverMessage(err, "Try again.") })
  });

  const remove = useMutation({
    mutationFn: (id: string) => activityTypeApi.remove(id),
    onSuccess: () => {
      setPendingDelete(null);
      void refresh();
      toast.success("Activity deleted");
    },
    // The API's 409 carries the entry count and the advice to disable instead — surfaced verbatim
    // rather than replaced with a generic failure, because it is the actionable half.
    onError: (err: any) => toast.error("Could not delete", { description: serverMessage(err, "Try again.") })
  });

  const rows = activities.data ?? [];
  const seeded = rows.some((row) => row.seeded);
  const activeCount = rows.filter((row) => row.isActive).length;
  const duplicate = rows.some((row) => row.name.toLowerCase() === newName.trim().toLowerCase());

  return (
    <Card data-activities>
      <CardHeader className="flex flex-col gap-3 space-y-0 pb-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <CardTitle className="flex items-center gap-2 text-base">
            <Layers className="h-4 w-4 text-primary" />
            Activity types
          </CardTitle>
          <CardDescription>
            What the "Activity" dropdown offers when someone logs time. Disabling hides an activity from the
            picker without touching a single entry already logged under it.
          </CardDescription>
        </div>
        <Badge variant={activeCount > 0 ? "success" : "warning"} className="whitespace-nowrap">
          {activeCount} selectable
        </Badge>
      </CardHeader>
      <CardContent className="grid gap-4">
        {seeded && (
          <p className="rounded-md border border-dashed border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
            These are the built-in defaults — this workspace has no activity rows of its own yet. Adding one
            replaces the whole default list, so add every activity you want before people log against them.
          </p>
        )}

        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            value={newName}
            maxLength={60}
            placeholder="e.g. Incident response"
            aria-label="New activity type"
            onChange={(event) => setNewName(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && newName.trim().length >= 2 && !duplicate) create.mutate();
            }}
          />
          <Button
            className="sm:w-auto"
            disabled={newName.trim().length < 2 || duplicate || create.isPending}
            onClick={() => create.mutate()}
          >
            {create.isPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
            Add activity
          </Button>
        </div>
        {duplicate && <p className="-mt-2 text-xs text-destructive">"{newName.trim()}" already exists.</p>}

        {activities.isLoading ? (
          <Skeleton className="h-24 w-full" />
        ) : (
          // Chips, not a table: these are one short word each, and twelve of them in a table is
          // eleven rows of whitespace. Wraps naturally from a phone to a wide screen.
          <div className="flex flex-wrap gap-2">
            {rows.map((row) => (
              <div
                key={row.id}
                className={`flex items-center gap-1 rounded-full border py-1 pl-3 pr-1 text-sm ${
                  row.isActive ? "border-border bg-background" : "border-dashed border-border bg-muted/40 text-muted-foreground"
                }`}
              >
                <span className={row.isActive ? "font-medium" : "font-medium line-through"}>{row.name}</span>
                {/* A seeded placeholder has no row to edit — the controls would 404 on a `seed:`
                    id, so they are simply not offered until the workspace has real rows. */}
                {!row.seeded && (
                  <>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-muted-foreground hover:text-foreground"
                      aria-label={`Rename ${row.name}`}
                      title="Rename"
                      onClick={() => setEditing({ id: row.id, name: row.name })}
                    >
                      <Pencil className="h-3 w-3" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-muted-foreground hover:text-foreground"
                      aria-label={row.isActive ? `Disable ${row.name}` : `Enable ${row.name}`}
                      title={row.isActive ? "Disable — hides it from the picker" : "Enable — offers it again"}
                      disabled={toggle.isPending}
                      onClick={() => toggle.mutate({ id: row.id, isActive: !row.isActive })}
                    >
                      {row.isActive ? <EyeOff className="h-3 w-3" /> : <Eye className="h-3 w-3" />}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="h-7 w-7 text-muted-foreground hover:text-destructive"
                      aria-label={`Delete ${row.name}`}
                      title="Delete — only possible if nothing was ever logged under it"
                      onClick={() => setPendingDelete({ id: row.id, name: row.name })}
                    >
                      <Trash2 className="h-3 w-3" />
                    </Button>
                  </>
                )}
              </div>
            ))}
            {rows.length === 0 && <p className="text-sm text-muted-foreground">No activity types yet — add the first one above.</p>}
          </div>
        )}
      </CardContent>

      <Dialog open={!!editing} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent className="w-[calc(100vw-2rem)] max-w-md">
          <DialogHeader>
            <DialogTitle>Rename activity</DialogTitle>
            <DialogDescription>
              Entries already logged keep the name they were logged under — a timesheet is a record of what
              someone said at the time, not a live reference. From now on the picker offers the new name.
            </DialogDescription>
          </DialogHeader>
          {editing && (
            <div className="grid gap-1.5">
              <Label htmlFor="activity-rename">Name</Label>
              <Input
                id="activity-rename"
                value={editing.name}
                maxLength={60}
                autoFocus
                onChange={(event) => setEditing({ ...editing, name: event.target.value })}
                onKeyDown={(event) => {
                  if (event.key === "Enter" && editing.name.trim().length >= 2) rename.mutate(editing);
                }}
              />
            </div>
          )}
          <DialogFooter>
            <Button variant="ghost" onClick={() => setEditing(null)}>Cancel</Button>
            <Button disabled={!editing || editing.name.trim().length < 2 || rename.isPending} onClick={() => editing && rename.mutate(editing)}>
              Save name
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!pendingDelete} onOpenChange={(open) => !open && setPendingDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete "{pendingDelete?.name}"?</AlertDialogTitle>
            <AlertDialogDescription>
              This only works if nothing was ever logged under it. If any entry uses it, the server refuses and
              tells you how many — disable it instead, which takes it out of the picker and leaves the history
              readable.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={remove.isPending}
              onClick={(event) => {
                // Radix closes on action-click by default; deferring lets the 409's "12 entries
                // use this" land in a toast the user can actually read.
                event.preventDefault();
                if (pendingDelete) remove.mutate(pendingDelete.id);
              }}
            >
              Delete activity
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

/**
 * Per-project client-billing settings — the rate an approved timesheet on this project snapshots
 * (see api/src/services/billing-rate.service.ts) and the client name printed on a Verified Work
 * Attestation. Deliberately a small dialog rather than a new page: these are three optional fields
 * on an existing entity, not a new domain.
 */
function ProjectBillingDialog({ project, onClose }: { project: any | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState({
    clientName: "",
    defaultHourlyRate: "",
    billingCurrency: "",
    // Planning layer (V6). Budget lives here rather than in a new dialog because it is the same
    // conversation as the rate — what this engagement costs and what it was sold for.
    budgetAmount: "",
    budgetCurrency: "",
    budgetAlertPct: "",
    plannedStartDate: "",
    plannedEndDate: ""
  });

  // Re-seed whenever a different project is opened, so the dialog never shows stale values from
  // the previously-opened row.
  useEffect(() => {
    if (!project) return;
    setDraft({
      clientName: project.clientName ?? "",
      defaultHourlyRate: project.defaultHourlyRate != null ? String(project.defaultHourlyRate) : "",
      billingCurrency: project.billingCurrency ?? "",
      budgetAmount: project.budgetAmount != null ? String(project.budgetAmount) : "",
      budgetCurrency: project.budgetCurrency ?? "",
      budgetAlertPct: project.budgetAlertPct != null ? String(project.budgetAlertPct) : "",
      plannedStartDate: project.plannedStartDate ? String(project.plannedStartDate).slice(0, 10) : "",
      plannedEndDate: project.plannedEndDate ? String(project.plannedEndDate).slice(0, 10) : ""
    });
    // Keyed on the project IDENTITY on purpose. The rule wants `project` itself, which changes
    // reference on every refetch of the projects query — and re-running this effect would overwrite
    // whatever the admin is halfway through typing into this form with the server's copy. Seeding
    // on id is the behaviour, not an oversight.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project?.id]);

  const save = useMutation({
    mutationFn: () =>
      projectApi.update(project.id, {
        // Empty string means "clear it" — sent as null so the backend falls back to the
        // individual's own rate / the workspace default currency rather than storing "".
        clientName: draft.clientName.trim() || null,
        defaultHourlyRate: draft.defaultHourlyRate.trim() === "" ? null : Number(draft.defaultHourlyRate),
        billingCurrency: draft.billingCurrency.trim() ? draft.billingCurrency.trim().toUpperCase() : null,
        budgetAmount: draft.budgetAmount.trim() === "" ? null : Number(draft.budgetAmount),
        budgetCurrency: draft.budgetCurrency.trim() ? draft.budgetCurrency.trim().toUpperCase() : null,
        budgetAlertPct: draft.budgetAlertPct.trim() === "" ? null : Number(draft.budgetAlertPct),
        plannedStartDate: draft.plannedStartDate || null,
        plannedEndDate: draft.plannedEndDate || null
      }),
    onSuccess: () => {
      toast.success("Billing settings saved");
      runInBackground(queryClient.invalidateQueries({ queryKey: ["projects"] }));
      onClose();
    },
    onError: (err: any) => toast.error("Could not save", { description: serverMessage(err, "Try again.") })
  });

  // Deliberately !(x >= 0) rather than x < 0: Number("abc") is NaN, which fails BOTH comparisons,
  // so the negated form rejects non-numeric input while `< 0` would let it through.
  // eslint-disable-next-line sonarjs/no-inverted-boolean-check -- NaN-safe on purpose
  const rateInvalid = draft.defaultHourlyRate.trim() !== "" && !(Number(draft.defaultHourlyRate) >= 0);
  const currencyInvalid =
    (draft.billingCurrency.trim() !== "" && draft.billingCurrency.trim().length !== 3) ||
    (draft.budgetCurrency.trim() !== "" && draft.budgetCurrency.trim().length !== 3) ||
    // Refused rather than swapped: a swap guesses which of the two the author meant.
    (draft.plannedStartDate !== "" && draft.plannedEndDate !== "" && draft.plannedEndDate < draft.plannedStartDate);

  return (
    <Dialog open={Boolean(project)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[92vh] w-[min(96vw,560px)] max-w-none overflow-y-auto">
        {project && (
          <>
            <DialogHeader>
              <DialogTitle>Billing &amp; budget — {project.name}</DialogTitle>
              <DialogDescription>
                Used when a timesheet on this project is approved: the rate is frozen onto that entry so later pay changes never
                rewrite what past work cost. All three are optional.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-4">
              <FieldShell label="Client name">
                <Input
                  value={draft.clientName}
                  onChange={(e) => setDraft({ ...draft, clientName: e.target.value })}
                  placeholder="Acme Corp"
                />
              </FieldShell>
              <div className="grid gap-4 sm:grid-cols-2">
                <FieldShell label="Project hourly rate">
                  <Input
                    type="number"
                    min={0}
                    step="0.01"
                    value={draft.defaultHourlyRate}
                    onChange={(e) => setDraft({ ...draft, defaultHourlyRate: e.target.value })}
                    placeholder="Falls back to each person's rate"
                  />
                </FieldShell>
                <FieldShell label="Currency">
                  <Input
                    value={draft.billingCurrency}
                    onChange={(e) => setDraft({ ...draft, billingCurrency: e.target.value })}
                    placeholder="USD"
                    maxLength={3}
                  />
                </FieldShell>
              </div>
              <p className="text-xs text-muted-foreground">
                Leave the rate blank to bill each person at their own hourly rate. Leave currency blank to use the workspace
                default. An attestation refuses to mix currencies in one period rather than silently summing them.
              </p>

              {/* Planning layer (V6). Burn against this budget is never stored — it is summed
                  live from the rate snapshots above, so the figure here and the figure on an
                  attestation cannot drift apart. */}
              <div className="grid gap-4 border-t border-border pt-4">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Budget &amp; planned dates</p>
                <div className="grid gap-4 sm:grid-cols-3">
                  <FieldShell label="Budget">
                    <Input
                      type="number"
                      min={0}
                      step="1"
                      value={draft.budgetAmount}
                      onChange={(e) => setDraft({ ...draft, budgetAmount: e.target.value })}
                      placeholder="No budget"
                    />
                  </FieldShell>
                  <FieldShell label="Budget currency">
                    <Input
                      value={draft.budgetCurrency}
                      onChange={(e) => setDraft({ ...draft, budgetCurrency: e.target.value })}
                      placeholder="Falls back to billing"
                      maxLength={3}
                    />
                  </FieldShell>
                  <FieldShell label="Alert at %">
                    <Input
                      type="number"
                      min={1}
                      max={100}
                      value={draft.budgetAlertPct}
                      onChange={(e) => setDraft({ ...draft, budgetAlertPct: e.target.value })}
                      placeholder="80"
                    />
                  </FieldShell>
                </div>
                <FieldShell label="Planned window">
                  <DateRangePicker
                    className="w-full"
                    value={{ from: draft.plannedStartDate, to: draft.plannedEndDate }}
                    onChange={(range) => setDraft({ ...draft, plannedStartDate: range.from, plannedEndDate: range.to })}
                    placeholder="No planned window"
                  />
                </FieldShell>
                <p className="text-xs text-muted-foreground">
                  The planned window is what the portfolio compares the real schedule against — the gap between the two is
                  where a project goes wrong quietly.
                </p>
              </div>

              {project.id && <ProjectBudgetPanel projectId={project.id} />}
            </div>
            <DialogFooter>
              <Button variant="ghost" onClick={onClose}>Cancel</Button>
              <Button onClick={() => save.mutate()} disabled={save.isPending || rateInvalid || currencyInvalid}>
                <Save className="h-4 w-4" />Save
              </Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function ProjectTeamDialog({ project, onClose }: { project: { id: string; name: string } | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const users = useQuery({ queryKey: ["users"], queryFn: userApi.list, enabled: Boolean(project) });
  const assignments = useQuery({
    queryKey: ["project-assignments", project?.id],
    queryFn: () => projectApi.assignments(project!.id),
    enabled: Boolean(project)
  });
  const [filter, setFilter] = useState("");
  const [dragOverSide, setDragOverSide] = useState<"available" | "assigned" | null>(null);

  const assignedIds = useMemo(() => new Set((assignments.data ?? []).map((a) => a.userId)), [assignments.data]);
  const available = useMemo(() => {
    const list: UserRow[] = (users.data ?? []) as UserRow[];
    return list
      .filter((u) => u.status === "ACTIVE" && !assignedIds.has(u.id))
      .filter((u) => !filter.trim() || `${u.name} ${u.email}`.toLowerCase().includes(filter.toLowerCase()));
  }, [users.data, assignedIds, filter]);

  const assigned = useMemo(() => {
    return (assignments.data ?? []).map((a) => a.user);
  }, [assignments.data]);

  function invalidate() {
    runInBackground(queryClient.invalidateQueries({ queryKey: ["project-assignments", project?.id] }));
    runInBackground(queryClient.invalidateQueries({ queryKey: ["projects"] }));
  }

  const assign = useMutation({
    mutationFn: (userId: string) => projectApi.assign(project!.id, userId),
    onSuccess: () => invalidate(),
    onError: (err: any) => toast.error("Could not assign", { description: serverMessage(err, "Try again.") })
  });
  const unassign = useMutation({
    mutationFn: (userId: string) => projectApi.unassign(project!.id, userId),
    onSuccess: () => invalidate(),
    onError: (err: any) => toast.error("Could not remove", { description: serverMessage(err, "Try again.") })
  });

  function onDragStart(event: React.DragEvent<HTMLDivElement>, userId: string, from: "available" | "assigned") {
    event.dataTransfer.setData("text/plain", `${from}:${userId}`);
    event.dataTransfer.effectAllowed = "move";
  }

  function onDrop(event: React.DragEvent<HTMLDivElement>, to: "available" | "assigned") {
    event.preventDefault();
    setDragOverSide(null);
    const payload = event.dataTransfer.getData("text/plain");
    const [from, userId] = payload.split(":");
    if (!userId || from === to) return;
    if (to === "assigned") assign.mutate(userId);
    else unassign.mutate(userId);
  }

  return (
    <Dialog open={Boolean(project)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent data-team className="max-h-[92vh] w-[min(96vw,920px)] max-w-none overflow-y-auto">
        {project && (
          <>
            <DialogHeader>
              <DialogTitle>Manage team — {project.name}</DialogTitle>
              <DialogDescription>
                Drag users between the columns or click + / × to assign. Only assigned users will see this project on their timesheet form.
              </DialogDescription>
            </DialogHeader>

            <div className="grid gap-4">
              <Input
                value={filter}
                onChange={(e) => setFilter(e.target.value)}
                placeholder="Filter available users by name or email..."
              />

              <div className="grid gap-3 sm:grid-cols-2">
                {/* Available */}
                <div
                  onDragOver={(e) => { e.preventDefault(); setDragOverSide("available"); }}
                  onDragLeave={() => setDragOverSide(null)}
                  onDrop={(e) => onDrop(e, "available")}
                  className={`grid gap-1 rounded-lg border border-dashed p-2 transition ${
                    dragOverSide === "available" ? "border-primary bg-primary/5" : "border-border bg-muted/30"
                  }`}
                >
                  <p className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Available ({available.length})
                  </p>
                  <ScrollArea className="h-72">
                    <div className="grid gap-1">
                      {available.map((user) => (
                        <UserChip
                          key={user.id}
                          user={user}
                          actionLabel="Add to project"
                          actionIcon={<Plus className="h-3.5 w-3.5" />}
                          onAction={() => assign.mutate(user.id)}
                          onDragStart={(e) => onDragStart(e, user.id, "available")}
                        />
                      ))}
                      {available.length === 0 && (
                        <p className="px-2 py-6 text-center text-xs text-muted-foreground">
                          {users.isLoading ? "Loading users…" : "Everyone's already on the team."}
                        </p>
                      )}
                    </div>
                  </ScrollArea>
                </div>

                {/* Assigned */}
                <div
                  onDragOver={(e) => { e.preventDefault(); setDragOverSide("assigned"); }}
                  onDragLeave={() => setDragOverSide(null)}
                  onDrop={(e) => onDrop(e, "assigned")}
                  className={`grid gap-1 rounded-lg border border-dashed p-2 transition ${
                    dragOverSide === "assigned" ? "border-primary bg-primary/5" : "border-border bg-background"
                  }`}
                >
                  <p className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                    Assigned ({assigned.length})
                  </p>
                  <ScrollArea className="h-72">
                    <div className="grid gap-1">
                      {assigned.map((user) => (
                        <UserChip
                          key={user.id}
                          user={user}
                          actionLabel="Remove"
                          actionIcon={<X className="h-3.5 w-3.5" />}
                          variant="destructive"
                          onAction={() => unassign.mutate(user.id)}
                          onDragStart={(e) => onDragStart(e, user.id, "assigned")}
                        />
                      ))}
                      {assigned.length === 0 && (
                        <p className="px-2 py-6 text-center text-xs text-muted-foreground">No one assigned yet.</p>
                      )}
                    </div>
                  </ScrollArea>
                </div>
              </div>
            </div>

            <DialogFooter>
              <Button variant="ghost" onClick={onClose}>Done</Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function UserChip({
  user,
  actionLabel,
  actionIcon,
  variant = "primary",
  onAction,
  onDragStart
}: {
  user: ProjectAssignmentMember | UserRow;
  actionLabel: string;
  actionIcon: ReactNode;
  variant?: "primary" | "destructive";
  onAction: () => void;
  onDragStart: (event: React.DragEvent<HTMLDivElement>) => void;
}) {
  const src = fileUrl(user.avatarUrl);
  return (
    <div
      draggable
      onDragStart={onDragStart}
      className="flex cursor-grab items-center gap-2 rounded-md border border-border bg-background px-2 py-1.5 transition active:cursor-grabbing hover:border-primary/40"
    >
      <Avatar className="h-7 w-7">
        {src ? <AvatarImage src={src} alt={user.name} /> : null}
        <AvatarFallback className="text-[10px]">{initialsFor(user.name)}</AvatarFallback>
      </Avatar>
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium leading-tight">{user.name}</p>
        <p className="truncate text-xs text-muted-foreground">{user.role?.name?.replace("_", " ")} · {user.email}</p>
      </div>
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className={`h-9 w-9 ${variant === "destructive" ? "text-destructive hover:bg-destructive/10 hover:text-destructive" : "text-primary hover:bg-primary/10 hover:text-primary"}`}
        aria-label={actionLabel}
        title={actionLabel}
        onClick={onAction}
      >
        {actionIcon}
      </Button>
    </div>
  );
}

/* ============================== APPROVALS ============================== */

/**
 * Tiptap HTML in, one line of plain text out — for SEARCHING only, never for rendering (the
 * dialog and the table cell both go through `safeHtml`).
 *
 * Matching the raw string would make every entry a hit for "p", "span" or "href", which is the
 * kind of search box that teaches people not to use the search box.
 */
const htmlStripper = typeof DOMParser === "undefined" ? null : new DOMParser();
/** Memoised because TanStack re-runs an accessor on every sort, filter and render pass, and this
 *  one parses a document. Keyed on the HTML itself, which is immutable for a fetched row. */
const plainTextCache = new Map<string, string>();
function plainText(html: string | null | undefined): string {
  if (!html) return "";
  const cached = plainTextCache.get(html);
  if (cached !== undefined) return cached;
  const parsed = htmlStripper?.parseFromString(html, "text/html").body.textContent ?? html.replace(/<[^>]*>/g, " ");
  const text = parsed.replace(/\s+/g, " ").trim();
  plainTextCache.set(html, text);
  return text;
}

const APPROVAL_STATUS_VARIANT: Record<string, "success" | "warning" | "destructive" | "muted"> = {
  APPROVED: "success",
  SUBMITTED: "warning",
  DRAFT: "muted",
  REJECTED: "destructive"
};

export function ApprovalsPage() {
  const queryClient = useQueryClient();
  const phone = usePhoneFrame();
  const [rejectTarget, setRejectTarget] = useState<{ id: string; user: string } | null>(null);
  const [rejectReason, setRejectReason] = useState("");
  /** The entry whose full detail is open. On a phone the table collapses to cards and the
   *  approver taps a name to get here; on desktop it is the same door, one click on the name. */
  const [detail, setDetail] = useState<any | null>(null);
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [statusFilter, setStatusFilter] = useState<NonNullable<ApprovalQueueParams["status"]>>("SUBMITTED");
  const [projectFilter, setProjectFilter] = useState("all");
  const [activityFilter, setActivityFilter] = useState("all");
  const [range, setRange] = useState<DateRangeValue>({ from: "", to: "" });
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 250);
    return () => clearTimeout(t);
  }, [search]);

  /**
   * THE QUEUE IS FILTERED AND PAGED BY THE SERVER. It used to be `timesheetApi.list()` — the newest
   * 100 rows of every status in the workspace — filtered here in the browser, so an entry submitted
   * on Monday was off the page by Thursday while its SLA escalation mail linked here to find it. Its
   * own query key, too: it shared `["timesheets"]` with History, and the two pages wanted different
   * rows from the same cache entry. (Every decision still invalidates the `["timesheets"]` prefix,
   * which covers this key.)
   */
  const queueParams: ApprovalQueueParams = {
    status: statusFilter,
    projectId: projectFilter === "all" ? undefined : projectFilter,
    activityType: activityFilter === "all" ? undefined : activityFilter,
    from: range.from || undefined,
    to: range.to || undefined,
    search: debouncedSearch || undefined,
    page,
    pageSize
  };
  const timesheets = useQuery({
    queryKey: ["timesheets", "approval-queue", queueParams],
    queryFn: () => timesheetApi.approvalQueue(queueParams),
    placeholderData: (previous) => previous
  });

  const approve = useMutation({
    mutationFn: ({ id, faceVerificationId }: { id: string; faceVerificationId?: string }) =>
      timesheetApi.approve(id, faceVerificationId),
    onSuccess: () => {
      toast.success("Approved", { description: "Employee will receive an in-app + email confirmation." });
      runInBackground(queryClient.invalidateQueries({ queryKey: ["timesheets"] }));
      // The open detail dialog holds a snapshot taken before the decision. Leaving it up would
      // show a decided entry still offering Approve and Reject.
      setDetail(null);
    },
    onError: (err: any) => toast.error("Approval failed", { description: serverMessage(err, "Try again.") })
  });

  // Face (identity) verification on the APPROVER, when the workspace requires it — approval is
  // where hours become payable. The row is parked while the check runs. Rejection is ungated
  // (see the server-side comment in timesheet.controller.ts).
  const faceStatus = useFaceStatus();
  const [pendingApproveId, setPendingApproveId] = useState<string | null>(null);
  const requestApprove = (id: string) => {
    // Detail closes first either way: the face dialog must not open behind it, and the row's
    // snapshot is about to be stale regardless of which path the decision takes.
    setDetail(null);
    if (faceStatus.data?.requiredForApproval) {
      setPendingApproveId(id);
      return;
    }
    approve.mutate({ id });
  };

  /** Ticked SUBMITTED rows, on the page in hand. The queue is paged by the server now, so "select
   *  all" means the undecided rows ON THIS PAGE — exactly the ids the reviewer can see, which is what
   *  the bulk route is sent. A page holds at most 100, the bulk route's own limit. */
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const bulk = useBulkTimesheetDecision(selected, () => setSelected(new Set()));
  const reject = useMutation({
    mutationFn: ({ id, reason }: { id: string; reason: string }) => timesheetApi.reject(id, reason),
    onSuccess: () => {
      toast.success("Rejected with reason", { description: "The submitter has been notified." });
      runInBackground(queryClient.invalidateQueries({ queryKey: ["timesheets"] }));
      setRejectTarget(null);
      setRejectReason("");
      setDetail(null);
    },
    onError: (err: any) => toast.error("Rejection failed", { description: serverMessage(err, "Try again.") })
  });

  // Same authenticated-blob pattern as the report DownloadButton below — the route needs a
  // bearer token, which a bare <a href>/window.open can't attach.
  const downloadEvidencePack = async (timesheetId: string) => {
    try {
      const blob = await faceApi.downloadEvidencePack(timesheetId);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `identity-evidence-${timesheetId.slice(0, 8)}.json`;
      anchor.click();
      URL.revokeObjectURL(url);
      toast.success("Evidence pack downloaded");
    } catch (err: any) {
      toast.error("Could not download evidence pack", { description: serverMessage(err, "Try again.") });
    }
  };

  /** One entry's full detail as a file, so the reason for a decision can be filed alongside it.
   *  Same authenticated-blob route as the evidence pack, and the same columns the workspace-wide
   *  CSV uses — see reports/timesheets/:id/export.csv on why that sharing is deliberate. */
  const downloadEntry = async (row: any) => {
    try {
      const blob = await reportApi.downloadEntry(row.id);
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `timesheet-${String(row.workDate).slice(0, 10)}-${row.id.slice(0, 8)}.csv`;
      anchor.click();
      URL.revokeObjectURL(url);
      toast.success("Entry exported");
    } catch (err: any) {
      toast.error("Could not export this entry", { description: serverMessage(err, "Try again.") });
    }
  };

  const rows: any[] = useMemo(() => timesheets.data?.items ?? [], [timesheets.data]);
  const total = timesheets.data?.total ?? 0;
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  // Deciding everything on the last page leaves a page that no longer exists: an empty list saying "all caught up".
  useEffect(() => {
    if (timesheets.data && !timesheets.isPlaceholderData && page > lastPage) setPage(lastPage);
  }, [timesheets.data, timesheets.isPlaceholderData, page, lastPage]);
  // A filter change is a different set of rows; staying on page 4 of the old one would show page 4
  // of the new one, or nothing at all. After the step back above, so that page 1 wins.
  useEffect(() => setPage(1), [statusFilter, projectFilter, activityFilter, range.from, range.to, debouncedSearch]);
  const awaitingReview = timesheets.data?.awaitingReview;
  const facets = timesheets.data?.facets;

  // Options come from the SERVER's facets over the whole scope, not from the page in hand: with
  // real paging, a project whose rows are all on page 4 would otherwise be missing from the filter
  // that is the only way to reach them. Still only projects that occur in the queue, so no option
  // matches nothing.
  const projectOptions = facets?.projects ?? [];
  const activityOptions = facets?.activities ?? [];

  // Per-day hover counts for the range picker's calendar — computed by the server over the whole
  // scope (every status, last 120 days), so the dots describe what exists on each day, not what the
  // current filters or the current page happen to show.
  const rangeAnnotations = useMemo(() => {
    const map: CalendarDayAnnotations = {};
    for (const [day, counts] of Object.entries(facets?.days ?? {})) {
      const total = Object.values(counts).reduce((a: number, b) => a + (b ?? 0), 0);
      map[day] = {
        title: `${total} ${total === 1 ? "entry" : "entries"}`,
        rows: [
          { label: "Total", count: total, dotClassName: "bg-primary" },
          { label: "Approved", count: counts.APPROVED ?? 0, dotClassName: "bg-success" },
          { label: "Submitted", count: counts.SUBMITTED ?? 0, dotClassName: "bg-warning" },
          { label: "Draft", count: counts.DRAFT ?? 0, dotClassName: "bg-muted-foreground" },
          { label: "Rejected", count: counts.REJECTED ?? 0, dotClassName: "bg-destructive" }
        ].filter((entry) => entry.count > 0)
      };
    }
    return map;
  }, [facets?.days]);

  // Already filtered: every filter on this page is applied by the server, so the page in hand IS
  // the filtered set. (It used to be filtered here, over one capped page of the whole workspace.)
  const filtered = rows;

  const filtersActive =
    search.trim() !== "" || statusFilter !== "SUBMITTED" || projectFilter !== "all" || activityFilter !== "all" || Boolean(range.from || range.to);

  function resetFilters() {
    setSearch("");
    setStatusFilter("SUBMITTED");
    setProjectFilter("all");
    setActivityFilter("all");
    setRange({ from: "", to: "" });
  }

  // The decidable subset of the page in hand. Selection is pruned (not cleared) when a filter or
  // page change removes rows — ticks the reviewer can still see survive, ticks on rows that just
  // left the screen do not.
  const decidable = useMemo(() => filtered.filter((row) => row.status === "SUBMITTED"), [filtered]);
  useEffect(() => {
    setSelected((current) => {
      const visible = new Set(decidable.map((row) => row.id as string));
      const next = new Set([...current].filter((id) => visible.has(id)));
      return next.size === current.size ? current : next;
    });
  }, [decidable]);
  const allDecidableSelected = decidable.length > 0 && decidable.every((row) => selected.has(row.id));
  const toggleAllDecidable = () =>
    setSelected(allDecidableSelected ? new Set() : new Set(decidable.map((row) => row.id as string)));
  const toggleRowSelection = (id: string) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  const deciding = approve.isPending || reject.isPending || bulk.pending;

  const approvalColumns = useMemo<ColumnDef<any, any>[]>(
    () => [
      {
        id: "select",
        enableSorting: false,
        header: () => (
          <Checkbox
            checked={allDecidableSelected}
            disabled={decidable.length === 0}
            onCheckedChange={toggleAllDecidable}
            aria-label={`Select all ${decidable.length} undecided entries on this page`}
          />
        ),
        // Only SUBMITTED rows get a box: the bulk actions decide, and a tick on an already-decided
        // row would promise something the server rightly refuses.
        cell: ({ row }) =>
          row.original.status === "SUBMITTED" ? (
            <Checkbox
              checked={selected.has(row.original.id)}
              onCheckedChange={() => toggleRowSelection(row.original.id)}
              aria-label={`Select ${row.original.user?.name}'s entry`}
            />
          ) : null
      },
      {
        id: "sno",
        header: "S.No",
        enableSorting: false,
        // Counts from the page offset, so row 1 of page 2 at 20/page reads 21. `row.index` is
        // pinned to the original array and ignores sorting, filtering and paging alike.
        cell: ({ row, table }) => {
          const { pageIndex, pageSize } = table.getState().pagination;
          const positionOnPage = table.getRowModel().rows.findIndex((r) => r.id === row.id);
          return <span className="text-xs tabular-nums text-muted-foreground">{pageIndex * pageSize + positionOnPage + 1}</span>;
        }
      },
      {
        id: "employee",
        accessorFn: (row: any) => row.user?.name,
        header: "Employee",
        // The name is the door into the full entry. It is the only control that fits a phone
        // card, and on desktop it saves the approver reconstructing the context from six columns.
        cell: ({ row }) => (
          <button
            type="button"
            className="focus-ring max-w-48 rounded text-left phone-cell"
            onClick={() => setDetail(row.original)}
            title="Open the full entry"
          >
            <span className="block truncate font-medium underline-offset-2 hover:underline">{row.original.user?.name}</span>
            <span className="block truncate text-xs text-muted-foreground">{row.original.user?.email}</span>
          </button>
        )
      },
      {
        id: "project",
        accessorFn: (row: any) => row.project?.name,
        header: "Project / Module",
        // The module and submodule are the difference between "four hours on Apollo" and "four
        // hours on Apollo's payments importer" — the latter is a thing an approver can judge.
        // The activity rides here as a third line instead of owning a column: it's one word, and
        // a one-word column is horizontal space the Task column needs far more.
        cell: ({ row }) => (
          <div className="min-w-0">
            <p className="truncate font-medium">{row.original.project?.name}</p>
            <p className="flex items-center gap-1 truncate text-xs text-muted-foreground">
              <Layers className="h-3 w-3 shrink-0" />
              {row.original.module?.name}
              {row.original.submodule ? ` / ${row.original.submodule.name}` : ""}
            </p>
            <p className="mt-0.5 flex flex-wrap items-center gap-1">
              {row.original.activityType && <Badge variant="secondary" className="text-[10px]">{row.original.activityType}</Badge>}
              {row.original.ticket && <Badge variant="outline" className="font-mono text-[10px]">{row.original.ticket.key}</Badge>}
            </p>
          </div>
        )
      },
      {
        id: "time",
        accessorFn: (row: any) => row.workDate,
        header: "When",
        // Date, clock span and hours stacked in ONE narrow column — they answer a single
        // question ("when, and how long?") and answering it across three columns was a third of
        // the table's width.
        cell: ({ row }) => (
          <div className="whitespace-nowrap">
            <p className="text-muted-foreground">{String(row.original.workDate).slice(0, 10)}</p>
            <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
              <Clock className="h-3 w-3" />
              {row.original.startTime} → {row.original.endTime}
            </span>
            <p className="font-semibold tabular-nums">{Number(row.original.totalHours).toFixed(2)}h</p>
          </div>
        )
      },
      {
        id: "task",
        accessorFn: (row: any) => plainText(row.taskDescription),
        header: "Task",
        enableSorting: false,
        cell: ({ row }) => (
          <div className="max-w-xs">
            <div className="flex items-start gap-1 text-foreground/80">
              <FileText className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <div className="prose-sm line-clamp-2" dangerouslySetInnerHTML={safeHtml(row.original.taskDescription)} />
            </div>
            {/* Notes only when there are notes — an always-present "Notes: —" trains the eye to
                skip the row, which is the opposite of what a note is for. */}
            {plainText(row.original.notes) ? (
              <p className="mt-1 line-clamp-1 text-xs text-muted-foreground">
                <StickyNote className="mr-1 inline h-3 w-3" />
                {plainText(row.original.notes)}
              </p>
            ) : null}
            {row.original.attachments?.length ? (
              <p className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground">
                <Paperclip className="h-3 w-3" />
                {row.original.attachments.length} attachment(s)
              </p>
            ) : null}
            {row.original.reviewSignals === null && <p className="mt-1.5 text-xs text-muted-foreground">{NOT_CHECKED}</p>}
            {/* The approver brief: facts worth a second look, never a decision (approval-signals.service.ts). */}
            {row.original.reviewSignals?.length ? (
              <ul className="mt-1.5 flex flex-wrap gap-1" aria-label="Worth a look">
                {row.original.reviewSignals.map((signal: { code: string; label: string }) => (
                  <li key={signal.code}>
                    <Badge variant="warning" className="gap-1">
                      <AlertTriangle className="h-3 w-3" aria-hidden />
                      {signal.label}
                    </Badge>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        )
      },
      {
        accessorKey: "status",
        header: "Status",
        // Status and identity stacked: both are one badge answering "what state is this in?",
        // and each owning a column was two more reasons to scroll sideways. Last-updated left
        // the table entirely — it lives in the detail dialog, where a timestamp is read rather
        // than scanned. Same for the two download actions: the name is already the door to the
        // full entry, and that is where filing/evidence downloads belong.
        cell: ({ row }) => (
          <div className="grid justify-items-start gap-1">
            <Badge variant={APPROVAL_STATUS_VARIANT[row.original.status as string] ?? "muted"}>{row.original.status}</Badge>
            {row.original.identityVerified ? (
              <Badge
                variant="success"
                title={row.original.identityVerifiedAt ? `Face check passed ${new Date(row.original.identityVerifiedAt).toLocaleString()}` : undefined}
              >
                <ShieldCheck className="mr-1 h-3 w-3" />Verified
              </Badge>
            ) : row.original.identityVerificationApplies ? (
              <Badge variant="outline" title="This person is covered by face verification, but this entry carries no identity check (it may predate the policy).">
                Unverified
              </Badge>
            ) : null}
          </div>
        )
      },
      {
        id: "decision",
        header: () => <span className="block text-right">Decision</span>,
        enableSorting: false,
        cell: ({ row }) => (
          <div className="flex justify-end gap-2">
            {/* Only a SUBMITTED entry is awaiting a decision. With the status filter widened past
                the queue, offering Approve on an already-approved row would be a button that can
                only fail — the API refuses anything but SUBMITTED for the same reason. */}
            {/* Disabled while ANY decision is in flight: a second click used to send a second
                request, and before the server refused the loser that meant two approval mails. */}
            {row.original.status === "SUBMITTED" ? (
              <>
                <Button variant="success" size="sm" disabled={deciding} onClick={() => requestApprove(row.original.id)}>
                  <Check className="h-4 w-4" />Approve
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={deciding}
                  onClick={() => setRejectTarget({ id: row.original.id, user: row.original.user?.name })}
                >
                  <ShieldX className="h-4 w-4" />Reject
                </Button>
              </>
            ) : null}
          </div>
        )
      }
    ],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- requestApprove closes over stable refs
    [approve, faceStatus.data?.requiredForApproval, selected, decidable, allDecidableSelected, deciding]
  );

  return (
    <Workspace title="Timesheet Approvals" subtitle="Review submitted work logs with attachments and audit-friendly actions." icon={<Check className="h-5 w-5" />}>
      {phone && (
        <PhoneTimesheetApprovals
          search={search}
          onSearch={setSearch}
          status={statusFilter}
          onStatus={setStatusFilter}
          awaiting={awaitingReview}
          project={projectFilter}
          onProject={setProjectFilter}
          projects={projectOptions}
          activity={activityFilter}
          onActivity={setActivityFilter}
          activities={activityOptions}
          range={range}
          onRange={setRange}
          days={rangeAnnotations}
          filtersActive={filtersActive}
          onReset={resetFilters}
          rows={filtered}
          loading={timesheets.isLoading}
          failed={timesheets.isError && !timesheets.data}
          onRetry={() => runInBackground(timesheets.refetch())}
          selected={selected}
          onToggle={toggleRowSelection}
          onSelect={(ids) => setSelected(new Set(ids))}
          onOpen={setDetail}
          busy={deciding}
          onApprove={() => bulk.approve([...selected])}
          onReject={bulk.reject}
          page={page}
          pageSize={pageSize}
          total={total}
          onPage={setPage}
          onPageSize={(n) => {
            setPageSize(n);
            setPage(1);
          }}
        />
      )}

      {!phone && (
        <>
      <Card>
        <CardHeader className="flex-row items-center justify-between space-y-0 pb-3">
          <CardTitle className="flex items-center gap-2 text-base">
            <Filter className="h-4 w-4" /> Filters
          </CardTitle>
          <Button variant="ghost" size="sm" disabled={!filtersActive} onClick={resetFilters}>
            <RotateCcw className="h-3.5 w-3.5" />Reset
          </Button>
        </CardHeader>
        <CardContent>
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
            <div className="grid gap-1.5 sm:col-span-2 xl:col-span-1">
              <Label htmlFor="approval-search">Search</Label>
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                <Input
                  id="approval-search"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder="Name, email or task…"
                  className="pl-9"
                />
              </div>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="approval-status">Status</Label>
              {/* Defaults to SUBMITTED so the page opens on the queue it has always shown.
                  Widening it is how an approver checks what they decided last week. */}
              <Select value={statusFilter} onValueChange={(value) => setStatusFilter(value as typeof statusFilter)}>
                <SelectTrigger id="approval-status"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {/* The count is the server's — SUBMITTED, not yours, within your approval scope —
                      the same figure the Inbox brief and the reports summary show. */}
                  <SelectItem value="SUBMITTED">
                    Awaiting decision{awaitingReview === undefined ? "" : ` (${awaitingReview})`}
                  </SelectItem>
                  <SelectItem value="APPROVED">Approved</SelectItem>
                  <SelectItem value="REJECTED">Rejected</SelectItem>
                  <SelectItem value="DRAFT">Draft</SelectItem>
                  <SelectItem value="ALL">All statuses</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="approval-project">Project</Label>
              <Select value={projectFilter} onValueChange={setProjectFilter}>
                <SelectTrigger id="approval-project"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All projects</SelectItem>
                  {projectOptions.map((project) => (
                    <SelectItem key={project.id} value={project.id}>{project.name}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="approval-activity">Activity</Label>
              <Select value={activityFilter} onValueChange={setActivityFilter}>
                <SelectTrigger id="approval-activity"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">All activities</SelectItem>
                  {activityOptions.map((activity) => (
                    <SelectItem key={activity} value={activity}>{activity}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="approval-range">Work date</Label>
              <DateRangePicker
                id="approval-range"
                value={range}
                onChange={setRange}
                placeholder="All time"
                className="w-full"
                dayAnnotations={rangeAnnotations}
              />
            </div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="p-4">
          {/* The bulk bar. Selection is the undecided rows on the page in hand — the exact ids the
              reviewer can see — and a page never exceeds the bulk route's 100-row limit. */}
          {selected.size > 0 && (
            <div className="mb-3 flex flex-wrap items-center gap-2 rounded-lg border border-primary/30 bg-primary/5 p-2.5">
              <p className="text-sm">
                <strong>{selected.size}</strong> of {decidable.length} undecided entr{decidable.length === 1 ? "y" : "ies"} on this page selected
              </p>
              <div className="ml-auto flex items-center gap-2">
                <Button size="sm" variant="success" disabled={bulk.pending} onClick={() => bulk.approve([...selected])}>
                  {bulk.pending ? <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" /> : <Check className="mr-1.5 h-4 w-4" />}
                  Approve {selected.size}
                </Button>
                <Button size="sm" variant="outline" disabled={bulk.pending} onClick={bulk.reject}>
                  <ShieldX className="mr-1.5 h-4 w-4" />
                  Reject {selected.size}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => setSelected(new Set())}>
                  Clear
                </Button>
              </div>
            </div>
          )}
          {/* The table's own pager is off: the server pages, and TablePager below states the
              server's total. Two pagers describing different sets would be worse than one. */}
          <DataTable
            columns={approvalColumns}
            data={filtered}
            isLoading={timesheets.isLoading}
            enableSearch={false}
            enablePagination={false}
            emptyMessage={filtersActive ? "No entries match the current filters." : "Nothing pending — you're all caught up."}
          />
          <TablePager
            page={page}
            pageSize={pageSize}
            total={total}
            sizes={[25, 50, 100]}
            onPage={setPage}
            onPageSize={(n) => {
              setPageSize(n);
              setPage(1);
            }}
          />
        </CardContent>
      </Card>
        </>
      )}

      {/*
        The full entry, in one readable column — the phone's only view of it, and on desktop the
        one place the task text is not clamped.

        THIS USED TO BE A BESPOKE READ-ONLY DIALOG living in this file, and it had one hole worth
        naming: attachments appeared as "2 file(s)", a count with nothing to click. An approver was
        being asked to sign off hours on the strength of evidence the screen could see and they
        could not. It is now the SHARED `TimesheetEntryDialog` that History and the dashboard's
        day timeline also open — the files download, the reviewer is named, and a manager can
        correct a wrong module without a rejection round-trip. Approve/Reject stay here, passed in,
        because deciding is this page's job and no other caller's.
      */}
      <TimesheetEntryDialog
        entryId={detail?.id ?? null}
        initialEntry={detail}
        onClose={() => setDetail(null)}
        onApprove={(entry) => requestApprove(entry.id)}
        onReject={(entry) => {
          // Closed first: the reject dialog owns the screen from here, and two stacked dialogs
          // leave no obvious way back on a phone.
          setRejectTarget({ id: entry.id, user: entry.user?.name ?? "this entry" });
          setDetail(null);
        }}
        footerExtras={(entry) => (
          <>
            <Button variant="outline" onClick={() => downloadEntry(entry)}>
              <Download className="h-4 w-4" />Download
            </Button>
            {/* A download belongs where the entry is read in full — it was one of the columns
                forcing the table to side-scroll. */}
            {entry.identityVerified ? (
              <Button variant="outline" onClick={() => downloadEvidencePack(entry.id)}>
                <ShieldCheck className="h-4 w-4" />Evidence pack
              </Button>
            ) : null}
          </>
        )}
      />

      <Dialog open={!!rejectTarget} onOpenChange={(open) => { if (!open) { setRejectTarget(null); setRejectReason(""); } }}>
        <DialogContent className="w-[min(95vw,520px)] max-w-none">
          <DialogHeader>
            <DialogTitle>Reject {rejectTarget?.user}'s timesheet</DialogTitle>
            <DialogDescription>Provide a clear reason — it's shown to the employee and recorded in the audit log.</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="reject-reason">Rejection reason</Label>
            <Textarea
              id="reject-reason"
              rows={4}
              value={rejectReason}
              onChange={(event) => setRejectReason(event.target.value)}
              placeholder="e.g. Activity should be 'Bug Fixing' rather than 'Development' for this ticket."
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setRejectTarget(null); setRejectReason(""); }}>Cancel</Button>
            <Button
              variant="destructive"
              disabled={rejectReason.trim().length < 5 || reject.isPending}
              onClick={() => rejectTarget && reject.mutate({ id: rejectTarget.id, reason: rejectReason.trim() })}
            >
              <ShieldX className="h-4 w-4" />Confirm rejection
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <FaceVerificationDialog
        open={pendingApproveId !== null}
        onOpenChange={(open) => !open && setPendingApproveId(null)}
        context="APPROVAL"
        actionLabel="approve this timesheet"
        onVerified={(verificationId) => {
          const id = pendingApproveId;
          setPendingApproveId(null);
          if (id) approve.mutate({ id, faceVerificationId: verificationId });
        }}
      />

      {bulk.dialogs}
    </Workspace>
  );
}

/* ============================== REPORTS ============================== */
export function ReportsPage() {
  const phone = usePhoneFrame();
  const report = useOpenReport();
  const hasAttendance = useHasAttendanceSummary(phone);
  const onList = !phone || report.open === null;
  const part = { phone, open: report.open };
  // Two minutes, not thirty seconds: these are dozens of aggregate queries whose figures move on the
  // scale of hours. React Query already pauses an interval while the tab is hidden.
  const analytics = useQuery({ queryKey: ["admin-summary"], queryFn: () => reportApi.admin(), refetchInterval: 120_000, refetchIntervalInBackground: false });
  const ticketAnalytics = useQuery({ queryKey: ["ticket-summary"], queryFn: reportApi.tickets, refetchInterval: 120_000, refetchIntervalInBackground: false });
  // Top 10 by hours plus one "Other" bar: 60 projects made the old per-project axis unreadable.
  // The full list stays one click away in the chart's Table view.
  const projectRank = topNWithOther(
    (analytics.data?.byProject ?? []).map((row) => ({ label: String(row.project ?? "—"), value: Number(row._sum?.totalHours ?? 0) })),
    10,
    "project"
  );
  // Fixed severity order, not API order, so the bars read the same on every load; a priority with no
  // tickets keeps its row at zero instead of vanishing.
  const priorityData = inFixedOrder(
    (ticketAnalytics.data?.byPriority ?? []).map((row) => ({ label: row.priority, value: row._count })),
    ["CRITICAL", "HIGH", "MEDIUM", "LOW"]
  );
  // "now" tiles carry no delta; period tiles carry a printed comparison; a failed load is a dash —
  // see lib/admin-tiles.ts for why each of the old "vs yesterday" badges was wrong.
  const summaryTiles = reportsAdminTiles(analytics.data);
  const ticketTiles = reportsTicketTiles(ticketAnalytics.data);

  return (
    <Workspace title="Reports & Exports" subtitle="Download operational reports and inspect utilization analytics." icon={<FileSpreadsheet className="h-5 w-5" />}>
      {onList && (
      <div data-tour="reports-exports" className="grid grid-cols-2 gap-2.5 sm:gap-3 md:grid-cols-3 xl:grid-cols-6">
        {summaryTiles.map((tile) => (
          <StatCard key={tile.label} label={tile.label} value={tile.value} tone={tile.tone} trend={tile.trend} trendLabel={tile.trendLabel} hint={tile.hint} />
        ))}
      </div>
      )}
      {phone && <PhoneReports open={report.open} onShow={report.show} attendance={hasAttendance} />}
      {analytics.isError && !analytics.data && <QueryError what="the workspace summary" onRetry={() => analytics.refetch()} compact />}
      {/* The report leads: the point is usually a question ("where did Apollo's hours go?"), and
          answering it on screen means most people never need the download at all. */}
      <ReportPart {...part} id="timesheets"><TimesheetReportPanel /></ReportPart>

      {/* Sits under the report because it answers the follow-up question. The report says where
          the hours went; this says whether that was a reasonable amount of them. */}
      <ReportPart {...part} id="analytics"><TimesheetAnalyticsPanel /></ReportPart>

      {/* 7.0.0: only with Attendance or Leave on and in the plan; renders nothing otherwise. */}
      <ReportPart {...part} id="attendance"><AttendanceLeaveSummary /></ReportPart>

      <ReportPart {...part} id="projects">
      <Card>
        <CardHeader className="flex-col items-start justify-between gap-3 space-y-0 sm:flex-row sm:items-center">
          <div>
            <CardTitle>Project hours</CardTitle>
            <CardDescription>
              Logged hours (submitted and approved) per project, across the workspace and all time — drill into a project
              from the table view.
            </CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <RankedBars
            bars={projectRank.bars}
            tableRows={projectRank.all}
            ariaLabel={"Logged hours per project, top " + projectRank.bars.length + " bars: " + projectRank.bars.map((p) => p.label + " " + formatHours(p.value)).join(", ") + "."}
            formatValue={formatHours}
            labelHeading="Project"
            valueHeading="Logged hours"
          />
        </CardContent>
      </Card>
      </ReportPart>

      <ReportPart {...part} id="tickets">

      <div className="grid grid-cols-2 gap-2.5 sm:gap-3 md:grid-cols-4">
        {ticketTiles.map((tile) => (
          <StatCard key={tile.label} label={tile.label} value={tile.value} tone={tile.tone} trend={tile.trend} trendLabel={tile.trendLabel} hint={tile.hint} />
        ))}
      </div>
      {ticketAnalytics.isError && !ticketAnalytics.data && <QueryError what="the ticket summary" onRetry={() => ticketAnalytics.refetch()} compact />}
      <Card>
        <CardHeader>
          <CardTitle>Tickets by priority</CardTitle>
          <CardDescription>Every ticket in the workspace, open and closed, by priority — critical first.</CardDescription>
        </CardHeader>
        <CardContent>
          <RankedBars
            bars={priorityData}
            ariaLabel={"Tickets by priority: " + priorityData.map((p) => p.label + " " + formatNumber(p.value)).join(", ") + "."}
            formatValue={formatNumber}
            labelHeading="Priority"
            valueHeading="Tickets"
          />
        </CardContent>
      </Card>
      </ReportPart>
      <ReportPart {...part} id="status"><StatusReportCard /></ReportPart>
      <ReportPart {...part} id="attestations"><AttestationsCard /></ReportPart>
    </Workspace>
  );
}

/** First day of the current month / today, as YYYY-MM-DD — the default attestation period, since
 *  a monthly billing cycle is the common case. */
function defaultPeriod(): { start: string; end: string } {
  const now = new Date();
  const first = new Date(now.getFullYear(), now.getMonth(), 1);
  const fmt = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  return { start: fmt(first), end: fmt(now) };
}

/**
 * Verified Work Attestation — issue a client-facing artifact proving approved hours map to real
 * tickets, done by identity-verified people, approved by a named manager, at a frozen rate.
 * See api/src/services/attestation.service.ts.
 *
 * Follows StatusReportCard's convention for the disabled case: a 403 because the workspace hasn't
 * enabled the feature is shown as a friendly inline note, not an error toast — "not turned on
 * yet" isn't a failure.
 */
function AttestationsCard() {
  const queryClient = useQueryClient();
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => projectApi.list() });
  // Radix's Select reserves the empty string for "nothing selected", so all-projects needs a real
  // sentinel value; it is translated back to "" at the API boundary, where the server reads an
  // empty projectId as the portfolio request.
  const ALL_PROJECTS = "__all__";
  const [projectId, setProjectId] = useState(ALL_PROJECTS);
  const [period, setPeriod] = useState(defaultPeriod);
  const [preview, setPreview] = useState<AttestationPayload | null>(null);
  const [disabled, setDisabled] = useState(false);
  const [voiding, setVoiding] = useState<AttestationRow | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [sharing, setSharing] = useState<AttestationRow | null>(null);

  const issued = useQuery({
    queryKey: ["attestations", projectId],
    queryFn: () => attestationApi.list(projectId),
    enabled: Boolean(projectId) && !disabled
  });

  function handleGateError(err: any, fallbackTitle: string) {
    if (err?.response?.status === 403) {
      setDisabled(true);
      return;
    }
    toast.error(fallbackTitle, { description: serverMessage(err, "Try again.") });
  }

  const runPreview = useMutation({
    mutationFn: () => attestationApi.preview({ projectId, periodStart: period.start, periodEnd: period.end }),
    onSuccess: (data) => {
      setPreview(data.payload);
      setDisabled(false);
    },
    onError: (err: any) => handleGateError(err, "Couldn't build the preview")
  });

  const issue = useMutation({
    mutationFn: () => attestationApi.issue({ projectId, periodStart: period.start, periodEnd: period.end }),
    onSuccess: (row) => {
      toast.success(`Attestation ${row.reference} issued`);
      setPreview(null);
      runInBackground(queryClient.invalidateQueries({ queryKey: ["attestations", projectId] }));
    },
    onError: (err: any) => handleGateError(err, "Couldn't issue the attestation")
  });

  const voidMutation = useMutation({
    mutationFn: () => attestationApi.void(voiding!.id, voidReason.trim()),
    onSuccess: () => {
      toast.success("Attestation voided");
      setVoiding(null);
      setVoidReason("");
      runInBackground(queryClient.invalidateQueries({ queryKey: ["attestations", projectId] }));
    },
    onError: (err: any) => toast.error("Couldn't void it", { description: serverMessage(err, "Try again.") })
  });

  // Authenticated blob download — the access token is in memory only, so a bare <a href> would
  // hit the route unauthenticated. Same pattern as DownloadButton below.
  async function download(row: AttestationRow, kind: "json" | "pdf") {
    setDownloadingId(`${row.id}:${kind}`);
    try {
      const blob = kind === "pdf" ? await attestationApi.downloadPdf(row.id) : await attestationApi.downloadJson(row.id);
      const url = URL.createObjectURL(blob as Blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `attestation-${row.reference}.${kind}`;
      anchor.click();
      URL.revokeObjectURL(url);
    } catch (err: any) {
      toast.error("Download failed", { description: serverMessage(err, "Try again.") });
    } finally {
      setDownloadingId(null);
    }
  }

  const canRun = Boolean(projectId) && Boolean(period.start) && Boolean(period.end);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <FileText className="h-4 w-4 text-primary" />
          Verified work attestation
        </CardTitle>
        <CardDescription>
          A client-facing record that approved hours map to real tickets, done by identity-verified people and approved by a named
          manager, priced at the rate frozen when each entry was approved.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        {disabled && (
          <p className="rounded-md border border-dashed border-border bg-muted/30 p-3 text-sm text-muted-foreground">
            Attestations are off for this workspace. A super admin can turn them on under Workspace Settings → Ticketing.
          </p>
        )}

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-[2fr_1fr_1fr_auto]">
          <div className="grid gap-1.5">
            <Label>Project</Label>
            <Select value={projectId} onValueChange={(v) => { setProjectId(v); setPreview(null); }}>
              <SelectTrigger><SelectValue placeholder="Select a project" /></SelectTrigger>
              <SelectContent>
                {(projects.data ?? []).map((p: any) => (
                  <SelectItem key={p.id} value={p.id}>{p.code} — {p.name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5 sm:col-span-2">
            <Label htmlFor="attestation-period">Period</Label>
            {/* An attestation is a client-facing document about a specific period, so an unbounded
                range is not a meaningful choice here. */}
            <DateRangePicker
              id="attestation-period"
              className="w-full"
              value={{ from: period.start, to: period.end }}
              onChange={(range) => { setPeriod({ start: range.from, end: range.to }); setPreview(null); }}
              allowAllTime={false}
            />
          </div>
          <div className="flex items-end">
            <Button className="w-full" variant="outline" onClick={() => runPreview.mutate()} disabled={!canRun || runPreview.isPending}>
              {runPreview.isPending ? "Building…" : "Preview"}
            </Button>
          </div>
        </div>

        {preview && (
          <div className="grid gap-3 rounded-lg border border-primary/30 bg-primary/5 p-4">
            <div className="grid grid-cols-2 gap-2.5 sm:gap-3 md:grid-cols-4">
              <div>
                <p className="text-xs uppercase text-muted-foreground">Approved entries</p>
                <p className="text-xl font-black">{preview.summary.entryCount}</p>
              </div>
              <div>
                <p className="text-xs uppercase text-muted-foreground">Total hours</p>
                <p className="text-xl font-black">{preview.summary.totalHours.toFixed(2)}</p>
              </div>
              <div>
                <p className="text-xs uppercase text-muted-foreground">Amount</p>
                <p className="text-xl font-black">{preview.summary.totalAmount.toFixed(2)} {preview.attestation.currency}</p>
              </div>
              <div>
                <p className="text-xs uppercase text-muted-foreground">Identity verified</p>
                <p className="text-xl font-black">{preview.summary.identityVerifiedEntries}/{preview.summary.entryCount}</p>
              </div>
            </div>
            {preview.caveats.length > 0 && (
              <ul className="grid gap-1 text-xs text-muted-foreground">
                {preview.caveats.map((c, i) => <li key={i}>• {c}</li>)}
              </ul>
            )}
            <div className="flex flex-wrap gap-2">
              <Button size="sm" onClick={() => issue.mutate()} disabled={issue.isPending || preview.summary.entryCount === 0}>
                <Check className="h-3.5 w-3.5" />Issue attestation
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setPreview(null)}>Discard preview</Button>
            </div>
            {preview.summary.entryCount === 0 && (
              <p className="text-xs text-muted-foreground">Nothing approved in this period — there's nothing to attest to yet.</p>
            )}
          </div>
        )}

        {projectId && !disabled && (
          <div className="grid gap-1.5">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Issued attestations</p>
            {issued.isLoading && <Skeleton className="h-16 w-full" />}
            {!issued.isLoading && (issued.data ?? []).length === 0 && (
              <p className="py-3 text-sm text-muted-foreground">None issued for this project yet.</p>
            )}
            {(issued.data ?? []).map((row) => (
              <div key={row.id} className="flex flex-wrap items-center gap-2 rounded-md border border-border px-3 py-2 text-sm">
                <Badge variant={row.status === "VOID" ? "muted" : "success"}>{row.status}</Badge>
                <span className="font-mono text-xs">{row.reference}</span>
                <span className="text-muted-foreground">
                  {row.periodStart.slice(0, 10)} → {row.periodEnd.slice(0, 10)} · {row.totalHours.toFixed(2)}h ·{" "}
                  {row.totalAmount.toFixed(2)} {row.currency}
                </span>
                <div className="ml-auto flex flex-wrap gap-1">
                  <Button size="sm" variant="ghost" disabled={downloadingId === `${row.id}:pdf`} onClick={() => download(row, "pdf")}>
                    <Download className="h-3.5 w-3.5" />PDF
                  </Button>
                  <Button size="sm" variant="ghost" disabled={downloadingId === `${row.id}:json`} onClick={() => download(row, "json")}>
                    <Download className="h-3.5 w-3.5" />JSON
                  </Button>
                  {row.status === "ISSUED" && (
                    <>
                      <Button size="sm" variant="ghost" onClick={() => setSharing(row)}>
                        <Share2 className="h-3.5 w-3.5" />Share
                      </Button>
                      <Button size="sm" variant="ghost" className="text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={() => setVoiding(row)}>
                        Void
                      </Button>
                    </>
                  )}
                </div>
                {row.voidReason && <p className="w-full text-xs text-muted-foreground">Voided: {row.voidReason}</p>}
              </div>
            ))}
          </div>
        )}
      </CardContent>

      <AttestationShareDialog attestation={sharing} onClose={() => setSharing(null)} />

      <Dialog open={Boolean(voiding)} onOpenChange={(open) => { if (!open) { setVoiding(null); setVoidReason(""); } }}>
        <DialogContent className="w-[min(96vw,480px)] max-w-none">
          <DialogHeader>
            <DialogTitle>Void {voiding?.reference}</DialogTitle>
            <DialogDescription>
              The record is kept, not deleted — a client may already hold a copy, so why it was withdrawn is itself part of the
              audit trail. Issue a replacement afterwards if the work still needs attesting.
            </DialogDescription>
          </DialogHeader>
          <FieldShell label="Reason">
            <Input value={voidReason} onChange={(e) => setVoidReason(e.target.value)} placeholder="e.g. superseded by a corrected period" />
          </FieldShell>
          <DialogFooter>
            <Button variant="ghost" onClick={() => { setVoiding(null); setVoidReason(""); }}>Cancel</Button>
            <Button
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={voidReason.trim().length < 3 || voidMutation.isPending}
              onClick={() => voidMutation.mutate()}
            >
              Void attestation
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

/** On-demand AI stakeholder update for one project — see ai.service.ts#generateStatusReport.
 *  Silently omitted if the workspace hasn't turned the feature on (403 from the endpoint is
 *  shown as a friendly inline message instead of a toast, since "not enabled yet" isn't really
 *  an error). */
/**
 * Mint / revoke public share links for one attestation — the "client verifies it without an
 * account" path. SUPER_ADMIN-only server-side and additionally gated on a separate workspace
 * toggle, so a non-super-admin or a workspace with sharing off gets a friendly inline note rather
 * than an error toast (same convention as StatusReportCard's 403 handling).
 */
function AttestationShareDialog({ attestation, onClose }: { attestation: AttestationRow | null; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [scope, setScope] = useState<"SUMMARY" | "FULL">("SUMMARY");
  const [expiresInDays, setExpiresInDays] = useState("30");
  const [minted, setMinted] = useState<{ token: string; expiresAt: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [disabled, setDisabled] = useState(false);

  const links = useQuery({
    queryKey: ["attestation-shares", attestation?.id],
    queryFn: () => attestationApi.shares.list(attestation!.id),
    enabled: Boolean(attestation) && !disabled
  });

  const create = useMutation({
    mutationFn: () => attestationApi.shares.create(attestation!.id, { scope, expiresInDays: Number(expiresInDays) }),
    onSuccess: (data) => {
      setMinted({ token: data.token, expiresAt: data.expiresAt });
      runInBackground(queryClient.invalidateQueries({ queryKey: ["attestation-shares", attestation?.id] }));
    },
    onError: (err: any) => {
      if (err?.response?.status === 403) {
        setDisabled(true);
        return;
      }
      toast.error("Couldn't create the link", { description: serverMessage(err, "Try again.") });
    }
  });

  const revoke = useMutation({
    mutationFn: (linkId: string) => attestationApi.shares.revoke(attestation!.id, linkId),
    onSuccess: () => {
      toast.success("Link revoked");
      runInBackground(queryClient.invalidateQueries({ queryKey: ["attestation-shares", attestation?.id] }));
    },
    onError: (err: any) => toast.error("Couldn't revoke", { description: serverMessage(err, "Try again.") })
  });

  const shareUrl = minted ? `${window.location.origin}/shared/attestation/${minted.token}` : "";

  function close() {
    setMinted(null);
    setCopied(false);
    onClose();
  }

  return (
    <Dialog open={Boolean(attestation)} onOpenChange={(open) => !open && close()}>
      <DialogContent className="max-h-[92vh] w-[min(96vw,620px)] max-w-none overflow-y-auto">
        {attestation && (
          <>
            <DialogHeader>
              <DialogTitle>Share {attestation.reference}</DialogTitle>
              <DialogDescription>
                Creates an expiring, revocable public link so a client can verify this attestation without a TimeSphere account.
              </DialogDescription>
            </DialogHeader>

            {disabled && (
              <p className="rounded-md border border-dashed border-border bg-muted/30 p-3 text-sm text-muted-foreground">
                Public share links are off for this workspace, or your role can't create them. A super admin can enable them under
                Workspace Settings → Ticketing.
              </p>
            )}

            {!disabled && !minted && (
              <div className="grid gap-4">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="grid gap-1.5">
                    <Label>What the link shows</Label>
                    <Select value={scope} onValueChange={(v) => setScope(v as "SUMMARY" | "FULL")}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="SUMMARY">Summary — totals and per-ticket hours</SelectItem>
                        <SelectItem value="FULL">Full — adds per-entry detail</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="grid gap-1.5">
                    <Label>Expires in (days)</Label>
                    <Input type="number" min={1} max={90} value={expiresInDays} onChange={(e) => setExpiresInDays(e.target.value)} />
                  </div>
                </div>
                <p className="text-xs text-muted-foreground">
                  Summary never names an individual alongside their hours or rate. Choose Full only when the client is contractually
                  entitled to a per-person breakdown. Maximum 90 days — a link that never expires is a permanent public exposure.
                </p>
                <Button
                  className="justify-self-start"
                  onClick={() => create.mutate()}
                  disabled={create.isPending || !(Number(expiresInDays) >= 1 && Number(expiresInDays) <= 90)}
                >
                  <Share2 className="h-4 w-4" />Create link
                </Button>
              </div>
            )}

            {minted && (
              <div className="grid gap-2 rounded-md border border-warning/40 bg-warning/5 p-3">
                <p className="text-xs font-semibold text-warning">Copy this link now — it won't be shown again.</p>
                <div className="flex min-w-0 items-center gap-2 rounded-md border border-border bg-muted/40 px-3 py-2">
                  <code className="min-w-0 flex-1 truncate text-xs">{shareUrl}</code>
                  <Button
                    size="sm"
                    variant="ghost"
                    onClick={() => {
                      runInBackground(copyText(shareUrl).then(() => {
                        setCopied(true);
                        setTimeout(() => setCopied(false), 1500);
                      }));
                    }}
                  >
                    {copied ? <Check className="h-3.5 w-3.5" /> : <Download className="h-3.5 w-3.5" />}
                  </Button>
                </div>
                <p className="text-xs text-muted-foreground">Expires {new Date(minted.expiresAt).toLocaleDateString()}.</p>
              </div>
            )}

            {!disabled && (
              <div className="grid gap-1.5">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Existing links</p>
                {links.isLoading && <Skeleton className="h-12 w-full" />}
                {!links.isLoading && (links.data ?? []).length === 0 && (
                  <p className="py-2 text-sm text-muted-foreground">No links created yet.</p>
                )}
                {(links.data ?? []).map((link) => {
                  const expired = new Date(link.expiresAt).getTime() < Date.now();
                  const dead = Boolean(link.revokedAt) || expired;
                  return (
                    <div key={link.id} className="flex flex-wrap items-center gap-2 rounded-md border border-border px-3 py-2 text-xs">
                      <Badge variant={dead ? "muted" : "success"}>{link.revokedAt ? "REVOKED" : expired ? "EXPIRED" : "ACTIVE"}</Badge>
                      <code className="font-mono">{link.tokenPrefix}…</code>
                      <span className="text-muted-foreground">{link.scope}</span>
                      <span className="text-muted-foreground">
                        {link.viewCount} view{link.viewCount === 1 ? "" : "s"} · expires {new Date(link.expiresAt).toLocaleDateString()}
                      </span>
                      {!dead && (
                        <Button
                          size="sm"
                          variant="ghost"
                          className="ml-auto h-6 px-2 text-destructive hover:bg-destructive/10 hover:text-destructive"
                          disabled={revoke.isPending}
                          onClick={() => revoke.mutate(link.id)}
                        >
                          Revoke
                        </Button>
                      )}
                    </div>
                  );
                })}
              </div>
            )}

            <DialogFooter>
              <Button variant="ghost" onClick={close}>Close</Button>
            </DialogFooter>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function StatusReportCard() {
  const projects = useQuery({ queryKey: ["projects"], queryFn: () => projectApi.list() });
  // Radix's Select reserves the empty string for "nothing selected", so all-projects needs a real
  // sentinel value; it is translated back to "" at the API boundary, where the server reads an
  // empty projectId as the portfolio request.
  const ALL_PROJECTS = "__all__";
  const [projectId, setProjectId] = useState(ALL_PROJECTS);
  const [periodDays, setPeriodDays] = useState("7");
  const [result, setResult] = useState<{
    report: string;
    projectName: string;
    periodLabel: string;
    truncated: boolean;
    projectCount: number;
  } | null>(null);
  const [disabled, setDisabled] = useState(false);

  const generate = useMutation({
    mutationFn: () => reportApi.statusReport(projectId === ALL_PROJECTS ? "" : projectId, Number(periodDays)),
    onSuccess: (data) => {
      setResult(data);
      setDisabled(false);
    },
    onError: (err: any) => {
      if (err?.response?.status === 403) {
        setDisabled(true);
        return;
      }
      toast.error("Couldn't generate the update", { description: serverMessage(err, "Try again.") });
    }
  });

  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <Sparkles className="h-4 w-4 text-primary" />
          AI-drafted status report
        </CardTitle>
        <CardDescription>
          Generate a structured stakeholder update — for one project, or across every active project — on demand.
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3">
        {disabled && (
          <p className="rounded-md border border-dashed border-border bg-muted/30 p-3 text-sm text-muted-foreground">
            This feature is off for this workspace. An admin can turn it on under Workspace Settings → AI → AI features.
          </p>
        )}
        <div className="flex flex-wrap items-end gap-2.5">
          <div className="grid gap-1.5">
            <Label>Project</Label>
            <Select value={projectId} onValueChange={setProjectId}>
              <SelectTrigger className="w-56">
                <SelectValue placeholder="Select a project" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_PROJECTS}>All projects</SelectItem>
                {(projects.data ?? []).map((p: any) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label>Period</Label>
            <Select value={periodDays} onValueChange={setPeriodDays}>
              <SelectTrigger className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="7">Past week</SelectItem>
                <SelectItem value="14">Past 2 weeks</SelectItem>
                <SelectItem value="30">Past month</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <Button variant="ai" disabled={!projectId || generate.isPending} onClick={() => generate.mutate()}>
            <Sparkles className="mr-1.5 h-4 w-4" />
            {generate.isPending ? "Generating…" : "AI Generate report"}
          </Button>
        </div>
        {generate.isPending && <AiStrands label="Reading the period's tickets, hours and risks…" />}
        {result && (
          // keyed by the report identity so regenerating replays the sweep
          <BorderGlow key={`${result.projectName}-${result.periodLabel}`} animated>
            <div className="p-4 text-sm leading-relaxed">
              <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-primary">
                {result.projectName} — {result.periodLabel}
              </p>
              {result.truncated && (
                <p className="mb-3 rounded-md border border-warning/40 bg-warning/10 p-2.5 text-xs text-foreground">
                  This workspace has more active projects than one report covers. The update below is the first{" "}
                  {result.projectCount}, in name order — not the whole portfolio.
                </p>
              )}
              {/* The same renderer Ask AI uses, so the headings, table and callouts the prompt now
                  asks for actually render. `whitespace-pre-wrap` printed them as literal ## and pipes. */}
              <AiRichContent content={result.report} />
            </div>
          </BorderGlow>
        )}
      </CardContent>
    </Card>
  );
}

/* ============================== HELPERS ============================== */

function Workspace({ title, subtitle, icon, children }: { title: string; subtitle: string; icon?: ReactNode; children: ReactNode }) {
  return (
    <div className="grid gap-5">
      <PageHeader title={title} description={subtitle} icon={icon} />
      {children}
    </div>
  );
}

/**
 * One name with a pencil: click to swap the text for an input, save on check/Enter, escape or
 * blur-cancel goes back. Local draft state so a slow rename never eats keystrokes.
 */
function RenameRow({
  name,
  emphasis = false,
  pending,
  onRename
}: {
  name: string;
  /** Module rows read as headers; submodules as their children — hierarchy carried by type
   *  and indentation instead of a per-row "MODULE"/"SUBMODULE" chip repeated down the list. */
  emphasis?: boolean;
  pending: boolean;
  onRename: (name: string) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const editing = draft !== null;
  const save = () => {
    const next = (draft ?? "").trim();
    if (next && next !== name) onRename(next);
    setDraft(null);
  };
  return (
    <div className="group flex min-w-0 items-center gap-2">
      {editing ? (
        <>
          <Input
            autoFocus
            className="h-8 min-w-0 flex-1"
            value={draft}
            maxLength={160}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") save();
              if (e.key === "Escape") setDraft(null);
            }}
          />
          <Button size="sm" className="h-8" disabled={pending || !(draft ?? "").trim()} onClick={save}>
            Save
          </Button>
          <Button size="sm" variant="ghost" className="h-8" onClick={() => setDraft(null)}>
            Cancel
          </Button>
        </>
      ) : (
        <>
          <span className={`min-w-0 flex-1 truncate ${emphasis ? "text-sm font-semibold" : "text-sm text-muted-foreground"}`} title={name}>
            {name}
          </span>
          <Button
            size="sm"
            variant="ghost"
            className="h-7 w-7 shrink-0 p-0 opacity-50 group-hover:opacity-100 focus-visible:opacity-100"
            aria-label={`Rename ${name}`}
            onClick={() => setDraft(name)}
          >
            <Pencil className="h-3.5 w-3.5" />
          </Button>
        </>
      )}
    </div>
  );
}

function FieldShell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-1.5">
      <Label>{label}</Label>
      {children}
    </div>
  );
}

