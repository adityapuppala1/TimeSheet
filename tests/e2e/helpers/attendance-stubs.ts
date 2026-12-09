/**
 * Stubbed attendance data for the Team calendar, person dialog and punch-in pop-up specs.
 *
 * WHY STUBS: these screens read real people's punches, and the specs must never punch in as a real
 * person or depend on whatever the dev database holds. Every route the screens call is fulfilled here,
 * including the punch-in POST, so nothing is written and no email is sent.
 *
 * The week is generated relative to TODAY (the browser's local day) so "elapsed" and "future" always
 * mean something: Ava is always in, Ben is late on Tuesdays and absent on Mondays, Chen is on leave
 * (approved Wed-Thu, plus a half day), Dev has two absences, Eli punched in only today.
 */
import type { Page } from "@playwright/test";

const pad = (n: number) => String(n).padStart(2, "0");
export const keyOf = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
export const addDays = (key: string, n: number) => {
  const d = new Date(`${key}T12:00:00`);
  d.setDate(d.getDate() + n);
  return keyOf(d);
};
const at = (key: string, h: number, m = 0) => new Date(`${key}T${pad(h)}:${pad(m)}:00`).toISOString();
const isWeekend = (key: string) => [0, 6].includes(new Date(`${key}T12:00:00`).getDay());

export const TODAY = keyOf(new Date());

export const PEOPLE = [
  { id: "u-ava", name: "Ava Patel", title: "SENIOR_DEVELOPER" },
  { id: "u-ben", name: "Ben Okafor", title: "DESIGNER" },
  { id: "u-chen", name: "Chen Wei", title: "QA_ENGINEER" },
  { id: "u-dev", name: "Dev Sharma", title: "DEVELOPER" },
  { id: "u-eli", name: "Eli Novak", title: "PRODUCT_MANAGER" }
] as const;

type Day = Record<string, unknown>;

/** One person's day for the stub grid. `punches` mirrors `?punches=1`. */
function dayFor(id: string, key: string, punches: boolean): Day {
  if (isWeekend(key)) return { status: "WEEKEND" };
  if (key.endsWith("-12-25")) return { status: "HOLIDAY", holidayName: "Christmas Day" };
  const dow = new Date(`${key}T12:00:00`).getDay(); // 1 = Mon
  const present = (inH: number, inM: number, outH: number | null, extra: Day = {}): Day => ({
    status: "PRESENT",
    ...extra,
    ...(punches ? { punchInAt: at(key, inH, inM), punchOutAt: outH == null || key === TODAY ? null : at(key, outH, 30) } : {})
  });
  if (key > TODAY) return id === "u-chen" && [3, 4].includes(dow) ? { status: "LEAVE", leaveTypeCode: "PL", leaveTypeName: "Privilege leave" } : { status: "PENDING" };
  switch (id) {
    case "u-ava":
      return present(9, 0, 17);
    case "u-ben":
      if (dow === 1) return key === TODAY ? { status: "PENDING" } : { status: "ABSENT" };
      return present(dow === 2 ? 10 : 9, dow === 2 ? 40 : 5, 18);
    case "u-chen":
      if ([3, 4].includes(dow)) return { status: "LEAVE", leaveTypeCode: "PL", leaveTypeName: "Privilege leave" };
      if (dow === 5) return present(9, 20, 13, { halfDay: "SECOND_HALF", leaveTypeCode: "CL", leaveTypeName: "Casual leave" });
      return present(9, 15, 17);
    case "u-dev":
      if ([2, 4].includes(dow)) return key === TODAY ? { status: "PENDING" } : { status: "ABSENT" };
      return present(9, 30, 18);
    default:
      return key === TODAY ? present(9, 50, null) : { status: "ABSENT" };
  }
}

export interface StubOptions {
  /** Pass false to leave the punch-in pop-up closed (a punch already exists). */
  punchedIn?: boolean;
  /** Seconds-long geolocation failures etc. are driven from the spec; this only decides me/today. */
  locationMode?: "OFF" | "OPTIONAL" | "REQUIRED";
  /** The POST /attendance/punch-in answer: ok, or an error like a site block. */
  punchResult?: { status: number; body: unknown };
}

