/** WHAT: where the weather would stand, for super admins only, while the workspace has it switched off. Everybody else sees nothing. */
import type { LocalWeather } from "@timesheet/shared";
import { Link } from "react-router";
import { useAuthStore } from "../../../store/auth";
import "./weather.css";

export function WeatherSetupLink({ weather }: Readonly<{ weather: LocalWeather | null }>) {
  const user = useAuthStore((s) => s.user);
  if (user?.role !== "SUPER_ADMIN" || weather || user.weather === true) return null;
  return (
    <Link className="wx-setup focus-ring" to="/app/settings?tab=branding#weather">
      Set up the weather
    </Link>
  );
}
