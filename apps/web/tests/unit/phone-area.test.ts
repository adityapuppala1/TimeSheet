/** The subject of a page, which gives it its colour in the Classic look; the theme saved in order; the punch told once. */
import type { AuthUser } from "@timesheet/shared";
import { afterEach, expect, it, vi } from "vitest";
import { SETTINGS_GROUPS } from "../../src/components/phone/settings/areas";
import { toast } from "../../src/components/ui/toaster";
import { areaOf, settingsAreaColour } from "../../src/lib/phone-area";
import { firstNotice } from "../../src/lib/punch-in-gate";
import { ownClock, ownDate, ownInstant } from "../../src/lib/own-clock";
import { rememberTheme } from "../../src/lib/remember-theme";
import { authApi } from "../../src/services/api";
import { useAuthStore } from "../../src/store/auth";

afterEach(() => {
  vi.restoreAllMocks();
  useAuthStore.setState({ user: undefined });
  localStorage.clear();
});

it("takes the longest address that fits, and only whole parts of it", () => {
  expect(areaOf("/app")).toBe("home");
  expect(areaOf("/app/attendance/team")).toBe("time");
  expect(areaOf("/app/attendance/leave?new=1")).toBe("leave");
  expect(areaOf("/app/people/payroll/7#total")).toBe("money");
  expect(areaOf("/app/people/abc")).toBe("people");
  expect(areaOf("/app/chatter")).toBe("home");
});

it("gives an area of the settings the colour of what it is about", () => {
  expect(areaOf("/app/settings")).toBe("admin");
  expect(areaOf("/app/settings?tab=attendance")).toBe("time");
  const used = new Set(SETTINGS_GROUPS.flatMap((g) => g.areas).map((a) => settingsAreaColour(a.value)));
  expect(used.size).toBeGreaterThan(4);
});

it("saves quick switches in order, and only the last answer counts", async () => {
  const user = { id: "u1", appearance: null } as unknown as AuthUser;
  useAuthStore.setState({ user });
  const sent: string[] = [];
  const answers: ((u: AuthUser) => void)[] = [];
  vi.spyOn(authApi, "updateProfile").mockImplementation((input) => {
    sent.push(input.appearance!.mode!);
    return new Promise((done) => answers.push(done));
  });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  rememberTheme("dark");
  rememberTheme("light");
  await settle();
  expect(sent).toEqual(["dark"]);
  answers[0]!({ ...user, name: "first" } as AuthUser);
  await settle();
  expect(sent).toEqual(["dark", "light"]);
  expect(useAuthStore.getState().user?.name).toBeUndefined();
  answers[1]!({ ...user, name: "last" } as AuthUser);
  await settle();
  expect(useAuthStore.getState().user?.name).toBe("last");
});

it("says when a theme was not saved", async () => {
  useAuthStore.setState({ user: { id: "u1", appearance: null } as unknown as AuthUser });
  vi.spyOn(authApi, "updateProfile").mockRejectedValue(new Error("offline"));
  const said = vi.spyOn(toast, "error").mockImplementation(() => "");
  rememberTheme("dark");
  await new Promise((r) => setTimeout(r, 0));
  expect(said).toHaveBeenCalledOnce();
});

it("tells a punch once, also after the page was started again", () => {
  expect(firstNotice("2027-01-01T03:20:00Z")).toBe(true);
  expect(firstNotice("2027-01-01T03:20:00Z")).toBe(false);
  expect(firstNotice("2027-01-02T03:20:00Z")).toBe(true);
});

it("shows the person's own punch on the clock of their own zone", () => {
  const at = "2027-01-01T03:20:00Z";
  const hour = (zone: string) => {
    useAuthStore.setState({ user: { id: "u1", timezone: zone } as unknown as AuthUser });
    return ownDate(at).getHours() * 60 + ownDate(at).getMinutes();
  };
  expect(hour("Asia/Kolkata")).toBe(8 * 60 + 50);
  expect(hour("Europe/London")).toBe(3 * 60 + 20);
  expect(ownClock(null)).toBe("");
  // A correction is typed as read, and has to come back as the same instant, also in the week in which the clocks change.
  for (const zone of ["Asia/Kolkata", "Europe/London", "America/New_York"]) {
    useAuthStore.setState({ user: { id: "u1", timezone: zone } as unknown as AuthUser });
    for (const day of ["2027-01-04", "2027-03-15", "2027-03-29"]) expect(ownDate(ownInstant(day, "09:05")).toString()).toContain("09:05:00");
  }
  expect(ownInstant("2027-01-04", "09:05").toISOString()).toBe("2027-01-04T14:05:00.000Z");
});
