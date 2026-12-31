/** WHAT: the picture behind the head of the phone Home, and the sun's own band. Nothing here carries text. */
import type { PhoneLook } from "@timesheet/shared";
import { lazy, Suspense } from "react";
import { sunAt, type Festival, type Sky } from "./sky";

/** The sky, and Classic's hills. Stretched over the whole head. Professional's horizon hangs under the sun's band. */
export function SkyGround({ look, sky }: Readonly<{ look: PhoneLook; sky: Sky }>) {
  const [a, b, c, d] = sky.colours;
  return (
    <svg className="b-sky-ground" viewBox="0 0 352 368" preserveAspectRatio="none" aria-hidden="true">
      <path fill={a} d="M0 0h352v368H0z" />
      {look === "classic" && (
        <>
          <path fill={b} d="M0 118c70-34 120 14 190 0s110-34 162-10v260H0z" />
          <path fill={c} d="M0 252c60-30 120-10 170-4s120-60 182-34v154H0z" />
          <path fill={d} d="M0 318c80-34 140 6 210-6s100-28 142-14v70H0z" />
        </>
      )}
    </svg>
  );
}

const Decorations = lazy(() => import("./Festival"));

/** As wide as the day bar below, so that the sun stands above its "now". */
export function SunBand({ look, sky, bar, hour, festival }: Readonly<{ look: PhoneLook; sky: Sky; bar: number | null; hour: number; festival?: Festival }>) {
  const sun = sunAt(bar, hour);
  const moon = sky.night;
  let fill = look === "classic" ? "#ffd75e" : "#ffb224";
  if (moon) fill = "#fdf6e0";
  return (
    <div className="b-sky-band" data-look={look} style={{ ["--sky-ground" as string]: sky.colours[2] }} aria-hidden="true">
      <svg className="b-sky-arc" viewBox="0 0 100 100" preserveAspectRatio="none">
        <path d={Array.from({ length: 21 }, (_, i) => `${i ? "L" : "M"}${i * 5} ${sunAt(i * 5, hour).y * 100}`).join(" ")} stroke={sky.light ? "#14203a" : "#fff"} />
      </svg>
      {festival && festival !== "holiday" && (
        <Suspense fallback={null}>
          <Decorations festival={festival} />
        </Suspense>
      )}
      <span className="b-sky-sun" data-look={look} style={{ left: `${sun.x}%`, top: `calc((100% - 28px) * ${sun.y.toFixed(3)} + 14px)`, ["--sun" as string]: fill }} />
    </div>
  );
}
