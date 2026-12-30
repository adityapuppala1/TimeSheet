/**
 * WHAT: the account dropdown's CONTENT — avatar/name/email/role, the role switcher for anyone
 * holding more than one role, and the Profile / My history / What's new / Take the tour / Sign out
 * actions.
 *
 * WHY IT'S ITS OWN COMPONENT: two places open this exact menu — the top bar's avatar button and
 * the sidebar's account card at the bottom. Sharing the DATA (both read `useAuthStore`) would not
 * be enough: two copies of the menu itself would drift the first time an item is added to one of
 * them. This is the single definition; each caller supplies only its own trigger.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeftRight, Compass, Download, FileClock, LogOut, Repeat, Sparkles, UserRound, CircleHelp } from "lucide-react";
import { Link, useNavigate } from "react-router";
import type { RoleName } from "@timesheet/shared";
import { Avatar, AvatarFallback, AvatarImage } from "./ui/avatar";
import { Badge } from "./ui/badge";
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator
} from "./ui/dropdown-menu";
import { toast } from "./ui/toaster";
import { useTourController } from "./ProductTour";
import { authApi, fileUrl, systemApi } from "../services/api";
import { hasUnseenRelease } from "../lib/whats-new-seen";
import { useAuthStore } from "../store/auth";
import { install, useInstallState } from "../lib/pwa/install";
import { runInBackground } from "../lib/run-in-background";
import { SIGN_OUT_UNCONFIRMED, signOut } from "../lib/sign-out";

/** The account settings, with or without the People module. */
const DEVICES_PAGE = "/app/profile?tab=account#devices";

export function initialsFor(name?: string) {
  if (!name) return "?";
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

/** What the account menu does. The phone design's "Me" page offers the same (pages/PhonePages.tsx). */
export function useAccountActions() {
  const workspacesQuery = useQuery({ queryKey: ["auth", "workspaces"], queryFn: authApi.workspaces, staleTime: 5 * 60_000 });
  const otherWorkspaces = workspacesQuery.data?.workspaces ?? [];
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);
  const logoutStore = useAuthStore((s) => s.logout);
  const { start: startTour } = useTourController();

  // Drives the "What's new" dot. Cheap by construction: the server answers from an hourly cache,
  // and staleTime keeps this tab from asking more than once per session anyway.
  const updates = useQuery({ queryKey: ["system", "updates"], queryFn: systemApi.updates, staleTime: 60 * 60 * 1000, enabled: Boolean(user) });
  // Keyed on the version this workspace is RUNNING, not the newest one GitHub knows about. Those
  // differ for days after a release — the tag is pushed later — and keying on the remote value
  // meant the dot stayed dark through exactly the upgrade it exists to announce.
  const unseenRelease = hasUnseenRelease(updates.data?.currentVersion);

  // Only ever shown when a super admin has explicitly granted this account more than one role
  // (the Users page) — the common case renders nothing here at all.
  const switchRole = useMutation({
    mutationFn: (role: RoleName) => authApi.switchRole(role),
    onSuccess: (updated) => {
      setUser(updated);
      // Every permission check in the app re-derives from this cached response, so cached pages
      // built under the old role (e.g. an admin-only list) must not be shown stale.
      runInBackground(queryClient.invalidateQueries());
      toast.success(`Switched to ${updated.role.replace("_", " ")}`);
    },
    onError: (err: any) => toast.error("Could not switch role", { description: err?.response?.data?.message ?? "Try again." })
  });

  async function handleLogout() {
    const outcome = await signOut({
      endSession: authApi.logout,
      clearLocal: () => {
        logoutStore();
        // Drop every cached server response so the next sign-in starts clean and
        // we don't briefly flash the previous user's data.
        queryClient.clear();
      }
    });
    // "Signed out" only when the server said so — see lib/sign-out.ts for what a silent failure cost.
    if (outcome === "signed-out") toast.success("Signed out");
    else toast.error(SIGN_OUT_UNCONFIRMED.title, { description: SIGN_OUT_UNCONFIRMED.description });
    void navigate("/login");
  }

  const installState = useInstallState();
  return { otherWorkspaces, switchRole, startTour, unseenRelease, installState, signOut: () => runInBackground(handleLogout()) };
}

