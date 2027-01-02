/**
 * WHAT: the current user's own profile page — edit name/bio/avatar, change password, view and
 * revoke active sessions/devices, "sign out everywhere," delete account.
 * WHY sessions are listed here: `store/auth.ts`'s in-memory-only access token means the only
 * durable record of "which devices are logged in" is the `Session` table server-side — this
 * page is the user-facing view of exactly that table (their own rows only).
 * WHO calls the backing API: `controllers/auth.controller.ts`'s `/me`, `/sessions`,
 * `/change-password`, `/avatar` routes.
 */
import { LeaveProfileSummary } from "../components/attendance/LeaveProfileSummary";
import { DevicesCard } from "../components/push/DevicesCard";
import { endHere } from "../lib/pwa/push";
import { CalendarFeedCard } from "../components/CalendarFeedCard";
import { ProbationProfileCard } from "../components/attendance/Probation";
import { CelebrationsProfileCard } from "../components/attendance/Celebrations";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ColumnDef } from "@tanstack/react-table";
import { getCountries, getCountryCallingCode, parsePhoneNumberFromString, type CountryCode } from "libphonenumber-js/min";
import { Bell, CalendarDays, Camera, Check, Fingerprint, ImageOff, KeyRound, Laptop, Loader2, Lock, LogOut, Monitor, Moon, Palette, Rows3, Rows4, Save, Shield, ShieldCheck, Smartphone, Sun, Tablet, Trash2, UserRound } from "lucide-react";
import { lazy, Suspense, useMemo, useState, useSyncExternalStore } from "react";
import { useLocation } from "react-router";
import { useBuddyShell } from "../lib/buddy-shell";
import { ACCENT_IDS, ACCENT_PALETTES, DEFAULT_ACCENT, DEFAULT_DENSITY, type AccentId, type Density, phoneLookOf } from "@timesheet/shared";
import { HomeWidgetRow } from "../components/phone/widget/HomeWidgetRow";
import { endHomeWidget } from "../lib/home-widget";
import { AppearanceSwitches, SignOutButton } from "../components/phone/self/AccountRows";
import { SettingSheet } from "../components/phone/self/SettingSheet";
import { usePhoneFrame } from "../lib/phone-look";
import { useSaveAppearance } from "../lib/use-appearance-save";
import { LookPicker } from "../components/settings/LookPicker";
import { applyAccent, applyDensity, applyMode, currentAccent, currentDensity, currentMode, subscribeTheme, type ThemeMode } from "../lib/theme";
import { useSendOnce } from "../lib/use-send-once";
import { cn } from "../lib/utils";
import { Alert, AlertDescription, AlertTitle } from "../components/ui/alert";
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
import { FaceEnrollmentCard } from "../components/FaceEnrollmentCard";
import { PageHeader } from "../components/PageHeader";
import { Avatar, AvatarFallback, AvatarImage } from "../components/ui/avatar";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { DeviceKeysPanel, useDeviceKeys } from "../components/auth/DeviceKeysPanel";
import { TwoFactorPanel } from "../components/TwoFactorPanel";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "../components/ui/card";
import { DataTable } from "../components/ui/data-table";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../components/ui/select";
import { FileDropzone } from "../components/ui/file-dropzone";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import { Separator } from "../components/ui/separator";
import { Textarea } from "../components/ui/textarea";
import { toast } from "../components/ui/toaster";
import { authApi, fileUrl, type SessionRow } from "../services/api";
import { useAuthStore } from "../store/auth";
import { runInBackground } from "../lib/run-in-background";
import { useHrmsStatus } from "../lib/use-hrms";
import { MyHrProfilePage } from "./MyHrProfile";
import { VibrationSwitch } from "../components/phone/move/VibrationSwitch";
import { WeatherChoice } from "../components/phone/weather";
import { IfModule } from "../components/access/IfModule";

/** `unknown` gets the laptop too: the parser refuses to guess, and a question-mark glyph would
 *  read as an error rather than as "we could not tell". */
const DEVICE_ICON = { desktop: Laptop, mobile: Smartphone, tablet: Tablet, unknown: Laptop } as const;

/** "3 minutes ago" / "2 days ago" — the only framing in which "is this session stale?" is a
 *  glance rather than a subtraction. Absolute timestamps stay in the title attribute. */
function relativeTime(iso: string | null): string {
  if (!iso) return "Not used yet";
  const seconds = Math.round((Date.now() - new Date(iso).getTime()) / 1000);
  if (!Number.isFinite(seconds)) return "Unknown";
  if (seconds < 60) return "Just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  const days = Math.round(hours / 24);
  return `${days} day${days === 1 ? "" : "s"} ago`;
}

const AVATAR_ACCEPT = { "image/png": [".png"], "image/jpeg": [".jpg", ".jpeg"], "image/gif": [".gif"] };
const MAX_AVATAR_MB = 5;

