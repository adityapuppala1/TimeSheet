/** The details of the weather, and what opens them. Their code comes with the first opening. */
import { lazy, Suspense, useState, type ReactNode } from "react";
import type { HomeWeather } from "./use-local-weather";

const WeatherDetails = lazy(() => import("./WeatherDetails"));

export function useWeatherDetails(home: HomeWeather): { open: () => void; details: ReactNode } {
  const [state, setState] = useState({ open: false, ever: false });
  return {
    open: () => setState({ open: true, ever: true }),
    details: state.ever && home.weather && (
      <Suspense fallback={null}>
        <WeatherDetails home={home} weather={home.weather} open={state.open} onOpenChange={(open) => setState({ open, ever: true })} />
      </Suspense>
    )
  };
}
