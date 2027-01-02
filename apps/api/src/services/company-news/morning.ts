/**
 * What TimeSphere tells people in the morning of their own day: their own birthday or work anniversary, those of their team, somebody new in it, and a holiday
 * tomorrow. Who may be named on a birthday or an anniversary is decided where the Celebrations page decides it (celebrantsOf): the switch, people who chose to be
 * left out, employees only, 29 February. Here it is only narrowed: to the team, and to people who are active and have started.
 *
 * Never a year of birth or an age. Whoever chose to be left out of Celebrations gets no greeting either; their profile says so.
 */
import { addDaysKey } from "../leave-calc.js";
import { loadHolidays } from "../attendance-team.service.js";
import { safeFirstName } from "../celebration-messages.js";
import { isCelebrationsOn, type CelebrationItem } from "../celebrations.service.js";
import { attendanceOrLeaveOn } from "../leave-capacity.service.js";
import { celebrantsOf } from "../my-day.service.js";
import { deliverNews, type NewsNotice } from "./deliver.js";
import type { NewsPerson } from "./people.js";

export interface Round {
  /** Everybody, as names and teams. */
  people: readonly NewsPerson[];
  /** Those for whom it is morning. */
  due: readonly NewsPerson[];
  teamOf: (person: NewsPerson) => NewsPerson[];
}

const CELEBRATIONS = "/app/celebrations";
/** A first day that was entered late, or an account that opened late, is still news for so long. */
const NEW_FOR_DAYS = 7;
const MOST_NAMES = 3;
export function namesOf(names: readonly string[]): string {
  const [shown, more] = [names.slice(0, MOST_NAMES), names.length - MOST_NAMES];
  if (more > 0) return `${shown.join(", ")} and ${more} more`;
  return shown.length < 2 ? (shown[0] ?? "") : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1)}`;
}

/** Who celebrates on each day that it is now for somebody: two or three days, wherever people are. */
async function celebrantsByDay({ people, due }: Round): Promise<Map<string, CelebrationItem[]>> {
  const known = new Set(people.map((p) => p.id));
  const days = [...new Set(due.map((p) => p.day))];
  // Everybody may see the same people (visibleWhere), so one question for each day is enough.
  const found = await Promise.all(days.map((day) => celebrantsOf({ id: "", role: "EMPLOYEE" }, day)));
  return new Map(days.map((day, i) => [day, found[i].filter((item) => known.has(item.userId))]));
}

export function greeting(name: string, items: readonly Pick<CelebrationItem, "kind" | "years">[]): { title: string; body: string } {
  const first = safeFirstName(name);
  const hello = first === safeFirstName("") ? "" : `, ${first}`;
  const years = items.find((i) => i.kind === "ANNIVERSARY")?.years;
  const what = [...(items.some((i) => i.kind === "BIRTHDAY") ? ["birthday"] : []), ...(years ? ["work anniversary"] : [])].join(" and ");
  const unit = years === 1 ? "year" : "years";
  const since = years ? `Today you have been here for ${years} ${unit}. ` : "";
  return { title: `Happy ${what}${hello}!`, body: `${since}Have a lovely day. Wishes from your colleagues are on the Celebrations page.` };
}

export async function tellOwnDays(round: Round): Promise<number> {
  if (!(await isCelebrationsOn())) return 0;
  const byDay = await celebrantsByDay(round);
  const notices = round.due.flatMap((p): NewsNotice[] => {
    const own = byDay.get(p.day)!.filter((item) => item.userId === p.id);
    return own.length === 0 ? [] : [{ userId: p.id, about: [p.day], words: () => greeting(p.name, own) }];
  });
  return deliverNews({ kind: "OWN_DAY", category: "celebration.own_day", link: CELEBRATIONS, notices });
}

function teamWords(items: readonly CelebrationItem[]): { title: string; body: string } {
  const line = (kind: CelebrationItem["kind"], label: string) => {
    const names = items.filter((i) => i.kind === kind).map((i) => i.name);
    return names.length === 0 ? [] : [`${label}: ${namesOf(names)}.`];
  };
  return { title: "Celebrations in your team today", body: [...line("BIRTHDAY", "Birthday"), ...line("ANNIVERSARY", "Work anniversary"), "Open Celebrations to send your wishes."].join(" ") };
}

/** One notice a day for each person, whoever and however many celebrate. */
export async function tellTeamDays(round: Round): Promise<number> {
  if (!(await isCelebrationsOn())) return 0;
  const [byDay, byId, due] = [await celebrantsByDay(round), new Map(round.people.map((p) => [p.id, p])), new Set(round.due)];
  const heard = new Map<NewsPerson, CelebrationItem[]>();
  for (const [day, items] of byDay) {
    for (const item of items) {
      for (const mate of round.teamOf(byId.get(item.userId)!)) if (mate.day === day && due.has(mate)) heard.set(mate, [...(heard.get(mate) ?? []), item]);
    }
  }
  const notices = [...heard].map(([p, items]): NewsNotice => ({ userId: p.id, about: [p.day], words: () => teamWords(items) }));
  return deliverNews({ kind: "TEAM_DAY", category: "celebration.team_day", link: CELEBRATIONS, notices });
}

/** To whoever was there before them. */
export async function tellNewColleagues(round: Round): Promise<number> {
  const [due, names, heard] = [new Set(round.due), new Map(round.people.map((p) => [p.id, p.name])), new Map<NewsPerson, string[]>()];
  for (const newcomer of round.people) {
    const { joined } = newcomer;
    // A cheap look first: most people have been here for years.
    if (joined === null || joined < addDaysKey(newcomer.day, -NEW_FOR_DAYS - 1)) continue;
    for (const mate of round.teamOf(newcomer)) {
      const isNews = joined <= mate.day && joined > addDaysKey(mate.day, -NEW_FOR_DAYS);
      if (isNews && due.has(mate) && (mate.joined === null || mate.joined < joined)) heard.set(mate, [...(heard.get(mate) ?? []), newcomer.id]);
    }
  }
  const words = (fresh: readonly string[]) => {
    const who = namesOf(fresh.map((id) => names.get(id)!));
    return { title: fresh.length === 1 ? "A new colleague in your team" : "New colleagues in your team", body: `${who} ${fresh.length === 1 ? "has" : "have"} joined. Say hello.` };
  };
  return deliverNews({ kind: "COLLEAGUE", category: "team.new_colleague", link: "/app/team", notices: [...heard].map(([p, about]) => ({ userId: p.id, about, words })) });
}

/**
 * From the person's own calendar; an optional one only for whoever took it (loadHolidays).
 * It opens Home: the holiday page belongs to Leave, which a workspace or a role can be without and still have holidays.
 */
export async function tellHolidays({ due }: Round): Promise<number> {
  if (due.length === 0 || !(await attendanceOrLeaveOn())) return 0;
  const tomorrows = due.map((p) => addDaysKey(p.day, 1)).sort((a, b) => a.localeCompare(b));
  const holidayOf = await loadHolidays([...new Set(due.map((p) => p.holidayCalendarId))], tomorrows[0], tomorrows.at(-1)!);
  const notices = due.flatMap((p): NewsNotice[] => {
    const tomorrow = addDaysKey(p.day, 1);
    const holiday = holidayOf(p.holidayCalendarId, tomorrow, p.id);
    return holiday ? [{ userId: p.id, about: [tomorrow], words: () => ({ title: "Tomorrow is a holiday", body: `${holiday.name}. It is in your holiday calendar.` }) }] : [];
  });
  return deliverNews({ kind: "HOLIDAY", category: "holiday.tomorrow", link: "/app", notices });
}
