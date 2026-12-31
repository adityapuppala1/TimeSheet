/**
 * WHAT: the globe with something happening round it. "loading": it turns, and a clock, a calendar and a message travel round it, behind it
 * and in front of it. "offline": it stands still in grey, its line to the phone is broken, and the phone keeps calling.
 * Everything that moves is moved by the browser's compositor (globe-scene.css): no script runs for it, and nothing is fetched. With less
 * movement asked for, both are a finished picture.
 */
import { CalendarDays, Clock3, MessageSquareText, Smartphone, WifiOff } from "lucide-react";
import { PhoneGlobe } from "./PhoneGlobe";
import "./globe-scene.css";

const TRAVELLERS = [Clock3, CalendarDays, MessageSquareText];

function Loading() {
  return (
    <>
      {["back", "front"].map((side) => (
        <span key={side} className="gs-half" data-side={side}>
          <i className="gs-orbit" />
          {TRAVELLERS.map((Icon, at) => (
            <span key={at} className="gs-x" style={{ ["--at" as string]: at }}>
              <span className="gs-y">
                <span className="gs-thing"><Icon /></span>
              </span>
            </span>
          ))}
        </span>
      ))}
    </>
  );
}

function Offline() {
  return (
    <>
      <span className="gs-line"><i /><i /></span>
      <span className="gs-gap"><WifiOff /></span>
      <span className="gs-phone">
        <i className="gs-call" />
        <i className="gs-call" />
        <Smartphone />
      </span>
    </>
  );
}

export function GlobeScene({ mood }: Readonly<{ mood: "loading" | "offline" }>) {
  return (
    <span className="gs" data-mood={mood} aria-hidden="true">
      <PhoneGlobe size={mood === "loading" ? 150 : 128} still={mood === "offline"} decorative className="gs-globe" />
      {mood === "loading" ? <Loading /> : <Offline />}
    </span>
  );
}
