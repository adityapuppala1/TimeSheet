/**
 * WHAT: the frame of the phone design: the top bar, the five places at the bottom (a bar on a phone, a rail from 640px) and "Create".
 * WHEN: only while usePhoneFrame() says so, i.e. the workspace has the design on and the screen is below 1024px. Topbar and MobileNav
 * show their old selves otherwise. Movement, sheets and sizes are in phone-frame.css; what is in the menus is in lib/phone-nav.ts.
 */
import { ArrowLeft, ChevronRight, Plus, Search, Sparkles } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { activeTab, barePath, createItems, phoneTabs } from "../../lib/phone-nav";
import { areaOf } from "../../lib/phone-area";
import { isApple } from "../../lib/phone-look";
import { watchTyping } from "../../lib/phone-typing";
import { cn } from "../../lib/utils";
import { useAuthStore } from "../../store/auth";
import { useAskPanel, useAskPanelOffered } from "../ContextualAiPanel";
import { NotificationsBell } from "../NotificationsBell";
import { useShrunk } from "./move/use-shrunk";
import { BrandMark, useVisibleNav } from "../Sidebar";
import { BuddyNavMark } from "../buddy/BuddyShell";
import { Button } from "../ui/button";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "../ui/sheet";

function useOpenPages(): ReadonlySet<string> {
  return new Set(useVisibleNav().map((item) => item.to));
}

/** The page's own heading, once it has gone up behind the bar. */
function useScrolledTitle(path: string): string {
  const [title, setTitle] = useState("");
  useEffect(() => {
    let frame = 0;
    const read = () => {
      frame = 0;
      const heading = document.querySelector("[data-phone-page] :is(h1, h2)");
      const bar = document.querySelector("[data-phone-top]");
      const gone = heading && bar && window.scrollY > 0 && heading.getBoundingClientRect().bottom < bar.getBoundingClientRect().bottom;
      setTitle(gone ? (heading.textContent ?? "").trim() : "");
    };
    const soon = () => {
      frame ||= requestAnimationFrame(read);
    };
    setTitle("");
    window.addEventListener("scroll", soon, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", soon);
    };
  }, [path]);
  return title;
}

/** The subject of the page on <html>: its colour in Classic. */
function useArea(address: string): void {
  const area = areaOf(address);
  useLayoutEffect(() => {
    document.documentElement.dataset.area = area;
  }, [area]);
  useLayoutEffect(
    () => () => {
      delete document.documentElement.dataset.area;
    },
    []
  );
}

export function PhoneTopbar({ onSearch }: Readonly<{ onSearch: () => void }>) {
  const { pathname, search } = useLocation();
  useArea(pathname + search);
  const navigate = useNavigate();
  const role = useAuthStore((s) => s.user?.role);
  const open = useOpenPages();
  const top = phoneTabs(role, open).some((tab) => tab.to === barePath(pathname));
  const title = useScrolledTitle(pathname);
  const ask = useAskPanelOffered();
  // The page before this one may be another website, or nothing: then back means Home.
  const back = () => void navigate((window.history.state as { idx?: number } | null)?.idx ? -1 : ("/app" as never));
  return (
    <header data-phone-top className="phone-top sticky top-0 z-30 flex items-center gap-1 px-2" data-scrolled={title ? "" : undefined}>
      {top ? (
        <span className={cn("min-w-0 flex-1 pl-2", title && "hidden")}>
          <BrandMark className="mb-0" />
        </span>
      ) : (
        <Button variant="ghost" size="icon" className="shrink-0" onClick={back} aria-label="Back">
          <ArrowLeft className="size-5!" />
        </Button>
      )}
      {/* The heading itself is still on the page for a screen reader. */}
      {(title || !top) && <span aria-hidden="true" className="phone-title min-w-0 flex-1 truncate px-1">{title}</span>}
      <Button variant="ghost" size="icon" className="shrink-0" onClick={onSearch} aria-label="Search" data-tour="command-search">
        <Search className="size-5!" />
      </Button>
      {ask && (
        <Button variant="ghost" size="icon" className="shrink-0" onClick={() => useAskPanel.setState({ open: true })} aria-label={`Ask AI about ${ask}`}>
          <Sparkles className="size-5!" />
        </Button>
      )}
      <span data-tour="notifications" className="inline-flex shrink-0 [&_svg]:size-5!">
        <NotificationsBell />
      </span>
      {isApple() && top && <CreateButton className="shrink-0 sm:hidden" plain />}
    </header>
  );
}

