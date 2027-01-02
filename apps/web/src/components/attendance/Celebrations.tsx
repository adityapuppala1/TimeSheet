/**
 * 7.0.0 birthday and work-anniversary strip (apps/api/src/services/celebrations.service.ts).
 *
 *   CelebrationsStrip         "This week" on the Dashboard and the Team leave calendar. Renders
 *                             nothing while the setting is off or nobody has a day this week.
 *   CelebrationsProfileCard   Profile: my birthday (the year stays private) and the opt-out.
 *
 * Day and month only — never a year or an age. Years of service only when 1 or more. Each person
 * is a compact ProfileCard (components/ProfileCard.tsx), the same card the page uses.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Cake, PartyPopper } from "lucide-react";
import { useEffect, useState } from "react";
import { Link } from "react-router";
import { celebrationAccent, occasionBadge } from "../../lib/celebrations";
import { runInBackground } from "../../lib/run-in-background";
import { useHrmsStatus } from "../../lib/use-hrms";
import { api } from "../../services/api";
import { ProfileCard, ProfileCardBadge } from "../ProfileCard";
import { Button } from "../ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../ui/card";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Switch } from "../ui/switch";
import { toast } from "../ui/toaster";
import { useModuleAllowed } from "../../lib/module-access";

export interface CelebrationItem {
  userId: string;
  name: string;
  avatarUrl: string | null;
  /** Job title, only when the person has one. */
  designation?: string;
  /** Department, only when the person has one. */
  department?: string;
  /** Public GitHub login, only when set (opted-out people are never listed at all). */
  githubUsername?: string;
  kind: "BIRTHDAY" | "ANNIVERSARY";
  monthDay: string;
  date: string;
  years?: number;
}

interface MyCelebrations {
  enabled: boolean;
  dateOfBirth: string | null;
  joinDate: string | null;
  celebrationsOptOut: boolean;
}

export type CelebrationSection = "TODAY" | "THIS_WEEK" | "COMING_UP";

/** V28 Celebrations page item (GET /attendance/celebrations?range=upcoming). */
export interface CelebrationPageItem extends CelebrationItem {
  section: CelebrationSection;
  isMe: boolean;
  message: { short: string; special: string; source: "AI" | "TEMPLATE" } | null;
  messagePending: boolean;
  wishCount: number;
  canWish: boolean;
  hasWished: boolean;
}

export interface CelebrationsPage {
  enabled: boolean;
  today?: string;
  weekFrom?: string;
  weekTo?: string;
  from?: string;
  to?: string;
  items: CelebrationPageItem[];
}

export interface CelebrationWish {
  id: string;
  body: string;
  createdAt: string;
  author: { id: string; name: string; avatarUrl: string | null };
  mine: boolean;
  canDelete: boolean;
}

export interface CelebrationWishes {
  occasion: { userId: string; name: string; kind: CelebrationItem["kind"]; date: string; years?: number };
  canWish: boolean;
  wishes: CelebrationWish[];
}

export interface OccasionRef {
  userId: string;
  kind: CelebrationItem["kind"];
  date: string;
}

export const CELEBRATIONS_WEEK_KEY = ["attendance", "celebrations"] as const;
export const CELEBRATIONS_PAGE_KEY = ["attendance", "celebrations", "page"] as const;
export const celebrationsMonthKey = (month: string) => [...CELEBRATIONS_PAGE_KEY, "month", month] as const;
export const celebrationWishesKey = (o: OccasionRef) => ["attendance", "celebrations", "wishes", o.userId, o.kind, o.date] as const;

