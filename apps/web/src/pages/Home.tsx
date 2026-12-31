/**
 * WHAT: the /app index. In the phone frame it is the phone's own Home (components/phone/home); everywhere else it is the dashboard,
 * unchanged. Both are lazy, so a phone does not download the charts and a desktop does not download the phone's page.
 * `?view=figures` shows the dashboard with all its figures in the frame.
 */
import { lazy } from "react";
import { useSearchParams } from "react-router";
import { usePhoneFrame } from "../lib/phone-look";

const Dashboard = lazy(() => import("./Dashboard").then((m) => ({ default: m.Dashboard })));
const PhoneHome = lazy(() => import("../components/phone/home/PhoneHome").then((m) => ({ default: m.PhoneHome })));

export function Home() {
  const phone = usePhoneFrame();
  const [params] = useSearchParams();
  if (!phone) return <Dashboard />;
  if (params.get("view") !== "figures") return <PhoneHome />;
  return (
    <div className="phone-figures-page">
      <Dashboard />
    </div>
  );
}
