/** The tree, stars, snow, gifts and the bell. */
import { at, PARTY, polar, range, scatter, starPath, type ArtProps, type MotifSet } from "../kit";

const BULBS: ReadonlyArray<readonly [number, number]> = [
  [-10, -132], [12, -120], [-22, -100], [4, -94], [28, -86], [-38, -66], [-12, -60], [18, -56], [42, -48], [-52, -30], [-24, -24], [6, -22], [34, -18], [56, -16]
];

function Tree({ lit, star }: Readonly<{ lit: boolean; star: boolean }>) {
  return (
    <g>
      <path d="M-11 0v-18h22V0z" fill="#7c4a2d" />
      <path d="M0-170l40 58H24l36 50H42l36 50H-78l36-50h-18l36-50h-16z" fill="#1f7a4d" />
      <path d="M-24-112q24 16 48 0M-42-62q40 24 84 0M-60-16q58 22 120 0" stroke="#ffd75e" strokeWidth="2.500" fill="none" strokeDasharray="1 7" strokeLinecap="round" />
      {BULBS.map(([x, y], i) => (
        <g key={`${x},${y}`}>
          {lit && <circle className="wm-pop" style={at(i * 0.09)} cx={x} cy={y} r="10" fill={PARTY[i % 5]} opacity="0.35" />}
          <circle cx={x} cy={y} r="4.500" fill={lit ? PARTY[i % 5] : "#0f4d30"} />
          {lit && <circle cx={x - 1.5} cy={y - 1.5} r="1.400" fill="#fff" />}
        </g>
      ))}
      {star && (
        <g>
          {lit && <circle className="wm-pop" style={at(1.3)} cy="-172" r="28" fill="#ffd75e" opacity="0.3" />}
          <path d={starPath(0, -172, 18)} fill="#ffd75e" />
        </g>
      )}
    </g>
  );
}

function Gift({ x, w, h, a, b }: Readonly<{ x: number; w: number; h: number; a: string; b: string }>) {
  return (
    <g transform={`translate(${x} 0)`}>
      <path d={`M${-w / 2} 0v${-h}h${w}V0z`} fill={a} />
      <path d={`M${-w / 2 - 4} ${-h}v-10h${w + 8}v10z`} fill={a} />
      <path d={`M${-w / 2 - 4} ${-h}h${w + 8}`} stroke="#000" strokeOpacity="0.18" strokeWidth="2" />
      <path d={`M-5 0v${-h - 10}h10V0z`} fill={b} />
      <path d={`M0 ${-h - 10}q-22-2-18-14 10-8 18 14 8-22 18-14 4 12-18 14z`} fill={b} />
    </g>
  );
}

function TreeHero({ step, quiet }: Readonly<ArtProps>) {
  return (
    <g>
      <g transform="translate(180 250) scale(1.3)">
        <Tree lit={step > 0 && !quiet} star={!quiet} />
      </g>
      {!quiet && (
        <g transform="translate(300 112)">
          <g className="wm-swing">
            <g transform="translate(0 40)">
              <Bell s={0.8} />
            </g>
          </g>
          <Holly />
        </g>
      )}
      <g transform="translate(0 262)">
        <Gift x={70} w={50} h={36} a="#e5383b" b="#ffd75e" />
        <Gift x={116} w={32} h={24} a="#3f8efc" b="#fff" />
        <Gift x={282} w={56} h={30} a="#8b6cff" b="#ffd75e" />
      </g>
    </g>
  );
}

function Flakes({ n, w, h }: Readonly<{ n: number; w: number; h: number }>) {
  return (
    <g>
      {range(n).map((i) => {
        const x = scatter(i, 7, w);
        const y = scatter(i, 11, h);
        const big = i % 5 === 0;
        return (
          <g key={i} className="wm-fall" style={at(scatter(i, 5, 1.5))}>
            {big ? (
              <path d={range(3).map((k) => { const [ax, ay] = polar(x, y, 8, k * 60); const [bx, by] = polar(x, y, 8, k * 60 + 180); return `M${ax} ${ay}L${bx} ${by}`; }).join("")} stroke="#fff" strokeWidth="1.800" strokeLinecap="round" />
            ) : (
              <circle cx={x} cy={y} r={1.8 + (i % 3)} fill="#fff" opacity="0.9" />
            )}
          </g>
        );
      })}
    </g>
  );
}

function Bell({ s = 1 }: Readonly<{ s?: number }>) {
  return (
    <g transform={`scale(${s})`}>
      <circle cy="-40" r="6" fill="none" stroke="#c9891a" strokeWidth="4" />
      <path d="M0-36q24 0 27 34 2 22 15 30v6h-84v-6q13-8 15-30 3-34 27-34z" fill="#ffc93c" />
      <path d="M-42 34h84" stroke="#c9891a" strokeWidth="6" strokeLinecap="round" />
      <circle cy="42" r="8" fill="#c9891a" />
      <path d="M-14-26q-7 8-7 30" stroke="#fff" strokeOpacity="0.6" strokeWidth="6" fill="none" strokeLinecap="round" />
    </g>
  );
}

