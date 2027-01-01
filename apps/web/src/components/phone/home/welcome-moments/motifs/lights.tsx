/** Lamps, the crescent, candles and rangoli. */
import { at, Diya, Flame, PARTY, polar, range, starPath, type ArtProps, type MotifSet } from "../kit";

const DIYAS: ReadonlyArray<readonly [number, number, number]> = [
  [36, 226, 0.86],
  [318, 226, 0.86],
  [90, 266, 1.05],
  [262, 266, 1.05],
  [176, 280, 1.3]
];

function DiyaHero({ step, also }: Readonly<ArtProps>) {
  return (
    <g>
      {also.has("rangoli") && (
        <g transform="translate(180 132) scale(1 0.72)">
          <Kolam r={112} />
        </g>
      )}
      {DIYAS.map(([x, y, s], i) => (
        <Diya key={x} x={x} y={y} s={s} lit={step > i} />
      ))}
    </g>
  );
}

/** Rings of petals and dots that draw themselves, seen from above at a slant. */
function Kolam({ r }: Readonly<{ r: number }>) {
  const petal = (i: number, n: number, from: number, to: number) => {
    const turn = (i * 360) / n;
    const [ax, ay] = polar(0, 0, from, turn);
    const [bx, by] = polar(0, 0, to, turn);
    const [cx, cy] = polar(0, 0, (from + to) / 2, turn - 180 / n);
    const [dx, dy] = polar(0, 0, (from + to) / 2, turn + 180 / n);
    return `M${ax} ${ay}Q${cx} ${cy} ${bx} ${by}Q${dx} ${dy} ${ax} ${ay}Z`;
  };
  const line = (d: number) => ({ className: "wm-draw", pathLength: 1, style: at(d), fill: "none", strokeLinecap: "round" as const, strokeLinejoin: "round" as const });
  return (
    <g>
      <circle r={r} fill="#000" opacity="0.14" />
      <g strokeWidth={r / 28}>
        {range(8).map((i) => (
          <path key={i} d={petal(i, 8, r * 0.16, r * 0.62)} stroke={i % 2 ? "#ff5d8f" : "#ffd23f"} {...line(i * 0.12)} />
        ))}
        {range(12).map((i) => (
          <path key={i} d={petal(i, 12, r * 0.62, r * 0.94)} stroke={i % 2 ? "#4fd6c4" : "#fff"} {...line(0.9 + i * 0.08)} />
        ))}
      </g>
      <circle r={r * 0.17} fill="#ff7a2f" />
      <circle r={r * 0.08} fill="#fff3b0" />
      {range(24).map((i) => {
        const [x, y] = polar(0, 0, r, i * 15);
        return <circle key={i} className="wm-pop" style={at(1.6 + i * 0.03)} cx={x} cy={y} r={r / 30} fill="#fff" />;
      })}
    </g>
  );
}

function Lantern({ colour, lit }: Readonly<{ colour: string; lit: boolean }>) {
  return (
    <g>
      <path d="M0-50v14" stroke="#ffe08a" strokeWidth="2" />
      {lit && <circle r="38" fill="#ffd75e" opacity="0.18" />}
      <path d="M-14-36h28L24-6 14 24h-28L-24-6z" fill={colour} />
      <path d="M-14-36L-6-6l-8 30M14-36L6-6l8 30M-24-6h48" stroke="#fff" strokeOpacity="0.4" strokeWidth="2" fill="none" />
      <path d="M0-20q10 13 0 26-10-13 0-26z" fill={lit ? "#fff3b0" : "#000"} fillOpacity={lit ? 1 : 0.2} />
      <path d="M-10 24h20v5h-20z" fill="#ffd75e" />
      <path d="M-7 30v14M0 30v19M7 30v14" stroke="#ffd75e" strokeWidth="2.500" strokeLinecap="round" />
    </g>
  );
}

/** A mosque lamp: a glass bowl on chains. */
function GlassLamp({ lit }: Readonly<{ lit: boolean }>) {
  return (
    <g>
      <path d="M-18-2L0-50 18-2M0-50v40" stroke="#f4c95d" strokeWidth="1.500" fill="none" />
      {lit && <circle cy="12" r="38" fill="#ffd75e" opacity="0.2" />}
      <path d="M-14-6h28l-5 10q17 9 14 22-4 14-23 14t-23-14q-3-13 14-22z" fill={lit ? "#ffd75e" : "#7a8fb8"} />
      <path d="M-22 22h44M-16-6h32" stroke="#b9872b" strokeWidth="3.500" strokeLinecap="round" />
      <path d="M-10 31q10 5 20 0" stroke="#fff" strokeWidth="3" fill="none" strokeLinecap="round" opacity="0.7" />
      <circle cy="45" r="4" fill="#b9872b" />
    </g>
  );
}

const Crescent = ({ r, colour }: Readonly<{ r: number; colour: string }>) => (
  <path d={`M${r * 0.35} ${-r * 0.94}A${r} ${r} 0 1 0 ${r * 0.35} ${r * 0.94}A${r * 0.86} ${r * 0.86} 0 0 1 ${r * 0.35} ${-r * 0.94}Z`} fill={colour} />
);

