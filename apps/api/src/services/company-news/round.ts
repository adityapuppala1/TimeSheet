/** One round of company news for one workspace: each kind by itself, so that one that fails stops no other, and only what the workspace has switched on. */
import type { CompanyNewsKind } from "@timesheet/shared";
import { errorCodeOf } from "../../utils/error-code.js";
import { getAttendanceSettings } from "../attendance-settings.service.js";
import { companyNewsSwitches } from "../push/settings.js";
import { tellClosingAnnouncements, tellClosingSurveys } from "./closing.js";
import { forgetOldNews } from "./deliver.js";
import { tellHolidays, tellNewColleagues, tellOwnDays, tellTeamDays, type Round } from "./morning.js";
import { isMorning, loadNewsPeople, morningHour, teamsOf } from "./people.js";

type Part = readonly [name: string, kind: CompanyNewsKind, tell: (round: Round, now: Date) => Promise<number>];
const byId = (round: Round) => new Map(round.due.map((p) => [p.id, p]));
const PARTS: readonly Part[] = [
  ["own days", "newsOwnDay", tellOwnDays],
  ["team days", "newsTeamDay", tellTeamDays],
  ["new colleagues", "newsColleague", tellNewColleagues],
  ["holidays", "newsHoliday", tellHolidays],
  ["closing surveys", "newsClosing", (round, now) => tellClosingSurveys(byId(round), now)],
  ["closing announcements", "newsClosing", (round, now) => tellClosingAnnouncements(byId(round), now)]
];

/** How many notices were written. Logs counts only. */
export async function runCompanyNews(now = new Date()): Promise<number> {
  await forgetOldNews(new Date(Math.min(now.getTime(), Date.now())));
  const switches = await companyNewsSwitches();
  const parts = PARTS.filter(([, kind]) => switches[kind]);
  if (parts.length === 0) return 0;
  const from = morningHour((await getAttendanceSettings())?.expectedStartMinute);
  const people = await loadNewsPeople(now);
  const due = people.filter((p) => isMorning(p, from));
  if (due.length === 0) return 0;
  const round: Round = { people, due, teamOf: teamsOf(people) };
  let sent = 0;
  for (const [name, , tell] of parts) {
    try {
      sent += await tell(round, now);
    } catch (error) {
      console.error(`[company-news] ${name} failed: ${errorCodeOf(error)}`);
    }
  }
  return sent;
}
