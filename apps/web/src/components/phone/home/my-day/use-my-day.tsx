/**
 * WHAT: asks whether today is the person's own birthday or work anniversary, and gives the phone Home its heading and drawing.
 * The drawing is its own chunk, fetched only on such a day, so every other day costs one small question.
 */
import type { MyDay } from "@timesheet/shared";
import { useQuery } from "@tanstack/react-query";
import { lazy, Suspense, useState, type ReactNode } from "react";
import { myDayHeading } from "../../../../lib/my-day";
import { localDateKey } from "../../../../lib/local-day";
import { api } from "../../../../services/api";
import { useAuthStore } from "../../../../store/auth";

const MyDayStage = lazy(() => import("./MyDayStage"));
const HolidayStage = lazy(() => import("./HolidayStage"));

export const myDayApi = { today: async () => (await api.get<MyDay>("/attendance/celebrations/my-day")).data };

/** `heading` is the person's own occasion's; on a holiday alone Home keeps its greeting. */
export function useMyDay(now: Date): { heading: string | null; stage: ReactNode } | null {
  const user = useAuthStore((s) => s.user);
  // The own day needs Celebrations, a holiday needs Attendance or Leave: the server settles both, for every role.
  const [at, setAt] = useState(0);
  const query = useQuery({
    // Under the celebrations key: saving "show me" in the profile asks again.
    queryKey: ["attendance", "celebrations", "my-day", user?.id, localDateKey(now)],
    queryFn: myDayApi.today,
    enabled: Boolean(user?.id),
    staleTime: 60_000,
    // On the day itself, wishes that arrive are counted.
    refetchInterval: (q) => (q.state.data?.own?.length ? 60_000 : false),
    retry: false
  });
  // Only what is of the date on the screen: the server's day and the person's own zone can be a day apart from the device's.
  const shown = localDateKey(now);
  const own = query.data?.date === shown ? query.data.own : [];
  const holiday = query.data?.holiday?.date === shown ? query.data.holiday : null;
  if (!user || !query.data) return null;
  const fallback = <div className="b-sky-band" />;
  if (own.length === 0) {
    if (!holiday) return null;
    return {
      heading: null,
      stage: (
        <Suspense fallback={fallback}>
          <HolidayStage key={holiday.key} holiday={holiday} userId={user.id} />
        </Suspense>
      )
    };
  }
  const occasion = own[at % own.length];
  const next = own[(at + 1) % own.length];
  return {
    heading: myDayHeading(occasion, user.name),
    stage: (
      <Suspense fallback={fallback}>
        <MyDayStage
          key={occasion.kind}
          occasion={occasion}
          date={query.data.date}
          userId={user.id}
          name={user.name}
          other={next === occasion ? undefined : next}
          onOther={() => setAt(at + 1)}
          holiday={holiday}
        />
      </Suspense>
    )
  };
}
