/**
 * WHAT: two pages of the phone design. "Me": the person's own pages, their account and the app's settings. "All pages": everything the
 * sidebar has for this person, in the same groups, with a field to find one. On a computer the sidebar and the account menu are there
 * instead, so both lead home.
 */
import { useQueryClient } from "@tanstack/react-query";
import { ArrowLeftRight, ChevronRight, CircleHelp, Compass, Download, FileClock, LayoutGrid, LogOut, Palette, RefreshCw, Search, Sparkles, UserRound, type LucideIcon } from "lucide-react";
import { useState, type ReactNode } from "react";
import { Link, Navigate } from "react-router";
import { phoneLookOf, type RoleName } from "@timesheet/shared";
import { useAccountActions } from "../components/AccountMenu";
import { navLabel, NavLinkRow, SECTION_ORDER, useVisibleNav } from "../components/Sidebar";
import { PinButton } from "../components/AllPagesDialog";
import { PhoneGlobe } from "../components/phone/globe/PhoneGlobe";
import { ThemeButton } from "../components/phone/home/LookFace";
import { AppVersion } from "../components/phone/me/AppVersion";
import { MeFigures, MeHero, MeSections } from "../components/phone/me/MeParts";
import { Card } from "../components/ui/card";
import { Input } from "../components/ui/input";
import { findPages, shortMenu } from "../lib/daily-nav";
import { areaOf } from "../lib/phone-area";
import { useMenuChoice } from "../lib/use-menu-choice";
import { usePhoneFrame } from "../lib/phone-look";
import { runInBackground } from "../lib/run-in-background";
import { install } from "../lib/pwa/install";
import { useAuthStore } from "../store/auth";

function Group({ title, children }: Readonly<{ title?: string; children: ReactNode }>) {
  return (
    <section className="grid gap-2">
      {title && <h2 className="px-1 text-base font-bold">{title}</h2>}
      <Card className="phone-links grid divide-y divide-border overflow-hidden px-3">{children}</Card>
    </section>
  );
}

function RowBody({ icon: Icon, label, note, end }: Readonly<{ icon: LucideIcon; label: string; note?: string; end?: ReactNode }>) {
  return (
    <>
      <span className="phone-row-icon">
        <Icon />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block font-semibold">{label}</span>
        {note && <span className="block text-xs text-muted-foreground">{note}</span>}
      </span>
      {end ?? <ChevronRight aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />}
    </>
  );
}

