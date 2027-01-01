/** How far the plan's time axis reaches on each side of today. */
const AXIS_YEARS = 10;

/**
 * The days the plan's axis covers. It draws something for every day, so one ticket dated in the year
 * 9999 would otherwise freeze the page for everybody who opens the plan.
 */
export function axisRange(min: Date, max: Date, today: Date): { min: Date; max: Date } {
  const edge = (years: number) => new Date(Date.UTC(today.getUTCFullYear() + years, today.getUTCMonth(), today.getUTCDate()));
  const first = edge(-AXIS_YEARS), last = edge(AXIS_YEARS);
  const within = (day: Date) => new Date(Math.min(last.getTime(), Math.max(first.getTime(), day.getTime())));
  return { min: within(min), max: within(max) };
}
