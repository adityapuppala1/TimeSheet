/**
 * The drawings themselves: clouds, rain, fog, heat, snow, and a storm as heavy rain without a flash. They move for under five seconds and then
 * rest where they are. With less movement asked for they are still from the start.
 */
import type { PhoneLook, WeatherCode } from "@timesheet/shared";
import { useEffect, useId, useState, type ReactNode } from "react";
import { calm } from "../../../lib/phone-motion";
import { CLOUDS, type CloudInk } from "./scene-ink";
import "./weather.css";

const PLAYS_MS = 4_600;

type Drawn = Exclude<WeatherCode, "clear">;
interface CloudAt {
  /** Percent of the width. */
  x: number;
  y: number;
  size?: number;
}
const FEW: readonly CloudAt[] = [{ x: 6, y: 68 }, { x: 58, y: 50, size: 0.9 }, { x: 34, y: 88, size: 0.8 }];
const MANY: readonly CloudAt[] = [{ x: -8, y: 56 }, { x: 20, y: 70, size: 1.1 }, { x: 52, y: 48, size: 1.2 }, { x: 76, y: 70 }];

function Cloud({ at, ink }: Readonly<{ at: CloudAt; ink: CloudInk }>) {
  return (
    <svg className="wx-cloud" viewBox="0 0 128 60" style={{ left: `${at.x}%`, top: at.y, width: 128 * (at.size ?? 1) }}>
      <path fill={ink.fill} fillOpacity={ink.opacity} stroke={ink.line} strokeWidth="1.5" d="M24 54h82a19 19 0 0 0 2-38 28 28 0 0 0-52-6 21 21 0 0 0-31 12 16 16 0 0 0-1 32z" />
    </svg>
  );
}

/** One sheet of a pattern that falls by exactly its own height, so that no jump is seen. */
function Sheet({ className, width, height, children }: Readonly<{ className: string; width: number; height: number; children: ReactNode }>) {
  const id = useId();
  return (
    <svg className={`wx-sheet ${className}`} width="100%" height="100%">
      <defs>
        <pattern id={id} width={width} height={height} patternUnits="userSpaceOnUse">{children}</pattern>
      </defs>
      <rect width="100%" height="100%" fill={`url(#${id})`} />
    </svg>
  );
}

const DROPS = [[8, 12], [31, 88], [52, 40], [75, 118], [97, 66], [118, 20], [140, 100]] as const;
export type Strength = "light" | "medium" | "heavy";

/** From the millimetres of the coming hour: under half is drizzle, four and more pours. */
export function strengthOf(code: WeatherCode, mm: number | undefined): Strength {
  if (code === "storm" || (mm ?? 0) >= 4) return "heavy";
  return mm !== undefined && mm < 0.5 ? "light" : "medium";
}

/** Near and far drops. Drizzle has the far ones only. */
const LONG: Readonly<Record<Strength, readonly [number, number]>> = { light: [0, 6], medium: [14, 9], heavy: [20, 14] };

function Rain({ ink, strength }: Readonly<{ ink: CloudInk; strength: Strength }>) {
  const drops = (long: number) => <path d={DROPS.map(([x, y]) => `M${x} ${y}v${long}`).join("")} stroke={ink.drop} strokeWidth="2" strokeLinecap="round" />;
  const [near, far] = LONG[strength];
  return (
    <div className="wx-fall">
      {near > 0 && <Sheet className="wx-near" width={152} height={140}>{drops(near)}</Sheet>}
      <Sheet className="wx-far" width={113} height={140}>{drops(far)}</Sheet>
    </div>
  );
}

const FLAKES = [[12, 14, 3], [44, 92, 2.2], [70, 40, 2.6], [98, 116, 3.2], [126, 62, 2]] as const;
function Snow({ ink }: Readonly<{ ink: CloudInk }>) {
  const flakes = FLAKES.map(([x, y, r]) => <circle key={x} cx={x} cy={y} r={r} fill={ink.flake} stroke={ink.line} strokeWidth="0.75" />);
  return (
    <div className="wx-fall">
      <Sheet className="wx-flakes" width={140} height={140}>{flakes}</Sheet>
      <Sheet className="wx-flakes-far" width={97} height={140}>{flakes}</Sheet>
    </div>
  );
}

function Lines({ className, ink, tops, wavy }: Readonly<{ className: string; ink: CloudInk; tops: readonly number[]; wavy: boolean }>) {
  const bar = (i: number) => (i % 2 ? "M40 12h312" : "M0 12h290");
  return tops.map((top, i) => (
    <svg key={top} className={className} viewBox="0 0 352 24" preserveAspectRatio="none" style={{ top, animationDelay: `${-i * 0.9}s` }}>
      <path d={wavy ? "M0 12q22-11 44 0t44 0 44 0 44 0 44 0 44 0 44 0 44 0" : bar(i)} fill="none" stroke={ink.haze} strokeWidth={wavy ? 3 : ink.fogWidth} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
    </svg>
  ));
}

const drawing: Readonly<Record<Drawn, (ink: CloudInk, strength: Strength) => ReactNode>> = {
  cloud: (ink) => FEW.map((at) => <Cloud key={at.x} at={at} ink={ink} />),
  rain: (ink, strength) => [<Rain key="rain" ink={ink} strength={strength} />, ...FEW.map((at) => <Cloud key={at.x} at={at} ink={ink} />)],
  storm: (ink) => [<Rain key="rain" ink={ink} strength="heavy" />, ...MANY.map((at) => <Cloud key={at.x} at={at} ink={ink} />)],
  snow: (ink) => [<Snow key="snow" ink={ink} />, ...FEW.slice(0, 2).map((at) => <Cloud key={at.x} at={at} ink={ink} />)],
  fog: (ink) => <Lines className="wx-fog" ink={ink} tops={[62, 84, 106, 128, 150]} wavy={false} />,
  heat: (ink) => <Lines className="wx-heat" ink={ink} tops={[74, 90, 106]} wavy />
};

export default function WeatherScene({ code, look, light, mm }: Readonly<{ code: Drawn; look: PhoneLook; light: boolean; mm?: number }>) {
  const [plays, setPlays] = useState(() => !calm());
  useEffect(() => {
    const rest = window.setTimeout(() => setPlays(false), PLAYS_MS);
    return () => window.clearTimeout(rest);
  }, []);
  const ink = CLOUDS[look === "classic" && light ? "light" : look][code === "rain" || code === "storm" ? "wet" : "dry"];
  return (
    <div className="wx" data-code={code} data-plays={plays ? "" : undefined} aria-hidden="true">
      {drawing[code](ink, strengthOf(code, mm))}
    </div>
  );
}