export async function stubAttendance(page: Page, opts: StubOptions = {}): Promise<{ punchPosts: () => number }> {
  let posts = 0;
  const punchedIn = opts.punchedIn ?? true;
  const record = { id: "r1", workDate: TODAY, punchInAt: at(TODAY, 9, 5), punchOutAt: null, source: "WEB", sourceLabel: "Web", flagged: false, faceVerified: false, hasLocation: true, siteLabel: "At Bengaluru HQ" };

  // The Team calendar tab exists only when Leave is on; the CI seed leaves it off, so stub it on.
  await page.route("**/api/leave/status", (route) =>
    route.fulfill({ json: { enabled: true, leaveYearStartMonth: 1, compOffEnabled: false } }),
  );

  await page.route("**/api/attendance/me/today", (route) =>
    route.fulfill({
      json: {
        enabled: true,
        punchInMode: "OPTIONAL",
        locationMode: opts.locationMode ?? "OPTIONAL",
        faceRequired: false,
        consentNeeded: false,
        consentText: "",
        dateKey: TODAY,
        status: punchedIn ? "PRESENT" : "PENDING",
        isWorkingDay: true,
        holidayName: null,
        latenessEnabled: true,
        expectedStartMinute: 570,
        record: punchedIn ? record : null,
        steps: (opts.locationMode ?? "OPTIONAL") === "OFF" ? [] : ["LOCATION"]
      }
    })
  );
  await page.route("**/api/attendance/punch-in", (route) => {
    posts += 1;
    const r = opts.punchResult ?? { status: 200, body: { created: true, record } };
    return route.fulfill({ status: r.status, json: r.body });
  });

  await page.route("**/api/attendance/team/today**", (route) =>
    route.fulfill({
      json: {
        date: TODAY,
        summary: { WEEKEND: 0, HOLIDAY: 0, LEAVE: 0, PRESENT: 4, ABSENT: 0, PENDING: 1 },
        late: 1,
        total: PEOPLE.length,
        page: 1,
        pageSize: 100,
        rows: PEOPLE.map((p) => {
          const d = dayFor(p.id, TODAY, true) as { status: string; punchInAt?: string };
          return {
            user: { id: p.id, name: p.name, email: `${p.id}@example.test`, avatarUrl: null, title: p.title },
            status: d.status,
            holidayName: null,
            leave: null,
            punch: d.punchInAt ? { punchInAt: d.punchInAt, source: "WEB", sourceLabel: "Web", location: "Location shared", face: "NONE" } : null,
            timesheet: { state: "NONE", hours: 0 },
            missedReason: null,
            reminderSent: false
          };
        })
      }
    })
  );

  await page.route("**/api/attendance/day-grid**", (route) => {
    const url = new URL(route.request().url());
    const from = url.searchParams.get("from")!;
    const to = url.searchParams.get("to")!;
    const punches = url.searchParams.get("punches") === "1";
    const keys: string[] = [];
    for (let k = from; k <= to; k = addDays(k, 1)) keys.push(k);
    return route.fulfill({
      json: {
        enabled: true,
        attendanceEnabled: true,
        leaveEnabled: true,
        from,
        to,
        leaveTypes: [],
        people: PEOPLE.map((p) => ({ userId: p.id, name: p.name, days: Object.fromEntries(keys.map((k) => [k, dayFor(p.id, k, punches)])), summary: {} }))
      }
    });
  });

  await page.route("**/api/leave/team**", (route) => {
    const url = new URL(route.request().url());
    const from = url.searchParams.get("from")!;
    const to = url.searchParams.get("to")!;
    const items: unknown[] = [];
    // Chen's approved leave on every Wed-Thu pair in the window, and a pending Friday for Ben.
    for (let k = from; k <= to; k = addDays(k, 1)) {
      const dow = new Date(`${k}T12:00:00`).getDay();
      const base = { leaveYear: 2026, days: 2, approverId: null, decidedAt: null, overriddenBySuperAdmin: false, cancelledAt: null, source: "WEB", createdAt: at(k, 8), startHalf: "FULL", endHalf: "FULL" };
      if (dow === 3) items.push({ ...base, id: `l-chen-${k}`, status: "APPROVED", startDate: k, endDate: addDays(k, 1), leaveType: { id: "t1", code: "PL", name: "Privilege leave", colour: null, isPaid: true }, user: { id: "u-chen", name: "Chen Wei", email: "c@example.test", avatarUrl: null } });
      if (dow === 5 && k > TODAY) items.push({ ...base, id: `l-ben-${k}`, days: 1, status: "PENDING", startDate: k, endDate: k, leaveType: { id: "t2", code: "CL", name: "Casual leave", colour: null, isPaid: true }, user: { id: "u-ben", name: "Ben Okafor", email: "b@example.test", avatarUrl: null } });
    }
    return route.fulfill({ json: { from, to, items } });
  });

  await page.route("**/api/attendance/team/*/timeline**", (route) => {
    const events = [
      { kind: "LOGIN", at: at(TODAY, 9, 1), label: "Signed in", detail: "Chrome on Windows" },
      { kind: "PUNCH_IN", at: at(TODAY, 9, 5), label: "Punched in", detail: "Web · Location shared" },
      { kind: "TIMESHEET_UPDATED", at: at(TODAY, 11, 40), label: "Updated a timesheet", detail: "3.5h" },
      { kind: "REMINDER_EMAIL", at: at(addDays(TODAY, -1), 11, 0), label: "Punch-in reminder sent", detail: null },
      { kind: "PUNCH_IN", at: at(addDays(TODAY, -1), 9, 10), label: "Punched in", detail: "Web · Location shared" },
      { kind: "TIMESHEET_SUBMITTED", at: at(addDays(TODAY, -2), 17, 55), label: "Submitted a timesheet", detail: "8h" }
    ];
    return route.fulfill({ json: { user: { id: "u-ava", name: "Ava Patel", timezone: null }, events } });
  });

  return { punchPosts: () => posts };
}
