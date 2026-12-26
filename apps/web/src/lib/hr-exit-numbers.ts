/** Words of the exit numbers page (pure). A period ends in June or December and is named by its last month. */
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export const monthName = (month: string) => `${MONTHS[Number(month.slice(5, 7)) - 1] ?? ""} ${month.slice(0, 4)}`;

/** The period and the ones before it, counted from what the server chose: no browser clock. */
export function periodsBack(to: string, count = 4): string[] {
  let year = Number(to.slice(0, 4));
  let june = to.slice(5, 7) === "06";
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    out.push(`${year}-${june ? "06" : "12"}`);
    if (june) year -= 1;
    june = !june;
  }
  return out;
}

export const attritionText = (tenths: number | null) => (tenths === null ? "-" : `${Math.floor(tenths / 10)}.${tenths % 10}%`);
export const counted = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