export const celebrationsApi = {
  week: async () => (await api.get<{ enabled: boolean; from: string | null; to: string | null; items: CelebrationItem[] }>("/attendance/celebrations")).data,
  page: async () => (await api.get<CelebrationsPage>("/attendance/celebrations", { params: { range: "upcoming" } })).data,
  /** One month of the calendar (YYYY-MM): the page's items for that month, no notes written. */
  month: async (month: string) => (await api.get<CelebrationsPage>("/attendance/celebrations/month", { params: { month } })).data,
  wishes: async (o: OccasionRef) => (await api.get<CelebrationWishes>("/attendance/celebrations/wishes", { params: o })).data,
  postWish: async (body: OccasionRef & { body: string }) => (await api.post<{ id: string }>("/attendance/celebrations/wishes", body)).data,
  deleteWish: async (id: string) => (await api.delete<{ ok: boolean }>(`/attendance/celebrations/wishes/${encodeURIComponent(id)}`)).data,
  mine: async () => (await api.get<MyCelebrations>("/attendance/celebrations/me")).data,
  saveMine: async (body: { dateOfBirth?: string | null; celebrationsOptOut?: boolean }) => (await api.put<MyCelebrations>("/attendance/celebrations/me", body)).data
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Pure: "11-25" → "25 Nov". Never a year. */
export function dayMonthLabel(monthDay: string): string {
  const [m, d] = monthDay.split("-").map(Number);
  return `${d} ${MONTHS[m - 1] ?? ""}`.trim();
}

/** Pure: the line for one item. */
export function celebrationText(item: CelebrationItem): string {
  if (item.kind === "BIRTHDAY") return `${item.name} · birthday · ${dayMonthLabel(item.monthDay)}`;
  const n = item.years ?? 0;
  const unit = n === 1 ? "year" : "years";
  const years = n >= 1 ? ` · ${n} ${unit}` : "";
  return `${item.name} · work anniversary${years} · ${dayMonthLabel(item.monthDay)}`;
}

export function CelebrationsStrip() {
  const allowed = useModuleAllowed("celebrations");
  const week = useQuery({ queryKey: CELEBRATIONS_WEEK_KEY, queryFn: celebrationsApi.week, enabled: allowed, staleTime: 10 * 60_000, retry: false });
  if (!week.data?.enabled || week.data.items.length === 0) return null;
  return (
    <section aria-label="Birthdays and work anniversaries this week" className="min-w-0 rounded-lg border bg-card p-3">
      <div className="mb-2 flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-medium">This week</h2>
        <Link to="/app/celebrations" className="phone-see-all focus-ring rounded-sm text-sm font-medium text-primary hover:underline">
          See all <span aria-hidden="true">→</span>
        </Link>
      </div>
      <ul className="celebration-grid-compact min-w-0">
        {week.data.items.map((item) => (
          <li key={`${item.userId}-${item.kind}`} className="min-w-0">
            <ProfileCard
              variant="compact"
              name={item.name}
              avatarUrl={item.avatarUrl}
              designation={item.designation}
              department={item.department}
              githubUsername={item.githubUsername}
              accent={celebrationAccent(item)}
              badges={
                <ProfileCardBadge icon={item.kind === "BIRTHDAY" ? <Cake className="h-3.5 w-3.5" aria-hidden /> : <PartyPopper className="h-3.5 w-3.5" aria-hidden />}>
                  {occasionBadge(item)} · {dayMonthLabel(item.monthDay)}
                </ProfileCardBadge>
              }
            />
          </li>
        ))}
      </ul>
    </section>
  );
}

export function CelebrationsProfileCard() {
  const qc = useQueryClient();
  const allowed = useModuleAllowed("celebrations");
  const mine = useQuery({ queryKey: ["attendance", "celebrations", "me"], queryFn: celebrationsApi.mine, enabled: allowed, retry: false });
  const [dob, setDob] = useState("");
  // While People (HR) is on, the date of birth changes only through an approved request (plan 2 D9).
  // Until the status is known the field stays locked, so no one edits a date the module will then refuse.
  const hrStatus = useHrmsStatus();
  const hrOn = hrStatus?.enabled.core === true;
  const dobLocked = hrStatus === undefined || hrOn;
  useEffect(() => {
    if (mine.data) setDob(mine.data.dateOfBirth ?? "");
  }, [mine.data]);
  const save = useMutation({
    mutationFn: celebrationsApi.saveMine,
    onSuccess: (data) => {
      qc.setQueryData(["attendance", "celebrations", "me"], data);
      runInBackground(qc.invalidateQueries({ queryKey: ["attendance", "celebrations"] }));
      toast.success("Saved");
    },
    onError: (err) => toast.error("Could not save", { description: (err as { response?: { data?: { message?: string } } })?.response?.data?.message ?? "Try again." })
  });
  if (!mine.data?.enabled) return null;
  const data = mine.data;
  return (
    <Card>
      <CardHeader>
        <CardTitle>Birthday and work anniversary</CardTitle>
        <CardDescription>Everyone in your workspace sees the day and month only — never the year or your age.</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <div className="grid gap-1.5 sm:max-w-xs">
          <Label htmlFor="celebrations-dob">Birthday</Label>
          <Input id="celebrations-dob" type="date" value={dob} readOnly={dobLocked} onChange={(e) => setDob(e.target.value)} />
          <p className="text-xs text-muted-foreground">Optional. Only you and super admins can see the year.</p>
          {hrOn && (
            <Link to="/app/profile/hr" className="focus-ring inline-flex min-h-[44px] items-center text-sm font-medium text-primary underline-offset-4 hover:underline">
              Change it from My HR profile
            </Link>
          )}
        </div>
        <p className="text-sm text-muted-foreground">Joined: {data.joinDate ? new Date(`${data.joinDate}T12:00:00Z`).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" }) : "not set (an administrator sets this)"}</p>
        <div className="flex items-center gap-3">
          <Switch id="celebrations-optout" checked={!data.celebrationsOptOut} disabled={save.isPending} onCheckedChange={(v) => save.mutate({ celebrationsOptOut: !v })} />
          <div className="grid gap-0.5">
            <Label htmlFor="celebrations-optout">Show me in Celebrations and the “This week” strip ({data.celebrationsOptOut ? "Off" : "On"})</Label>
            <p className="text-xs text-muted-foreground">When this is off, nobody is told about your day, and you get no greeting for it either.</p>
          </div>
        </div>
        {!dobLocked && (
          <div>
            <Button disabled={save.isPending || dob === (data.dateOfBirth ?? "")} onClick={() => save.mutate({ dateOfBirth: dob || null })}>
              Save birthday
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
