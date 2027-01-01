/**
 * WHAT: Buddy Chat's part of every page: the top-bar button, the host of the live connection, and the guard of its two pages.
 * It asks GET /buddy/status and nothing else. All other Buddy Chat code is loaded only when that says available or readOnly.
 */
import { MessageSquareText } from "lucide-react";
import { lazy, Suspense } from "react";
import { useLocation } from "react-router";
import { useBuddyOn, useBuddyShell, useBuddyStatus, useRulesAsked } from "../../lib/buddy-shell";
import { runInBackground } from "../../lib/run-in-background";
import { cn } from "../../lib/utils";
import { useAuthStore } from "../../store/auth";
import { AppLoader } from "../ui/app-loader";
import { Button } from "../ui/button";

const BuddyRuntime = lazy(() => import("./BuddyRuntime").then((m) => ({ default: m.BuddyRuntime })));
const ChatPage = lazy(() => import("../../pages/BuddyChat").then((m) => ({ default: m.BuddyChatPage })));
const BuddiesPage = lazy(() => import("../../pages/BuddyPeople").then((m) => ({ default: m.BuddyPeoplePage })));
const ChatRules = lazy(() => import("./ChatRules").then((m) => ({ default: m.ChatRules })));
const PrivatePage = lazy(() => import("./private/PrivateGate").then((m) => ({ default: m.PrivateGate })));
const SafetyPage = lazy(() => import("../../pages/BuddySafety").then((m) => ({ default: m.BuddySafetyPage })));
const InvestigationReadPage = lazy(() => import("../../pages/BuddyInvestigationRead").then((m) => ({ default: m.BuddyInvestigationReadPage })));

export function BuddyTopButton() {
  const on = useBuddyOn();
  const unread = useBuddyShell((s) => s.unread);
  const open = useBuddyShell((s) => s.dockOpen);
  const mentions = useBuddyShell((s) => s.mentions);
  const onPage = useLocation().pathname.startsWith("/app/chat");
  if (!on) return null;
  const count = unread > 99 ? "more than 99" : String(unread);
  const mentioned = mentions > 0 ? `, ${mentions} mention you` : "";
  return (
    <Button
      variant="ghost"
      size="icon"
      className="relative shrink-0"
      aria-label={unread > 0 ? `Buddy Chat window, ${count} unread messages${mentioned}` : "Buddy Chat window"}
      aria-expanded={open && !onPage}
      // On the chat page there is nothing for a second window to add.
      disabled={onPage}
      onClick={() => useBuddyShell.setState({ dockOpen: !open })}
    >
      <MessageSquareText className="h-5 w-5" />
      {unread > 0 && (
        <span aria-hidden="true" className="absolute right-0.5 top-0.5 grid h-[18px] min-w-[18px] place-items-center rounded-full bg-destructive px-1 text-[10px] font-bold text-destructive-foreground">
          {mentions > 0 ? "@" : ""}
          {unread > 99 ? "99+" : unread}
        </span>
      )}
    </Button>
  );
}

/** In the menu: how much is unread, private messages included, or a dot. */
export function BuddyNavMark({ slim }: Readonly<{ slim: boolean }>) {
  const unread = useBuddyShell((s) => s.unread + (s.private?.unread ?? 0));
  // Before Private chat is open in this tab nobody knows how much waits there.
  const waiting = useBuddyShell((s) => Boolean(s.private?.waiting));
  if (unread > 0) {
    return (
      <span className={cn("rounded-full bg-primary px-1.5 text-[10px] font-bold leading-4 text-primary-foreground tabular-nums", slim ? "absolute right-1 top-1" : "ml-auto")} data-testid="nav-buddy-unread">
        {unread > 99 ? "99+" : unread}
        <span className="sr-only"> unread messages</span>
      </span>
    );
  }
  if (!waiting) return null;
  return (
    <span className={cn("h-2 w-2 rounded-full bg-primary", slim ? "absolute right-1.5 top-1.5" : "ml-auto")} data-testid="nav-buddy-waiting">
      <span className="sr-only"> Something new in Private chat</span>
    </span>
  );
}

export function BuddyHost() {
  const userId = useAuthStore((s) => s.user?.id);
  const on = useBuddyOn();
  if (!on || !userId) return null;
  return (
    <Suspense fallback={null}>
      {/* Keyed by the person: another sign-in starts from nothing. */}
      <BuddyRuntime key={userId} />
    </Suspense>
  );
}

export function BuddyRoute({ page }: Readonly<{ page: "chat" | "buddies" | "private" }>) {
  const status = useBuddyStatus();
  const on = useBuddyOn();
  const rules = useRulesAsked();
  if (status.isPending) return <AppLoader label="Loading Buddy Chat…" />;
  // An answer from before is good enough: losing the server for a moment does not take the page away.
  if (status.isError && !status.data) {
    return (
      <div className="grid justify-items-center gap-3 p-8 text-center">
        <p>Buddy Chat could not be loaded.</p>
        <Button variant="outline" onClick={() => runInBackground(status.refetch())}>Try again</Button>
      </div>
    );
  }
  if (!on) return <p className="p-8 text-center text-muted-foreground">Buddy Chat is not available for your account.</p>;
  if (rules === "SHOW") return <ChatRules />;
  if (page === "private") return <PrivatePage />;
  return page === "chat" ? <ChatPage /> : <BuddiesPage />;
}

/** Not behind the status check above: reviewers read reports while Buddy Chat is off, and some can't use the chat at all. */
export const BuddySafetyRoute = () => (
  <Suspense fallback={<AppLoader label="Loading…" />}>
    <SafetyPage />
  </Suspense>
);

export const BuddyInvestigationReadRoute = () => (
  <Suspense fallback={<AppLoader label="Loading…" />}>
    <InvestigationReadPage />
  </Suspense>
);
