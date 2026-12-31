/** WHAT: the weather drawn over the sky of the phone Home. Its drawing is loaded only when there is weather to draw. */
import type { OfficeWeather, PhoneLook } from "@timesheet/shared";
import { lazy, Suspense } from "react";

const WeatherScene = lazy(() => import("./WeatherScene"));

/** Fills its parent, which has to clip it and lie under the words. `light`: the sky is a light one with dark words. */
export function WeatherSky({ weather, look, light }: Readonly<{ weather: OfficeWeather | null; look: PhoneLook; light: boolean }>) {
  if (!weather || weather.code === "clear") return null;
  return (
    <Suspense fallback={null}>
      <WeatherScene code={weather.code} look={look} light={light} />
    </Suspense>
  );
}