export function PhoneMePage() {
  const phone = usePhoneFrame();
  const client = useQueryClient();
  const user = useAuthStore((s) => s.user);
  const own = useVisibleNav().filter((item) => item.section === "My space");
  const account = useAccountActions();
  if (!phone || !user) return <Navigate to="/app" replace />;
  return (
    <div className="grid gap-5">
      <MeHero user={user} />
      <MeFigures />
      <MeSections items={own} user={user} />
      {user.heldRoles.length > 1 && (
        <label className="grid gap-1.5 px-1 text-sm font-semibold">
          Your role
          <select
            className="focus-ring h-[48px] rounded-md border border-input bg-card px-3"
            value={user.role}
            disabled={account.switchRole.isPending}
            onChange={(e) => account.switchRole.mutate(e.target.value as RoleName)}
          >
            {user.heldRoles.map((role) => (
              <option key={role} value={role}>{role.replace("_", " ")}</option>
            ))}
          </select>
        </label>
      )}
      <Group>
        <Link to="/app/pages" data-area={areaOf("/app/pages")} className="phone-row focus-ring"><RowBody icon={LayoutGrid} label="All pages" note="Everything you can open" /></Link>
        <Link to="/app/history" data-area={areaOf("/app/history")} className="phone-row focus-ring"><RowBody icon={FileClock} label="My history" /></Link>
      </Group>
      <Group title="App and account">
        <Link to="/app/profile?tab=account" data-area={areaOf("/app/profile?tab=account")} className="phone-row focus-ring"><RowBody icon={UserRound} label="Profile and security" /></Link>
        <ThemeButton look={phoneLookOf(user.phoneDesign, user.appearance?.look) ?? "professional"} className="phone-row focus-ring"><RowBody icon={Palette} label="Theme" note="Light, dark and the look of the app" /></ThemeButton>
        <Link to="/app/help" data-area={areaOf("/app/help")} className="phone-row focus-ring"><RowBody icon={CircleHelp} label="Help" /></Link>
        <Link to="/app/whats-new" data-area={areaOf("/app/whats-new")} className="phone-row focus-ring">
          <RowBody icon={Sparkles} label="What's new" note={account.unseenRelease ? "A new version is here" : undefined} />
        </Link>
        <button type="button" className="phone-row focus-ring" onClick={account.startTour}><RowBody icon={Compass} label="Take the tour" /></button>
        {account.installState === "READY" && (
          <button type="button" className="phone-row focus-ring" onClick={() => runInBackground(install())}><RowBody icon={Download} label="Install the app" /></button>
        )}
        {account.installState === "IPHONE" && (
          <Link to="/app/profile?tab=account#devices" data-area={areaOf("/app/profile?tab=account#devices")} className="phone-row focus-ring"><RowBody icon={Download} label="Install the app" /></Link>
        )}
        {/* What pulling down does, for whoever does not pull. */}
        <button type="button" className="phone-row focus-ring" onClick={() => runInBackground(client.invalidateQueries())}><RowBody icon={RefreshCw} label="Load everything again" end={null} /></button>
        {account.otherWorkspaces.map((workspace) => (
          <a key={workspace.url} href={workspace.url} className="phone-row focus-ring"><RowBody icon={ArrowLeftRight} label={workspace.name} note="Your other workspace" /></a>
        ))}
        <button type="button" className="phone-row focus-ring text-destructive-ink" onClick={account.signOut}><RowBody icon={LogOut} label="Sign out" end={null} /></button>
      </Group>
      <AppVersion />
    </div>
  );
}

export function PhoneAllPages() {
  const phone = usePhoneFrame();
  const user = useAuthStore((s) => s.user);
  const items = useVisibleNav();
  const [text, setText] = useState("");
  const { pins, pin } = useMenuChoice();
  if (!phone) return <Navigate to="/app" replace />;
  const wanted = text.trim().toLowerCase();
  const found = findPages(items, text, (item) => `${navLabel(item, user)} ${item.section ?? ""}`);
  // The same daily few as the sidebar, on top until somebody searches.
  const { daily, pinned } = shortMenu(user?.role, items, pins, "");
  const everyDay = new Set(daily.map((item) => item.to));
  return (
    <div className="grid gap-5 pt-1">
      <h1 className="px-1 text-2xl font-bold">All pages</h1>
      <div className="relative">
        <Search aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 size-5 -translate-y-1/2 text-muted-foreground" />
        <Input type="search" className="h-[48px] bg-card pl-11" placeholder="Find a page" aria-label="Find a page" value={text} onChange={(e) => setText(e.target.value)} />
      </div>
      {found.length === 0 && (
        <div className="grid justify-items-center gap-3 py-6 text-center">
          <PhoneGlobe size={112} still />
          <p role="status" className="text-muted-foreground">No page has “{text.trim()}” in its name.</p>
        </div>
      )}
      {!wanted && daily.length > 0 && (
        <Group title="Every day">
          {[...daily, ...pinned].map((item) => (
            <NavLinkRow key={item.to} item={item} />
          ))}
        </Group>
      )}
      {[undefined, ...SECTION_ORDER].map((section) => {
        const rows = found.filter((item) => item.section === section);
        if (rows.length === 0) return null;
        return (
          <Group key={section ?? "first"} title={section}>
            {rows.map((item) => (
              <div key={item.to} data-pin-row className="flex items-center gap-1">
                <div className="grid min-w-0 flex-1">
                  <NavLinkRow item={item} />
                </div>
                {!everyDay.has(item.to) && <PinButton label={navLabel(item, user)} pinned={pins.includes(item.to)} onClick={() => pin(item.to)} />}
              </div>
            ))}
          </Group>
        );
      })}
    </div>
  );
}