const Holly = () => (
  <g>
    <path d="M0 0q-26-22-52-4 12 4 10 14 14-4 20 6 8-14 22-16zM0 0q26-22 52-4-12 4-10 14-14-4-20 6-8-14-22-16z" fill="#1f7a4d" />
    <circle cx="-7" cy="3" r="7" fill="#e5383b" />
    <circle cx="7" cy="4" r="7" fill="#e5383b" />
    <circle cy="-6" r="7" fill="#c9252b" />
  </g>
);

const winter: MotifSet = {
  tree: {
    place: "ground",
    Icon: () => (
      <g transform="translate(0 50) scale(0.52)">
        <Tree lit star />
      </g>
    ),
    Hero: TreeHero,
    absorbs: ["gift"],
    touch: { label: "Switch on the lights", steps: 1 }
  },
  star: {
    place: "sky",
    Icon: ({ quiet }) => (
      <g className="wm-pop">
        <circle r="34" fill="#fff3c4" opacity="0.16" />
        <path d={starPath(0, 0, quiet ? 18 : 30, quiet ? 8 : 5, quiet ? 0.28 : 0.45)} fill="#ffe08a" />
      </g>
    ),
    Hero: ({ quiet }) => (
      <g transform="translate(180 130)">
        <g className="wm-pop">
          <circle r={quiet ? 60 : 110} fill="#fff3c4" opacity="0.1" />
          <circle r={quiet ? 36 : 70} fill="#fff3c4" opacity="0.14" />
          <path d={starPath(0, 0, quiet ? 40 : 92, 8, 0.24)} fill="#ffe08a" />
          <path d={starPath(0, 0, quiet ? 16 : 34, 8, 0.4)} fill="#fff" />
        </g>
        {!quiet && range(9).map((i) => <path key={i} className="wm-pop" style={at(0.3 + i * 0.12)} d={starPath(scatter(i, 2, 320) - 160, scatter(i, 9, 220) - 110, 7, 4, 0.3)} fill="#fff" />)}
      </g>
    )
  },
  snow: {
    place: "top",
    wide: true,
    Icon: () => <Flakes n={34} w={360} h={230} />,
    Hero: () => <Flakes n={70} w={360} h={270} />
  },
  gift: {
    place: "ground",
    Icon: () => (
      <g transform="translate(0 50)">
        <Gift x={-14} w={44} h={40} a="#e5383b" b="#ffd75e" />
        <Gift x={26} w={28} h={24} a="#3f8efc" b="#fff" />
      </g>
    ),
    Hero: () => (
      <g transform="translate(180 254) scale(1.5)">
        <Gift x={-66} w={52} h={40} a="#3f8efc" b="#fff" />
        <Gift x={0} w={66} h={68} a="#e5383b" b="#ffd75e" />
        <Gift x={70} w={48} h={32} a="#8b6cff" b="#ffd75e" />
      </g>
    )
  },
  bell: {
    place: "top",
    Icon: () => (
      <g>
        <g className="wm-swing">
          <g transform="translate(0 2)">
            <Bell s={0.85} />
          </g>
        </g>
        <g transform="translate(0 -36) scale(0.6)">
          <Holly />
        </g>
      </g>
    ),
    Hero: ({ step, also }) => (
      <g>
        <path d="M122 30q6 60 58 70 52-10 58-70" stroke="#e5383b" strokeWidth="6" fill="none" />
        <g transform="translate(180 120)">
          <g key={step} className="wm-ring">
            <g transform="translate(0 70)">
              <Bell s={1.7} />
            </g>
          </g>
          <g transform="scale(1.3)">
            {also.has("flower-carpet") ? (
              <g>
                <path d="M0 0q-40-30-52-6t52 6q40-30 52-6t-52 6zM0 0l-22 44M0 0l22 44" stroke="#e5383b" strokeWidth="9" fill="none" strokeLinecap="round" />
                <circle r="9" fill="#c9252b" />
              </g>
            ) : (
              <Holly />
            )}
          </g>
        </g>
        {step > 0 && (
          <g key={`ring-${step}`} stroke="#fff3c4" strokeWidth="4" fill="none" strokeLinecap="round">
            <path className="wm-burst" d="M76 170q-14 20 0 40M52 156q-24 34 0 68M284 170q14 20 0 40M308 156q24 34 0 68" />
          </g>
        )}
      </g>
    ),
    touch: { label: "Ring the bell", steps: 3 }
  }
};

export default winter;