/** Every country libphonenumber knows, named in English and sorted for the picker — built once
 *  at module load, not per render. */
const REGION_NAMES = new Intl.DisplayNames(["en"], { type: "region" });
const COUNTRY_OPTIONS = getCountries()
  .map((code) => ({ code, name: REGION_NAMES.of(code) ?? code, dial: `+${getCountryCallingCode(code)}` }))
  .sort((a, b) => a.name.localeCompare(b.name));

/** The browser's own region (from its locale), falling back to India — the deployment default
 *  timezone's country — when the locale carries no region. A default, never a restriction. */
function detectDeviceCountry(): CountryCode {
  const region = new Intl.Locale(navigator.language).region;
  const known = getCountries();
  return region && (known as string[]).includes(region) ? (region as CountryCode) : "IN";
}

/** The device's own IANA timezone — what "auto-detect" means, and the value backfilled for
 *  users who never chose one. */
const DEVICE_TIMEZONE = Intl.DateTimeFormat().resolvedOptions().timeZone;
const TIMEZONE_OPTIONS = Intl.supportedValuesOf("timeZone");

function initialsFor(name?: string) {
  if (!name) return "?";
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

/**
 * My profile. While the workspace has People (HR), it is the HR profile layout (MyHrProfile.tsx) with these account
 * settings as its Account tab; without it (or until the status loads) the account settings are the whole page, as before.
 */
export function Profile() {
  const status = useHrmsStatus();
  if (status?.entitled.core) return <MyHrProfilePage account={<AccountSettings embedded />} />;
  return <AccountSettings />;
}

function AccountSettings({ embedded = false }: Readonly<{ embedded?: boolean }>) {
  const queryClient = useQueryClient();
  const phone = usePhoneFrame();
  const privateLinked = new URLSearchParams(useLocation().search).has("private-devices");
  const user = useAuthStore((s) => s.user);
  const setUser = useAuthStore((s) => s.setUser);

  const [name, setName] = useState(user?.name ?? "");
  const [bio, setBio] = useState(user?.bio ?? "");
  // Phone lives as country + national number in the UI, and only ever leaves as validated
  // E.164 — the stored value parses back into both fields, so round-trips are lossless.
  const stored = user?.phoneNumber ? parsePhoneNumberFromString(user.phoneNumber) : undefined;
  const [phoneCountry, setPhoneCountry] = useState<CountryCode>(stored?.country ?? detectDeviceCountry());
  const [phoneNational, setPhoneNational] = useState(stored?.nationalNumber ?? "");
  const [timezone, setTimezone] = useState(user?.timezone ?? "");
  /**
   * What the timezone Select DISPLAYS is what saving must PERSIST. The select used to fall back
   * to the device zone for display only (`value={timezone || DEVICE_TIMEZONE}`) while the save
   * still sent null — so the field looked complete, Save reported success, and the onboarding
   * gate went on demanding a timezone that was visibly "set". A new joiner filling in their phone
   * number could never see what was still missing. There is no "no timezone" state in this UI,
   * so the effective value is never empty and the save below never sends null.
   */
  const effectiveTimezone = timezone.trim() || DEVICE_TIMEZONE;

  /** Empty is fine (the field is optional); anything typed must validate for its country. */
  const phoneParsed = phoneNational.trim() ? parsePhoneNumberFromString(phoneNational, phoneCountry) : undefined;
  const phoneValid = !phoneNational.trim() || (phoneParsed?.isValid() ?? false);
  const phoneE164 = phoneNational.trim() && phoneParsed?.isValid() ? phoneParsed.number : null;
  const [currentPassword, setCurrentPassword] = useState("");
  const [nextPassword, setNextPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [confirmRemoveAvatar, setConfirmRemoveAvatar] = useState(false);
  const [picked, setPicked] = useState<File[]>([]);

  const profileMutation = useMutation({
    mutationFn: () =>
      authApi.updateProfile({
        name: name.trim(),
        bio: bio.trim() ? bio.trim() : null,
        phoneNumber: phoneE164,
        timezone: effectiveTimezone
      }),
    onSuccess: (updated) => {
      setUser(updated);
      // A gated new joiner may have just satisfied the profile step — tell the gate NOW rather
      // than letting it poll its way there.
      runInBackground(queryClient.invalidateQueries({ queryKey: ["auth", "onboarding-status"] }));
      toast.success("Profile updated", { description: "Visible across audit logs, approvals, and your team page." });
    },
    onError: (err: any) =>
      toast.error("Could not save profile", { description: err?.response?.data?.message ?? "Try again." })
  });

  const avatarMutation = useMutation({
    mutationFn: (file: File) => authApi.uploadAvatar(file),
    onSuccess: (updated) => {
      setUser(updated);
      setPicked([]);
      runInBackground(queryClient.invalidateQueries({ queryKey: ["users"] }));
      toast.success("Photo updated", { description: "Your new picture shows up across the workspace." });
    },
    onError: (err: any) =>
      toast.error("Avatar upload failed", {
        description: err?.response?.data?.message ?? "Use a PNG, JPG, JPEG, or GIF under 5 MB."
      })
  });

  const removeAvatarMutation = useMutation({
    mutationFn: () => authApi.removeAvatar(),
    onSuccess: (updated) => {
      setUser(updated);
      runInBackground(queryClient.invalidateQueries({ queryKey: ["users"] }));
      toast.success("Avatar removed");
    },
    onError: (err: any) => toast.error("Could not remove avatar", { description: err?.response?.data?.message ?? "Try again." }),
    onSettled: () => setConfirmRemoveAvatar(false)
  });

  const passwordMutation = useMutation({
    mutationFn: () => authApi.changePassword(currentPassword, nextPassword),
    onSuccess: async () => {
      setCurrentPassword("");
      setNextPassword("");
      setConfirmPassword("");
      toast.success("Password updated", { description: "Every other device was signed out for safety." });
      runInBackground(queryClient.invalidateQueries({ queryKey: ["auth", "sessions"] }));
      // The server just cleared mustChangePassword — refresh the stored profile so the
      // "choose your own password" banner disappears without a reload.
      try {
        setUser(await authApi.me());
      } catch {
        /* banner clears on next refresh instead */
      }
    },
    onError: (err: any) =>
      toast.error("Could not update password", {
        description: err?.response?.data?.message ?? "Check your current password and try again."
      })
  });

  const sessionsQuery = useQuery({ queryKey: ["auth", "sessions"], queryFn: () => authApi.sessions() });

  const revokeSessionMutation = useMutation({
    mutationFn: (id: string) => authApi.revokeSession(id),
    onSuccess: () => {
      toast.success("Session signed out");
      runInBackground(queryClient.invalidateQueries({ queryKey: ["auth", "sessions"] }));
    },
    onError: (err: any) => toast.error("Could not sign out that session", { description: err?.response?.data?.message ?? "Try again." })
  });

  // The second press of a double click comes before a button is drawn as disabled.
  const revokeSession = useSendOnce(revokeSessionMutation.mutateAsync);
  const saveProfile = useSendOnce(profileMutation.mutateAsync);
  const updatePassword = useSendOnce(passwordMutation.mutateAsync);

  const sessionColumns = useMemo<ColumnDef<SessionRow, any>[]>(
    () => [
      {
        id: "device",
        accessorFn: (row) => row.device,
        header: "Device",
        // Decoded by the API now — see SessionRow. The page renders the answer instead of
        // re-deriving it from a raw UA string it should not have been sent.
        cell: ({ row }) => {
          const DeviceIcon = DEVICE_ICON[row.original.formFactor] ?? Laptop;
          return (
            <div className="flex items-center gap-2">
              <DeviceIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
              <div className="min-w-0">
                <p className="truncate font-medium">{row.original.device}</p>
                {row.original.current && <Badge variant="info" className="mt-0.5">This device</Badge>}
              </div>
            </div>
          );
        }
      },
      {
        id: "ipAddress",
        accessorFn: (row) => row.ipAddress ?? "Unknown IP",
        header: "IP address",
        cell: ({ row }) => (
          <div className="min-w-0">
            <span className="block font-mono text-xs text-muted-foreground">{row.original.ipAddress ?? "Unknown IP"}</span>
            {/* Every address on a LAN deployment is a 192.168.x; saying which are local is the
                difference between a column of numbers and a column that means something. */}
            {row.original.privateNetwork && <span className="text-[10px] text-muted-foreground">On your network</span>}
          </div>
        )
      },
      {
        id: "lastSeen",
        accessorFn: (row) => row.lastSeenAt ?? row.createdAt,
        header: "Last used",
        // The column that answers the question this table exists for. "Signed in" told you when a
        // session STARTED, which for a 30-day session says almost nothing about whether it is
        // still in use.
        cell: ({ row }) => (
          <span
            className="text-xs text-muted-foreground"
            title={row.original.lastSeenAt ? new Date(row.original.lastSeenAt).toLocaleString() : undefined}
          >
            {relativeTime(row.original.lastSeenAt)}
          </span>
        )
      },
      {
        id: "signedIn",
        accessorFn: (row) => row.createdAt,
        header: "Signed in",
        cell: ({ row }) => <span className="text-xs text-muted-foreground">{new Date(row.original.createdAt).toLocaleString()}</span>
      },
      {
        id: "actions",
        header: () => <span className="block text-right">Actions</span>,
        enableSorting: false,
        cell: ({ row }) =>
          row.original.current ? (
            <div className="flex items-center justify-end gap-1 text-xs text-muted-foreground">
              <Shield className="h-3.5 w-3.5" />Current session
            </div>
          ) : (
            <div className="text-right">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => revokeSession(row.original.id)}
                disabled={revokeSessionMutation.isPending}
              >
                Sign out
              </Button>
            </div>
          )
      }
    ],
    [revokeSession, revokeSessionMutation.isPending]
  );

  const logoutAllMutation = useMutation({
    mutationFn: () => authApi.logoutAll(),
    onSuccess: async () => {
      endHomeWidget();
      await endHere();
      globalThis.location.href = "/login";
    },
    onError: (err: any) => toast.error("Could not sign out everywhere", { description: err?.response?.data?.message ?? "Try again." })
  });

  const logoutAll = useSendOnce(logoutAllMutation.mutateAsync);

  const passwordMismatch = nextPassword.length > 0 && nextPassword !== confirmPassword;
  /** Re-entering the password you already have is not a password change — and on a first sign-in
   *  it is the specific non-change that leaves an admin-known password in place while clearing
   *  the banner that was prompting you to replace it. */
  const passwordReused = nextPassword.length > 0 && nextPassword === currentPassword;

  const profileDirty = useMemo(() => {
    return (
      (name.trim() !== (user?.name ?? "")) ||
      ((bio.trim() || null) !== (user?.bio ?? null)) ||
      (phoneE164 !== (user?.phoneNumber ?? null)) ||
      // Compares the EFFECTIVE value, so an account with no stored timezone starts dirty — the
      // Save button being active is the honest signal that what's displayed isn't saved yet.
      (effectiveTimezone !== (user?.timezone ?? null))
    );
  }, [name, bio, phoneE164, effectiveTimezone, user]);

  const avatarSrc = fileUrl(user?.avatarUrl);
  const bioCount = bio.trim().length;

  return (
    <div className="grid gap-5">
      {!embedded && <PageHeader title="My profile" description="Update your photo, bio, contact info, and credentials. Changes apply immediately." />}

      <Card>
        <CardHeader>
          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 place-items-center rounded-lg bg-primary/10 text-primary">
              <Camera className="h-5 w-5" />
            </div>
            <div>
              <CardTitle>Profile photo</CardTitle>
              <CardDescription>PNG, JPG, JPEG, or GIF. Square images work best. Up to {MAX_AVATAR_MB} MB.</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap items-center gap-5">
            <div className="relative">
              <Avatar className="h-24 w-24 ring-2 ring-border">
                {avatarSrc ? <AvatarImage src={avatarSrc} alt={user?.name ?? "Profile photo"} /> : null}
                <AvatarFallback className="text-2xl">{initialsFor(user?.name)}</AvatarFallback>
              </Avatar>
              {avatarMutation.isPending && (
                <div className="absolute inset-0 grid place-items-center rounded-full bg-background/70 backdrop-blur-xs">
                  <Loader2 className="h-6 w-6 animate-spin text-primary" />
                </div>
              )}
            </div>
            <div className="grid min-w-0 flex-1 basis-64 gap-2">
              <FileDropzone
                aria-label="Upload photo"
                files={picked}
                maxFiles={1}
                maxSizeMb={MAX_AVATAR_MB}
                accept={AVATAR_ACCEPT}
                disabled={avatarMutation.isPending}
                hint={`PNG, JPG, JPEG or GIF, up to ${MAX_AVATAR_MB} MB`}
                onRetry={() => picked[0] && avatarMutation.mutate(picked[0])}
                onChange={(files) => {
                  setPicked(files);
                  if (files[0]) avatarMutation.mutate(files[0]);
                }}
              />
              <div className="flex flex-wrap gap-2">
                {user?.avatarUrl && (
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => setConfirmRemoveAvatar(true)}
                    disabled={removeAvatarMutation.isPending}
                  >
                    <Trash2 className="h-4 w-4" />Remove photo
                  </Button>
                )}
              </div>
              <p className="text-xs text-muted-foreground">Your photo appears in the sidebar, top bar, audit log, and team pages.</p>
            </div>
          </div>
        </CardContent>
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader>
            <div className="flex items-center gap-3">
              <div className="grid h-10 w-10 place-items-center rounded-lg bg-primary/10 text-primary">
                <UserRound className="h-5 w-5" />
              </div>
              <div>
                <CardTitle>About you</CardTitle>
                <CardDescription>What your teammates see on hover, approvals, and audit trails.</CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <form
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (name.trim().length >= 2 && profileDirty && phoneValid) saveProfile();
              }}
            >
              <div className="grid gap-1.5">
                <Label htmlFor="profile-name">Display name</Label>
                <Input id="profile-name" value={name} onChange={(event) => setName(event.target.value)} minLength={2} maxLength={80} />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="profile-email">Email</Label>
                <Input id="profile-email" value={user?.email ?? ""} disabled />
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="profile-bio" className="flex items-center justify-between">
                  <span>Bio</span>
                  <span className={`text-xs font-normal ${bioCount > 600 ? "text-destructive" : "text-muted-foreground"}`}>
                    {bioCount} / 600
                  </span>
                </Label>
                <Textarea
                  id="profile-bio"
                  rows={4}
                  value={bio}
                  onChange={(event) => setBio(event.target.value)}
                  maxLength={600}
                  placeholder="A line or two about your role, the projects you own, or how teammates should reach you."
                />
              </div>
              {/* content-start on both cells for the same reason FormItem carries it (see
                  ui/form.tsx): the timezone cell's helper line makes it the taller sibling, and
                  without packing, the phone cell's stretched rows drifted its controls downward. */}
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid content-start gap-1.5">
                  <Label htmlFor="profile-phone">Phone</Label>
                  <div className="flex gap-2">
                    {/* Country first, number second — the country picks the validation rules,
                        so "is this number valid" always has a defined answer. */}
                    <Select value={phoneCountry} onValueChange={(v) => setPhoneCountry(v as CountryCode)}>
                      <SelectTrigger className="w-34 shrink-0" aria-label="Country code">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="max-h-72">
                        {COUNTRY_OPTIONS.map((c) => (
                          <SelectItem key={c.code} value={c.code}>
                            {c.code} {c.dial}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Input
                      id="profile-phone"
                      className="min-w-0 flex-1"
                      value={phoneNational}
                      onChange={(event) => setPhoneNational(event.target.value.replace(/[^\d\s().-]/g, ""))}
                      maxLength={20}
                      inputMode="tel"
                      placeholder={phoneCountry === "IN" ? "98765 43210" : "phone number"}
                      aria-invalid={!phoneValid}
                    />
                  </div>
                  {!phoneValid && (
                    <p className="text-xs text-destructive">
                      Not a valid {REGION_NAMES.of(phoneCountry)} number — check the digits (saved as{" "}
                      {COUNTRY_OPTIONS.find((c) => c.code === phoneCountry)?.dial}…).
                    </p>
                  )}
                </div>
                <div className="grid content-start gap-1.5">
                  <Label htmlFor="profile-tz">Timezone</Label>
                  <div className="flex gap-2">
                    <Select value={effectiveTimezone} onValueChange={setTimezone}>
                      <SelectTrigger id="profile-tz" className="min-w-0 flex-1">
                        <SelectValue placeholder="Pick a timezone" />
                      </SelectTrigger>
                      <SelectContent className="max-h-72">
                        {TIMEZONE_OPTIONS.map((tz) => (
                          <SelectItem key={tz} value={tz}>
                            {tz}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {effectiveTimezone !== DEVICE_TIMEZONE && (
                      <Button type="button" variant="outline" className="shrink-0" onClick={() => setTimezone(DEVICE_TIMEZONE)}>
                        Use device
                      </Button>
                    )}
                  </div>
                  <p className="text-xs text-muted-foreground">
                    Your device reports <span className="font-medium">{DEVICE_TIMEZONE}</span> — detected from the
                    browser, not from where the server runs.
                  </p>
                </div>
              </div>
              <Separator />
              <div className="flex items-center justify-between rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">
                <span>Role</span>
                <span className="inline-flex items-center gap-1 font-semibold text-foreground">
                  <ShieldCheck className="h-3.5 w-3.5 text-primary" />
                  {user?.role}
                </span>
              </div>
              {user?.manager && (
                <div className="flex items-center justify-between rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground">
                  <span>Reports to</span>
                  <span className="font-semibold text-foreground">{user.manager.name}</span>
                </div>
              )}
              <LeaveProfileSummary manager={user?.manager} />
              <Button
                type="submit"
                disabled={profileMutation.isPending || name.trim().length < 2 || !profileDirty}
              >
                {profileMutation.isPending ? "Saving..." : (<><Save className="h-4 w-4" />Save profile</>)}
              </Button>
            </form>
          </CardContent>
        </Card>

        <SettingSheet icon={Palette} title="Look and theme" text="Theme, look, accent colour and density">
          <AppearanceCard />
          <VibrationSwitch />
          <WeatherChoice />
        </SettingSheet>

        <IfModule module="leave.calendar_feed">
          <SettingSheet icon={CalendarDays} title="Calendar sync" text="Leave and holidays in your own calendar">
            <CalendarFeedCard />
          </SettingSheet>
        </IfModule>

        <CelebrationsProfileCard />

        <ProbationProfileCard />

        <SettingSheet icon={KeyRound} title="Change password" text="Signs out every other device">
        <Card>
          <CardHeader>
            <div className="flex items-center gap-3">
              <div className="grid h-10 w-10 place-items-center rounded-lg bg-warning/10 text-warning-ink">
                <KeyRound className="h-5 w-5" />
              </div>
              <div>
                <CardTitle>Change password</CardTitle>
                <CardDescription>Use at least 8 characters. You stay signed in here, and every other device is signed out.</CardDescription>
              </div>
            </div>
          </CardHeader>
          <CardContent>
            <form
              className="grid gap-4"
              onSubmit={(event) => {
                event.preventDefault();
                if (!passwordMismatch && !passwordReused && nextPassword.length >= 8) updatePassword();
              }}
            >
              <div className="grid gap-1.5">
                <Label>Current password</Label>
                <Input type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} minLength={8} />
              </div>
              <div className="grid gap-1.5">
                <Label>New password</Label>
                <Input
                  type="password"
                  value={nextPassword}
                  onChange={(event) => setNextPassword(event.target.value)}
                  minLength={8}
                  aria-invalid={passwordReused || undefined}
                />
              </div>
              <div className="grid gap-1.5">
                <Label>Confirm new password</Label>
                <Input type="password" value={confirmPassword} onChange={(event) => setConfirmPassword(event.target.value)} minLength={8} />
              </div>
              {/* The server refuses this too (auth.service.ts compares the new password against the
                  stored hash) — this is the half that says so before the round trip, and while the
                  user is still looking at the field. Both halves exist because the server one is
                  the rule and this one is the manners. */}
              {passwordReused && (
                <Alert variant="warning">
                  <AlertTitle>That's the password you already have</AlertTitle>
                  <AlertDescription>
                    Choose a different one — re-entering the current password wouldn't change anything, and if an
                    administrator set it, they'd still know it.
                  </AlertDescription>
                </Alert>
              )}
              {passwordMismatch && (
                <Alert variant="warning">
                  <AlertTitle>Passwords don't match yet</AlertTitle>
                  <AlertDescription>Re-type the new password to confirm.</AlertDescription>
                </Alert>
              )}
              <Button
                type="submit"
                disabled={
                  passwordMutation.isPending ||
                  passwordMismatch ||
                  passwordReused ||
                  nextPassword.length < 8 ||
                  currentPassword.length < 8
                }
              >
                {passwordMutation.isPending ? "Updating..." : "Update password"}
              </Button>
            </form>
          </CardContent>
        </Card>
        </SettingSheet>
      </div>

      <SettingSheet icon={Bell} title="App and notifications" text="Install the app, and notices on this device" anchor="#devices">
        <DevicesCard />
      </SettingSheet>

      <HomeWidgetRow />

      <SettingSheet icon={ShieldCheck} title="Two-factor sign-in" text="A code from an authenticator app">
      <Card>
        <CardHeader>
          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 place-items-center rounded-lg bg-primary/10 text-primary">
              <ShieldCheck className="h-5 w-5" />
            </div>
            <div>
              <CardTitle>Two-factor sign-in</CardTitle>
              <CardDescription>A code from an authenticator app, asked for each time you sign in with a password.</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <TwoFactorPanel />
        </CardContent>
      </Card>
      </SettingSheet>

      <DeviceKeysRow />

      <SettingSheet icon={Laptop} title="Signed-in devices" text="Sign one out, or all of them">
      <Card>
        <CardHeader>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="grid h-10 w-10 place-items-center rounded-lg bg-primary/10 text-primary">
                <Laptop className="h-5 w-5" />
              </div>
              <div>
                <CardTitle>Active sessions</CardTitle>
                <CardDescription>Every device currently signed in to your account.</CardDescription>
              </div>
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => logoutAll()}
              disabled={logoutAllMutation.isPending}
            >
              <LogOut className="h-4 w-4" />Sign out everywhere
            </Button>
          </div>
        </CardHeader>
        <CardContent>
          <DataTable
            columns={sessionColumns}
            data={sessionsQuery.data ?? []}
            isLoading={sessionsQuery.isLoading}
            searchPlaceholder="Search sessions..."
            emptyMessage="No active sessions found."
            pageSize={10}
          />
        </CardContent>
      </Card>
      </SettingSheet>

      <PrivateDevicesRow linked={privateLinked} />

      {/* Renders nothing unless the workspace has face verification enabled and this user is
          covered by it — see FaceEnrollmentCard. */}
      <FaceEnrollmentCard />

      {phone && <SignOutButton />}

      <AlertDialog open={confirmRemoveAvatar} onOpenChange={setConfirmRemoveAvatar}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove your photo?</AlertDialogTitle>
            <AlertDialogDescription>
              <ImageOff className="mr-1 inline h-4 w-4 align-text-bottom text-muted-foreground" />
              You can upload a new one any time.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => removeAvatarMutation.mutate()}
              className="bg-destructive text-destructive-foreground hover:brightness-110"
            >
              Remove photo
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/** Only in the phone app, or for somebody who has such a phone: a browser alone can't add one. */
function DeviceKeysRow() {
  const { show } = useDeviceKeys();
  if (!show) return null;
  return (
    <SettingSheet icon={Fingerprint} title="Fingerprint or face sign-in" text="Phones that can sign you in without a password">
      <Card>
        <CardHeader>
          <div className="flex items-center gap-3">
            <div className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
              <Fingerprint className="h-5 w-5" />
            </div>
            <div>
              <CardTitle>Fingerprint or face sign-in</CardTitle>
              <CardDescription>Your password is not saved, and your fingerprint or face never leaves the phone.</CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <DeviceKeysPanel />
        </CardContent>
      </Card>
    </SettingSheet>
  );
}

function PrivateDevicesRow({ linked }: Readonly<{ linked: boolean }>) {
  const has = useBuddyShell((s) => s.private !== null);
  if (!has && !linked) return null;
  return (
    <SettingSheet icon={Lock} title="Private chat devices" text="What can open your private messages" startOpen={linked}>
      <PrivateDevicesCard />
    </SettingSheet>
  );
}

// The list comes with Private chat's engine, which nothing else on this page may load.
const PrivateDevices = lazy(() => import("../components/buddy/private/Devices").then((m) => ({ default: m.Devices })));

/** Only for who has Private chat (the menu knows), or comes here from one of its notices. */
function PrivateDevicesCard() {
  const has = useBuddyShell((s) => s.private !== null);
  const { search } = useLocation();
  if (!has && !new URLSearchParams(search).has("private-devices")) return null;
  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-lg bg-primary/10 text-primary">
            <Lock className="h-5 w-5" />
          </div>
          <div>
            <CardTitle>Private chat devices</CardTitle>
            <CardDescription>The browsers and apps that can open your private messages.</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <Suspense fallback={<p role="status" className="text-sm text-muted-foreground">Loading…</p>}>
          <PrivateDevices />
        </Suspense>
      </CardContent>
    </Card>
  );
}

/**
 * Theme mode and accent, per person.
 *
 * WHY IT SAVES ON CLICK AND NOT ON SUBMIT: the screen changes the instant a swatch is pressed, so a
 * Save button underneath would be asking somebody to confirm what they are already looking at. The
 * paint happens first, synchronously, through the same `applyMode`/`applyAccent` the Topbar toggle
 * uses — then the profile PATCH runs. If the save fails the colours stay (they are right for this
 * session) and the toast says the choice will not follow them to another device.
 *
 * WHY SWATCHES ARE BUTTONS WITH NAMES, NOT COLOURED DIVS: a colour alone is not a label. Each swatch
 * carries its palette's name for a screen reader and radio semantics for the selected one. The
 * focus ring is drawn in `--ring`, which the accent itself sets, so the indicator is always the
 * colour that was just chosen. Every target is ≥44px, per the V12 plan's touch rule.
 *
 * `document.documentElement` is read for the swatch preview colour — the mode subscription above
 * re-renders this component on every theme flip, so the preview follows the theme without its own
 * listener.
 */
export function AppearanceCard() {
  const phone = usePhoneFrame();
  const user = useAuthStore((s) => s.user);
  const design = user?.phoneDesign;
  const ownLook = user?.appearance?.look;
  const look = phoneLookOf(design, ownLook);
  const mode = useSyncExternalStore(subscribeTheme, currentMode, () => "system" as ThemeMode);
  const accent = useSyncExternalStore(subscribeTheme, currentAccent, () => DEFAULT_ACCENT);
  const density = useSyncExternalStore(subscribeTheme, currentDensity, () => DEFAULT_DENSITY);
  const previewTheme = typeof document !== "undefined" && document.documentElement.classList.contains("dark") ? "dark" : "light";

  const { save, chooseLook } = useSaveAppearance();

  const chooseMode = (next: ThemeMode) => {
    applyMode(next);
    save.mutate({ mode: next, accent, density, look: ownLook });
  };
  const chooseAccent = (next: AccentId) => {
    applyAccent(next);
    save.mutate({ mode, accent: next, density, look: ownLook });
  };
  const chooseDensity = (next: Density) => {
    applyDensity(next);
    save.mutate({ mode, accent, density: next, look: ownLook });
  };

  const densities: Array<{ value: Density; label: string; hint: string; Icon: typeof Rows3 }> = [
    { value: "comfortable", label: "Comfortable", hint: "Today's spacing", Icon: Rows3 },
    { value: "compact", label: "Compact", hint: "More on screen", Icon: Rows4 }
  ];

  const modes: Array<{ value: ThemeMode; label: string; hint: string; Icon: typeof Sun }> = [
    { value: "system", label: "System", hint: "Follows your device", Icon: Monitor },
    { value: "light", label: "Light", hint: "Always light", Icon: Sun },
    { value: "dark", label: "Dark", hint: "Always dark", Icon: Moon }
  ];

  const dark = previewTheme === "dark";

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
            <Palette className="h-5 w-5" />
          </div>
          <div>
            <CardTitle>Appearance</CardTitle>
            <CardDescription>Theme, accent colour and density. Saved to your profile, so every device you sign in on matches.</CardDescription>
          </div>
        </div>
      </CardHeader>
      <CardContent className="grid gap-5">
        {phone && <AppearanceSwitches dark={dark} compact={density === "compact"} onDark={(on) => chooseMode(on ? "dark" : "light")} onCompact={(on) => chooseDensity(on ? "compact" : "comfortable")} />}
        <div className="grid gap-2">
          <p id="appearance-theme-label" className="text-sm font-medium">Theme</p>
          <div role="radiogroup" aria-labelledby="appearance-theme-label" className="grid grid-cols-3 gap-2">
            {modes.map(({ value, label, hint, Icon }) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={mode === value}
                onClick={() => chooseMode(value)}
                className={cn(
                  "flex min-h-[44px] flex-col items-start gap-0.5 rounded-lg border px-3 py-2 text-left transition-colors",
                  "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                  mode === value ? "border-primary bg-primary/10" : "border-border hover:bg-muted/60"
                )}
              >
                <span className="flex items-center gap-1.5 text-sm font-medium">
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  {label}
                </span>
                <span className="text-[11px] text-muted-foreground">{hint}</span>
              </button>
            ))}
          </div>
        </div>

        {look && (
          <div className="grid gap-2">
            <LookPicker label="Look on phones and tablets" value={look} disabled={design?.fixed} onChange={chooseLook} />
            <p className="text-xs text-muted-foreground">{design?.fixed ? "Your workspace has chosen one look for everybody." : "Computers look the same with both."}</p>
          </div>
        )}

        <div className="grid gap-2">
          <p id="appearance-accent-label" className="text-sm font-medium">Accent</p>
          <div role="radiogroup" aria-labelledby="appearance-accent-label" className="flex flex-wrap gap-2">
            {ACCENT_IDS.map((id) => {
              const palette = ACCENT_PALETTES[id][previewTheme];
              return (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={accent === id}
                  aria-label={ACCENT_PALETTES[id].label}
                  title={ACCENT_PALETTES[id].label}
                  onClick={() => chooseAccent(id)}
                  // Absolute pixels, not `h-11`: this app's root font-size is 14px at EVERY width
                  // (index.css sets it globally), so a rem-based 2.75rem swatch renders at 38.5px on
                  // desktop and phone alike — under the 44px touch rule the V12 plan requires. The mode
                  // buttons above pass only because `min-h-[44px]` is absolute. Measured in the live app
                  // at 390, 768 and 1366px; the first guess ("phones only") was wrong and is recorded in
                  // the V12 Auto-Heal Log, because every `h-11` target in the app has the same property.
                  className={cn(
                    "grid h-[44px] w-[44px] place-items-center rounded-full border-2 transition-transform",
                    "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                    accent === id ? "border-foreground" : "border-transparent hover:scale-105"
                  )}
                  style={{ backgroundColor: `hsl(${palette.primary})` }}
                >
                  {accent === id && <Check className="h-4 w-4" aria-hidden="true" style={{ color: `hsl(${palette.foreground})` }} />}
                </button>
              );
            })}
          </div>
          <p className="text-xs text-muted-foreground">
            {ACCENT_PALETTES[accent].label} is selected. Every accent meets WCAG AA contrast in both themes.{look === "classic" && " The Classic look has its own colours: on phones and tablets the accent is not used."}
          </p>
        </div>

        <div className="grid gap-2">
          <p id="appearance-density-label" className="text-sm font-medium">Density</p>
          <div role="radiogroup" aria-labelledby="appearance-density-label" className="grid grid-cols-2 gap-2">
            {densities.map(({ value, label, hint, Icon }) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={density === value}
                onClick={() => chooseDensity(value)}
                className={cn(
                  "flex min-h-[44px] flex-col items-start gap-0.5 rounded-lg border px-3 py-2 text-left transition-colors",
                  "focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
                  density === value ? "border-primary bg-primary/10" : "border-border hover:bg-muted/60"
                )}
              >
                <span className="flex items-center gap-1.5 text-sm font-medium">
                  <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                  {label}
                </span>
                <span className="text-[11px] text-muted-foreground">{hint}</span>
              </button>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">Compact tightens text and spacing across the app. Buttons and controls keep their full touch size.</p>
        </div>
      </CardContent>
    </Card>
  );
}