/** The round button, or a plain one in the top bar as iPhones have it. */
function CreateButton({ className, plain = false }: Readonly<{ className?: string; plain?: boolean }>) {
  const items = createItems(useOpenPages());
  const [open, setOpen] = useState(false);
  if (items.length === 0) return null;
  return (
    <>
      <Button variant={plain ? "ghost" : "default"} size="icon" className={className} onClick={() => setOpen(true)} aria-label="Create" aria-haspopup="dialog">
        <Plus className="size-6!" />
      </Button>
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetContent side="bottom" className="mx-auto max-w-lg overflow-y-auto">
          <SheetHeader className="text-left">
            <SheetTitle>Create</SheetTitle>
            <SheetDescription className="sr-only">What you can start from here.</SheetDescription>
          </SheetHeader>
          <ul className="mt-2 divide-y divide-border">
            {items.map((item) => (
              <li key={item.label}>
                <Link to={item.to} onClick={() => setOpen(false)} data-area={areaOf(item.to)} className="phone-row focus-ring">
                  <span className="phone-row-icon">
                    <item.icon />
                  </span>
                  <span className="min-w-0 flex-1 font-semibold">{item.label}</span>
                  <ChevronRight aria-hidden="true" className="size-5 text-muted-foreground" />
                </Link>
              </li>
            ))}
          </ul>
        </SheetContent>
      </Sheet>
    </>
  );
}

/** While somebody types on a touch screen the keyboard needs the room. */
function useTyping(): boolean {
  const [typing, setTyping] = useState(false);
  useEffect(() => (window.matchMedia?.("(pointer: coarse)").matches ? watchTyping(document, setTyping) : undefined), []);
  return typing;
}

export function PhoneNav({ rail }: Readonly<{ rail: boolean }>) {
  const { pathname } = useLocation();
  const role = useAuthStore((s) => s.user?.role);
  const tabs = phoneTabs(role, useOpenPages());
  const active = activeTab(tabs, pathname);
  const typing = useTyping();
  const at = active ? tabs.indexOf(active) : -1;
  const bar = useRef<HTMLElement>(null);
  const small = useShrunk(!rail && isApple(), pathname);
  return (
    <>
      <nav
        ref={bar}
        aria-label="Main"
        data-tour="sidebar"
        // Read by the chat page, which leaves room for a bar below it. A rail stands beside it.
        data-mobile-nav={rail ? undefined : ""}
        data-off={typing && !rail ? "" : undefined}
        data-small={small ? "" : undefined}
        className="phone-nav z-30"
      >
        <div className="phone-nav-row" style={{ ["--at" as string]: at, ["--of" as string]: tabs.length }}>
          {at >= 0 && <span aria-hidden="true" className="phone-nav-mark" />}
          {tabs.map((tab) => (
            <Link key={tab.label} to={tab.to} aria-current={tab === active ? "page" : undefined} className="focus-ring" data-tour={tab.label === "Me" ? "user-menu" : undefined}>
              <tab.icon />
              <span>{tab.label}</span>
              {tab.to === "/app/chat" && <BuddyNavMark slim />}
            </Link>
          ))}
        </div>
        {rail && <CreateButton className="phone-create" />}
      </nav>
      {!rail && !isApple() && !typing && tabs.some((tab) => tab.to === barePath(pathname)) && <CreateButton className="phone-create fixed z-20" />}
    </>
  );
}