/** A crescent, on the days of the mosque with its star over domes, with two glass lamps to light. */
function CrescentHero({ step, quiet, also }: Readonly<ArtProps>) {
  const lit = step > 0;
  // Domes and glass lamps belong to the days of the mosque only; elsewhere the moon stands over water.
  const mosque = also.has("mosque-lamp") || also.has("star") || also.has("crescent");
  return (
    <g>
      <g transform="translate(170 92)">
        <g className="wm-rise">
          {!quiet && <circle r="84" fill="#fff3c4" opacity="0.12" />}
          <Crescent r={66} colour="#ffe08a" />
          {mosque && <path className="wm-pop" style={at(0.9)} d={starPath(40, -8, 18)} fill="#ffe08a" />}
        </g>
      </g>
      {mosque ? (
        <g>
          <path d="M20 262v-40h30v-16q0-14 16-22 16 8 16 22v16h30v-26q0-30 40-52l8-18 8 18q40 22 40 52v26h30v-16q0-14 16-22 16 8 16 22v16h30v40z" fill="#0d1433" opacity="0.72" />
          <path d="M148 262v-26q0-14 12-20 12 6 12 20v26zM188 262v-26q0-14 12-20 12 6 12 20v26z" fill="#ffd75e" opacity={lit ? 0.9 : 0.2} />
          <g transform="translate(46 82)">
            <g className="wm-sway">{also.has("lantern") ? <Lantern colour="#ff7a45" lit={lit} /> : <GlassLamp lit={lit || quiet} />}</g>
          </g>
          {!quiet && (
            <g transform="translate(314 104)">
              <g className="wm-sway">
                <GlassLamp lit={lit} />
              </g>
            </g>
          )}
        </g>
      ) : (
        <path d="M50 236h260M90 254h180M130 272h100" stroke="#ffe08a" strokeOpacity="0.45" strokeWidth="5" strokeLinecap="round" />
      )}
    </g>
  );
}

/** One candle, as on a day of remembrance, or a few. */
function Candle({ x, h, w, lit, delay }: Readonly<{ x: number; h: number; w: number; lit: boolean; delay: number }>) {
  return (
    <g transform={`translate(${x} 0)`}>
      <path d={`M${-w / 2} 0v${-h}q${w / 2} -6 ${w} 0v${h}z`} fill="#f3ead8" />
      <path d={`M${-w / 2} ${-h}q4 ${h * 0.4} 7 0`} fill="#fff" />
      <path d={`M0 ${-h - 2}v-8`} stroke="#3b3b46" strokeWidth="2" />
      {lit && <Flame x={0} y={-h - 8} s={w / 30} delay={delay} />}
    </g>
  );
}

function CandleHero({ step, quiet }: Readonly<ArtProps>) {
  const lit = step > 0 || quiet;
  return (
    <g>
      <ellipse cx="180" cy="252" rx={quiet ? 50 : 110} ry="9" fill="#000" opacity="0.22" />
      <g transform="translate(0 250)">
        <Candle x={180} h={112} w={40} lit={lit} delay={0.2} />
        {!quiet && (
          <>
            <Candle x={124} h={74} w={30} lit={lit} delay={0.6} />
            <Candle x={236} h={88} w={30} lit={lit} delay={1} />
          </>
        )}
      </g>
    </g>
  );
}

const lights: MotifSet = {
  diya: {
    place: "ground",
    Icon: () => <Diya x={-4} y={48} s={1.25} lit />,
    Hero: DiyaHero,
    absorbs: ["rangoli"],
    touch: { label: "Light a diya", steps: DIYAS.length }
  },
  rangoli: {
    place: "ground",
    Icon: () => (
      <g transform="translate(0 30) scale(1 0.42)">
        <Kolam r={48} />
      </g>
    ),
    Hero: () => (
      <g transform="translate(180 150)">
        <Kolam r={112} />
      </g>
    )
  },
  lantern: {
    place: "top",
    Icon: ({ step, quiet }) => (
      <g className="wm-sway">
        <Lantern colour={quiet ? "#6f7f9c" : "#ff7a45"} lit={step > 0} />
      </g>
    ),
    Hero: ({ step }) => (
      <g>
        {[70, 180, 290].map((x, i) => (
          <g key={x} transform={`translate(${x} ${i === 1 ? 130 : 88}) scale(${i === 1 ? 1.9 : 1.4})`}>
            <g className="wm-sway" style={at(i * 0.15)}>
              <Lantern colour={PARTY[(i * 2) % 6]} lit={step > i} />
            </g>
          </g>
        ))}
      </g>
    ),
    touch: { label: "Light a lantern", steps: 3 }
  },
  "mosque-lamp": {
    place: "top",
    Icon: ({ step }) => (
      <g className="wm-sway">
        <GlassLamp lit={step > 0} />
      </g>
    ),
    Hero: CrescentHero,
    absorbs: ["crescent", "star"],
    touch: { label: "Light the lamps", steps: 1 }
  },
  crescent: {
    place: "sky",
    Icon: () => (
      <g className="wm-pop">
        <circle r="46" fill="#fff3c4" opacity="0.14" />
        <Crescent r={36} colour="#ffe08a" />
      </g>
    ),
    Hero: CrescentHero,
    absorbs: ["mosque-lamp", "star", "lantern"],
    touch: { label: "Light the lamps", steps: 1 }
  },
  candle: {
    place: "ground",
    Icon: () => (
      <g transform="translate(0 50)">
        <Candle x={0} h={48} w={22} lit delay={0.3} />
      </g>
    ),
    Hero: CandleHero,
    touch: { label: "Light the candles", steps: 1 }
  }
};

export default lights;