export function AccountMenuContent() {
  const user = useAuthStore((s) => s.user);
  const { otherWorkspaces, switchRole, startTour, unseenRelease, installState, signOut: handleLogout } = useAccountActions();
  const avatarSrc = fileUrl(user?.avatarUrl);

  return (
    <DropdownMenuContent className="w-64" align="end">
      <DropdownMenuLabel>
        <div className="flex items-center gap-3 normal-case">
          <Avatar className="h-10 w-10">
            {avatarSrc ? <AvatarImage src={avatarSrc} alt={user?.name ?? "Profile photo"} /> : null}
            <AvatarFallback>{initialsFor(user?.name)}</AvatarFallback>
          </Avatar>
          <div className="min-w-0">
            <p className="text-sm font-bold tracking-tight">{user?.name}</p>
            <p className="truncate text-xs font-normal text-muted-foreground">{user?.email}</p>
            <Badge variant="info" className="mt-1 w-fit">{user?.role}</Badge>
          </div>
        </div>
      </DropdownMenuLabel>
      {user && user.heldRoles.length > 1 && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="flex items-center gap-1.5 text-xs font-normal text-muted-foreground">
            <Repeat className="h-3 w-3" /> Switch role
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={user.role}
            onValueChange={(value) => {
              if (value !== user.role) switchRole.mutate(value as RoleName);
            }}
          >
            {user.heldRoles.map((role) => (
              <DropdownMenuRadioItem key={role} value={role} disabled={switchRole.isPending}>
                {role.replace("_", " ")}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </>
      )}
      {otherWorkspaces.length > 0 && (
        <>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Your other workspaces</DropdownMenuLabel>
          {otherWorkspaces.map((workspace) => (
            <DropdownMenuItem key={workspace.url} asChild>
              {/* A plain anchor: another workspace is another origin, and the router would keep this
                  tab on this workspace's host. Its own sign-in applies there. */}
              <a href={workspace.url}>
                <ArrowLeftRight /> {workspace.name}
              </a>
            </DropdownMenuItem>
          ))}
        </>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem asChild>
        <Link to="/app/profile"><UserRound /> Profile</Link>
      </DropdownMenuItem>
      <DropdownMenuItem asChild>
        <Link to="/app/history"><FileClock /> My history</Link>
      </DropdownMenuItem>
      <DropdownMenuItem asChild>
        <Link to="/app/help"><CircleHelp /> Help &amp; how-to</Link>
      </DropdownMenuItem>
      {installState === "READY" && (
        <DropdownMenuItem onSelect={() => runInBackground(install())}>
          <Download /> Install the app
        </DropdownMenuItem>
      )}
      {installState === "IPHONE" && (
        <DropdownMenuItem asChild>
          <Link to={DEVICES_PAGE}><Download /> Install the app</Link>
        </DropdownMenuItem>
      )}
      <DropdownMenuItem asChild>
        <Link to="/app/whats-new" className="relative">
          <Sparkles /> What's new
          {/* Re-arms once per release (keyed by version, see lib/whats-new-seen.ts) —
              a dot that never clears trains people to ignore it. */}
          {unseenRelease && <span aria-hidden className="absolute right-2 top-1/2 h-2 w-2 -translate-y-1/2 rounded-full bg-primary" />}
        </Link>
      </DropdownMenuItem>
      {/* Sits with Profile and My history because that's where people look for "things
          about me and how I use this", and because the tour is the one feature someone
          goes hunting for AFTER dismissing it. */}
      <DropdownMenuItem onSelect={() => startTour()}>
        <Compass /> Take the tour
      </DropdownMenuItem>
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={handleLogout} className="text-destructive focus:bg-destructive/10 focus:text-destructive">
        <LogOut /> Sign out
      </DropdownMenuItem>
    </DropdownMenuContent>
  );
}
